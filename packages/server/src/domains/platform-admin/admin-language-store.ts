import { PLATFORM_ADMIN_SETTINGS_ID } from "@noname/contracts";
import { eq } from "drizzle-orm";
import type { Database } from "../../drizzle";
import type { AdminLanguagePackRecord, AdminLanguageStore } from "./admin-language";
import { adminLanguagePacks, adminUserPreferences, platformAdminSettings } from "./schema";

/**
 * PostgreSQL adapter for the admin-UI language tables (`admin_language_packs`,
 * `platform_admin_settings`, `admin_user_preferences`). Packs are platform-global rows; the user
 * preference is keyed by `user_id` alone. No read here touches tenant locale settings or ZITADEL.
 */
export function createPostgresAdminLanguageStore(db: Database): AdminLanguageStore {
  function recordOf(row: typeof adminLanguagePacks.$inferSelect): AdminLanguagePackRecord {
    return {
      locale: row.locale,
      pack: row.pack,
      updatedAt: row.updatedAt,
      updatedBy: row.updatedBy,
    };
  }

  return {
    async listPacks() {
      const rows = await db.select().from(adminLanguagePacks);
      return rows.map(recordOf);
    },

    async getPack(locale) {
      const [row] = await db
        .select()
        .from(adminLanguagePacks)
        .where(eq(adminLanguagePacks.locale, locale))
        .limit(1);
      return row ? recordOf(row) : null;
    },

    async upsertPack({ pack, updatedBy, at }) {
      const [row] = await db
        .insert(adminLanguagePacks)
        .values({ locale: pack.locale, pack, updatedBy, updatedAt: at })
        .onConflictDoUpdate({
          target: adminLanguagePacks.locale,
          set: { pack, updatedBy, updatedAt: at },
        })
        .returning();
      return recordOf(row!);
    },

    async getFallback() {
      const [row] = await db
        .select()
        .from(platformAdminSettings)
        .where(eq(platformAdminSettings.id, PLATFORM_ADMIN_SETTINGS_ID))
        .limit(1);
      return row?.fallbackLocale ?? null;
    },

    async setFallback({ fallbackLocale, updatedBy, at }) {
      await db
        .insert(platformAdminSettings)
        .values({ id: PLATFORM_ADMIN_SETTINGS_ID, fallbackLocale, updatedBy, updatedAt: at })
        .onConflictDoUpdate({
          target: platformAdminSettings.id,
          set: { fallbackLocale, updatedBy, updatedAt: at },
        });
    },

    async getPreference(userId) {
      const [row] = await db
        .select()
        .from(adminUserPreferences)
        .where(eq(adminUserPreferences.userId, userId))
        .limit(1);
      return row?.preferredAdminLocale ?? null;
    },

    async setPreference({ userId, preferredAdminLocale, at }) {
      await db
        .insert(adminUserPreferences)
        .values({ userId, preferredAdminLocale, updatedAt: at })
        .onConflictDoUpdate({
          target: adminUserPreferences.userId,
          set: { preferredAdminLocale, updatedAt: at },
        });
    },
  };
}
