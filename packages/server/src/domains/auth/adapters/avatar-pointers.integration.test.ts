/**
 * The avatar pointer projection against a real Postgres (H1).
 *
 * Skipped unless `DATABASE_URL` points at a database with `db:migrate` applied — the repo's unit tests never touch a
 * database, so this is the test that proves `auth_avatar_pointers` exists as declared and that the natural key really
 * replaces rather than accumulates.
 *
 * Run (after `pnpm --filter @noname/server db:migrate`):
 *   DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:5432/app \
 *     pnpm vitest run packages/server/src/domains/auth/adapters/avatar-pointers.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../../drizzle";
import { authAvatarPointers } from "../schema";
import { createAvatarPointerStore } from "./avatar-pointers";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-h1-avatar-${randomUUID()}`;
const OTHER_ORG = `e2e-h1-avatar-${randomUUID()}`;
const USER = `user-${randomUUID()}`;

describe.skipIf(!databaseUrl)("avatar pointers against a real database", () => {
  let db: Database;
  let store: ReturnType<typeof createAvatarPointerStore>;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
    store = createAvatarPointerStore(db);
  });

  afterAll(async () => {
    // Unique org ids per run, so a cleanup failure cannot poison another run.
    await db.delete(authAvatarPointers).where(eq(authAvatarPointers.orgId, ORG));
    await db.delete(authAvatarPointers).where(eq(authAvatarPointers.orgId, OTHER_ORG));
  });

  it("replaces the pointer in place: the natural key holds one row, not a history", async () => {
    await store.upsert(ORG, USER, { key: `avatars/v1/${ORG}/${USER}/v1`, version: "v1" });
    await store.upsert(ORG, USER, { key: `avatars/v1/${ORG}/${USER}/v2`, version: "v2" });

    await expect(store.get(ORG, USER)).resolves.toEqual({
      key: `avatars/v1/${ORG}/${USER}/v2`,
      version: "v2",
    });

    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(authAvatarPointers)
      .where(eq(authAvatarPointers.orgId, ORG));
    expect(count).toBe(1);
  });

  it("isolates tenants: the same user in another org is a different pointer", async () => {
    await store.upsert(ORG, USER, { key: `avatars/v1/${ORG}/${USER}/v1`, version: "v1" });

    await expect(store.get(OTHER_ORG, USER)).resolves.toBeNull();
  });

  it("insertIfAbsent never overwrites a pointer a concurrent upload moved", async () => {
    await store.upsert(ORG, USER, { key: `avatars/v1/${ORG}/${USER}/new`, version: "new" });

    await expect(
      store.insertIfAbsent(ORG, USER, { key: `avatars/v1/${ORG}/${USER}/old`, version: "old" }),
    ).resolves.toBe(false);

    await expect(store.get(ORG, USER)).resolves.toEqual({
      key: `avatars/v1/${ORG}/${USER}/new`,
      version: "new",
    });
  });

  it("deletes one tenant's pointer and every tenant's pointer for a user", async () => {
    await store.upsert(ORG, USER, { key: `avatars/v1/${ORG}/${USER}/v1`, version: "v1" });
    await store.upsert(OTHER_ORG, USER, {
      key: `avatars/v1/${OTHER_ORG}/${USER}/v1`,
      version: "v1",
    });

    await store.delete(ORG, USER);
    await expect(store.get(ORG, USER)).resolves.toBeNull();
    await expect(store.get(OTHER_ORG, USER)).resolves.not.toBeNull();

    await store.deleteByUser(USER);
    await expect(store.get(OTHER_ORG, USER)).resolves.toBeNull();
  });
});
