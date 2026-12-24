import "dotenv/config";
import { createAdminLanguageService } from "../../server/src/domains/platform-admin/admin-language";
import { createPostgresAdminLanguageStore } from "../../server/src/domains/platform-admin/admin-language-store";
import { createDatabase } from "../../server/src/drizzle";
import {
  ADMIN_LANGUAGE_PACKS_DIR,
  loadAdminLanguagePacks,
  seedAdminLanguagePacks,
} from "./profiles/platform/admin-language-pack-seed";

/**
 * Bootstrap command for platform-owned admin-UI label packs (M3/M4).
 *
 *   pnpm seed:admin-language
 *
 * Requires `DATABASE_URL`. Reads every `*.json` pack in
 * `packages/seeding/src/profiles/platform/admin-language-packs/` (base `en-US.json` + alternate
 * packs; the `fr-CA.json` pilot is a seed fixture), validates each pack against the seeded admin
 * routes/panels/shell vocabulary, then upserts the packs idempotently into `admin_language_packs`.
 * It never rewrites panel/route documents or the platform fallback setting.
 *
 * Owner drop-in: add/edit translation JSON in that directory and re-run this command. Missing keys
 * are valid and fall back per key (preference pack → platform fallback pack → base source); unknown
 * keys/panels/elements/props, non-string/dynamic seed props and inconsistent section translations
 * are rejected before any write.
 */
const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  console.error("DATABASE_URL is required to seed admin language packs.");
  process.exit(2);
}

const db = createDatabase(databaseUrl);
const service = createAdminLanguageService({
  store: createPostgresAdminLanguageStore(db),
});

try {
  const packs = loadAdminLanguagePacks(ADMIN_LANGUAGE_PACKS_DIR);
  const summary = await seedAdminLanguagePacks(service, packs, {
    log: (line) => console.log(line),
  });
  console.log(
    `Admin language packs seeded from ${packs.length} file(s): created=${summary.created} updated=${summary.updated} unchanged=${summary.unchanged} (${packs
      .map((pack) => pack.locale)
      .join(", ")}). Panel/route records and the platform fallback setting were not modified.`,
  );
  await (db as unknown as { $client?: { end?: () => Promise<void> } }).$client
    ?.end?.()
    .catch(() => undefined);
  process.exit(0);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  await (db as unknown as { $client?: { end?: () => Promise<void> } }).$client
    ?.end?.()
    .catch(() => undefined);
  process.exit(1);
}
