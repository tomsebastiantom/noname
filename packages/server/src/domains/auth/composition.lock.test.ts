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
function fakeDatabase(options: { acquired?: boolean[] } = {}) {
  const events: string[] = [];
  const acquired = [...(options.acquired ?? [])];
  const execute = vi.fn(async (_statement: unknown) => {
    events.push("lock");
    return [{ acquired: acquired.shift() ?? true }];
  });
  const transaction = vi.fn(async (work: (tx: { execute: typeof execute }) => Promise<unknown>) => {
    events.push("begin");
    const value = await work({ execute });
    events.push("commit");
    return value;
  });
  return { db: { transaction } as unknown as Database, transaction, execute, events };
}

function gate(): { wait: Promise<void>; open: () => void } {
  let open: () => void = () => {};
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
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

  it("hands the work a pointer store bound to the lock's transaction", async () => {
    // H1 round 3: the upload writes the pointer on the connection the lock already holds, not a second pool
    // connection. The store must be built from the transaction callback (`tx.avatarPointers`).
    const { db } = fakeDatabase();
    const withOrgLock = createOrgLock(db);

    const store = await withOrgLock("org-1", async (tx) => {
      expect(typeof tx.avatarPointers.get).toBe("function");
      expect(typeof tx.avatarPointers.upsert).toBe("function");
      return tx.avatarPointers;
    });

    expect(typeof store.insertIfAbsent).toBe("function");
  });

  it("keys the lock on the org id in a namespace the evidence chain does not use", async () => {
    // The evidence chain locks `hashtext(orgId)`; reusing that key here would make every audit write for the org wait
    // behind a lifecycle action's IdP round-trips (and deadlock an audit emitted inside the lock). The two-key form
    // keeps the locks independent.
    const { db, execute } = fakeDatabase();
    const withOrgLock = createOrgLock(db);

    await withOrgLock("org-1", async () => undefined);

    const statement = JSON.stringify(execute.mock.calls[0]?.[0]);
    expect(statement).toContain("pg_try_advisory_xact_lock");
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

  it("queues same-org work before opening a lock transaction", async () => {
    const { db, transaction } = fakeDatabase();
    const withOrgLock = createOrgLock(db);
    const started = gate();
    const hold = gate();

    const first = withOrgLock("org-1", async () => {
      started.open();
      await hold.wait;
    });
    await started.wait;
    const second = withOrgLock("org-1", async () => "second");

    // The waiter is queued in-process: it must not take a dedicated lock connection only to wait on the advisory lock.
    await Promise.resolve();
    expect(transaction).toHaveBeenCalledTimes(1);

    hold.open();
    await Promise.all([first, second]);
    expect(transaction).toHaveBeenCalledTimes(2);
  });

  it("polls for the advisory lock without running work until it is acquired", async () => {
    const { db, transaction, execute, events } = fakeDatabase({ acquired: [false, false, true] });
    const withOrgLock = createOrgLock(db);

    const result = await withOrgLock("org-1", async () => {
      events.push("work");
      return "done";
    });

    expect(result).toBe("done");
    expect(transaction).toHaveBeenCalledTimes(3);
    expect(execute).toHaveBeenCalledTimes(3);
    expect(events.filter((event) => event === "work")).toHaveLength(1);
  });

  it("releases the per-org queue when an action fails and lets other orgs use their own slot", async () => {
    const { db, transaction, execute } = fakeDatabase();
    const withOrgLock = createOrgLock(db);
    const started = gate();
    const hold = gate();

    const failed = withOrgLock("org-1", async () => {
      started.open();
      await hold.wait;
      throw new Error("adapter down");
    });
    await started.wait;
    const queued = withOrgLock("org-1", async () => "after-failure");
    let otherOrgRan = false;
    await withOrgLock("org-2", async () => {
      otherOrgRan = true;
    });
    expect(otherOrgRan).toBe(true);

    hold.open();
    await expect(failed).rejects.toThrow("adapter down");
    await expect(queued).resolves.toBe("after-failure");
    // The failed transaction released its advisory lock, and the queued action opened its own after that release.
    expect(execute).toHaveBeenCalledTimes(3);
    expect(transaction).toHaveBeenCalledTimes(3);
  });
});
