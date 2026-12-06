#!/usr/bin/env tsx
/**
 * Replay retention purge — the enforcement half of the tenant's retention policy.
 *
 * Run it on a schedule (cron / a Kubernetes CronJob) or by hand after changing the policy:
 *
 *   pnpm --filter @noname/server replay:retention            # every org with recorded sessions
 *   pnpm --filter @noname/server replay:retention -- --org <id> [--org <id> …]
 *   pnpm --filter @noname/server replay:retention -- --dry-run
 *
 * What it does, per org, in this order:
 *
 *   1. reads the org's policy from the bucket (default 30 days / 5 GiB when none is stored);
 *   2. plans the purge: rows past the window, then whole oldest sessions until the stored bytes fit the cap;
 *   3. deletes the blobs **first**, then their ClickHouse rows (`ALTER TABLE … DELETE`, synchronous).
 *
 * The order is the recovery story: a crash between the two leaves a row whose blob is gone — visible, and exactly what the
 * "missing blob" badge reports. Row-first would leave blobs nobody references: invisible, unbilled, unfindable.
 *
 * Ordinary analytics events are never touched: every predicate is `event_type = 'session_replay.chunk'`.
 */
import "dotenv/config";
import { createClickHouseAnalyticsStorage } from "../src/domains/analytics/adapters/clickhouse";
import { applyReplayRetention, ReplayRetentionError } from "../src/domains/analytics/replay-retention";
import { createReplayRetentionStore } from "../src/domains/analytics/replay-retention-store";
import { createReplayBlobStorage } from "../src/domains/analytics/replay-storage";

function argValues(name: string): string[] {
  const values: string[] = [];
  const argv = process.argv.slice(2);
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === name && argv[index + 1]) {
      values.push(argv[index + 1] as string);
      index += 1;
    }
  }
  return values;
}

const dryRun = process.argv.includes("--dry-run");
const explicitOrgs = argValues("--org");

const storage = createReplayBlobStorage();
if (!storage) {
  console.error(
    "Replay retention needs the object store: set R2_BUCKET, R2_ENDPOINT, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY " +
      "(packages/server/.env). Without it the blobs cannot be deleted, and deleting only the rows would leave orphans.",
  );
  process.exit(2);
}

const analytics = createClickHouseAnalyticsStorage();
const retention = createReplayRetentionStore(storage);

const orgs = explicitOrgs.length > 0 ? explicitOrgs : await analytics.listReplayOrgIds();
if (orgs.length === 0) {
  console.log("no org has recorded replay sessions; nothing to do");
  process.exit(0);
}

let failed = 0;
for (const orgId of orgs) {
  try {
    const policy = await retention.get(orgId);
    const rows = await analytics.listReplayChunkRows(orgId);
    if (rows.length === 0) {
      console.log(`${orgId}: no replay rows`);
      continue;
    }

    if (dryRun) {
      const { planReplayRetention } = await import("../src/domains/analytics/replay-retention");
      const plan = planReplayRetention(rows, policy, new Date());
      console.log(
        `${orgId}: would expire ${plan.expiredChunks} chunk(s) / ${plan.expiredSessions} session(s), ` +
          `evict ${plan.evictedSessions} session(s) over the ${policy.maxBytes}-byte cap, ` +
          `remove ${plan.bytesToRemove} bytes and ${plan.storageKeys.length} blob(s)`,
      );
      continue;
    }

    const result = await applyReplayRetention({
      policy,
      now: new Date(),
      listRows: async () => rows,
      sizeOf: (key) => storage.sizeOf(key),
      deleteBlobs: (keys) => storage.deleteChunks(keys),
      deleteRows: (eventIds) => analytics.deleteReplayChunkEvents(orgId, eventIds),
    });

    console.log(
      `${orgId}: days=${policy.retentionDays} cap=${policy.maxBytes} ` +
        `expired=${result.expiredChunks} chunks/${result.expiredSessions} sessions ` +
        `evicted=${result.evictedSessions} sessions ` +
        `removed=${result.removedRows} rows/${result.removedBlobs} blobs/${result.removedBytes} bytes`,
    );
  } catch (error) {
    failed += 1;
    const code = error instanceof ReplayRetentionError ? ` ${error.code}` : "";
    console.error(`${orgId}: purge failed${code}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

process.exitCode = failed > 0 ? 1 : 0;

