/**
 * The cross-replica last-admin lock, against a real Postgres (L57 review R1).
 *
 * The unit test proves the shape; this proves the property the review named: two API pods are two connections, and
 * `pg_advisory_xact_lock` serializes them for one org while leaving other orgs independent. It also proves a failed
 * transaction releases the lock (rollback), so a refused lifecycle action cannot wedge the org.
 *
 * One pair of pools serves all three checks: the local dev Postgres is reached through a port-forward that times out
 * if a suite run opens several pools (recorded in the ledger as an environment condition, not a lock bug). The checks
 * use gates rather than wall-clock windows, so parallel suite load cannot turn "B waited" into a flake.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database (no schema needed — only transactions and advisory
 * locks). Run it on its own:
 *   DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:30432/app \
 *     pnpm vitest run packages/server/src/domains/auth/composition.lock.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import { createOrgLock } from "./composition";

const databaseUrl = process.env.DATABASE_URL;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One run's ids, so a lock leaked by an aborted run cannot make the next run wait on it. */
const RUN = randomUUID().slice(0, 8);

/** A promise plus its resolver, for "hold the transaction open until the test says so". */
function gate(): { wait: Promise<void>; open: () => void } {
  let open: () => void = () => {};
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

describe.skipIf(!databaseUrl)("org lock against a real database", () => {
  it("serializes one org, leaves other orgs independent, and releases on failure", async () => {
    // Two pools are two pods: separate sessions, so only a database lock can order them.
    const first: Database = createDatabase(databaseUrl as string);
    const second: Database = createDatabase(databaseUrl as string);
    const lockA = createOrgLock(first);
    const lockB = createOrgLock(second);

    try {
      // 1. Same org: B must wait while A holds the lock.
      const started = gate();
      const holdA = gate();
      const events: string[] = [];
      const a = lockA(`org-l57-serialize-${RUN}`, async () => {
        events.push("A:start");
        started.open();
        await holdA.wait;
        events.push("A:end");
      });
      await started.wait;

      let bStarted = false;
      const b = lockB(`org-l57-serialize-${RUN}`, async () => {
        bStarted = true;
        events.push("B:start");
      });

      // Give B every chance to (incorrectly) start while A still holds the lock.
      await sleep(150);
      expect(bStarted).toBe(false);
      expect(events).toEqual(["A:start"]);

      holdA.open();
      await Promise.all([a, b]);
      expect(events).toEqual(["A:start", "A:end", "B:start"]);

      // 2. Different orgs: B runs while A is still holding another org's lock. If the lock were global, this awaits
      //    forever and the test times out.
      const foreignStarted = gate();
      const holdForeign = gate();
      const longA = lockA(`org-l57-independent-a-${RUN}`, async () => {
        foreignStarted.open();
        await holdForeign.wait;
      });
      await foreignStarted.wait;

      let bRan = false;
      await lockB(`org-l57-independent-b-${RUN}`, async () => {
        bRan = true;
      });
      expect(bRan).toBe(true);

      holdForeign.open();
      await longA;

      // 3. A failed transaction rolls back and releases the advisory lock.
      await expect(
        lockA(`org-l57-failure-${RUN}`, async () => {
          throw new Error("adapter down");
        }),
      ).rejects.toThrow("adapter down");

      await expect(lockB(`org-l57-failure-${RUN}`, async () => "ok")).resolves.toBe("ok");
    } finally {
      await first.$client.end({ timeout: 5 });
      await second.$client.end({ timeout: 5 });
    }
  }, 60_000);
});
