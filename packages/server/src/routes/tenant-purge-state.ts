import { and, eq, sql } from "drizzle-orm";
import type { PurgeState, PurgeStep } from "../domains/tenant-registry/purge-saga";
import { tenantDirectory as tenantDirectoryTable } from "../domains/tenant-registry/schema";
import type { Database } from "../drizzle";

/** Read the recorded purge progress, or null when none started. */
export async function readPurgeState(db: Database, orgId: string): Promise<PurgeState | null> {
  const [row] = await db
    .select({ purgeState: tenantDirectoryTable.purgeState })
    .from(tenantDirectoryTable)
    .where(eq(tenantDirectoryTable.orgId, orgId))
    .limit(1);
  return (row?.purgeState as PurgeState | null | undefined) ?? null;
}

export async function writePurgeState(
  db: Database,
  orgId: string,
  state: PurgeState,
): Promise<void> {
  await db
    .update(tenantDirectoryTable)
    .set({ purgeState: state as unknown as Record<string, unknown>, updatedAt: new Date() })
    .where(eq(tenantDirectoryTable.orgId, orgId));
}

/**
 * Conditional claim in **one** statement, with a stale-lease escape.
 *
 * Two callers reach `purgeTenant` (the operator command and the retention sweep), so a read-then-write check let both see `pending` and start the same step. The
 * `WHERE` clause is the lock. It also has to allow re-claiming a step left `running` by a crashed process — otherwise a crash would block the purge forever,
 * which is precisely what the saga exists to prevent — so a `running` step whose recorded `updatedAt` is older than the lease can be taken again.
 */
export async function claimPurgeStep(
  db: Database,
  orgId: string,
  step: PurgeStep,
): Promise<boolean> {
  const leaseMs = 5 * 60_000;
  const rows = await db
    .update(tenantDirectoryTable)
    .set({
      purgeState: sql`jsonb_set(
          jsonb_set(
            coalesce(${tenantDirectoryTable.purgeState}, '{"steps":{},"startedAt":"","updatedAt":""}'::jsonb),
            array['steps', ${step}],
            '"running"'::jsonb,
            true
          ),
          '{updatedAt}',
          to_jsonb(now()::text),
          true
        )`,
    })
    .where(
      and(
        eq(tenantDirectoryTable.orgId, orgId),
        sql`coalesce(${tenantDirectoryTable.purgeState}->'steps'->>${step}, 'pending') <> 'done'`,
        sql`(
            coalesce(${tenantDirectoryTable.purgeState}->'steps'->>${step}, 'pending') <> 'running'
            or coalesce((${tenantDirectoryTable.purgeState}->>'updatedAt')::timestamptz, to_timestamp(0)) < now() - (${leaseMs} || ' milliseconds')::interval
          )`,
      ),
    )
    .returning({ orgId: tenantDirectoryTable.orgId });
  return rows.length === 1;
}
