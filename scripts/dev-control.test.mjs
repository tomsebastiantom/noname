import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  WORKTREE_CAP,
  acquireLease,
  acquireWorktree,
  activeWorktreeLeases,
  databaseName,
  databaseTarget,
  emptyRegistry,
  leaseIsFresh,
  parseMainWorktree,
  parseWorktreePaths,
  readRegistry,
  releaseLease,
  releaseWorktree,
  renewLease,
  resetDatabaseSchemas,
  worktreeStatus,
  writeRegistry,
  withRegistryLock,
} from "./dev-control.mjs";

const NOW = Date.parse("2026-12-28T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const holder = { owner: "lead", run: "2026-12-28-control", now: NOW, ttlMs: HOUR };

function withTempRegistry(fn) {
  const dir = mkdtempSync(join(tmpdir(), "noname-control-"));
  try {
    return fn(join(dir, "leases.json"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("one active lease holder; a second owner is refused until an explicit handoff", () => {
  const registry = emptyRegistry();
  const lease = acquireLease(registry, "environment", holder);
  assert.equal(lease.owner, "lead");
  assert.equal(lease.generation, 1);
  assert.throws(
    () => acquireLease(registry, "environment", { ...holder, owner: "other" }),
    /held by lead/,
  );
  assert.equal(acquireLease(registry, "environment", holder).generation, 1);
});

test("a lease is authoritative past its expiry; only force increments the generation", () => {
  const registry = emptyRegistry();
  acquireLease(registry, "environment", holder);
  const later = NOW + HOUR + 1;
  assert.equal(leaseIsFresh(registry.leases.environment, later), false);
  assert.throws(
    () => acquireLease(registry, "environment", { ...holder, owner: "other", now: later }),
    /held by lead/,
  );
  const takeover = acquireLease(registry, "environment", {
    ...holder,
    owner: "other",
    force: true,
    now: later,
  });
  assert.equal(takeover.owner, "other");
  assert.equal(takeover.generation, 2);
});

test("renew extends the same lease; release needs the holder", () => {
  const registry = emptyRegistry();
  acquireLease(registry, "environment", holder);
  const renewed = renewLease(registry, "environment", { ...holder, now: NOW + 10_000 });
  assert.equal(renewed.generation, 1);
  assert.equal(Date.parse(renewed.expiresAt), NOW + HOUR + 10_000);
  assert.throws(
    () => releaseLease(registry, "environment", { ...holder, owner: "other" }),
    /held by lead/,
  );
  releaseLease(registry, "environment", holder);
  assert.equal(registry.leases.environment, undefined);
  acquireLease(registry, "environment", holder);
  const staleRenew = renewLease(registry, "environment", { ...holder, now: NOW + 2 * HOUR });
  assert.equal(staleRenew.generation, 2);
});

test("force takeover is explicit and fences the old generation", () => {
  const registry = emptyRegistry();
  acquireLease(registry, "environment", holder);
  const takeover = acquireLease(registry, "environment", {
    ...holder,
    owner: "other",
    force: true,
    now: NOW + 1_000,
  });
  assert.equal(takeover.generation, 2);
  assert.throws(() => releaseLease(registry, "environment", holder), /held by other/);
});

test("releasing a lease does not reset its generation", () => {
  const registry = emptyRegistry();
  acquireLease(registry, "environment", holder);
  releaseLease(registry, "environment", holder);
  const reacquired = acquireLease(registry, "environment", {
    ...holder,
    owner: "other",
    run: "run-b",
  });
  assert.equal(reacquired.generation, 2);
  assert.equal(registry.generations.environment, 2);
});

test("registry round-trips atomically and ignores missing state", () => {
  withTempRegistry((file) => {
    assert.deepEqual(readRegistry(file), emptyRegistry());
    const registry = readRegistry(file);
    acquireLease(registry, "integration", holder);
    writeRegistry(file, registry);
    const loaded = readRegistry(file);
    assert.equal(loaded.leases.integration.owner, "lead");
    assert.equal(loaded.leases.integration.run, holder.run);
  });
});

test("the registry lock refuses a concurrent writer and releases after errors", () => {
  withTempRegistry((file) => {
    withRegistryLock(file, () => {
      assert.throws(
        () => withRegistryLock(file, () => "never", { timeoutMs: 30, staleMs: 10_000 }),
        /timed out/,
      );
    });
    assert.equal(
      withRegistryLock(file, () => "next writer"),
      "next writer",
    );
  });
});

test("an old abandoned registry lock is recovered once its stale threshold passes", () => {
  withTempRegistry((file) => {
    const lockDir = `${file}.lock`;
    mkdirSync(lockDir, { recursive: true });
    const old = new Date(Date.now() - 60_000);
    utimesSync(lockDir, old, old);
    assert.equal(
      withRegistryLock(file, () => "recovered", { timeoutMs: 100, staleMs: 1 }),
      "recovered",
    );
  });
});

test("worktree pool caps at three active lanes and releases only explicitly", () => {
  const registry = emptyRegistry();
  for (let i = 1; i <= WORKTREE_CAP; i += 1) {
    acquireWorktree(registry, {
      lane: `L${i}`,
      path: `C:/Workspace/noname-lane-${i}`,
      branch: `lane/L${i}`,
      ...holder,
    });
  }
  assert.equal(activeWorktreeLeases(registry).length, WORKTREE_CAP);
  assert.throws(
    () =>
      acquireWorktree(registry, {
        lane: "L4",
        path: "C:/Workspace/noname-lane-4",
        branch: "lane/L4",
        ...holder,
      }),
    /worktree cap is 3/,
  );
  releaseWorktree(registry, "L1", holder);
  assert.doesNotThrow(() =>
    acquireWorktree(registry, {
      lane: "L4",
      path: "C:/Workspace/noname-lane-4",
      branch: "lane/L4",
      ...holder,
    }),
  );
  assert.equal(worktreeStatus(registry).activeCount, WORKTREE_CAP);
});

test("worktree lease cannot share a path or branch and survives time", () => {
  const registry = emptyRegistry();
  acquireWorktree(registry, {
    lane: "L1",
    path: "C:/Workspace/noname-lane-1",
    branch: "lane/L1",
    ...holder,
  });
  assert.throws(
    () =>
      acquireWorktree(registry, {
        lane: "L2",
        path: "C:/Workspace/noname-lane-1",
        branch: "lane/L2",
        ...holder,
      }),
    /already leased/,
  );
  for (let i = 2; i <= WORKTREE_CAP; i += 1) {
    acquireWorktree(registry, {
      lane: `L${i}`,
      path: `C:/Workspace/noname-lane-${i}`,
      branch: `lane/L${i}`,
      ...holder,
    });
  }
  const later = NOW + 10 * HOUR;
  assert.equal(activeWorktreeLeases(registry, later).length, WORKTREE_CAP);
  assert.throws(
    () =>
      acquireWorktree(registry, {
        lane: "L4",
        path: "C:/Workspace/noname-lane-4",
        branch: "lane/L4",
        ...holder,
        now: later,
      }),
    /worktree cap is 3/,
  );
});

test("database reset drops only the app schemas, in order", async () => {
  const queries = [];
  const sql = (strings, ...values) => {
    queries.push({ text: strings.join("?"), values });
    return Promise.resolve();
  };
  await resetDatabaseSchemas(sql);
  assert.deepEqual(
    queries.map((query) => query.text),
    [
      "DROP SCHEMA IF EXISTS drizzle CASCADE",
      "DROP SCHEMA IF EXISTS public CASCADE",
      "CREATE SCHEMA public",
    ],
  );
});

test("database target hides credentials and exposes the allowlist name", () => {
  const url = "postgres://noname:secret@192.168.2.16:30432/app?sslmode=disable";
  assert.equal(databaseTarget(url), "postgres://192.168.2.16:30432/app");
  assert.equal(databaseName(url), "app");
});

test("main worktree parsing picks the first porcelain worktree record", () => {
  const porcelain =
    "worktree C:/Workspace/noname\nHEAD e0dfa1eb\n\nworktree C:/Workspace/noname-lane-L61\n";
  assert.equal(parseMainWorktree(porcelain, "fallback"), "C:/Workspace/noname");
  assert.equal(parseMainWorktree("", "fallback"), "fallback");
  assert.deepEqual(parseWorktreePaths(porcelain), [
    "C:/Workspace/noname",
    "C:/Workspace/noname-lane-L61",
  ]);
});
