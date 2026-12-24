import type { AdminLanguagePack } from "@noname/contracts";
import { sql } from "drizzle-orm";
import { check, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Admin-UI language storage (`RFC-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE` D6/D8/D13/D16, plan P7).
 *
 * The admin label packs, the platform fallback language and a user's own admin language preference
 * are platform-owned data, not tenant documents: three small tables in the platform-admin domain.
 * The user preference is keyed by `user_id` alone (account-level, per D6/Q2; no org column and no
 * per-membership row), mirroring the local-projection lesson from H1: the manifest path reads this
 * table, never ZITADEL user metadata. The tables never store site locales or tenant defaults.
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
 * Per-user admin-UI language preference. `user_id` is the ZITADEL subject id (the account's own
 * identity), never an org membership; a null `preferred_admin_locale` means "use platform default".
 */
export const adminUserPreferences = pgTable(
  "admin_user_preferences",
  {
    userId: text("user_id").primaryKey(),
    preferredAdminLocale: text("preferred_admin_locale"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "admin_user_preferences_locale_check",
      sql`${t.preferredAdminLocale} IS NULL OR length(trim(${t.preferredAdminLocale})) > 0`,
    ),
  ],
);
