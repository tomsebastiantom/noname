import { describe, expect, it, vi } from "vitest";
import type { Database } from "../../drizzle";
import { ADMIN_LOCK_NAMESPACE, createOrgLock } from "./composition";

/**
 * The cross-replica org lock (L57 review R1).
 *
 * Without a database, this proves the *shape*: a transaction, the advisory lock taken before the work, the working
 * function inside the same transaction, and failures propagating. `composition.lock.integration.test.ts` proves the
 * serialization itself against Postgres when `DATABASE_URL` is set.
 */
function fakeDatabase() {
  const events: string[] = [];
  const execute = vi.fn(async (_statement: unknown) => {
    events.push("lock");
  });
  const transaction = vi.fn(async (work: (tx: { execute: typeof execute }) => Promise<unknown>) => {
    events.push("begin");
    const value = await work({ execute });
    events.push("commit");
    return value;
  });
  return { db: { transaction } as unknown as Database, transaction, execute, events };
}

describe("createOrgLock", () => {
  it("takes the per-org advisory lock inside a transaction before the work runs", async () => {
    const { db, transaction, execute, events } = fakeDatabase();
    const withOrgLock = createOrgLock(db);

    const result = await withOrgLock("org-1", async () => {
      events.push("work");
      return "done";
    });

    expect(result).toBe("done");
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["begin", "lock", "work", "commit"]);
  });

  it("keys the lock on the org id in a namespace the evidence chain does not use", async () => {
    // The evidence chain locks `hashtext(orgId)`; reusing that key here would make every audit write for the org wait
    // behind a lifecycle action's IdP round-trips (and deadlock an audit emitted inside the lock). The two-key form
    // keeps the locks independent.
    const { db, execute } = fakeDatabase();
    const withOrgLock = createOrgLock(db);

    await withOrgLock("org-1", async () => undefined);

    const statement = JSON.stringify(execute.mock.calls[0]?.[0]);
    expect(statement).toContain("pg_advisory_xact_lock");
    expect(statement).toContain("hashtext");
    expect(statement).toContain(ADMIN_LOCK_NAMESPACE);
  });

  it("propagates a failure from the work and keeps the lock usable afterwards", async () => {
    const { db, execute } = fakeDatabase();
    const withOrgLock = createOrgLock(db);

    await expect(
      withOrgLock("org-1", async () => {
        throw new Error("adapter down");
      }),
    ).rejects.toThrow("adapter down");

    await expect(withOrgLock("org-1", async () => "ok")).resolves.toBe("ok");
    expect(execute).toHaveBeenCalledTimes(2);
  });
});
