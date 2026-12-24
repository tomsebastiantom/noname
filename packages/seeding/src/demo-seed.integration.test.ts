import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPostgresDocumentStorage } from "../../server/src/domains/documents/adapters/postgres";
import { createSiteLocaleSettingsService } from "../../server/src/domains/documents/services/locale-settings.service";
import { createTenantSettingsService } from "../../server/src/domains/documents/services/tenant-settings.service";
import { createTenantDirectoryPostgresStore } from "../../server/src/domains/tenant-registry/adapters/postgres";
import { createPublicSiteReadiness } from "../../server/src/domains/tenant-registry/public-readiness";
import { tenantDirectory } from "../../server/src/domains/tenant-registry/schema";
import { createDatabase, type Database } from "../../server/src/drizzle";
import { resolveDemoDirectoryRow } from "./demo-directory";
import { demoLocaleInitialSet } from "./demo-locale";

/**
 * The demo fixture's database state, end to end: a fresh directory row (ready/active) **and** the
 * explicit site default, written through the real settings/locale adapters and judged by the real
 * public readiness authority.
 *
 * This is the M0 acceptance "fresh reset + seed shows the demo tenant with an explicit default and
 * ready; no public serving without it" at the data layer: the HTTP seed steps are covered by
 * `demo-locale.test.ts`; here Postgres proves the pair is coherent and that re-running is idempotent.
 *
 * Skipped unless `DATABASE_URL` points at a database with `db:migrate` applied. Run:
 *
 *   DATABASE_URL=... pnpm vitest run packages/seeding/src/demo-seed.integration.test.ts
 */
const databaseUrl = process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);

describe.skipIf(!databaseUrl)("demo seed fixture against a real database", () => {
  let db: Database;
  const orgIds = [`org-loc1-demo-${RUN}`, `org-loc1-nodefault-${RUN}`];
  const previousEnv = {
    orgId: process.env.ZITADEL_DEMO_ORG_ID,
    slug: process.env.DEMO_STORE_SLUG,
  };

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
  });

  afterAll(async () => {
    for (const orgId of orgIds) {
      await db.execute(`delete from tenant_directory where org_id = '${orgId}'`);
      await db.execute(`delete from documents where org_id = '${orgId}'`);
    }
    if (previousEnv.orgId === undefined) delete process.env.ZITADEL_DEMO_ORG_ID;
    else process.env.ZITADEL_DEMO_ORG_ID = previousEnv.orgId;
    if (previousEnv.slug === undefined) delete process.env.DEMO_STORE_SLUG;
    else process.env.DEMO_STORE_SLUG = previousEnv.slug;
    await db.$client.end({ timeout: 5 });
  });

  /** The demo-directory CLI step's upsert, scoped to test ids. */
  async function writeDirectoryRow(orgId: string, slug: string) {
    const row = { ...resolveDemoDirectoryRow(), orgId, slug };
    await db
      .insert(tenantDirectory)
      .values(row)
      .onConflictDoUpdate({
        target: tenantDirectory.orgId,
        set: {
          slug: row.slug,
          status: row.status,
          isPlatform: row.isPlatform,
          provisioningState: row.provisioningState,
          updatedAt: new Date(),
        },
      });
  }

  it("writes an explicit demo default and ready directory row; re-running is idempotent and readiness passes", async () => {
    const orgId = orgIds[0] as string;
    const slug = `demo-${RUN}`;
    process.env.ZITADEL_DEMO_ORG_ID = orgId;
    process.env.DEMO_STORE_SLUG = slug;

    const storage = createPostgresDocumentStorage(db);
    const settings = createTenantSettingsService(storage);
    const locales = createSiteLocaleSettingsService(storage, settings);
    const directory = createTenantDirectoryPostgresStore(db, { listTenantSlugs: async () => [] });
    const readiness = createPublicSiteReadiness({ directory, tenantSettings: settings });

    // First run: directory row exists, no default yet -> not servable, and readiness says why.
    await writeDirectoryRow(orgId, slug);
    expect(await readiness.status(orgId)).toEqual({ ready: false, reason: "no_default" });

    // The demo-locale step initializes { locales:["en-US"], defaultLocale:"en-US", policy:"not_found" }.
    const initialized = await locales.initialize(orgId, demoLocaleInitialSet());
    expect(initialized.initialized).toBe(true);
    expect(initialized.settings).toMatchObject({
      locales: ["en-US"],
      defaultLocale: "en-US",
      missingLocalePolicy: "not_found",
    });
    expect(await readiness.status(orgId)).toEqual({ ready: true });

    // Stored row really holds the explicit default (no read synthesis involved).
    const stored = await storage.getTenantSettings(orgId);
    expect(stored?.defaultLocale).toBe("en-US");
    expect(stored?.locales).toEqual(["en-US"]);

    // Re-running the directory step and the locale initial-set: nothing changes, still ready, no overwrite.
    await writeDirectoryRow(orgId, slug);
    const again = await locales.initialize(orgId, {
      defaultLocale: "fr-CA",
      locales: ["fr-CA"],
    });
    expect(again.initialized).toBe(false);
    expect(again.settings.defaultLocale).toBe("en-US");
    expect(await readiness.status(orgId)).toEqual({ ready: true });
  });

  it("does not serve a ready directory row without an explicit default (no implicit en-US)", async () => {
    const orgId = orgIds[1] as string;
    const slug = `nodefault-${RUN}`;
    process.env.ZITADEL_DEMO_ORG_ID = orgId;
    process.env.DEMO_STORE_SLUG = slug;
    await writeDirectoryRow(orgId, slug);

    const storage = createPostgresDocumentStorage(db);
    const settings = createTenantSettingsService(storage);
    // A settings row written by an unrelated writer (only the slug) stores no invented locale fields,
    // and even a saved locales list without a default is not servable.
    await settings.upsert(orgId, { slug });
    const afterSlugOnly = await settings.get(orgId);
    expect(afterSlugOnly.locales).toEqual([]);
    expect(afterSlugOnly.defaultLocale).toBeNull();
    await settings.upsert(orgId, { locales: ["en-US"] });
    const directory = createTenantDirectoryPostgresStore(db, { listTenantSlugs: async () => [] });
    const readiness = createPublicSiteReadiness({ directory, tenantSettings: settings });

    expect(await readiness.status(orgId)).toEqual({ ready: false, reason: "no_default" });
    expect((await settings.get(orgId)).defaultLocale).toBeNull();
  });
});
