import "dotenv/config";
import { createPostgresLlmSeedStore } from "../../server/src/domains/llm";
import { createSeedRunLedger, describePreviousRun } from "../../server/src/domains/seed/run-ledger";
import { createDatabase } from "../../server/src/drizzle";
import { noteSwallowed } from "../../server/src/platform/swallowed";
import { resolveSeedIdentity } from "./identity";
import { createSeedContext, runSeedProfile, type SeedContext } from "./index";
import { runCommerceSeed } from "./profiles/commerce/index";
import { runPlatformSeed } from "./profiles/platform/index";
import { seedLlmRecords } from "./profiles/platform/llm-seed";

const profile = process.argv[2] ?? "platform";
const identity = resolveSeedIdentity();
const apiBase = identity.apiBase;
const storeSlug = identity.storeSlug;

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

const steps =
  profile === "platform"
    ? [
        { id: "platform", run: runPlatformSeed },
        { id: "llm", dependsOn: ["platform"], run: runLlmSeed },
      ]
    : profile === "commerce"
      ? [{ id: "commerce", run: runCommerceSeed }]
      : profile === "full"
        ? [
            { id: "platform", run: runPlatformSeed },
            { id: "llm", dependsOn: ["platform"], run: runLlmSeed },
            { id: "commerce", dependsOn: ["platform"], run: runCommerceSeed },
          ]
        : null;

if (!steps) {
  console.error(`Unknown seed profile "${profile}". Use platform, commerce, or full.`);
  process.exit(2);
}

const runId = `${profile}-${new Date().toISOString()}`;
// The ledger is optional: a seed against a remote stack without database access still runs, it just cannot say what
// the previous attempt reached.
const ledgerDb = process.env.DATABASE_URL ? createDatabase(process.env.DATABASE_URL) : null;
const ledger = ledgerDb ? createSeedRunLedger(ledgerDb) : null;

/**
 * Close the ledger's pool and exit.
 *
 * The success path used to just resolve, which left the Postgres pool open — so the process stayed
 * alive forever: the seed looked hung after printing "completed full/commerce".
 * The failure path already exited (1); the success path now exits (0) the same way, after the pool
 * is closed so the last ledger write is not cut off.
 */
async function finish(status: 0 | 1): Promise<never> {
  const client = (ledgerDb as unknown as { $client?: { end?: () => Promise<void> } } | null)
    ?.$client;
  await client?.end?.().catch(() => undefined);
  process.exit(status);
}

// SEED-02: a re-run skips what the previous run completed, unless explicitly forced.
const force = process.argv.includes("--force") || process.env.SEED_FORCE === "1";
let alreadyCompleted: string[] = [];

if (ledger) {
  const previous = await ledger.last(profile).catch(() => null);
  if (previous) {
    console.log(describePreviousRun(profile, previous));
    if (!force) {
      alreadyCompleted = previous.steps
        .filter((step) => step.status === "completed")
        .map((step) => step.id);
      if (alreadyCompleted.length > 0) {
        console.log(
          `Resuming: skipping ${alreadyCompleted.join(", ")} (completed by ${previous.id}). Use --force to re-run them.`,
        );
      }
    }
  }
  await ledger.start({ id: runId, profile }).catch((error: unknown) => {
    console.warn(
      `Could not record the run (continuing): ${error instanceof Error ? error.message : String(error)}`,
    );
  });
}

runSeedProfile({
  profile,
  steps,
  skip: alreadyCompleted,
  context: createSeedContext({
    profile,
    runId,
    now: new Date(),
    apiBase,
    storeSlug,
  }),
})
  .then(async (result) => {
    await ledger
      ?.finish({ id: runId, status: "succeeded", steps: result.steps })
      .catch(() => undefined);
    await finish(0);
  })
  .catch(async (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    await ledger
      ?.finish({
        id: runId,
        status: "failed",
        steps: [
          {
            id: profile,
            status: "failed",
            error: error instanceof Error ? error.message : String(error),
          },
        ],
      })
      .catch(() => undefined);
    await finish(1);
  });
