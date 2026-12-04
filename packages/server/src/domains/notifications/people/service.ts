import type { TenantSettingsService } from "../../../kernel/documents/ports";
import { ServiceUnavailableError, ValidationError } from "../../../kernel/errors/domain-error";
import type { NotificationsStorage } from "../adapters/postgres";
import { createConsentOperations } from "../consent-operations";
import type { CommsContactStorage } from "../contacts";
import { normalizeEmail } from "../contacts";
import type { CommsGate } from "../gate";
import { readGateMode } from "../gate-mode";
import type { NotificationPreferencesUpdate } from "../preferences";
import { localHourIn } from "../quiet-hours";

/**
 * The **People** surface (RFC-COMMS-001 §4.6, SRV-CM-05 step 2): the row answers "can we reach them,
 * and are we allowed?", plus the per-person settings and devices behind it.
 *
 * These are not send-path operations. A change to how a contact is explained should not be reviewed
 * beside the compositor, so the consent *operations* (already their own module) and the contact,
 * device and preference reads/writes are assembled here and the service only delegates to them.
 */
export type PeopleDeps = {
  storage: NotificationsStorage;
  /** RFC-COMMS-001 §4.1 — absent means contacts are not available in this deployment. */
  contacts?: CommsContactStorage;
  tenantSettings?: Pick<TenantSettingsService, "get">;
  /** RFC-COMMS-001 §4.4 — the single choke point; absent means the gate is off. */
  gate?: CommsGate;
};

export function createPeopleModule(deps: PeopleDeps) {
  const { storage, contacts, tenantSettings } = deps;

  const consentOps = createConsentOperations({
    storage,
    gate: deps.gate,
    // The gate mode is the tenant's; reading it is the caller's job so the ledger needs no settings access.
    gateMode: async (orgId: string) =>
      readGateMode(tenantSettings ? await tenantSettings.get(orgId) : null),
  });

  return {
    /** The People page row: reachability and permission, never the whole contact. */
    async listContacts(orgId: string, query?: { limit?: number }) {
      const rows = await storage.listContacts(orgId, query?.limit ?? 50);
      return Promise.all(
        rows.map(async (contact) => ({
          id: contact.id,
          userId: contact.userId,
          email: contact.email,
          phone: contact.phone,
          locale: contact.locale,
          marketingConsent: await storage.getConsentState(orgId, contact.id, "marketing"),
          emailSuppressed: contact.email
            ? await storage.isSuppressed(orgId, "email", contact.email)
            : false,
          phoneSuppressed: contact.phone
            ? await storage.isSuppressed(orgId, "sms", contact.phone)
            : false,
          createdAt: contact.createdAt,
        })),
      );
    },

    // The consent operations live in their own module; this is the one-line surface.
    explainContact(
      orgId: string,
      contactId: string,
      query: Parameters<typeof consentOps.explain>[2],
    ) {
      return consentOps.explain(orgId, contactId, query);
    },

    observeReport(orgId: string) {
      return consentOps.observeReport(orgId);
    },

    withdrawMarketingConsent(orgId: string, contactId: string) {
      return consentOps.withdrawMarketingConsent(orgId, contactId);
    },

    deleteContact(orgId: string, contactId: string) {
      return consentOps.deleteContact(orgId, contactId);
    },

    /** Device registration (RFC-COMMS-002 §4). Idempotent; a token moves to whichever user last claimed it. */
    async registerDevice(
      orgId: string,
      userId: string,
      input: { platform: "ios" | "android" | "web"; token: string },
    ) {
      const row = await storage.upsertDeviceToken({
        orgId,
        userId,
        platform: input.platform,
        token: input.token,
      });
      return { id: row.id, platform: row.platform, token: row.token };
    },

    removeDevice(orgId: string, userId: string, deviceId: string) {
      return storage.deleteDeviceToken(orgId, userId, deviceId);
    },

    /** Guest timezone capture (RFC-COMMS-003 quiet hours): no account, discovered at checkout. */
    async rememberContactTimeZone(orgId: string, input: { email: string; timezone: string }) {
      if (!contacts) {
        throw new ServiceUnavailableError("Contacts are not available in this deployment");
      }
      const timezone = input.timezone.trim();
      if (!timezone || localHourIn(timezone, new Date()) === null) {
        throw new ValidationError("timezone", "timezone must be an IANA zone name");
      }
      const email = normalizeEmail(input.email);
      if (!email) {
        throw new ValidationError("email", "a valid email address is required");
      }
      await contacts.upsertContact({ orgId, email, timezone, source: "storefront" });
      return { ok: true as const };
    },

    async getPreferences(orgId: string, userId: string) {
      const row = await storage.getPreferences(orgId, userId);
      const contact = contacts ? await contacts.findContactByUserId(orgId, userId) : null;
      return { ...row.preferences, timezone: contact?.timezone ?? null };
    },

    async updatePreferences(orgId: string, userId: string, patch: NotificationPreferencesUpdate) {
      const { timezone, ...preferencesPatch } = patch;

      if (timezone !== undefined && contacts) {
        if (timezone !== null && localHourIn(timezone, new Date()) === null) {
          throw new ValidationError("timezone", "timezone must be an IANA zone name");
        }
        const contact = await contacts.upsertContact({
          orgId,
          userId,
          source: "preferences",
        });
        await contacts.updateContactTimeZone(orgId, contact.id, timezone);
      }

      const row = await storage.upsertPreferences(orgId, userId, preferencesPatch);
      const contact = contacts ? await contacts.findContactByUserId(orgId, userId) : null;
      return { ...row.preferences, timezone: contact?.timezone ?? null };
    },
  };
}
