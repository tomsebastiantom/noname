/**
 * Queued broadcast persistence (RFC-COMMS-004 §3).
 *
 * The recipient list is snapshotted at creation and advanced with a cursor, so the worker can be
 * interrupted at any point: it resumes from the cursor, and the per-recipient idempotency key
 * (`broadcast:{id}:{userId}`) makes re-processing the current batch harmless.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../../drizzle";
import { StorageError } from "../../kernel/errors/domain-error";
import { commsBroadcasts } from "./schema";

export interface BroadcastRow {
  id: string;
  orgId: string;
  audienceKey: string;
  trigger: string;
  variables: Record<string, string>;
  recipients: string[];
  cursor: number;
  status: string;
  total: number;
  sent: number;
  skipped: number;
  failed: number;
  error: string | null;
}

export async function createBroadcast(
  db: Database,
  input: {
    orgId: string;
    audienceKey: string;
    trigger: string;
    variables: Record<string, string>;
    recipients: string[];
  },
): Promise<BroadcastRow> {
  const [row] = await db
    .insert(commsBroadcasts)
    .values({
      orgId: input.orgId,
      audienceKey: input.audienceKey,
      trigger: input.trigger,
      variables: input.variables,
      recipients: input.recipients,
      total: input.recipients.length,
    })
    .returning();
  if (!row) throw new StorageError("could not create the broadcast", { table: "broadcasts" });
  return row as BroadcastRow;
}

export async function getBroadcast(
  db: Database,
  orgId: string,
  id: string,
): Promise<BroadcastRow | null> {
  const [row] = await db
    .select()
    .from(commsBroadcasts)
    .where(and(eq(commsBroadcasts.orgId, orgId), eq(commsBroadcasts.id, id)))
    .limit(1);
  return (row as BroadcastRow | undefined) ?? null;
}

export async function listBroadcasts(
  db: Database,
  orgId: string,
  limit = 20,
): Promise<Array<Pick<BroadcastRow, "id" | "status" | "total" | "sent" | "skipped" | "failed">>> {
  const rows = await db
    .select({
      id: commsBroadcasts.id,
      status: commsBroadcasts.status,
      total: commsBroadcasts.total,
      sent: commsBroadcasts.sent,
      skipped: commsBroadcasts.skipped,
      failed: commsBroadcasts.failed,
    })
    .from(commsBroadcasts)
    .where(eq(commsBroadcasts.orgId, orgId))
    .orderBy(desc(commsBroadcasts.createdAt))
    .limit(Math.min(Math.max(limit, 1), 100));
  return rows;
}

export interface ClaimedBatch {
  broadcast: BroadcastRow;
  recipients: string[];
  done: boolean;
  orgId: string;
  trigger: string;
  variables: Record<string, string>;
}

/**
 * Claims the next slice in one statement: the cursor moves inside the same update that returns the
 * slice, so two workers cannot process the same recipients.
 */
export async function claimBroadcastBatch(
  db: Database,
  id: string,
  batchSize = 100,
): Promise<ClaimedBatch | null> {
  const size = Math.min(Math.max(batchSize, 1), 1_000);

  return db.transaction(async (tx) => {
    // Row lock, not a raw `returning *`: the row must come back with drizzle's camelCase mapping,
    // and two workers must not claim the same slice.
    const [row] = await tx
      .select()
      .from(commsBroadcasts)
      .where(
        and(eq(commsBroadcasts.id, id), inArray(commsBroadcasts.status, ["queued", "running"])),
      )
      .limit(1)
      .for("update");
    if (!row) return null;

    const start = Math.min(row.cursor, row.total);
    const next = Math.min(start + size, row.total);
    const [updated] = await tx
      .update(commsBroadcasts)
      .set({
        cursor: next,
        status: "running",
        startedAt: row.startedAt ?? new Date(),
      })
      .where(eq(commsBroadcasts.id, id))
      .returning();
    if (!updated) return null;

    return {
      broadcast: updated,
      recipients: row.recipients.slice(start, next),
      done: next >= row.total,
      orgId: row.orgId,
      trigger: row.trigger,
      variables: row.variables,
    };
  });
}

export async function recordBroadcastProgress(
  db: Database,
  id: string,
  delta: { sent: number; skipped: number; failed: number },
  options: { done?: boolean; error?: string | null } = {},
): Promise<void> {
  await db
    .update(commsBroadcasts)
    .set({
      sent: sql`${commsBroadcasts.sent} + ${delta.sent}`,
      skipped: sql`${commsBroadcasts.skipped} + ${delta.skipped}`,
      failed: sql`${commsBroadcasts.failed} + ${delta.failed}`,
      ...(options.done ? { status: options.error ? "failed" : "done" } : {}),
      ...(options.done ? { finishedAt: new Date() } : {}),
      ...(options.error ? { error: options.error } : {}),
    })
    .where(eq(commsBroadcasts.id, id));
}
