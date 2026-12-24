import { z } from "zod";

/**
 * The supported **site** locales — the finite vocabulary for a tenant's public site: its default locale
 * and its enabled locale list.
 *
 * This is a curated product list, not "every BCP 47 tag": a site locale is a language the tenant can
 * choose at signup/onboarding, enable in Languages and serve content in. The list is ordered and the
 * autonyms are explicit strings rather than runtime `Intl.DisplayNames` output — display names differ
 * across engines and ICU versions (notably for regional variants such as `fr-CA`), and the same label
 * has to render identically in the signup selector, the onboarding panel, the Languages picker and the
 * tests.
 *
 * **Existing stored tags outside this registry stay readable.** Tenants that stored a legacy tag before
 * the registry existed can keep it in their enabled locale list; only *new* choices (a signup default,
 * a platform-created default, a newly enabled locale, an initial-set or a migration target) are
 * validated against this list. The rule lives in the service that owns locale writes; this module is
 * only the vocabulary and its canonicalizer.
 *
 * Admin-UI languages are a separate concern with their own packs — site locales never gate them.
 */
export const SITE_LOCALES = [
  { tag: "en-US", autonym: "English (United States)" },
  { tag: "en-GB", autonym: "English (United Kingdom)" },
  { tag: "fr-CA", autonym: "Français (Canada)" },
  { tag: "fr-FR", autonym: "Français (France)" },
  { tag: "de-DE", autonym: "Deutsch (Deutschland)" },
  { tag: "es-ES", autonym: "Español (España)" },
  { tag: "es-MX", autonym: "Español (México)" },
  { tag: "it-IT", autonym: "Italiano (Italia)" },
  { tag: "pt-BR", autonym: "Português (Brasil)" },
  { tag: "pt-PT", autonym: "Português (Portugal)" },
  { tag: "nl-NL", autonym: "Nederlands (Nederland)" },
  { tag: "ja-JP", autonym: "日本語 (日本)" },
  { tag: "zh-Hans-CN", autonym: "简体中文 (中国)" },
] as const;

/** One registry entry: its canonical BCP 47 tag and its display name in its own language. */
export type SiteLocaleEntry = (typeof SITE_LOCALES)[number];

/** The canonical tags of the supported site locales, in display order. */
export type SiteLocaleTag = SiteLocaleEntry["tag"];

export const SUPPORTED_SITE_LOCALE_TAGS: readonly SiteLocaleTag[] = SITE_LOCALES.map(
  (entry) => entry.tag,
);

const SUPPORTED_TAG_SET: ReadonlySet<string> = new Set(SUPPORTED_SITE_LOCALE_TAGS);

/** Canonical BCP 47 form, or null when the value is not a locale tag at all. */
function canonicalBcp47(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    return Intl.getCanonicalLocales(value.trim())[0] ?? null;
  } catch (cause) {
    // A malformed caller tag is validation input, not a fault: null is the contract for "not a tag".
    void cause;
    return null;
  }
}

/** Whether a value canonicalizes to a supported site locale. */
export function isSupportedSiteLocale(value: unknown): boolean {
  return canonicalSiteLocale(value) !== null;
}

/**
 * Canonical BCP 47 form **and** a supported site locale, or null.
 *
 * The one function write paths call: the returned tag is both the canonical spelling stored in
 * `tenant_settings` and a member of the registry. A canonical but unsupported tag (`en`, `sv-SE`)
 * answers null — that is what makes it a "new choice" refusal instead of a stored legacy value.
 */
export function canonicalSiteLocale(value: unknown): string | null {
  const canonical = canonicalBcp47(value);
  return canonical && SUPPORTED_TAG_SET.has(canonical) ? canonical : null;
}

/**
 * The display name (autonym) of a locale tag.
 *
 * Registry entries return their explicit autonym. A canonical tag outside the registry falls back to
 * `Intl.DisplayNames` in the tag's own language and then to the tag itself — the fallback exists only
 * so legacy stored tags remain displayable; new choices cannot reach it because they must be
 * supported.
 */
export function siteLocaleAutonym(tag: string | null | undefined): string {
  if (typeof tag !== "string" || !tag.trim()) return "";
  const canonical = canonicalBcp47(tag) ?? tag.trim();
  const entry = SITE_LOCALES.find((candidate) => candidate.tag === canonical);
  if (entry) return entry.autonym;
  try {
    return new Intl.DisplayNames([canonical], { type: "language" }).of(canonical) ?? canonical;
  } catch (cause) {
    // An engine that cannot render a display name for a legacy tag still gets a usable label.
    void cause;
    return canonical;
  }
}

/** Wire schema for a new site-locale choice: canonicalized and required to be supported. */
export const siteLocaleTagSchema = z
  .string()
  .transform((value) => canonicalSiteLocale(value))
  .refine((value): value is string => value !== null, {
    message: "Choose a supported site language",
  });
