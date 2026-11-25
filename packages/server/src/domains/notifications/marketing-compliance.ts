/**
 * CAN-SPAM / marketing email footer + `List-Unsubscribe` headers.
 *
 * The header must carry a **per-recipient** URL that accepts a POST and unsubscribes immediately
 * (RFC 8058). A shared account page is not compliant: it asks the recipient to log in, and Gmail
 * treats that as a broken unsubscribe. When no per-recipient URL is available we send the header
 * **without** `List-Unsubscribe-Post` rather than promising one-click we cannot honour.
 */

export function resolvePublicOrigin(storeSlug: string | null | undefined): string {
  const origin = process.env.STORE_PUBLIC_ORIGIN?.trim();
  if (origin) return origin.replace(/\/$/, "");
  const slug = storeSlug?.trim() || "yogastore";
  const port = process.env.CLIENT_DEV_PORT?.trim() || "5173";
  return `http://${slug}.localhost:${port}`;
}

export function resolveCommunicationPreferencesUrl(storeSlug: string | null | undefined): string {
  return `${resolvePublicOrigin(storeSlug)}/account/communication-preferences`;
}

/** The public, login-free endpoint the token points at. */
export function buildUnsubscribeUrl(origin: string, token: string): string {
  return `${origin.replace(/\/$/, "")}/api/notifications/unsubscribe/${encodeURIComponent(token)}`;
}

export function applyMarketingEmailCompliance(
  rendered: { subject: string; html: string; text: string },
  options: { prefsUrl: string; unsubscribeUrl?: string },
): { subject: string; html: string; text: string; headers: Record<string, string> } {
  const { prefsUrl, unsubscribeUrl } = options;
  const unsubscribeLink = unsubscribeUrl ? ` <a href="${unsubscribeUrl}">Unsubscribe</a> ·` : "";

  const footerHtml =
    `<p style="font-size:12px;color:#666;margin-top:24px">` +
    `You're receiving this because you opted in to marketing emails.` +
    `${unsubscribeLink} <a href="${prefsUrl}">Manage preferences</a>.</p>`;
  const footerText =
    `\n\nUnsubscribe from marketing emails: ${unsubscribeUrl ?? prefsUrl}` +
    `\nManage notification preferences: ${prefsUrl}`;

  const headers: Record<string, string> = unsubscribeUrl
    ? {
        "List-Unsubscribe": `<${unsubscribeUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      }
    : { "List-Unsubscribe": `<${prefsUrl}>` };

  return {
    subject: rendered.subject,
    html: rendered.html + footerHtml,
    text: (rendered.text ?? "") + footerText,
    headers,
  };
}
