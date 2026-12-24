import type { AdminLanguagePack } from "@noname/contracts";
import type { AdminLanguagePackRecord, AdminLanguageStore } from "./admin-language";

/**
 * In-memory admin-language store for service/route/manifest tests.
 *
 * It mirrors the PostgreSQL adapter's observable behaviour (idempotent keyed upserts, singleton
 * fallback row, per-user preference rows) while exposing the raw maps so a test can assert what was
 * written — e.g. that resolution never touches a tenant row because none exists here.
 */
export interface MemoryAdminLanguageStoreOptions {
  packs?: readonly AdminLanguagePack[];
  fallbackLocale?: string | null;
  preferences?: Readonly<Record<string, string | null>>;
}

export function createMemoryAdminLanguageStore(options: MemoryAdminLanguageStoreOptions = {}) {
  const packs = new Map<string, AdminLanguagePackRecord>();
  let fallbackLocale: string | null = options.fallbackLocale ?? null;
  const preferences = new Map<string, string | null>(Object.entries(options.preferences ?? {}));
  let tick = 0;
  const now = (): Date => new Date(Date.UTC(2026, 0, 1, 0, 0, 0, tick++));

  for (const pack of options.packs ?? []) {
    packs.set(pack.locale, {
      locale: pack.locale,
      pack: structuredClone(pack),
      updatedAt: now(),
      updatedBy: null,
    });
  }

  const store: AdminLanguageStore = {
    async listPacks() {
      return [...packs.values()].map((record) => structuredClone(record));
    },
    async getPack(locale) {
      const record = packs.get(locale);
      return record ? structuredClone(record) : null;
    },
    async upsertPack({ pack, updatedBy, at }) {
      const record: AdminLanguagePackRecord = {
        locale: pack.locale,
        pack: structuredClone(pack),
        updatedAt: at,
        updatedBy,
      };
      packs.set(pack.locale, record);
      return structuredClone(record);
    },
    async getFallback() {
      return fallbackLocale;
    },
    async setFallback({ fallbackLocale: next }) {
      fallbackLocale = next;
    },
    async getPreference(userId) {
      return preferences.get(userId) ?? null;
    },
    async setPreference({ userId, preferredAdminLocale }) {
      preferences.set(userId, preferredAdminLocale);
    },
  };

  return {
    store,
    packs,
    preferences,
    getFallbackValue: (): string | null => fallbackLocale,
    setPreferenceRaw: (userId: string, locale: string | null): void => {
      preferences.set(userId, locale);
    },
  };
}
