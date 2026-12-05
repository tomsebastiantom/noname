import type { FormDistributionDto } from "@noname/contracts";

/**
 * Distribution entry points (RFC-FORM-003 §5.1) — three doors to **one** form contract.
 *
 * The canonical page stays `/f/<slug>`. The embed and popup entries are the same path with a `mode` query, not a
 * second route and not a second renderer: every entry resolves the same slug to the same published revision, so a
 * form cannot be "shared at revision 3 and embedded at revision 5". The mode is presentation only — it tells the
 * client it is framed (a success redirect posts to the parent instead of navigating the iframe away, and a payment
 * redirect opens a tab) and never changes validation, fields or endings. That is the RFC's program rule 2: every
 * entry point posts to the same `forms.submit`.
 *
 * The URLs are absolute because they are pasted into sites, encoded into QR codes and printed; the snippets are
 * composed here rather than by the admin so an operator cannot hand-assemble an iframe that drops the attributes
 * that make it safe (`referrerpolicy`, `loading`, an explicit title).
 */

export type FormEntryMode = "page" | "embed" | "popup";

/** The one query key that selects a non-canonical presentation. */
export const FORM_MODE_QUERY = "mode";

/** A form's site-relative entry path. `page` is exactly the canonical URL the RFC names. */
export function formEntryPath(slug: string, mode: FormEntryMode): string {
  const path = `/f/${encodeURIComponent(slug)}`;
  return mode === "page" ? path : `${path}?${FORM_MODE_QUERY}=${mode}`;
}

/** The `image/svg+xml` path that renders the QR for one entry point. */
export function formQrPath(formId: string, target: "canonical" | "embed" | "popup"): string {
  return `/api/forms/${encodeURIComponent(formId)}/distribution/qr.svg?target=${target}`;
}

export function formDistribution(input: {
  formId: string;
  slug: string;
  revision: number;
  /** The request's own origin: the tenant's domain, or the platform origin in a dev stack. */
  origin: string;
}): FormDistributionDto {
  const origin = input.origin.replace(/\/+$/, "");
  const canonical = { path: formEntryPath(input.slug, "page"), url: "" };
  const embed = { path: formEntryPath(input.slug, "embed"), url: "" };
  const popup = { path: formEntryPath(input.slug, "popup"), url: "" };
  canonical.url = `${origin}${canonical.path}`;
  embed.url = `${origin}${embed.path}`;
  popup.url = `${origin}${popup.path}`;

  return {
    formId: input.formId,
    slug: input.slug,
    revision: input.revision,
    canonical,
    embed,
    popup,
    iframeSnippet: `<iframe src="${escapeAttribute(embed.url)}" title="Form" loading="lazy" style="width:100%;height:640px;border:0" referrerpolicy="strict-origin-when-cross-origin"></iframe>`,
    // A named window means a second click re-focuses the first popup instead of stacking them (Mailchimp/Sumo's
    // "one popup per site" rule applied to the browser's own windows).
    popupSnippet: `<button type="button" onclick="window.open('${escapeScriptString(popup.url)}', 'noname-form-${input.formId}', 'width=520,height=720,noopener')">Open form</button>`,
    qr: {
      canonical: `${origin}${formQrPath(input.formId, "canonical")}`,
      embed: `${origin}${formQrPath(input.formId, "embed")}`,
      popup: `${origin}${formQrPath(input.formId, "popup")}`,
    },
  };
}

/** HTML-attribute escaping for the snippet the operator pastes. */
function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Escaping for a URL that sits inside a single-quoted JavaScript string inside a double-quoted attribute. */
function escapeScriptString(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
