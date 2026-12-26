import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../../drizzle";
import { createNotificationTemplateRepairRunStoreForDb } from "../../../routes/tenant-provisioning-repair";
import type { NotificationTemplateRepairRunStore } from "./notification-template-repair";
import { notificationTemplateRepairResults, notificationTemplateRepairRuns } from "./schema";

/**
 * Durable repair runs against real Postgres: the partial unique active index decides a concurrent
 * start race, the optimistic cursor guard makes a stale batch a no-op, and the batch transaction
 * commits cursor + counts + result rows together. Skipped unless DATABASE_URL points at a migrated
 * database:
 *   DATABASE_URL=... pnpm vitest run packages/server/src/domains/tenant-registry/provisioning/notification-template-repair.integration.test.ts
 */
const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("notification-template repair runs against a real database", () => {
  let db: Database;
  let store: NotificationTemplateRepairRunStore;
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const actorPrefix = `it-repair-${suffix}`;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
    store = createNotificationTemplateRepairRunStoreForDb(db);
  });

  afterAll(async () => {
    await db.execute(
      sql`delete from notification_template_repair_runs where actor_id like ${`${actorPrefix}%`}`,
    );
    await db.$client.end({ timeout: 5 });
  });

  it("enforces one active run under concurrent starts, commits batches atomically and frees the slot on finish", async () => {
    const at = new Date("2026-12-26T12:00:00.000Z");
    const [first, second] = await Promise.all([
      store.startOrGetActive({ actorId: `${actorPrefix}-a`, now: at }),
      store.startOrGetActive({ actorId: `${actorPrefix}-b`, now: at }),
    ]);
    expect(first.run.id).toBe(second.run.id);
    expect([first.created, second.created].sort()).toEqual([false, true]);

    const runId = first.run.id;
    const activeRows = await db
      .select()
      .from(notificationTemplateRepairRuns)
      .where(
        sql`${notificationTemplateRepairRuns.state} in ('queued', 'running') and ${notificationTemplateRepairRuns.actorId} like ${`${actorPrefix}%`}`,
      );
    expect(activeRows).toHaveLength(1);

    const running = await store.markRunning(runId, new Date("2026-12-26T12:00:01.000Z"));
    expect(running?.state).toBe("running");
    expect(running?.startedAt).toEqual(new Date("2026-12-26T12:00:01.000Z"));

    const counts = {
      processed: 2,
      examined: 2,
      ensured: 1,
      failed: 1,
      noRecord: 0,
      skipped: 0,
    };
    const apply = await store.commitBatch({
      runId,
      expectedCursor: null,
      nextCursor: "tenant-2",
      counts,
      results: [
        {
          orgId: "org-1",
          slug: "tenant-1",
          ok: true,
          stepRecorded: true,
          report: {
            contentType: "created",
            welcome: "created",
            missing: [],
            conflicts: [],
          },
          error: null,
        },
        {
          orgId: "org-2",
          slug: "tenant-2",
          ok: false,
          stepRecorded: true,
          report: null,
          error: "content store unavailable",
        },
      ],
      at: new Date("2026-12-26T12:00:02.000Z"),
    });
    expect(apply.applied).toBe(true);
    expect(apply.run).toMatchObject({
      cursor: "tenant-2",
      processed: 2,
      examined: 2,
      ensured: 1,
      failed: 1,
    });
    const rows = await db
      .select()
      .from(notificationTemplateRepairResults)
      .where(eq(notificationTemplateRepairResults.runId, runId));
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.orgId === "org-2")).toMatchObject({
      ok: false,
      error: "content store unavailable",
    });

    // A stale batch (old cursor) is rejected without incrementing counts or inserting rows.
    const stale = await store.commitBatch({
      runId,
      expectedCursor: null,
      nextCursor: "tenant-9",
      counts,
      results: [
        {
          orgId: "org-9",
          slug: "tenant-9",
          ok: true,
          stepRecorded: true,
          report: null,
          error: null,
        },
      ],
      at: new Date("2026-12-26T12:00:03.000Z"),
    });
    expect(stale.applied).toBe(false);
    expect(await store.get(runId)).toMatchObject({
      cursor: "tenant-2",
      processed: 2,
      examined: 2,
    });
    expect(
      (
        await db
          .select()
          .from(notificationTemplateRepairResults)
          .where(eq(notificationTemplateRepairResults.runId, runId))
      ).length,
    ).toBe(2);

    const finished = await store.finish({
      runId,
      state: "completed_with_failures",
      at: new Date("2026-12-26T12:00:04.000Z"),
    });
    expect(finished).toMatchObject({
      state: "completed_with_failures",
      cursor: "tenant-2",
    });
    expect(finished?.finishedAt).toEqual(new Date("2026-12-26T12:00:04.000Z"));

    // Once terminal, the partial unique index no longer covers the row: the next run starts fresh.
    const next = await store.startOrGetActive({
      actorId: `${actorPrefix}-c`,
      now: new Date("2026-12-26T12:00:05.000Z"),
    });
    expect(next.created).toBe(true);
    expect(next.run.id).not.toBe(runId);
    expect(next.run.cursor).toBeNull();
    expect(next.run.processed).toBe(0);
    expect(
      (
        await store.fail({
          runId: next.run.id,
          error: "operator cancelled the test run",
          at: new Date("2026-12-26T12:00:06.000Z"),
        })
      )?.state,
    ).toBe("failed");
  });
});
