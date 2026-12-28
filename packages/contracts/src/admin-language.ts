import { z } from "zod";
import { adminNavigationLabelOverridesSchema } from "./navigation";

/**
 * Admin-UI language (`RFC-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE` D6–D9/D13/D16/D17, plan P7–P10).
 *
 * Admin labels are platform-owned, seeded label **packs**; a staff member's preference and the
 * platform-wide fallback select a pack; the serialized manifest carries the resolved labels. A pack
 * never changes page structure, action schemas or routes: it only carries translated strings keyed
 * by the **stored seed keys** (`admin_route.<key>` / `admin_panel.<key>`), plus flat shell labels.
 */

/** The base/source admin locale. Its pack (if seeded) must be empty overrides: base copy is the source. */
export const ADMIN_LANGUAGE_BASE_LOCALE = "en-US";

/** The platform singleton row id for `platform_admin_settings`. */
export const PLATFORM_ADMIN_SETTINGS_ID = "default";

export const ADMIN_LANGUAGE_PACK_LOCALE_MAX_LENGTH = 64;

/**
 * A pack locale is a canonical-looking BCP 47 tag without whitespace or underscores. The seed
 * helper additionally requires `canonicalLocaleTag(locale) === locale`; the route layer only ever
 * accepts a seeded pack locale, so this schema is the structural boundary.
 */
export const adminLanguageLocaleSchema = z
  .string()
  .min(2)
  .max(ADMIN_LANGUAGE_PACK_LOCALE_MAX_LENGTH)
  .regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/, "locale must be a BCP 47 language tag");

/**
 * Stored seed key of one seeded admin route (`admin_route.home`, `admin_route.platform.llm`, …).
 * Keys are the `documents.key` values written by `pnpm seed:admin-registry`, never route UUIDs.
 */
export const adminRouteSeedKeySchema = z
  .string()
  .min(1)
  .max(128)
  .regex(
    /^admin_route\.[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/,
    "route key must be a stored admin_route.<seedKey>",
  );

/** Stored seed key of one seeded admin panel (`admin_panel.admin_account`, …). */
export const adminPanelSeedKeySchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^admin_panel\.[a-z0-9_]+$/, "panel key must be a stored admin_panel.<seedKey>");

/** A translated label value: non-blank string. Values are data, rendered as text, never HTML. */
export const adminLanguageTextSchema = z
  .string()
  .min(1)
  .max(4000)
  .refine((value) => value.trim().length > 0, "label must not be blank");

/**
 * Route overrides: only the copy a route contributes to the manifest (`title` and the sidebar
 * `section`). `path`, `surface`, `requiredPermissions`, `nav`, `order` and `panelRef` are structure
 * and are rejected by the strict object.
 */
export const adminLanguageRouteOverrideSchema = z
  .strictObject({
    title: z.string().trim().min(1).max(200).optional(),
    section: z.string().trim().min(1).max(64).optional(),
  })
  .refine((value) => value.title !== undefined || value.section !== undefined, {
    message: "a route override must set title and/or section",
  });
export type AdminLanguageRouteOverride = z.infer<typeof adminLanguageRouteOverrideSchema>;

/** One panel element prop override set: `elementId → propName → translated string`. */
export const adminLanguagePanelElementOverridesSchema = z.record(
  z.string().min(1).max(200),
  z.record(z.string().min(1).max(200), adminLanguageTextSchema),
);

/**
 * One seeded admin-UI label pack.
 *
 * `en-US` (the base locale) ships with empty overrides: applying it yields the base source copy
 * (operator-edited panel/route copy stays authoritative for base values). Alternate packs override
 * only the keys they name; a missing key falls back per key through the resolution chain
 * (preference pack → platform fallback pack → base source).
 */
export const adminLanguagePackSchema = z.strictObject({
  locale: adminLanguageLocaleSchema,
  shell: z.record(z.string().min(1).max(64), adminLanguageTextSchema).optional(),
  routes: z.record(adminRouteSeedKeySchema, adminLanguageRouteOverrideSchema).optional(),
  panels: z.record(adminPanelSeedKeySchema, adminLanguagePanelElementOverridesSchema).optional(),
  /**
   * Navigation menu label overrides keyed by the stable menu-node id (RFC admin navigation,
   * 2026-12-28). The pack applies AFTER the server has projected the menu trees for the caller,
   * and only to links that already render a label or defaulted route title and to labelled groups:
   * a pack can never label a structural unlabelled group or resurrect a pruned node/menu.
   */
  navigation: adminNavigationLabelOverridesSchema.optional(),
});
export type AdminLanguagePack = z.infer<typeof adminLanguagePackSchema>;

/** One selectable admin language, labelled with the locale's autonym from the shared registry. */
export const adminLanguageOptionSchema = z.strictObject({
  locale: adminLanguageLocaleSchema,
  label: z.string().min(1).max(120),
  isBase: z.boolean().optional(),
});
export type AdminLanguageOption = z.infer<typeof adminLanguageOptionSchema>;

/** The stored account-level UI preference values (`GET/PATCH /api/me/preferences`). */
export const userPreferencesSchema = z.strictObject({
  displayLocale: adminLanguageLocaleSchema.nullable(),
});

/**
 * Derived display-language context for the card form. `effectiveLocale` is resolved as
 * preference → platform fallback → base; `options` lists every seeded admin pack (base first),
 * never filtered by any tenant's site languages.
 */
export const displayLanguageStateSchema = z.strictObject({
  effectiveLocale: adminLanguageLocaleSchema,
  fallbackLocale: adminLanguageLocaleSchema.nullable(),
  baseLocale: adminLanguageLocaleSchema,
  options: z.array(adminLanguageOptionSchema).max(100),
});
export type DisplayLanguageStateDto = z.infer<typeof displayLanguageStateSchema>;

