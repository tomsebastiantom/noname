/**
 * One-click unsubscribe (RFC 8058 / Gmail-Yahoo bulk sender rules).
 *
 * A marketing unsubscribe withdraws **marketing consent** and nothing else. It deliberately does not
 * write a channel-wide suppression: suppression means "never send again, any purpose", which would
 * also stop receipts and password-adjacent mail the person still expects. "Stop all email" is a
 * separate, explicit action, not something a Gmail button should decide.
 */
import type { NotificationsStorage } from "./adapters/postgres";
import { verifyUnsubscribeToken } from "./unsubscribe-token";

export type UnsubscribeOutcome = "done" | "invalid" | "unknown";

export async function unsubscribeByToken(
  storage: Pick<NotificationsStorage, "findContactById" | "appendConsent" | "recordContactEvent">,
  token: string,
  now: Date = new Date(),
): Promise<{ outcome: UnsubscribeOutcome; email: string | null }> {
  const payload = verifyUnsubscribeToken(token, now);
  if (!payload) return { outcome: "invalid", email: null };

  const contact = await storage.findContactById(payload.orgId, payload.contactId);
  if (!contact) return { outcome: "unknown", email: null };

  await storage.appendConsent({
    orgId: payload.orgId,
    contactId: contact.id,
    purpose: "marketing",
    state: "withdrawn",
    textVersion: "unsubscribe-link",
    source: "email-unsubscribe",
  });
  await storage.recordContactEvent({
    orgId: payload.orgId,
    contactId: contact.id,
    type: "consent_withdrawn",
    reason: "email-unsubscribe",
  });

  return { outcome: "done", email: contact.email };
}
