/**
 * Queued broadcast persistence against a real Postgres (RFC-COMMS-004 §3).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import {
  claimBroadcastBatch,
  createBroadcast,
  getBroadcast,
  recordBroadcastProgress,
} from "./broadcast-store";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-broadcast-${randomUUID()}`;

describe.skipIf(!databaseUrl)("queued broadcast store", () => {
  let db: Database;
  let id: string;

  beforeAll(async () => {
    db = createDatabase(databaseUrl as string);
    const row = await createBroadcast(db, {
      orgId: ORG,
      audienceKey: "newsletter",
      trigger: "welcome",
      variables: { tone: "warm" },
      recipients: ["u1", "u2", "u3"],
    });
    id = row.id;
  });

  afterAll(async () => {
    await db.execute(`delete from comms_broadcasts where org_id = '${ORG}'`);
  });

  it("hands out batches with a cursor and finishes exactly once", async () => {
    const first = await claimBroadcastBatch(db, id, 2);
    expect(first?.recipients).toEqual(["u1", "u2"]);
    expect(first?.done).toBe(false);
    // The row carries what the worker needs, so it does not re-read the broadcast.
    expect(first).toMatchObject({ orgId: ORG, trigger: "welcome", variables: { tone: "warm" } });

    await recordBroadcastProgress(db, id, { sent: 2, skipped: 0, failed: 0 });

    const second = await claimBroadcastBatch(db, id, 2);
    expect(second?.recipients).toEqual(["u3"]);
    expect(second?.done).toBe(true);

    await recordBroadcastProgress(db, id, { sent: 1, skipped: 0, failed: 0 }, { done: true });

    const row = await getBroadcast(db, ORG, id);
    expect(row).toMatchObject({ status: "done", total: 3, sent: 3, cursor: 3 });

    // A finished broadcast cannot be claimed again.
    await expect(claimBroadcastBatch(db, id, 2)).resolves.toBeNull();
  });

  it("scopes a broadcast to its tenant", async () => {
    await expect(getBroadcast(db, "some-other-org", id)).resolves.toBeNull();
  });
});
