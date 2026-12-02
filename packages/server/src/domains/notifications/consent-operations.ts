import type { CommsGateMode } from "../../kernel/documents/ports/tenant";
import { NotFoundError } from "../../kernel/errors/domain-error";
import type { NotificationsStorage } from "./adapters/postgres";
import type { CommsChannel, ConsentPurpose } from "./contacts";
import type { CommsGate } from "./gate";
import type { GateObserveReportDTO } from "./ports";

/**
 * The consent **operations**: the operator-visible questions and actions (SRV-CM-05).
 *
 * The ledger's *rules* live in `consent.ts` (append-only, and which purpose may be delivered in which state). These four
 * operations were in the 27-method notifications service beside the send pipeline, so a change to sending was reviewed
 * against consent code and vice versa — they answer questions about a contact, not about a message, and they do not
 * belong on the send path.
 */
export type ConsentOperationsDeps = {
  storage: Pick<
    NotificationsStorage,
    | "findContactById"
    | "appendConsent"
    | "recordContactEvent"
    | "softDeleteContact"
    | "countContactEvents"
  >;
  /** The send gate; absent when the deployment has none configured. */
  gate?: CommsGate;
  /** The org's gate mode, read from the tenant's settings by the caller. */
  gateMode: (orgId: string) => Promise<CommsGateMode>;
};

export function createConsentOperations(deps: ConsentOperationsDeps) {
  return {
    /** "Why can't I send to this person?" — the gate's answer, not a second opinion. */
    async explain(
      orgId: string,
      contactId: string,
      query: { channel: CommsChannel; purpose: ConsentPurpose },
    ) {
      if (!deps.gate) {
        return { ok: true, reason: null, channel: query.channel, purpose: query.purpose };
      }
      const decision = await deps.gate(orgId, {
        channel: query.channel,
        purpose: query.purpose,
        contactId,
      });
      return {
        ok: decision.ok,
        reason: decision.ok ? null : (decision.reason ?? null),
        channel: query.channel,
        purpose: query.purpose,
      };
    },

    /** Observe-mode rollout report: what enforce would have blocked, by reason. */
    async observeReport(orgId: string): Promise<GateObserveReportDTO> {
      const mode = await deps.gateMode(orgId);
      const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const wouldSkip = await deps.storage.countContactEvents(orgId, "would_skip", since);
      return {
        mode,
        since: since.toISOString(),
        wouldSkip: wouldSkip.sort((a, b) => b.count - a.count),
      };
    },

    /** Operator action: withdraw marketing consent. Transactional and service mail keep flowing. */
    async withdrawMarketingConsent(orgId: string, contactId: string) {
      const contact = await deps.storage.findContactById(orgId, contactId);
      if (!contact) {
        throw new NotFoundError("Contact", contactId);
      }
      await deps.storage.appendConsent({
        orgId,
        contactId,
        purpose: "marketing",
        state: "withdrawn",
        textVersion: "operator",
        source: "operator",
      });
      await deps.storage.recordContactEvent({
        orgId,
        contactId,
        type: "consent_withdrawn",
        reason: "operator",
      });
      return { ok: true as const, contactId };
    },

    /** Soft delete: the address is nulled, the id and its history stay for the audit trail. */
    async deleteContact(orgId: string, contactId: string) {
      const contact = await deps.storage.findContactById(orgId, contactId);
      if (!contact) {
        throw new NotFoundError("Contact", contactId);
      }
      await deps.storage.softDeleteContact(orgId, contactId);
      await deps.storage.recordContactEvent({
        orgId,
        contactId,
        type: "deleted",
        reason: "operator",
      });
      return { ok: true as const, contactId };
    },
  };
}
