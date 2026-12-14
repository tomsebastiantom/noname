#!/usr/bin/env tsx
/**
 * Scheduled retention-trigger check (SRV-DO-09).
 *
 * The decision is *not* to sweep yet: measured 2026-12-02, `schedule_runs` held 11,632 rows / 6.0 MB and
 * `comms_deliveries` far less, two orders of magnitude below the trigger. What the decision *does* require is
 * that "revisit at a stated size" cannot rot silently, so this runs on a schedule, measures the tables, and
 * **fails the Job** when a limit is crossed — a failed Job is visible in `kubectl get jobs`, which is the
 * warning.
 *
 * Run by the cluster CronJob `deploy/base/jobs/retention-check.yaml` (or locally with DATABASE_URL).
 * Exit 0 = below the triggers, 1 = at least one crossed.
 */
import "dotenv/config";
import postgres from "postgres";
import {
  evaluateRetentionTriggers,
  RETENTION_LIMITS,
  type RetentionMeasurement,
  type RetentionTable,
} from "../packages/server/src/platform/retention-triggers";

const TABLES: RetentionTable[] = ["schedule_runs", "comms_deliveries"];
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is required");
  process.exit(2);
}

const sql = postgres(databaseUrl, { max: 1 });

try {
  const measurements: RetentionMeasurement[] = [];
  for (const table of TABLES) {
    const [row] = await sql<{ rows: string; bytes: string }[]>`
      SELECT
        (SELECT count(*) FROM ${sql(table)})::text AS rows,
        (SELECT pg_total_relation_size(${table}::regclass))::text AS bytes
    `;
    measurements.push({
      table,
      rows: Number(row?.rows ?? 0),
      bytes: Number(row?.bytes ?? 0),
    });
  }

  const verdicts = evaluateRetentionTriggers(measurements);
  for (const verdict of verdicts) {
    const megabytes = Math.round((verdict.bytes / 1024 ** 2) * 10) / 10;
    const line = `${verdict.table}: ${verdict.rows} rows / ${megabytes} MB`;
    if (verdict.crossed) console.warn(`WARN ${line} — ${verdict.reasons.join("; ")}`);
    else console.log(`ok   ${line}`);
  }

  const crossed = verdicts.filter((verdict) => verdict.crossed);
  if (crossed.length > 0) {
    console.warn(
      `retention trigger crossed for ${crossed.map((verdict) => verdict.table).join(", ")} — revisit the SRV-DO-09 decision ` +
        `(limits: ${RETENTION_LIMITS.rows} rows or ${Math.round(RETENTION_LIMITS.bytes / 1024 ** 3)} GB per table)`,
    );
    process.exitCode = 1;
  }
} finally {
  await sql.end({ timeout: 5 });
}
