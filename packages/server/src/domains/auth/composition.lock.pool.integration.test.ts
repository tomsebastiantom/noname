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
});
