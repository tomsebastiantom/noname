import type { AdminLanguagePack } from "@noname/contracts";
import { sql } from "drizzle-orm";
import { check, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Admin-UI language and account-preference storage.
 *
 * The admin label packs and the platform fallback language are platform-owned data, not tenant
 * documents. The account-level preference table is generic (`user_preferences`) so future personal
 * UI preferences share one row per account; display language is its first typed column. It is
 * keyed by `user_id` alone (no org column and no per-membership row), mirroring the local-projection
 * lesson from H1: the manifest path reads this table, never ZITADEL user metadata. The tables never
 * store site locales or tenant defaults, and they are not the org-scoped notification preferences.
 */

/** One seeded admin-UI label pack per locale (`en-US` base + alternate packs). */
export const adminLanguagePacks = pgTable("admin_language_packs", {
  locale: text("locale").primaryKey(),
  pack: jsonb("pack").$type<AdminLanguagePack>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by"),
});

/**
 * Platform singleton admin settings. Today one setting: the platform-wide admin-UI fallback
 * language. `id` is pinned to `'default'` by a CHECK, the same singleton convention as
 * `platform_policy`; `fallback_locale` is null for "no fallback, base source".
 */
export const platformAdminSettings = pgTable(
  "platform_admin_settings",
  {
    id: text("id").primaryKey().default("default"),
    fallbackLocale: text("fallback_locale"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: text("updated_by"),
  },
  (t) => [
    check("platform_admin_settings_singleton_check", sql`${t.id} = 'default'`),
    check(
      "platform_admin_settings_fallback_check",
      sql`${t.fallbackLocale} IS NULL OR length(trim(${t.fallbackLocale})) > 0`,
    ),
  ],
);

/**
 * Per-user account-level UI preferences. `user_id` is the ZITADEL subject id (the account's own
 * identity), never an org membership. `display_locale` is the admin-interface display language;
 * null means "use the platform fallback, then the base language". Future personal UI preferences
 * add columns here, not new per-feature preference tables.
 */
export const userPreferences = pgTable(
  "user_preferences",
  {
    userId: text("user_id").primaryKey(),
    displayLocale: text("display_locale"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "user_preferences_display_locale_check",
      sql`${t.displayLocale} IS NULL OR length(trim(${t.displayLocale})) > 0`,
    ),
  ],
);
