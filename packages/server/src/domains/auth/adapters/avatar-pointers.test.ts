import { describe, expect, it } from "vitest";
import type { Database } from "../../../drizzle";
import { StorageError } from "../../../kernel/errors/domain-error";
import { createAvatarPointerStore } from "./avatar-pointers";

/**
 * The local avatar pointer projection (H1).
 *
 * The database is the seam: a Drizzle-shaped fake records the values and returns the row the adapter maps, so these
 * tests pin the natural key, the replace-in-place upsert, the tenant-scoped delete and the cross-tenant
 * `deleteByUser` without a live Postgres. A DB-gated integration test covers the actual constraints.
 */
function fakeDb(
  options: {
    row?: { version: string; objectKey: string } | null;
    insertReturnsRow?: boolean;
    absentReturnsRow?: boolean;
  } = {},
) {
  const inserted: Array<Record<string, unknown>> = [];
  let deletes = 0;
  const db = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => (options.row ? [options.row] : []),
        }),
      }),
    }),
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        inserted.push(values);
        return {
          onConflictDoUpdate: () => ({
            returning: async () =>
              options.insertReturnsRow === false ? [] : [{ orgId: values.orgId }],
          }),
          onConflictDoNothing: () => ({
            returning: async () =>
              options.absentReturnsRow === false ? [] : [{ orgId: values.orgId }],
          }),
        };
      },
    }),
    delete: () => ({
      where: async () => {
        deletes += 1;
      },
    }),
  };
  return {
    db: db as unknown as Database,
    inserted,
    deletes: () => deletes,
  };
}

describe("createAvatarPointerStore", () => {
  it("exposes exactly the repository port the identity service depends on", () => {
    const store = createAvatarPointerStore({} as never);
    expect(Object.keys(store).sort()).toEqual([
      "delete",
      "deleteByUser",
      "get",
      "insertIfAbsent",
      "upsert",
    ]);
    for (const value of Object.values(store)) expect(typeof value).toBe("function");
  });

  it("maps a row to the pointer's key and version", async () => {
    const { db } = fakeDb({ row: { version: "v1", objectKey: "avatars/v1/org-1/user-1/v1" } });
    const store = createAvatarPointerStore(db);

    await expect(store.get("org-1", "user-1")).resolves.toEqual({
      key: "avatars/v1/org-1/user-1/v1",
      version: "v1",
    });
  });

  it("answers null when the person has no pointer", async () => {
    const { db } = fakeDb({ row: null });
    const store = createAvatarPointerStore(db);

    await expect(store.get("org-1", "user-1")).resolves.toBeNull();
  });

  it("upserts the natural key (org, user) with the object key and version", async () => {
    const { db, inserted } = fakeDb();
    const store = createAvatarPointerStore(db);

    await store.upsert("org-1", "user-1", {
      key: "avatars/v1/org-1/user-1/v2",
      version: "v2",
    });

    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      orgId: "org-1",
      userId: "user-1",
      version: "v2",
      objectKey: "avatars/v1/org-1/user-1/v2",
    });
  });

  it("refuses an upsert that wrote no row rather than reporting a phantom pointer", async () => {
    const { db } = fakeDb({ insertReturnsRow: false });
    const store = createAvatarPointerStore(db);

    await expect(
      store.upsert("org-1", "user-1", { key: "avatars/v1/org-1/user-1/v2", version: "v2" }),
    ).rejects.toBeInstanceOf(StorageError);
  });

  it("inserts-if-absent for the backfill: true when written, false when a concurrent pointer exists", async () => {
    const insertedDb = fakeDb();
    await expect(
      createAvatarPointerStore(insertedDb.db).insertIfAbsent("org-1", "user-1", {
        key: "avatars/v1/org-1/user-1/v2",
        version: "v2",
      }),
    ).resolves.toBe(true);

    const existingDb = fakeDb({ absentReturnsRow: false });
    await expect(
      createAvatarPointerStore(existingDb.db).insertIfAbsent("org-1", "user-1", {
        key: "avatars/v1/org-1/user-1/v2",
        version: "v2",
      }),
    ).resolves.toBe(false);
  });

  it("deletes one tenant's pointer and a person's pointers across tenants", async () => {
    const { db, deletes } = fakeDb();
    const store = createAvatarPointerStore(db);

    await store.delete("org-1", "user-1");
    await store.deleteByUser("user-1");

    expect(deletes()).toBe(2);
  });
});
