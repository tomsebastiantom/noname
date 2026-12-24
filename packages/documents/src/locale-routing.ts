import {
  DEFAULT_MISSING_LOCALE_POLICY,
  MISSING_LOCALE_POLICIES,
  type MissingLocalePolicy,
} from "@noname/contracts";
import { DEFAULT_CONTENT_LOCALE } from "./locale";

export {
  canonicalSiteLocale,
  DEFAULT_MISSING_LOCALE_POLICY,
  isSupportedSiteLocale,
  MISSING_LOCALE_POLICIES,
  type MissingLocalePolicy,
  SITE_LOCALES,
  type SiteLocaleEntry,
  type SiteLocaleTag,
  SUPPORTED_SITE_LOCALE_TAGS,
  siteLocaleAutonym,
  siteLocaleTagSchema,
} from "@noname/contracts";

/** Canonical BCP 47 form, or null when the value is not a locale tag. */
export function canonicalLocaleTag(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    return Intl.getCanonicalLocales(value.trim())[0] ?? null;
  } catch {
    return null;
  }
}

/** Canonical, deduplicated locale tags in input order, plus the entries that cannot be used. */
export function parseLocaleList(values: readonly string[]): {
  locales: string[];
  invalid: string[];
} {
  const locales: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const canonical = canonicalLocaleTag(value);
    if (!canonical) {
      invalid.push(value);
      continue;
    }
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    locales.push(canonical);
  }
  return { locales, invalid };
}

/**
 * The URL segment that names a locale.
 *
 * Locale tags are canonical BCP 47 in storage; public URLs use one lowercase spelling. The prefix lives
 * outside the localized route path so an operator never types it.
 */
export function localeUrlPrefix(locale: string): string {
  return locale.trim().toLowerCase();
}

/** Leading slash, no trailing slash, duplicate slashes collapsed. Query/fragment are not route identity. */
export function normalizeLocalizedPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "/";
  const prefixed = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return prefixed.replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/";
}

function pathSegments(path: string): string[] {
  const normalized = normalizeLocalizedPath(path);
  return normalized === "/" ? [] : normalized.slice(1).split("/");
}

/** First path segment, or null for the root. */
export function firstPathSegment(path: string): string | null {
  return pathSegments(path)[0] ?? null;
}

/** Whether a localized path would be swallowed by another locale's reserved URL prefix. */
export function pathConflictsWithLocalePrefix(path: string, locale: string): boolean {
  const first = firstPathSegment(path);
  return first !== null && first.toLowerCase() === localeUrlPrefix(locale);
}

/** The locale that owns a path's reserved first segment, or null when the path is unprefixed. */
export function localePrefixOwner(path: string, locales: readonly string[]): string | null {
  const first = firstPathSegment(path)?.toLowerCase();
  if (!first) return null;
  for (const locale of locales) {
    const canonical = canonicalLocaleTag(locale);
    if (canonical && localeUrlPrefix(canonical) === first) return canonical;
  }
  return null;
}

/** The canonical public path for a locale-relative route path. */
export function localizedRouteUrl(path: string, locale: string, defaultLocale: string): string {
  const normalizedPath = normalizeLocalizedPath(path);
  const canonicalLocale = canonicalLocaleTag(locale) ?? locale;
  const canonicalDefault = canonicalLocaleTag(defaultLocale) ?? defaultLocale;
  if (canonicalLocale === canonicalDefault) return normalizedPath;
  const prefix = localeUrlPrefix(canonicalLocale);
  return normalizedPath === "/" ? `/${prefix}` : `/${prefix}${normalizedPath}`;
}

/**
 * Remove the requested locale's URL prefix from a path, or return null when the path is not
 * prefixed with it. Used by the signed-preview locale override, which can name a locale that is no
 * longer enabled; unlike public resolution, it must strip the prefix explicitly instead of
 * treating it as ordinary content under the default locale.
 */
export function stripLocalePrefix(pathname: string, locale: string): string | null {
  const segments = pathSegments(pathname);
  const first = segments[0];
  if (!first || first.toLowerCase() !== localeUrlPrefix(locale)) return null;
  return segments.length > 1 ? `/${segments.slice(1).join("/")}` : "/";
}

