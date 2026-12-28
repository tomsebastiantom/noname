import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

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
  "CLI requires explicit identity for mutations and honours the host lease",
  { timeout: 30_000 },
  async () => {
    await withTempHost(({ run }) => {
      const missing = run(["lease", "acquire", "both"]);
      assert.equal(missing.status, 1);
      assert.match(missing.stderr, /--owner|--run|identity/);

      const acquired = run([
        "lease",
        "acquire",
        "both",
        "--owner",
        "lead",
        "--run",
        "run-a",
        "--ttl",
        "5",
        "--json",
      ]);
      assert.equal(acquired.status, 0, acquired.stderr);
      const payload = JSON.parse(acquired.stdout);
      assert.equal(payload.leases.environment.generation, 1);
      assert.equal(payload.leases.integration.generation, 1);

      const wrongGeneration = run([
        "lease",
        "acquire",
        "environment",
        "--owner",
        "lead",
        "--run",
        "run-a",
        "--generation",
        "9",
        "--json",
      ]);
      assert.equal(wrongGeneration.status, 1);
      assert.match(wrongGeneration.stderr, /generation/);

      const refused = run([
        "lease",
        "acquire",
        "both",
        "--owner",
        "other",
        "--run",
        "run-b",
        "--json",
      ]);
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /held by lead/);

      const checked = run([
        "lease",
        "check",
        "both",
        "--owner",
        "lead",
        "--run",
        "run-a",
        "--json",
      ]);
      assert.equal(checked.status, 0, checked.stderr);
      assert.equal(JSON.parse(checked.stdout).ok, true);

      const wrongOwner = run([
        "lease",
        "check",
        "both",
        "--owner",
        "other",
        "--run",
        "run-b",
        "--json",
      ]);
      assert.equal(wrongOwner.status, 1);
      assert.equal(JSON.parse(wrongOwner.stdout).ok, false);
    });
  },
);

test(
  "CLI rejects unknown resources and options instead of falling back to both",
  { timeout: 30_000 },
  async () => {
    await withTempHost(({ run }) => {
      const badResource = run(["lease", "acquire", "typo", "--owner", "lead", "--run", "run-a"]);
      assert.equal(badResource.status, 1);
      assert.match(badResource.stderr, /unknown lease resource/);

      const badOption = run(["lease", "status", "--owen", "lead"]);
      assert.equal(badOption.status, 1);
      assert.match(badOption.stderr, /unknown option/);

      const primary = run([
        "worktree",
        "acquire",
        "L1",
        "--path",
        ROOT,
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
  "CLI refuses stop/reset when the caller does not hold the environment lease",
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
