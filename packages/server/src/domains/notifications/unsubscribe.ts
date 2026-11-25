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

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Minimal HTML, no asset pipeline, no client route: this page must work from an email client with
 * no session and no JavaScript. GET only asks; POST acts — a link-prefetching scanner must never
 * unsubscribe someone, which is exactly why RFC 8058 uses POST for the action.
 */
export function renderUnsubscribePage(input: {
  outcome: "confirm" | UnsubscribeOutcome;
  token: string;
  email?: string | null;
}): string {
  const heading =
    input.outcome === "done"
      ? "You're unsubscribed"
      : input.outcome === "confirm"
        ? "Unsubscribe from marketing emails"
        : "This link is not valid";

  const body =
    input.outcome === "done"
      ? `<p>${input.email ? escapeHtml(input.email) : "This address"} will no longer receive marketing emails. Order and account emails are unaffected.</p>`
      : input.outcome === "confirm"
        ? `<p>${input.email ? escapeHtml(input.email) : "This address"} will stop receiving marketing emails. Order and account emails are unaffected.</p>
           <form method="post" action="/api/notifications/unsubscribe/${escapeHtml(input.token)}">
             <button type="submit">Unsubscribe</button>
           </form>`
        : `<p>The link is incomplete, has expired, or was changed in transit.</p>`;

  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(heading)}</title></head>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5">
<h1 style="font-size:1.25rem">${escapeHtml(heading)}</h1>
${body}
</body></html>`;
}
