/**
 * H1 round 3 + D-021 residual 5: the org lock and its pointer write share one lock connection, and the lock pool is
 * separate from the main request pool.
 *
 * With a one-connection pool, the old shape deadlocked: `withOrgLock` held the only connection in a transaction while
 * `avatarPointers.upsert` (built from the pool) waited for a second one. The fix binds the pointer store to the lock's
 * transaction; two concurrent uploads in one org must both finish without a second connection.
 *
 * The lock pool is now its own client, so while it is held the main pool can still answer ordinary statements.
 *
 * Skipped unless `DATABASE_URL` points at a migrated database:
 *   DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:5432/app \
 *     pnpm vitest run packages/server/src/domains/auth/composition.lock.pool.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import { createAvatarPointerStore } from "./adapters/avatar-pointers";
import { createOrgLock } from "./composition";
import { createAuthLockDatabase } from "./lock-pool";
import { authAvatarPointers } from "./schema";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-h1-pool-${randomUUID()}`;
const USER_A = `user-a-${randomUUID()}`;
const USER_B = `user-b-${randomUUID()}`;

describe.skipIf(!databaseUrl)("org lock and pointer write on a one-connection pool", () => {
  let mainDb: Database;
  let lockDb: Database;
  let withOrgLock: ReturnType<typeof createOrgLock>;

  beforeAll(() => {
    // Each pool has one connection: a second checkout of the same pool while its transaction is open cannot complete.
    mainDb = createDatabase(databaseUrl as string, 1);
    lockDb = createDatabase(databaseUrl as string, 1);
    withOrgLock = createOrgLock(lockDb);
  });

  afterAll(async () => {
    const store = createAvatarPointerStore(mainDb);
    await store.delete(ORG, USER_A);
    await store.delete(ORG, USER_B);
    await mainDb.delete(authAvatarPointers).where(eq(authAvatarPointers.orgId, ORG));
    await mainDb.$client.end({ timeout: 5 });
    await lockDb.$client.end({ timeout: 5 });
  });

  it("runs two concurrent uploads without borrowing a second connection", async () => {
    const write = (userId: string) =>
      withOrgLock(ORG, async ({ avatarPointers }) => {
        // The write itself is the proof: with the pool store this waits for a connection the lock already holds.
        await avatarPointers.upsert(ORG, userId, {
          key: `avatars/v1/${ORG}/${userId}/v1`,
          version: "v1",
        });
        return userId;
      });

    const [first, second] = await Promise.all([write(USER_A), write(USER_B)]);

    expect([first, second].sort()).toEqual([USER_A, USER_B].sort());
    const store = createAvatarPointerStore(mainDb);
    await expect(store.get(ORG, USER_A)).resolves.toEqual({
      key: `avatars/v1/${ORG}/${USER_A}/v1`,
      version: "v1",
    });
    await expect(store.get(ORG, USER_B)).resolves.toEqual({
      key: `avatars/v1/${ORG}/${USER_B}/v1`,
      version: "v1",
    });
  }, 20_000);

  it("does not consume a main-pool connection while the lock is held", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = false;

    const lock = withOrgLock(ORG, async () => {
      entered = true;
      await held;
    });
    while (!entered) await new Promise((resolve) => setTimeout(resolve, 5));

    // The main pool has one connection; if the lock had borrowed it this statement would wait forever.
    await expect(mainDb.execute(sql`select 1`)).resolves.toBeDefined();
    release();
    await lock;
  }, 20_000);

  it("rolls the pointer write back with the lock transaction", async () => {
    const userId = `user-rollback-${randomUUID()}`;
    await expect(
      withOrgLock(ORG, async ({ avatarPointers }) => {
        await avatarPointers.upsert(ORG, userId, {
          key: `avatars/v1/${ORG}/${userId}/v1`,
          version: "v1",
        });
        throw new Error("abort after pointer write");
      }),
    ).rejects.toThrow("abort after pointer write");

    // If the store were built from the main pool (autocommit), this row would survive the rolled-back lock tx.
    await expect(createAvatarPointerStore(mainDb).get(ORG, userId)).resolves.toBeNull();
  }, 20_000);
});

describe.skipIf(!databaseUrl)("org lock contention across replicas", () => {
  it("does not pin lock-pool connections while waiting on another replica", async () => {
    const replicaA = createDatabase(databaseUrl as string, 2);
    const replicaB = createDatabase(databaseUrl as string, 2);
    const lockA = createOrgLock(replicaA);
    const lockB = createOrgLock(replicaB);
    const run = randomUUID().slice(0, 8);
    const [org1, org2, org3] = [`org-l100-a-${run}`, `org-l100-b-${run}`, `org-l100-c-${run}`];
    let release1: () => void = () => {};
    let release2: () => void = () => {};
    const hold1 = new Promise<void>((resolve) => {
      release1 = resolve;
    });
    const hold2 = new Promise<void>((resolve) => {
      release2 = resolve;
    });
    let started1: () => void = () => {};
    let started2: () => void = () => {};
    const entered1 = new Promise<void>((resolve) => {
      started1 = resolve;
    });
    const entered2 = new Promise<void>((resolve) => {
      started2 = resolve;
    });

    try {
      // Replica A holds both of its pool connections for two orgs.
      const held1 = lockA(org1, async () => {
        started1();
        await hold1;
      });
      const held2 = lockA(org2, async () => {
        started2();
        await hold2;
      });
      await Promise.all([entered1, entered2]);

      // Replica B queues waiters for both held orgs. Old blocking locks pinned both B connections here.
      const waiter1 = lockB(org1, async () => "waiter-1");
      const waiter2 = lockB(org2, async () => "waiter-2");
      await new Promise((resolve) => setTimeout(resolve, 150));

      // A third, unrelated org must still be able to use a B connection while those waiters are blocked.
      const unrelated = await Promise.race([
        lockB(org3, async () => "unrelated-ran"),
        new Promise<string>((resolve) =>
          setTimeout(() => resolve("TIMED_OUT_WAITING_FOR_LOCK_POOL_CONNECTION"), 5000),
        ),
      ]);
      expect(unrelated).toBe("unrelated-ran");

      release1();
      release2();
      await expect(Promise.all([held1, held2, waiter1, waiter2])).resolves.toBeDefined();
    } finally {
      release1();
      release2();
      await replicaA.$client.end({ timeout: 5 });
      await replicaB.$client.end({ timeout: 5 });
    }
  }, 30_000);
});

describe.skipIf(!databaseUrl)("configured lock pool", () => {
  it("creates the dedicated pool with the configured connection limit", async () => {
    const pool = createAuthLockDatabase(databaseUrl as string, createDatabase, {
      AUTH_LOCK_POOL_SIZE: "3",
    });
    try {
      expect(pool.$client.options.max).toBe(3);
    } finally {
      await pool.$client.end({ timeout: 5 });
    }
  });
});
