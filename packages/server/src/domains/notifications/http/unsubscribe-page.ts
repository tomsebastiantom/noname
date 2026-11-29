import type { UnsubscribeOutcome } from "../unsubscribe";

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
