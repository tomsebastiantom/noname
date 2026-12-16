/**
 * Scheduled sends against a real Postgres (RFC-COMMS-003 §4).
 *
 * Skipped unless `DATABASE_URL` points at a migrated database.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import {
  cancelScheduled,
  listDueScheduled,
  listScheduled,
  markScheduledProcessed,
  scheduleSend,
} from "./scheduled";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-sched-${randomUUID()}`;

describe.skipIf(!databaseUrl)("comms scheduled sends", () => {
  let db: Database;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
  });

  afterAll(async () => {
    await db.execute(`delete from comms_scheduled where org_id = '${ORG}'`);
  });

  it("lists only rows that are due, unprocessed and not cancelled", async () => {
    const due = await scheduleSend(db, {
      orgId: ORG,
      deliverAt: new Date(Date.now() - 60_000),
      payload: { trigger: "due", to: "due@example.com" },
    });
    const future = await scheduleSend(db, {
      orgId: ORG,
      deliverAt: new Date(Date.now() + 3_600_000),
      payload: { trigger: "future", to: "future@example.com" },
    });
    const cancelled = await scheduleSend(db, {
      orgId: ORG,
      deliverAt: new Date(Date.now() - 60_000),
      payload: { trigger: "cancelled", to: "cancelled@example.com" },
      cancellationKey: `cancel-${randomUUID()}`,
    });

    await expect(
      cancelScheduled(db, ORG, (await rowKey(db, cancelled.id)) as string),
    ).resolves.toBe(1);

    const rows = await listDueScheduled(db, new Date(), 100);
    const mine = rows.filter((row) => row.orgId === ORG);
    expect(mine.map((row) => row.id)).toEqual([due.id]);
    expect(mine[0]?.payload).toMatchObject({ trigger: "due" });

    // The future row is queued but not due; the cancelled one is neither.
    const queued = await listScheduled(db, ORG, { limit: 50, position: null });
    expect(queued.map((row) => row.id).sort()).toEqual([due.id, future.id].sort());

    await markScheduledProcessed(db, due.id);
    const after = (await listDueScheduled(db, new Date(), 100)).filter((row) => row.orgId === ORG);
    expect(after).toEqual([]);
  });

  it("cancelling an unknown key is a no-op, not an error", async () => {
    await expect(cancelScheduled(db, ORG, "nobody-queued-this")).resolves.toBe(0);
  });
});

async function rowKey(db: Database, id: string): Promise<string | null> {
  const rows = await db.execute(`select cancellation_key from comms_scheduled where id = '${id}'`);
  const row = rows[0] as { cancellation_key: string | null } | undefined;
  return row?.cancellation_key ?? null;
}
