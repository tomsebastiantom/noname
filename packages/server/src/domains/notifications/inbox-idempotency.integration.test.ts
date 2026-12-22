/**
 * Inbox delivery idempotency against a real database (migration 0023).
 *
 * Skipped unless `DATABASE_URL` points at a migrated database. Mirrors email's
 * `(org_id, idempotency_key)` dedupe: the same key returns the existing inbox item with
 * `duplicate: true`; an absent key still inserts every time.
 */
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import { createNotificationsStorage } from "./adapters/postgres";
import { commsInboxItems } from "./schema";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-inbox-idem-${randomUUID()}`;

describe.skipIf(!databaseUrl)("inbox item idempotency against a real database", () => {
  let db: Database;
  let storage: ReturnType<typeof createNotificationsStorage>;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
    storage = createNotificationsStorage(db);
  });

  afterAll(async () => {
    await db.execute(`delete from comms_inbox_items where org_id = '${ORG}'`);
  });

  function inboxInput(idempotencyKey: string | null) {
    return {
      id: randomUUID(),
      orgId: ORG,
      userId: "user-inbox-idem",
      title: "Review requested",
      body: "Please review the drafts.",
      trigger: "agent-review-requested",
      metadata: { requestId: "req-1" },
      idempotencyKey,
    };
  }

  it("returns the existing item and duplicate=true for the same idempotency key", async () => {
    const key = `agent-review-requested:${randomUUID()}:user-inbox-idem:in_app`;
    const first = await storage.insertInboxItem(inboxInput(key));
    expect(first.duplicate).toBe(false);
    expect(first.row.idempotencyKey).toBe(key);

    const second = await storage.insertInboxItem(inboxInput(key));
    expect(second.duplicate).toBe(true);
    expect(second.row.id).toBe(first.row.id);

    const rows = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(commsInboxItems)
      .where(eq(commsInboxItems.orgId, ORG));
    expect(rows[0]?.n).toBe(1);
  });

  it("still inserts every unkeyed item (NULLs do not conflict)", async () => {
    const first = await storage.insertInboxItem(inboxInput(null));
    const second = await storage.insertInboxItem(inboxInput(null));

    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(false);
    expect(second.row.id).not.toBe(first.row.id);
  });

  it("lets only one concurrent first send insert the keyed item", async () => {
    const key = `agent-review-requested:${randomUUID()}:user-inbox-idem:in_app`;
    const [first, second] = await Promise.all([
      storage.insertInboxItem(inboxInput(key)),
      storage.insertInboxItem(inboxInput(key)),
    ]);

    expect([first.duplicate, second.duplicate].filter(Boolean)).toHaveLength(1);
    expect(first.row.id).toBe(second.row.id);
    const rows = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(commsInboxItems)
      .where(eq(commsInboxItems.orgId, ORG));
    // One keyed row from the first test + two unkeyed rows from the second + one here.
    expect(rows[0]?.n).toBe(4);
  });
});
