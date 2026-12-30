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
  claimWalks,
  completeWalks,
  databaseName,
  databaseTarget,
  emptyWalks,
  emptyRegistry,
  leaseIsFresh,
  parseMainWorktree,
  parseWorktreePaths,
  readRegistry,
  readWalks,
  releaseLease,
  releaseWorktree,
  renderWalkDoc,
  requestWalk,
  renewLease,
  resetDatabaseSchemas,
  walkDate,
  worktreeStatus,
  wranglerConfigEnv,
  writeRegistry,
  writeWalks,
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

test("wrangler dev registry and logs default under the run dir", () => {
  const runDir = join("C:", "repo", ".dsh", "run");
  assert.deepEqual(wranglerConfigEnv(runDir, {}), {
    WRANGLER_REGISTRY_PATH: join(runDir, "wrangler", "registry"),
    WRANGLER_LOG_PATH: join(runDir, "wrangler", "logs"),
  });
  assert.deepEqual(
    wranglerConfigEnv(runDir, {
      WRANGLER_REGISTRY_PATH: "/custom/registry",
      WRANGLER_LOG_PATH: "/custom/logs",
    }),
    {
      WRANGLER_REGISTRY_PATH: "/custom/registry",
      WRANGLER_LOG_PATH: "/custom/logs",
    },
  );
  assert.deepEqual(wranglerConfigEnv(runDir, { WRANGLER_REGISTRY_PATH: "  " }), {
    WRANGLER_REGISTRY_PATH: join(runDir, "wrangler", "registry"),
    WRANGLER_LOG_PATH: join(runDir, "wrangler", "logs"),
  });
});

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

test("walk requests share one date and a combined claim groups them in one session", () => {
  const walks = emptyWalks();
  const first = requestWalk(walks, {
    row: "UX-1",
    what: "order dialog",
    surface: "admin/orders",
    needs: "API + edge + client",
    freshReset: false,
    owner: "lead",
    run: "run-a",
    requesterSessionId: "dsh-a",
    now: NOW,
  });
  const second = requestWalk(walks, {
    row: "UX-2",
    what: "flag detail",
    surface: "admin/flags",
    needs: "API + edge + client",
    owner: "lead",
    run: "run-b",
    now: NOW + 60_000,
  });
  assert.equal(first.id, "W-20261228-001");
  assert.equal(second.id, "W-20261228-002");
  assert.equal(first.date, "2026-12-28");
  assert.equal(second.date, "2026-12-28");
  const claimed = claimWalks(walks, [first.id, second.id], {
    owner: "lead",
    run: "run-a",
    session: "WS-20261228-001",
    executorSessionId: "dsh-walk",
    browserTabId: "tab11",
    stackSha: "abc123",
    stackGeneration: 2,
    now: NOW + 120_000,
  });
  assert.deepEqual(claimed.session.walkIds, [first.id, second.id]);
  assert.equal(claimed.walks[0].sessionId, "WS-20261228-001");
  const complete = completeWalks(walks, [first.id, second.id], {
    owner: "lead",
    run: "run-a",
    session: "WS-20261228-001",
    result: "passed",
    evidence: "docs/2026-12-28/WALK-COMBINED.md",
    now: NOW + 180_000,
  });
  assert.equal(complete.session.status, "completed");
  assert.equal(complete.session.result, "passed");
  const doc = renderWalkDoc(walks, { now: NOW + 180_000 });
  assert.match(doc, /W-20261228-001/);
  assert.match(doc, /W-20261228-002/);
  assert.match(doc, /WS-20261228-001/);
  assert.match(doc, /tab11/);
  assert.match(doc, /WALK-COMBINED\.md/);
});

test("fresh-reset walks cannot be claimed or passed without the actual reset", () => {
  const walks = emptyWalks();
  const entry = requestWalk(walks, {
    row: "UX-3",
    what: "fresh seed",
    surface: "admin",
    needs: "stack",
    freshReset: true,
    owner: "lead",
    run: "run-a",
    now: NOW,
  });
  assert.throws(
    () => claimWalks(walks, [entry.id], { owner: "lead", run: "run-a", session: "WS-1" }),
    /fresh reset/,
  );
  claimWalks(walks, [entry.id], {
    owner: "lead",
    run: "run-a",
    session: "WS-1",
    freshResetActual: true,
  });
  assert.throws(
    () =>
      completeWalks(walks, [entry.id], {
        owner: "lead",
        run: "run-a",
        session: "WS-1",
        result: "passed",
        evidence: "docs/2026-12-28/WALK-FRESH.md",
        freshResetActual: false,
      }),
    /fresh-reset-actual/,
  );
  const done = completeWalks(walks, [entry.id], {
    owner: "lead",
    run: "run-a",
    session: "WS-1",
    result: "passed",
    evidence: "docs/2026-12-28/WALK-FRESH.md",
  });
  assert.equal(done.walks[0].status, "passed");
});

test("walk completion requires the claiming session and a valid result", () => {
  const walks = emptyWalks();
  const entry = requestWalk(walks, {
    row: "UX-4",
    what: "session fence",
    surface: "admin",
    needs: "stack",
    owner: "lead",
    run: "run-a",
    now: NOW,
  });
  claimWalks(walks, [entry.id], { owner: "lead", run: "run-a", session: "WS-A" });
  assert.throws(
    () =>
      completeWalks(walks, [entry.id], {
        owner: "lead",
        run: "run-a",
        session: "WS-B",
        result: "passed",
        evidence: "e.md",
      }),
    /unknown session|claimed by session/,
  );
  assert.throws(
    () =>
      completeWalks(walks, [entry.id], {
        owner: "lead",
        run: "run-a",
        session: "WS-A",
        result: "pass",
        evidence: "e.md",
      }),
    /--result/,
  );
});

test("walk date uses the repository local calendar date", () => {
  assert.equal(walkDate(Date.parse("2026-12-29T03:00:00Z")), "2026-12-28");
  assert.equal(walkDate(NOW), "2026-12-28");
});

test("walk queue state persists with its counters", () => {
  withTempRegistry((file) => {
    const walks = emptyWalks();
    const entry = requestWalk(walks, {
      row: "UX-5",
      what: "persist",
      surface: "admin",
      needs: "stack",
      owner: "lead",
      run: "run-a",
      now: NOW,
    });
    writeWalks(file, walks);
    const loaded = readWalks(file);
    assert.equal(loaded.walks[entry.id].what, "persist");
    assert.equal(loaded.nextId, walks.nextId);
  });
});
