/**
 * H1 round 3: the org lock and its pointer write share one pooled connection.
 *
 * With a one-connection pool, the old shape deadlocked: `withOrgLock` held the only connection in a transaction while
 * `avatarPointers.upsert` (built from the pool) waited for a second one. The fix binds the pointer store to the lock's
 * transaction; two concurrent uploads in one org must both finish without a second connection.
 *
 * Skipped unless `DATABASE_URL` points at a migrated database:
 *   DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:5432/app \
 *     pnpm vitest run packages/server/src/domains/auth/composition.lock.pool.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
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
  let db: Database;
  let withOrgLock: ReturnType<typeof createOrgLock>;

  beforeAll(() => {
    // One connection: a second pool checkout while the lock's transaction is open cannot complete.
    db = createDatabase(databaseUrl as string, 1);
    withOrgLock = createOrgLock(db);
  });

  afterAll(async () => {
    const store = createAvatarPointerStore(db);
    await store.delete(ORG, USER_A);
    await store.delete(ORG, USER_B);
    await db.delete(authAvatarPointers).where(eq(authAvatarPointers.orgId, ORG));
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
    const store = createAvatarPointerStore(db);
    await expect(store.get(ORG, USER_A)).resolves.toEqual({
      key: `avatars/v1/${ORG}/${USER_A}/v1`,
      version: "v1",
    });
    await expect(store.get(ORG, USER_B)).resolves.toEqual({
      key: `avatars/v1/${ORG}/${USER_B}/v1`,
      version: "v1",
    });
  }, 20_000);
});
