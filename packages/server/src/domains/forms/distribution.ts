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
 * This module composes **links** (paths, absolute URLs, QR URLs) and nothing else: markup is the HTTP layer's job, so
 * an SDK or a printed page can reuse the same addresses without inheriting an iframe template.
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

/**
 * The global embed script's path (RFC-FORM-003 §5.1): `<script src="/embed.js" data-form="slug">`.
 *
 * Root-level on purpose — it is the one URL a site owner pastes, and it must not depend on the admin API's prefix.
 * Serving it is the edge/static handoff: the file lives at `packages/client/public/embed.js` (the dev server serves
 * it), and the production origin needs a route for it (the lane's doc names the exact diff).
 */
export const FORM_EMBED_SCRIPT_PATH = "/embed.js";

export interface FormDistributionEntry {
  /** Absolute URL an operator can paste or encode. */
  url: string;
  /** Site-relative path, for same-origin links and debugging. */
  path: string;
}

/** Everything about distribution except the markup: three entries and their QR images. */
export interface FormDistributionLinks {
  formId: string;
  slug: string;
  /** The published revision every entry point resolves to. Distribution of a draft is refused. */
  revision: number;
  /** The public origin the links were composed from (the tenant's domain, from the request). */
  origin: string;
  canonical: FormDistributionEntry;
  embed: FormDistributionEntry;
  popup: FormDistributionEntry;
  /** Absolute `image/svg+xml` URLs that render the QR for each entry point. */
  qr: { canonical: string; embed: string; popup: string };
}

export function formDistribution(input: {
  formId: string;
  slug: string;
  revision: number;
  /** The request's public origin — `x-forwarded-host`/`x-forwarded-proto` behind the edge, never the internal URL. */
  origin: string;
}): FormDistributionLinks {
  const origin = input.origin.replace(/\/+$/, "");
  const entry = (mode: FormEntryMode): FormDistributionEntry => {
    const path = formEntryPath(input.slug, mode);
    return { path, url: `${origin}${path}` };
  };
  return {
    formId: input.formId,
    slug: input.slug,
    revision: input.revision,
    origin,
    canonical: entry("page"),
    embed: entry("embed"),
    popup: entry("popup"),
    qr: {
      canonical: `${origin}${formQrPath(input.formId, "canonical")}`,
      embed: `${origin}${formQrPath(input.formId, "embed")}`,
      popup: `${origin}${formQrPath(input.formId, "popup")}`,
    },
  };
}
