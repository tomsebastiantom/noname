import { createPostgresLlmSeedStore } from "../../server/src/domains/llm";
import { tenantDirectory } from "../../server/src/domains/tenant-registry/schema";
import { createDatabase } from "../../server/src/drizzle";
import { noteSwallowed } from "../../server/src/platform/swallowed";
import { resolveDemoDirectoryRow } from "./demo-directory";
import type { SeedContext, SeedStep } from "./index";
import { runCommerceSeed } from "./profiles/commerce/index";
import { runDemoLocaleSeed, runDemoSchemaCheck, runPlatformSeed } from "./profiles/platform/index";
import { seedLlmRecords } from "./profiles/platform/llm-seed";

/**
 * LLM catalogue seed (LLM RFC plan v3 §L1): providers, manual model ids and the platform policy —
 * no credentials/keys. It talks to Postgres directly (`DATABASE_URL`), so a remote-only seed skips
 * it with a warning instead of failing the whole run.
 */
async function runLlmSeed(context: SeedContext): Promise<void> {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    context.logger.log(
      "warn",
      "llm seed skipped (DATABASE_URL not set): platform LLM catalogue not seeded",
    );
    return;
  }
  // The CLI (not a seeding profile) owns the database client: the profile stays API/store-shaped
  // and `seeding-api-only` forbids a DB client import inside `profiles/`.
  const db = createDatabase(url);
  let summary: Awaited<ReturnType<typeof seedLlmRecords>>;
  try {
    summary = await seedLlmRecords(createPostgresLlmSeedStore(db));
  } finally {
    const client = (db as unknown as { $client?: { end?: () => Promise<void> } }).$client;
    try {
      await client?.end?.();
    } catch (cause) {
      // Observable pool-close failure; the seed result is already computed.
      noteSwallowed("seeding.llm-seed#pool-close", cause);
    }
  }
  context.logger.log(
    "info",
    `llm seed: providers created=${summary.providers.created} existing=${summary.providers.existing}, ` +
      `models created=${summary.models.created} existing=${summary.models.existing}, policy=${summary.policy}`,
  );
}

/**
 * The demo tenant's directory row belongs to the demo fixture.
 *
 * The API slug write goes through site-domain, whose projection deliberately skips an org with no
 * directory row. The CLI owns the DB client for seed steps (profiles stay API-only), so the fixture
 * row is written here after the platform profile has resolved the demo org and slug.
 */
async function runDemoDirectorySeed(context: SeedContext): Promise<void> {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    context.logger.log(
      "warn",
      "demo directory seed skipped (DATABASE_URL not set): platform console may not list the demo tenant",
    );
    return;
  }

  const row = resolveDemoDirectoryRow();
  const db = createDatabase(url);
  try {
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
  } finally {
    const client = (db as unknown as { $client?: { end?: () => Promise<void> } }).$client;
    try {
      await client?.end?.();
    } catch (cause) {
      // Observable pool-close failure; the row write already succeeded or threw.
      noteSwallowed("seeding.demo-directory#pool-close", cause);
    }
  }
  context.logger.log("info", `demo directory row: ${row.slug} → ${row.orgId}`);
}

/**
 * The `seed:demo` steps, in dependency order.
 *
 * Ordering is the contract here, not decoration:
 *  - the demo site default (`demo-locale`) is written **after** `platform` has resolved the org/slug
 *    and **before** `demo-directory` marks the tenant ready, so the public readiness gate never sees
 *    a ready tenant without an explicit default (and a re-run adds the default even when `platform`
 *    was skipped by the ledger);
 *  - `demo-verify` reads the readiness-gated edge schema only after both halves exist;
 *  - in `full`, `commerce` publishes localized content and reads the schema, so it depends on both
 *    `demo-locale` and `demo-directory` (not only on `platform`).
 */
export function seedStepsFor(seedProfile: string): SeedStep[] | null {
  return seedProfile === "platform"
    ? [
        { id: "platform", run: runPlatformSeed },
        { id: "demo-locale", dependsOn: ["platform"], run: runDemoLocaleSeed },
        {
          id: "demo-directory",
          dependsOn: ["platform", "demo-locale"],
          run: runDemoDirectorySeed,
        },
        { id: "demo-verify", dependsOn: ["demo-directory"], run: runDemoSchemaCheck },
        { id: "llm", dependsOn: ["platform"], run: runLlmSeed },
      ]
    : seedProfile === "commerce"
      ? [{ id: "commerce", run: runCommerceSeed }]
      : seedProfile === "full"
        ? [
            { id: "platform", run: runPlatformSeed },
            { id: "demo-locale", dependsOn: ["platform"], run: runDemoLocaleSeed },
            {
              id: "demo-directory",
              dependsOn: ["platform", "demo-locale"],
              run: runDemoDirectorySeed,
            },
            { id: "demo-verify", dependsOn: ["demo-directory"], run: runDemoSchemaCheck },
            { id: "llm", dependsOn: ["platform"], run: runLlmSeed },
            {
              id: "commerce",
              dependsOn: ["platform", "demo-locale", "demo-directory"],
              run: runCommerceSeed,
            },
          ]
        : null;
}
