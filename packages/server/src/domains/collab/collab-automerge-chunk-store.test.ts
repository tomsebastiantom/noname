import { describe, expect, it } from "vitest";
import type { Database } from "../../drizzle";
import { createPostgresCollabAutomergeChunkStore } from "./collab-automerge-chunk-store";

/**
 * The two writers L46 has to order: automerge-repo's debounced `saveDoc` throttle and `Repo.flush()`
 * (from `shutdown()`), which bypasses it. `lockTimeout()` is the error Postgres answered with in the
 * walk (`55P03`); Drizzle wraps it, so the cause chain is what the retry policy reads.
 */
function lockTimeout(message = "canceling statement due to lock timeout"): Error {
  const cause = Object.assign(new Error(message), { code: "55P03" });
  return new Error(`Failed query: insert into "collab_automerge_chunks" …`, { cause });
}

function deadlock(): Error {
  return new Error("deadlock detected", {
    cause: Object.assign(new Error("deadlock detected"), { code: "40P01" }),
  });
}

type FakeDb = {
  db: Database;
  /** Highest number of chunk statements that were ever in flight at the same time. */
  maxInFlight: () => number;
  attempts: () => number;
};

/**
 * A Drizzle-shaped fake whose upsert body is the injected behaviour. Each `save()` reaches exactly
 * one `onConflictDoUpdate` call, so in-flight bookkeeping here *is* the statement's lifetime.
 */
function createFakeDb(write: () => Promise<void>): FakeDb {
  let inFlight = 0;
  let maxInFlight = 0;
  let attempts = 0;

  const db = {
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: async () => {
          attempts += 1;
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            await write();
          } finally {
            inFlight -= 1;
          }
        },
      }),
    }),
    delete: () => ({ where: async () => undefined }),
    select: () => ({ from: () => ({ where: async () => [] }) }),
  };

  return {
    db: db as unknown as Database,
    maxInFlight: () => maxInFlight,
    attempts: () => attempts,
  };
}

const delayed = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("collab chunk store writes are serialized per room", () => {
  it("never runs two chunk statements for one room at the same time", async () => {
    const fake = createFakeDb(() => delayed(10));
    const store = createPostgresCollabAutomergeChunkStore(fake.db);

    await Promise.all([
      store.save("org-1", "layout-1", ["doc-1", "incremental", "a"], new Uint8Array([1])),
      store.save("org-1", "layout-1", ["doc-1", "incremental", "b"], new Uint8Array([2])),
      store.save("org-1", "layout-1", ["doc-1", "snapshot", "c"], new Uint8Array([3])),
    ]);

    expect(fake.attempts()).toBe(3);
    // The parent submitted all three at once: the upserts queued on the unique index and one lost the
    // lock race (`55P03`), which is the crash in the ledger.
    expect(fake.maxInFlight()).toBe(1);
  });

  it("keeps different rooms independent — the lane is per room, not global", async () => {
    const fake = createFakeDb(() => delayed(10));
    const store = createPostgresCollabAutomergeChunkStore(fake.db);

    await Promise.all([
      store.save("org-1", "layout-1", ["doc-1", "incremental", "a"], new Uint8Array([1])),
      store.save("org-1", "layout-2", ["doc-2", "incremental", "a"], new Uint8Array([2])),
    ]);

    expect(fake.maxInFlight()).toBe(2);
  });
});

describe("collab chunk store retries a lost lock race", () => {
  it("repeats the upsert after 55P03 and resolves once the lock is free", async () => {
    let failures = 1;
    const fake = createFakeDb(async () => {
      if (failures > 0) {
        failures -= 1;
        throw lockTimeout();
      }
    });
    const store = createPostgresCollabAutomergeChunkStore(fake.db, {
      retry: { attempts: 3, delaysMs: [0, 0] },
    });

    await expect(
      store.save("org-1", "layout-1", ["doc-1", "snapshot", "a"], new Uint8Array([1])),
    ).resolves.toBeUndefined();
    expect(fake.attempts()).toBe(2);
  });

  it("retries a deadlock (40P01) as well", async () => {
    let failures = 1;
    const fake = createFakeDb(async () => {
      if (failures > 0) {
        failures -= 1;
        throw deadlock();
      }
    });
    const store = createPostgresCollabAutomergeChunkStore(fake.db, {
      retry: { attempts: 2, delaysMs: [0] },
    });

    await expect(
      store.save("org-1", "layout-1", ["doc-1", "snapshot", "a"], new Uint8Array([1])),
    ).resolves.toBeUndefined();
    expect(fake.attempts()).toBe(2);
  });

  it("does not retry a real answer, and surfaces the failure after the attempt budget", async () => {
    const notAFailure = new Error("syntax error", {
      cause: Object.assign(new Error("syntax error"), { code: "42601" }),
    });
    const permanent = createFakeDb(async () => {
      throw notAFailure;
    });
    const store = createPostgresCollabAutomergeChunkStore(permanent.db, {
      retry: { attempts: 3, delaysMs: [0, 0] },
    });
    await expect(
      store.save("org-1", "layout-1", ["doc-1", "snapshot", "a"], new Uint8Array([1])),
    ).rejects.toBe(notAFailure);
    expect(permanent.attempts()).toBe(1);

    const exhausted = createFakeDb(async () => {
      throw lockTimeout();
    });
    const retrying = createPostgresCollabAutomergeChunkStore(exhausted.db, {
      retry: { attempts: 2, delaysMs: [0] },
    });
    await expect(
      retrying.save("org-1", "layout-1", ["doc-1", "snapshot", "a"], new Uint8Array([1])),
    ).rejects.toBeInstanceOf(Error);
    expect(exhausted.attempts()).toBe(2);
  });
});
