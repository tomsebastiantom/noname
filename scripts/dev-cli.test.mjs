import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { acquireLease, emptyRegistry, readRegistry, writeRegistry } from "./dev-control.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BUN = process.versions.bun ? process.execPath : "bun";

async function withTempHost(fn) {
  const dir = mkdtempSync(join(tmpdir(), "noname-cli-"));
  const env = {
    ...process.env,
    NONAME_CONTROL_DIR: join(dir, "control"),
    NONAME_RUN_DIR: join(dir, "run"),
    NONAME_CURRENT_RUN_FILE: join(dir, "current-run"),
    NONAME_WALK_FILE: join(dir, "walks.json"),
    NONAME_WALK_DOC: join(dir, "LIVE-WALKS.md"),
  };
  delete env.NONAME_OWNER;
  delete env.NONAME_RUN_ID;
  delete env.NONAME_LEASE_GENERATION;
  const run = (args, extraEnv = {}) =>
    spawnSync(BUN, ["scripts/dev.mjs", ...args], {
      cwd: ROOT,
      env: { ...env, ...extraEnv },
      encoding: "utf8",
    });
  try {
    return await fn({ run, env, dir });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test(
  "CLI status reports service-owned host state and rejects unknown options",
  { timeout: 30_000 },
  async () => {
    await withTempHost(({ run, env }) => {
      const controlFile = join(env.NONAME_CONTROL_DIR, "leases.json");
      const registry = emptyRegistry();
      acquireLease(registry, "environment", {
        owner: "lead-service",
        run: "host",
        ttlMs: 300_000,
      });
      acquireLease(registry, "integration", {
        owner: "lead-service",
        run: "host",
        ttlMs: 300_000,
      });
      writeRegistry(controlFile, registry);
      assert.equal(readRegistry(controlFile).leases.environment.owner, "lead-service");

      const status = run(["status", "--json"]);
      assert.equal(status.status, 0, status.stderr);
      const payload = JSON.parse(status.stdout);
      assert.equal(payload.leases.environment.owner, "lead-service");
      assert.equal(payload.leases.integration.owner, "lead-service");
    });
  },
);

test(
  "CLI rejects unknown options and the primary checkout as a lane",
  { timeout: 30_000 },
  async () => {
    await withTempHost(({ run }) => {
      const badOption = run(["status", "--owen", "lead"]);
      assert.equal(badOption.status, 1);
      assert.match(badOption.stderr, /unknown option/);

      // Tests may run from the primary checkout OR a linked lane/gate worktree. Resolve the
      // primary checkout from git's worktree list instead of assuming this test's root is it.
      const list = spawnSync("git", ["-C", ROOT, "worktree", "list", "--porcelain"], {
        encoding: "utf8",
      });
      assert.equal(list.status, 0, list.stderr);
      const primaryLine = list.stdout.split(/\r?\n/).find((line) => line.startsWith("worktree "));
      assert.ok(primaryLine, "git worktree list must name the primary checkout");
      const primaryPath = primaryLine.slice("worktree ".length);

      const primary = run([
        "worktree",
        "acquire",
        "L1",
        "--path",
        primaryPath,
        "--branch",
        "main",
        "--owner",
        "lead",
        "--run",
        "run-a",
      ]);
      assert.equal(primary.status, 1);
      assert.match(primary.stderr, /primary|linked git worktree/);
    });
  },
);

test(
  "CLI refuses stop/reset when the caller does not own the stack",
  { timeout: 30_000 },
  async () => {
    await withTempHost(({ run }) => {
      const stop = run(["stop", "--owner", "other", "--run", "run-b", "--json"]);
      assert.equal(stop.status, 1);
      assert.match(stop.stderr, /not held|held/);

      const reset = run(["reset", "--yes", "--owner", "other", "--run", "run-b", "--json"], {
        DATABASE_URL: "postgres://user:pass@127.0.0.1:1/app",
      });
      assert.equal(reset.status, 1);
      assert.match(reset.stderr, /not held|held/);

      const noYes = run(["reset", "--owner", "lead", "--run", "run-a"]);
      assert.equal(noYes.status, 1);
      assert.match(noYes.stderr, /--yes|destructive/);
    });
  },
);

test(
  "failed --no-kill start leaves the existing stack state untouched",
  { timeout: 30_000 },
  async () => {
    const server = net.createServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    try {
      await withTempHost(({ run, env }) => {
        const runDir = env.NONAME_RUN_DIR;
        mkdirSync(runDir, { recursive: true });
        const controlFile = join(env.NONAME_CONTROL_DIR, "leases.json");
        const registry = emptyRegistry();
        acquireLease(registry, "environment", {
          owner: "lead",
          run: "run-a",
          ttlMs: 300_000,
        });
        writeRegistry(controlFile, registry);
        const stack = '{\n  "state": "running",\n  "generation": 9\n}\n';
        writeFileSync(join(runDir, "stack.json"), stack);
        writeFileSync(join(runDir, "dev-stack.pid"), "12345");
        const result = run(
          ["start", "--no-kill", "--only", "api", "--owner", "lead", "--run", "run-a", "--json"],
          { PORT: String(port) },
        );
        assert.equal(result.status, 1);
        assert.equal(readFileSync(join(runDir, "stack.json"), "utf8"), stack);
        assert.equal(readFileSync(join(runDir, "dev-stack.pid"), "utf8"), "12345");
      });
      assert.equal(server.listening, true, "the test listener was not killed");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  },
);

test(
  "CLI walk request/list writes the common document without needing the stack",
  { timeout: 30_000 },
  async () => {
    await withTempHost(({ run, env }) => {
      const requested = run([
        "walk",
        "request",
        "--row",
        "UX-1",
        "--what",
        "order dialog",
        "--surface",
        "admin/orders",
        "--needs",
        "API + edge + client",
        "--fresh-reset",
        "--requester-session",
        "dsh-a",
        "--owner",
        "lead",
        "--run",
        "run-a",
        "--json",
      ]);
      assert.equal(requested.status, 0, requested.stderr);
      const created = JSON.parse(requested.stdout);
      assert.match(created.id, /^W-\d{8}-\d{3}$/);
      assert.equal(created.freshReset, true);
      assert.equal(created.status, "requested");
      const doc = readFileSync(env.NONAME_WALK_DOC, "utf8");
      assert.match(doc, new RegExp(created.id));
      assert.match(doc, /order dialog/);

      const listed = run(["walk", "list", "--json"]);
      assert.equal(listed.status, 0, listed.stderr);
      const payload = JSON.parse(listed.stdout);
      assert.equal(payload.walks[created.id].row, "UX-1");

      const missing = run([
        "walk",
        "request",
        "--row",
        "UX-2",
        "--owner",
        "lead",
        "--run",
        "run-a",
      ]);
      assert.equal(missing.status, 1);
      assert.match(missing.stderr, /what is required/);
    });
  },
);
