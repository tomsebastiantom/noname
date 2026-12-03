/**
 * The acceptance test SRV-EX-01 names: kill a claim mid-run and prove `reclaimStale` recovers it **exactly once**, against a real Postgres.
 *
 * A unit test cannot show this: the "exactly once" property comes from the database evaluating the `running` condition under the row lock, which is the whole reason the
 * reclaim is one statement rather than read-then-write. Skipped unless `DATABASE_URL` points at a migrated database.
 *
 * Run:
 *   DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:5432/app \
 *     pnpm vitest run packages/server/src/domains/agent/reclaim-stale.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import { createPostgresAgentTaskStorage } from "./adapters/postgres";
import { agentTasks } from "./schema";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-runs-${randomUUID()}`;

describe.skipIf(!databaseUrl)("agent stale-claim reclaim against a real database", () => {
  let db: Database;
  let storage: ReturnType<typeof createPostgresAgentTaskStorage>;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
    storage = createPostgresAgentTaskStorage(db);
  });

  afterAll(async () => {
    await db.delete(agentTasks).where(eq(agentTasks.orgId, ORG));
    await db.$client.end({ timeout: 5 });
  });

  const seed = async (status: "pending" | "running", heartbeatAt: Date | null) =>
    (
      await db
        .insert(agentTasks)
        .values({
          id: randomUUID(),
          orgId: ORG,
          type: "generate_layout",
          status,
          prompt: "reclaim acceptance",
          input: {},
          heartbeatAt,
        })
        .returning()
    )[0]!.id;

  it("recovers an abandoned run exactly once and leaves a live one alone", async () => {
    const abandoned = await seed("running", new Date(Date.now() - 2 * 60 * 60 * 1000));
    const alive = await seed("running", new Date());
    const neverStarted = await seed("pending", null);

    const cutoff = new Date(Date.now() - 30 * 60 * 1000);
    const first = await storage.reclaimStale(cutoff);
    const second = await storage.reclaimStale(cutoff);

    const mine = first.filter((task) => task.orgId === ORG).map((task) => task.id);
    // Exactly once: the abandoned run moved, and the same call cannot move it again.
    expect(mine).toEqual([abandoned]);
    expect(second.filter((task) => task.orgId === ORG)).toEqual([]);

    // A live claim keeps running, and a task that never started is not this query's business.
    expect((await db.select().from(agentTasks).where(eq(agentTasks.id, alive)))[0]?.status).toBe(
      "running",
    );
    expect(
      (await db.select().from(agentTasks).where(eq(agentTasks.id, neverStarted)))[0]?.status,
    ).toBe("pending");
  });

  it("stamps a heartbeat when a run starts, so a reclaimer can judge it", async () => {
    const task = await seed("pending", null);

    await storage.update(ORG, task, { status: "running" });
    const [row] = await db.select().from(agentTasks).where(eq(agentTasks.id, task));

    expect(row?.heartbeatAt).toBeInstanceOf(Date);
  });
});
