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
 *   1. reads the org's policy and **refuses to continue unless it is known** (exit 2). A missing object means the default
 *      applies; an unreadable or invalid one means the tenant's window cannot be trusted, and purging with the 30-day default
 *      would delete recordings it asked to keep;
 *   2. plans the purge: rows past the window, then whole oldest sessions until the stored bytes fit the cap. `--dry-run`
 *      resolves blob sizes too, so it reports the evictions the real run would make;
 *   3. deletes the blobs **first**, then their ClickHouse rows (`ALTER TABLE … DELETE`, synchronous), and prints ClickHouse's
 *      own removal counts.
 *
 * The order is the recovery story: a crash between the two leaves a row whose blob is gone — visible, and exactly what the
 * "missing blob" badge reports. Row-first would leave blobs nobody references: invisible, unbilled, unfindable.
 *
 * Ordinary analytics events are never touched: every predicate is `event_type = 'session_replay.chunk'`.
 *
 * Exit codes: 0 = every org applied (or nothing to do), 1 = a purge failed, 2 = the policy or the storage could not be read.
 */
import "dotenv/config";
import { createClickHouseAnalyticsStorage } from "../src/domains/analytics/adapters/clickhouse";
import {
  applyReplayRetention,
  previewReplayRetention,
  ReplayRetentionError,
} from "../src/domains/analytics/replay-retention";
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
let unreadable = 0;
for (const orgId of orgs) {
  try {
    const policy = await retention.resolveForPurge(orgId);
    const rows = await analytics.listReplayChunkRows(orgId);
    if (rows.length === 0) {
      console.log(`${orgId}: no replay rows`);
      continue;
    }

    if (dryRun) {
      const plan = await previewReplayRetention({
        policy,
        now: new Date(),
        listRows: async () => rows,
        sizeOf: (key) => storage.sizeOf(key),
      });
      console.log(
        `${orgId}: would expire ${plan.expiredChunks} chunk(s) / ${plan.expiredSessions} session(s), ` +
          `evict ${plan.evictedSessions} session(s) over the ${policy.maxBytes}-byte cap, ` +
          `remove ${plan.bytesToRemove} bytes and ${plan.storageKeys.length} blob(s) ` +
          `(${plan.sessions} sessions / ${plan.chunks} chunks scanned, ${plan.unknownSizeChunks} of unknown size)`,
      );
      continue;
    }

    const result = await applyReplayRetention({
      policy,
      now: new Date(),
      listRows: async () => rows,
      sizeOf: (key) => storage.sizeOf(key),
      headChunk: (key) => storage.headChunk(key),
      deleteBlobs: (keys) => storage.deleteChunks(keys),
      deleteRows: (eventIds) => analytics.deleteReplayChunkEvents(orgId, eventIds),
    });

    console.log(
      `${orgId}: days=${policy.retentionDays} cap=${policy.maxBytes} ` +
        `expired=${result.expiredChunks} chunks/${result.expiredSessions} sessions ` +
        `evicted=${result.evictedSessions} sessions ` +
        `orphaned=${result.orphanedSessions} sessions/${result.orphanedRows} rows ` +
        `removed=${result.removedRows} rows/${result.removedBlobs} blobs/${result.removedBytes} bytes`,
    );
  } catch (error) {
    if (error instanceof ReplayRetentionError) {
      // The policy itself is unknown: refuse to purge (exit 2), never fall back to the default here.
      unreadable += 1;
      console.error(`${orgId}: refusing to purge — ${error.code}: ${error.message}`);
      continue;
    }
    failed += 1;
    console.error(`${orgId}: purge failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

if (unreadable > 0) process.exitCode = 2;
else if (failed > 0) process.exitCode = 1;