export type GeneralLocaleSettingsCheck =
  | { ok: true; missingLocalePolicy?: MissingLocalePolicy }
  | {
      ok: false;
      code:
        | "validation_error"
        | "default_locale_requires_migration"
        | "locales_require_locale_endpoint";
      message: string;
    };

/**
 * Validate locale-owned fields arriving through the general tenant-settings write.
 *
 * The dedicated locale endpoints own which locales are enabled and which one is the default; a
 * general settings write must not become a second writer for them. The helper is pure so the HTTP
 * adapter and any future writer share one rule instead of re-deriving it.
 */
export function checkGeneralLocaleSettingsWrite(
  current: ConfiguredSiteLocaleConfig,
  requested: {
    locales?: readonly string[] | null;
    defaultLocale?: string | null;
    missingLocalePolicy?: string | null;
  },
): GeneralLocaleSettingsCheck {
  let policy: MissingLocalePolicy | undefined;
  if (requested.missingLocalePolicy !== undefined) {
    if (
      typeof requested.missingLocalePolicy !== "string" ||
      !MISSING_LOCALE_POLICIES.includes(requested.missingLocalePolicy as MissingLocalePolicy)
    ) {
      return { ok: false, code: "validation_error", message: "Invalid missingLocalePolicy" };
    }
    policy = requested.missingLocalePolicy as MissingLocalePolicy;
  }

  if (requested.defaultLocale !== undefined) {
    const requestedDefault = canonicalLocaleTag(requested.defaultLocale);
    if (!requestedDefault) {
      return { ok: false, code: "validation_error", message: "Invalid defaultLocale" };
    }
    if (requestedDefault !== current.defaultLocale) {
      return {
        ok: false,
        code: "default_locale_requires_migration",
        message: current.defaultLocale
          ? "Changing the default locale requires the guided migration endpoint"
          : "Setting the default locale requires the locale settings endpoint (PUT .../tenant_settings/locales)",
      };
    }
  }

  if (requested.locales !== undefined) {
    if (!Array.isArray(requested.locales)) {
      return {
        ok: false,
        code: "validation_error",
        message: "locales must be an array of locale tags",
      };
    }
    const parsed = parseLocaleList(requested.locales);
    if (parsed.invalid.length > 0) {
      return {
        ok: false,
        code: "validation_error",
        message: `Invalid locale(s): ${parsed.invalid.map((value) => `'${value}'`).join(", ")}`,
      };
    }
    if (JSON.stringify(parsed.locales) !== JSON.stringify(current.locales)) {
      return {
        ok: false,
        code: "locales_require_locale_endpoint",
        message:
          "Enabled locales are managed by the locale settings endpoint, not the general settings write",
      };
    }
  }

  return policy && policy !== current.missingLocalePolicy
    ? { ok: true, missingLocalePolicy: policy }
    : { ok: true };
}

export interface LocalizedPathInfo {
  /** Resolved locale, canonical BCP 47. */
  locale: string;
  /** The route path within that locale, normalized with a leading slash. */
  path: string;
  /** True when the request path named an enabled locale prefix. */
  localeExplicit: boolean;
  /** True when the explicit prefix named the default locale, whose canonical URL is unprefixed. */
  usedDefaultPrefix: boolean;
  /** The canonical public path for the resolved locale + relative path. */
  canonicalPath: string;
  /** True when the request's spelling (prefix/casing/slashes) differs from the canonical path. */
  needsCanonicalRedirect: boolean;
}

/**
 * The **configured** view of a site's locale settings: what is actually stored, with no fallback.
 *
 * `defaultLocale` is `null` when no explicit default is configured, or when the stored default is
 * invalid / not among the enabled locales. This is the authority for public readiness, the Languages
 * admin read (initial-set state), migration preconditions and initialization — anything that must
 * distinguish "configured" from "guessed".
 */
export interface ConfiguredSiteLocaleConfig {
  locales: string[];
  defaultLocale: string | null;
  missingLocalePolicy: MissingLocalePolicy;
}

export interface SiteLocaleConfig extends ConfiguredSiteLocaleConfig {
  defaultLocale: string;
}

