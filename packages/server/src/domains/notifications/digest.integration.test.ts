/**
 * Digest buffering against a real Postgres (RFC-COMMS-003b).
 *
 * Skipped unless `DATABASE_URL` points at a migrated database.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import {
  appendDigestItem,
  digestVariables,
  listDueDigestGroups,
  markDigestFlushed,
} from "./digest";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-digest-${randomUUID()}`;

describe.skipIf(!databaseUrl)("comms digest buffer", () => {
  let db: Database;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
  });

  afterAll(async () => {
    await db.execute(`delete from comms_digest_buffer where org_id = '${ORG}'`);
  });

  it("groups due items by person and key, and stops grouping them once flushed", async () => {
    const item = (title: string) => ({
      trigger: "order.created",
      to: "jane@example.com",
      variables: { title },
    });

    await appendDigestItem(db, {
      orgId: ORG,
      userId: "u1",
      digestKey: "orders",
      windowMs: 1_000,
      item: item("Order A"),
    });
    await appendDigestItem(db, {
      orgId: ORG,
      userId: "u1",
      digestKey: "orders",
      windowMs: 1_000,
      item: item("Order B"),
    });
    await appendDigestItem(db, {
      orgId: ORG,
      userId: "u1",
      digestKey: "mentions",
      windowMs: 1_000,
      item: item("Mention"),
    });

    // Nothing is due yet: the windows are a second long and were just opened.
    expect((await listDueDigestGroups(db, new Date(), 100)).filter((g) => g.orgId === ORG)).toEqual(
      [],
    );

    await new Promise((resolve) => setTimeout(resolve, 1_200));

    const groups = (await listDueDigestGroups(db, new Date(), 100)).filter((g) => g.orgId === ORG);
    expect(groups).toHaveLength(2);
    const orders = groups.find((g) => g.digestKey === "orders");
    expect(orders?.items).toHaveLength(2);
    expect(digestVariables(orders?.items ?? [])).toEqual({
      count: "2",
      itemsText: "Order A\nOrder B",
    });

    await markDigestFlushed(db, orders?.itemIds ?? []);
    const after = (await listDueDigestGroups(db, new Date(), 100)).filter((g) => g.orgId === ORG);
    expect(after.map((g) => g.digestKey)).toEqual(["mentions"]);
  });
});
