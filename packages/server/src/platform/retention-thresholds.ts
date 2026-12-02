import { sql } from "drizzle-orm";
import type { Database } from "../drizzle";

/** The triggers recorded in the owner decision (2026-12-01, FINDINGS-STATUS §19). */
export const RETENTION_TRIGGERS = [
  { table: "schedule_runs", maxRows: 1_000_000, maxBytes: 5 * 1024 ** 3 },
  { table: "comms_deliveries", maxRows: 1_000_000, maxBytes: 5 * 1024 ** 3 },
] as const;

export type TableSample = { table: string; rows: number; bytes: number };
export type ThresholdBreach = {
  table: string;
  reason: "rows" | "bytes";
  actual: number;
  limit: number;
};

/**
 * Which triggers are crossed. Pure on purpose: the rule is a decision, and a decision that can only be tested against a live database is a decision nobody verifies.
 *
 * A table absent from the sample is not a breach — a missing table means it has never been created in this deployment, which is not the same as being empty.
 */
export function evaluateRetentionThresholds(
  samples: readonly TableSample[],
  triggers: readonly { table: string; maxRows: number; maxBytes: number }[] = RETENTION_TRIGGERS,
): ThresholdBreach[] {
  const breaches: ThresholdBreach[] = [];
  for (const trigger of triggers) {
    const sample = samples.find((entry) => entry.table === trigger.table);
    if (!sample) continue;
    if (sample.rows > trigger.maxRows) {
      breaches.push({
        table: trigger.table,
        reason: "rows",
        actual: sample.rows,
        limit: trigger.maxRows,
      });
    }
    if (sample.bytes > trigger.maxBytes) {
      breaches.push({
        table: trigger.table,
        reason: "bytes",
        actual: sample.bytes,
        limit: trigger.maxBytes,
      });
    }
  }
  return breaches;
}

/** Row estimate and on-disk size for the watched tables. `reltuples` is the planner's estimate: this is a warning, not an accounting record. */
export async function sampleTableSizes(
  db: Database,
  tables: readonly string[],
): Promise<TableSample[]> {
  const rows = await db.execute(sql`
    select c.relname as table_name,
           greatest(c.reltuples, 0)::bigint as row_estimate,
           pg_total_relation_size(c.oid)::bigint as bytes
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where c.relkind = 'r' and n.nspname = 'public' and c.relname in (${sql.join(
      tables.map((table) => sql`${table}`),
      sql`, `,
    )})
  `);
  return (
    rows as unknown as {
      table_name: string;
      row_estimate: string | number;
      bytes: string | number;
    }[]
  ).map((row) => ({
    table: row.table_name,
    rows: Number(row.row_estimate),
    bytes: Number(row.bytes),
  }));
}

/**
 * Samples, evaluates and **warns** — one line per breach, naming the table, the measure and the limit, so the warning is actionable without opening the decision.
 * Returns the breaches so the schedule's report can carry the count.
 */
export async function checkRetentionThresholds(
  db: Database,
  log: (message: string) => void = (message) => console.warn(message),
): Promise<{ breaches: ThresholdBreach[]; samples: TableSample[] }> {
  const samples = await sampleTableSizes(
    db,
    RETENTION_TRIGGERS.map((trigger) => trigger.table),
  );
  const breaches = evaluateRetentionThresholds(samples);
  for (const breach of breaches) {
    const actual =
      breach.reason === "bytes"
        ? `${Math.round(breach.actual / 1024 ** 2)} MB`
        : `${breach.actual} rows`;
    const limit =
      breach.reason === "bytes"
        ? `${Math.round(breach.limit / 1024 ** 2)} MB`
        : `${breach.limit} rows`;
    log(
      `[retention-watch] ${breach.table} ${breach.reason} ${actual} exceeds ${limit} — revisit retention (FINDINGS-STATUS §19)`,
    );
  }
  return { breaches, samples };
}
