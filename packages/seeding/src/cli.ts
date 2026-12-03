import "dotenv/config";
import { createSeedRunLedger, describePreviousRun } from "../../server/src/domains/seed/run-ledger";
import { createDatabase } from "../../server/src/drizzle";
import { resolveSeedIdentity } from "./identity";
import { createSeedContext, runSeedProfile } from "./index";
import { runCommerceSeed } from "./profiles/commerce/index";
import { runPlatformSeed } from "./profiles/platform/index";

const profile = process.argv[2] ?? "platform";
const identity = resolveSeedIdentity();
const apiBase = identity.apiBase;
const storeSlug = identity.storeSlug;

const steps =
  profile === "platform"
    ? [{ id: "platform", run: runPlatformSeed }]
    : profile === "commerce"
      ? [{ id: "commerce", run: runCommerceSeed }]
      : profile === "full"
        ? [
            { id: "platform", run: runPlatformSeed },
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
const ledger = process.env.DATABASE_URL
  ? createSeedRunLedger(createDatabase(process.env.DATABASE_URL))
  : null;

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
    process.exit(1);
  });