/**
 * The signed-in caller's account preferences resource (`GET/PATCH /api/me/preferences`).
 * `preferences` is the stored personal data; `displayLanguage` is derived read-only context for
 * the display-language card. Future account preferences extend `preferences` under this same
 * resource instead of introducing a new endpoint per preference.
 */
export const userPreferencesStateSchema = z.strictObject({
  preferences: userPreferencesSchema,
  displayLanguage: displayLanguageStateSchema,
});
export type UserPreferencesStateDto = z.infer<typeof userPreferencesStateSchema>;

/**
 * The platform-wide admin fallback state (`GET/PUT /api/platform/admin/admin-language-fallback`).
 */
export const platformAdminLanguageSchema = z.strictObject({
  fallbackLocale: adminLanguageLocaleSchema.nullable(),
  baseLocale: adminLanguageLocaleSchema,
  options: z.array(adminLanguageOptionSchema).max(100),
});
export type PlatformAdminLanguageDto = z.infer<typeof platformAdminLanguageSchema>;

/**
 * `PATCH /api/me/preferences` body. A strict partial of the known preference fields; at least one
 * field must be present. `displayLocale: null` clears the display language ("Use platform
 * default"). There is no target user id — the preference is always the authenticated caller's own,
 * so no IDOR-shaped parameter exists. Future preference fields extend this strict object.
 */
export const userPreferencesUpdateSchema = z
  .strictObject({
    displayLocale: adminLanguageLocaleSchema.nullable().optional(),
  })
  .refine((value) => value.displayLocale !== undefined, {
    message: "at least one preference field is required",
  });
export type UserPreferencesUpdate = z.infer<typeof userPreferencesUpdateSchema>;

/**
 * `PUT /api/platform/admin/admin-language-fallback` body:
 * `{ fallbackLocale: string | null }`. `null` clears the fallback (resolution then ends at base
 * source). Non-null must name a seeded pack (server check).
 */
export const platformAdminLanguageUpdateSchema = z.strictObject({
  fallbackLocale: adminLanguageLocaleSchema.nullable(),
});
export type PlatformAdminLanguageUpdate = z.infer<typeof platformAdminLanguageUpdateSchema>;

/** Resolved flat labels carried by the manifest (shell labels / shared panel labels). */
export const adminManifestLabelMapSchema = z.record(
  z.string().min(1).max(64),
  z.string().max(4000),
);

/** The resolved language decision on one admin manifest. */
export const adminManifestLanguageSchema = z.strictObject({
  preference: adminLanguageLocaleSchema.nullable(),
  fallbackLocale: adminLanguageLocaleSchema.nullable(),
  baseLocale: adminLanguageLocaleSchema,
  /**
   * Resolved flat labels for the shared tenant `SiteLocalesForm` (the `siteLocalesLabels` key set:
   * `title`, `description`, `saveLabel`, …). The platform console's per-tenant Languages disclosure
   * renders that form outside its own route, and the platform manifest never includes the
   * tenant-surface `admin_site_locales` route/panel — so the localized copy is carried here for
   * **both** platform and tenant manifests. Base English labels + the
   * `admin_panel.admin_site_locales.siteLocales` pack block for the caller's effective locale
   * (preference → platform fallback → base, first-layer-wins per key, missing keys fall back per
   * key). No `orgId`, behaviour paths or seed keys. Optional so older servers/fixtures parse; the
   * L3 server always emits it when the language resolver is wired.
   */
  siteLocalesLabels: adminManifestLabelMapSchema.optional(),
});
export type AdminManifestLanguage = z.infer<typeof adminManifestLanguageSchema>;

/** Resolved flat shell labels carried by the manifest (base shell labels + pack overrides). */
export const adminManifestShellSchema = adminManifestLabelMapSchema;

export const USER_PREFERENCES_PATH = "/api/me/preferences";
export const PLATFORM_ADMIN_LANGUAGE_FALLBACK_PATH = "/api/platform/admin/admin-language-fallback";

/**
 * Signed-in account preferences (`GET/PATCH /api/me/preferences`), mounted once under `/api/me`
 * and shared by the tenant and platform admin surfaces. Self-only: authenticated human, no target
 * id, no tenant permission. Future account preferences extend this resource.
 */
export const userPreferencesRouteTable = {
  read: {
    method: "GET",
    path: USER_PREFERENCES_PATH,
    response: userPreferencesStateSchema,
  },
  update: {
    method: "PATCH",
    path: USER_PREFERENCES_PATH,
    response: userPreferencesStateSchema,
  },
} as const satisfies Record<
  string,
  {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    query?: z.ZodTypeAny;
    response: z.ZodTypeAny;
  }
>;

/**
 * Platform fallback settings routes (`GET/PUT /api/platform/admin/admin-language-fallback`),
 * platform-only and gated by `platform:admin_language_manage` (never tenant-grantable). This is
 * an operator policy for admin labels, not a personal preference, so it is outside
 * `/api/me/preferences`.
 */
export const platformAdminLanguageRouteTable = {
  read: {
    method: "GET",
    path: PLATFORM_ADMIN_LANGUAGE_FALLBACK_PATH,
    response: platformAdminLanguageSchema,
  },
  update: {
    method: "PUT",
    path: PLATFORM_ADMIN_LANGUAGE_FALLBACK_PATH,
    response: platformAdminLanguageSchema,
  },
} as const satisfies Record<
  string,
  {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    query?: z.ZodTypeAny;
    response: z.ZodTypeAny;
  }
>;
