import type { FormContactPort } from "../domains/forms";
import type { NotificationsStorage } from "../domains/notifications/adapters/postgres";

/**
 * The forms contact port double opt-in and opt-out ride.
 *
 * The notifications contact store owns the consent ledger and the suppression list, so forms writes through it rather
 * than owning a second one (RFC-FORM-003 §3.5). Extracted from `bootstrap.ts` (SRV-C-01).
 */
export function createFormContactPort(storage: NotificationsStorage): FormContactPort {
  return {
    async findByEmail(orgId, email) {
      const contact = await storage.findContactByAddress(orgId, "email", email);
      return contact ? { contactId: contact.id } : null;
    },
    async withdrawMarketingConsent(orgId, contactId, evidence) {
      await storage.appendConsent({
        orgId,
        contactId,
        purpose: "marketing",
        state: "withdrawn",
        textVersion: "form-opt-out",
        source: "form-opt-out",
        evidence,
      });
      await storage.recordContactEvent({
        orgId,
        contactId,
        type: "consent_withdrawn",
        reason: "form-opt-out",
      });
    },
    async suppress(orgId, input) {
      await storage.addSuppression({
        orgId,
        channel: input.channel,
        address: input.address,
        reason: input.reason,
      });
    },
    async grantMarketingConsent(orgId, contactId, evidence) {
      await storage.appendConsent({
        orgId,
        contactId,
        purpose: "marketing",
        state: "granted",
        textVersion: "form-double-opt-in",
        source: "form-double-opt-in",
        evidence,
      });
    },
  };
}