/**
 * The configured read: canonical stored locales, an explicit canonical default **present in those
 * locales** (else null), and the stored policy (defaulting to `not_found`).
 *
 * Unlike `resolveSiteLocaleConfig`, this never invents a default from `locales[0]` or `en-US`. Public
 * serving, readiness and the locale admin use this; only admin/authoring internals that must totalize
 * keep calling `resolveSiteLocaleConfig`.
 */
export function resolveConfiguredSiteLocales(input: {
  locales?: readonly string[] | null;
  defaultLocale?: string | null;
  missingLocalePolicy?: string | null;
}): ConfiguredSiteLocaleConfig {
  const { locales } = parseLocaleList(input.locales ?? []);
  const canonicalDefault = canonicalLocaleTag(input.defaultLocale);
  const defaultLocale =
    canonicalDefault && locales.includes(canonicalDefault) ? canonicalDefault : null;
  const missingLocalePolicy =
    typeof input.missingLocalePolicy === "string" &&
    (MISSING_LOCALE_POLICIES as readonly string[]).includes(input.missingLocalePolicy)
      ? (input.missingLocalePolicy as MissingLocalePolicy)
      : DEFAULT_MISSING_LOCALE_POLICY;
  return { locales, defaultLocale, missingLocalePolicy };
}

/**
 * The safe read-side view of a site's locale configuration.
 *
 * Writes enforce the full invariants (canonical unique tags, default included, valid policy) and the
 * read side is deliberately total: a legacy row with a missing default or an unknown policy still
 * resolves to one predictable configuration. Every consumer goes through this function.
 */
export function resolveSiteLocaleConfig(input: {
  locales?: readonly string[] | null;
  defaultLocale?: string | null;
  missingLocalePolicy?: string | null;
}): SiteLocaleConfig {
  const { locales } = parseLocaleList(input.locales ?? []);
  const defaultLocale =
    canonicalLocaleTag(input.defaultLocale) ?? locales[0] ?? DEFAULT_CONTENT_LOCALE;
  if (!locales.includes(defaultLocale)) locales.push(defaultLocale);
  const missingLocalePolicy =
    typeof input.missingLocalePolicy === "string" &&
    (MISSING_LOCALE_POLICIES as readonly string[]).includes(input.missingLocalePolicy)
      ? (input.missingLocalePolicy as MissingLocalePolicy)
      : DEFAULT_MISSING_LOCALE_POLICY;
  return {
    locales,
    defaultLocale,
    missingLocalePolicy,
  };
}

/**
 * Split a public request path into its locale and locale-relative route path.
 *
 * Only **enabled** locales reserve a first segment. Any other first segment is ordinary content under the
 * default locale. The default locale's prefixed form is accepted for redirecting to its unprefixed canonical
 * URL; callers must honor `needsCanonicalRedirect` rather than serving it as a second spelling.
 */
export function parseLocalizedRoutePath(
  pathname: string,
  options: { locales: readonly string[]; defaultLocale: string },
): LocalizedPathInfo {
  const { locales } = parseLocaleList(options.locales);
  const defaultLocale =
    canonicalLocaleTag(options.defaultLocale) ?? locales[0] ?? DEFAULT_CONTENT_LOCALE;
  const requestedPath = pathname.trim() || "/";
  const normalizedPath = normalizeLocalizedPath(requestedPath);
  const segments = pathSegments(normalizedPath);
  const owner = localePrefixOwner(normalizedPath, locales);

  if (!owner) {
    return {
      locale: defaultLocale,
      path: normalizedPath,
      localeExplicit: false,
      usedDefaultPrefix: false,
      canonicalPath: normalizedPath,
      needsCanonicalRedirect: requestedPath !== normalizedPath,
    };
  }

  const relativePath = segments.length > 1 ? `/${segments.slice(1).join("/")}` : "/";
  const usedDefaultPrefix = owner === defaultLocale;
  const canonicalPath = localizedRouteUrl(relativePath, owner, defaultLocale);
  return {
    locale: owner,
    path: relativePath,
    localeExplicit: true,
    usedDefaultPrefix,
    canonicalPath,
    needsCanonicalRedirect: requestedPath !== canonicalPath,
  };
}
