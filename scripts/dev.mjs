#!/usr/bin/env node
/**
 * Deterministic local stack controller for the Noname dev loop.
 *
 * Why this exists: three terminals in prose produced three recurring failures — a stale process still
 * holding the API/edge/client ports ("restart again"), an API that needs ~2 minutes to boot while the
 * browser is already open ("Error: HTTP 400"), and no single place that says "the stack is ready". This
 * script frees the ports by port (not by process name), starts the three dev servers, waits for real
 * health, and prints one ready line. It owns exactly one infra act: the ClickHouse schema step, because
 * a local stack has no deploy Job to run it and a fresh clone otherwise loses analytics silently.
 *
 * Usage:
 *   bun run dev:stack                       foreground: free ports, start, wait, stay attached
 *   bun run env start|ensure                detached manager: returns when ready, leaves the stack running
 *   bun run env status [--json]             leases, stack generation/SHA, pids and readiness
 *   bun run env stop|restart                stop or replace the stack (environment lease required)
 *   bun run env reset --yes [--dry-run]     drop the app schemas, migrate and seed (environment lease required)
 *   bun run env lease status|acquire|renew|release
 *   bun run env worktree status|acquire|release
 *
 * Multiple leads share this host through two leases in `.dsh/control/leases.json`: one integration
 * holder and one environment holder. Only the environment holder may start/stop/restart/reset the
 * stack. Run-scoped coordinator state remains evidence, not a lock.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnvFile } from "dotenv";
import {
  DEFAULT_LEASE_TTL_MS,
  LEASE_RESOURCES,
  acquireLease,
  acquireWorktree,
  databaseName,
  databaseTarget,
  claimWalks,
  completeWalks,
  leaseIsActive,
  leaseIsFresh,
  leaseView,
  parseMainWorktree,
  parseWorktreePaths,
  readWalks,
  readRegistry,
  renderWalkDoc,
  requestWalk,
  releaseLease,
  releaseWorktree,
  renewLease,
  resetDatabaseSchemas,
  worktreeStatus,
  wranglerConfigEnv,
  writeWalks,
  writeRegistry,
  withRegistryLock,
} from "./dev-control.mjs";

const SCRIPT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
function resolveHostRoot(root) {
  const result = spawnSync("git", ["-C", root, "worktree", "list", "--porcelain"], {
    encoding: "utf8",
  });
  return result.status === 0 ? parseMainWorktree(result.stdout, root) : root;
}
// The machine-wide control state belongs to the primary checkout, not a lane worktree. Every
// `bun run env ...` therefore reads/writes the same host registry and runs the stack from main.
const ROOT = resolveHostRoot(SCRIPT_ROOT);
const IS_WIN = process.platform === "win32";
const BUN = process.versions.bun ? process.execPath : "bun";

// The repo `.env` is the one place a developer keeps local addresses (database, ClickHouse, Jaeger, the edge). Read it
// here so the children inherit those values instead of each script growing its own defaults. Values already exported
// in the shell win, which is how you override one for a single run.
loadEnvFile({ path: join(ROOT, ".env"), quiet: true });

// The API port is `.env`'s PORT. Windows reserves moving 1,000-port blocks at boot, so the port is configuration,
// not a hardcoded constant. The edge gets the same value via `--var API_ORIGIN` below.
const API_PORT = Number(process.env.PORT) || 3100;
const PORTS = { api: API_PORT, edge: 8787, client: 5173 };
const READY = {
  api: `http://127.0.0.1:${API_PORT}/ready`,
  edge: "http://127.0.0.1:8787/ready",
};
const RUN_DIR = process.env.NONAME_RUN_DIR
  ? resolve(ROOT, process.env.NONAME_RUN_DIR)
  : join(ROOT, ".dsh", "run");
const SERVICES = {
  // One process runs API + workers + scheduler locally; the gate defaults off, so the stack opts in here.
  api: {
    args: ["--filter", "@noname/server", "dev"],
    env: { PORT: String(API_PORT), RUN_WORKERS: "true" },
  },
  edge: {
    args: [
      "--filter",
      "@noname/workers",
      "dev",
      "--var",
      `API_ORIGIN:http://127.0.0.1:${API_PORT}`,
    ],
    env: wranglerConfigEnv(RUN_DIR, process.env),
  },
  client: {
    args: ["--filter", "@noname/client", "dev"],
    env: {
      // Trace links are build-time configuration (`JAEGER_UI_URL`, baked by rspack). Dev takes it from the `.env`
      // above — the same file that already carries the Jaeger query URL — so a laptop needs no extra export. Empty
      // is meaningful: the links then do not render, and nothing falls back to a developer's localhost.
      JAEGER_UI_URL: process.env.JAEGER_UI_URL ?? process.env.JAEGER_QUERY_URL ?? "",
    },
  },
};

const CONTROL_DIR = process.env.NONAME_CONTROL_DIR
  ? resolve(ROOT, process.env.NONAME_CONTROL_DIR)
  : join(ROOT, ".dsh", "control");
const CONTROL_FILE = join(CONTROL_DIR, "leases.json");
const STACK_FILE = join(RUN_DIR, "stack.json");
const PID_FILE = join(RUN_DIR, "dev-stack.pid");
const LOG_FILE = join(RUN_DIR, "dev-stack.log");
const CURRENT_RUN_FILE = process.env.NONAME_CURRENT_RUN_FILE
  ? resolve(ROOT, process.env.NONAME_CURRENT_RUN_FILE)
  : join(ROOT, ".dsh", "current-run");
const WALKS_FILE = process.env.NONAME_WALK_FILE
  ? resolve(ROOT, process.env.NONAME_WALK_FILE)
  : join(CONTROL_DIR, "walks.json");
const WALK_DOC_FILE = process.env.NONAME_WALK_DOC
  ? resolve(ROOT, process.env.NONAME_WALK_DOC)
  : join(ROOT, "docs", "progress", "LIVE-WALKS.md");

const KNOWN_COMMANDS = new Set([
  "start",
  "up",
  "ensure",
  "status",
  "stop",
  "restart",
  "reset",
  "lease",
  "worktree",
  "walk",
  "__supervise",
]);
const rawArgs = process.argv.slice(2);
let command = "start";
let explicitCommand = false;
if (rawArgs[0] && !rawArgs[0].startsWith("-")) {
  if (!KNOWN_COMMANDS.has(rawArgs[0])) {
    console.error(`unknown command "${rawArgs[0]}" — run \`bun scripts/dev.mjs --help\``);
    process.exit(1);
  }
  command = rawArgs[0];
  explicitCommand = true;
}
const argv = explicitCommand ? rawArgs.slice(1) : rawArgs;
const flag = (name) => argv.includes(name);
const value = (name, fallback) => {
  const i = argv.indexOf(name);
  if (i < 0) return fallback;
  const next = argv[i + 1];
  if (next === undefined || next.startsWith("--")) {
    throw new Error(`${name} requires a value`);
  }
  return next;
};
const jsonOutput = flag("--json");

if (flag("--help") || flag("-h")) {
  console.log(`usage: bun scripts/dev.mjs <command> [options]

  (no command)             foreground stack: free ports, start api → edge → client, keep logs attached
  start | up               detached: start or replace the stack, return when it is ready
  ensure                   detached: start only when the stack is not already healthy
  status [--json]          leases, worktrees, stack generation/SHA, pids, readiness
  stop [--json]            stop the stack (environment lease required)
  restart [--json]         stop then start (environment lease required)
  reset [--yes] [--dry-run] drop public+drizzle schemas, migrate, seed (environment lease required)
  lease status [--json]    show integration + environment leases
  lease check [environment|integration|both] [--owner X] [--run R] [--generation N]
  lease check exit 0 only when the named lease is held by the caller
  lease acquire [environment|integration|both] [--owner X] [--run R] [--ttl minutes] [--force]
  lease renew [environment|integration|both] [--owner X] [--run R] [--ttl minutes]
  lease release [environment|integration|both] [--owner X] [--run R]
  worktree status [--json] show the 3-slot pool and active lane reservations
  worktree acquire <lane> --path <dir> --branch <branch> [--owner X] [--run R] [--force]
  worktree release <lane> [--owner X] [--run R]
  walk request --row R --what T --surface S --needs N [--fresh-reset] [--requester-session D] --owner X --run R
  walk list [--json] | walk status <id> [--json] | walk session <session-id> [--json]
  walk claim <id>[,<id>] [--session WS] [--browser-tab T] [--executor-session D] [--fresh-reset-actual] --owner X --run R
  walk complete <id>[,<id>] --result passed|failed|blocked --evidence <path> --session WS [--fresh-reset-actual] --owner X --run R
  walk doc                 regenerate docs/progress/LIVE-WALKS.md

start options: --only <api,edge,client> --parallel --timeout <sec> --no-kill --foreground --force --ttl <min>
   --foreground keeps logs attached; --force takes the environment lease explicitly.
Mutating commands require --owner and --run (or NONAME_OWNER and NONAME_RUN_ID); no implicit shared identity.
The lease generation fences stale stack supervisors; pass --generation when the command should be pinned.

The launcher owns exactly one infra act: 'bun run clickhouse:migrate' before the API starts.
State lives in .dsh/run/stack.json, .dsh/run/dev-stack.pid, .dsh/run/dev-stack.log and
.dsh/control/leases.json (all untracked machine state).`);
  process.exit(0);
}

const ALLOWED_OPTIONS = new Set([
  "--help",
  "-h",
  "--json",
  "--only",
  "--parallel",
  "--timeout",
  "--no-kill",
  "--foreground",
  "--force",
  "--owner",
  "--run",
  "--ttl",
  "--generation",
  "--yes",
  "--dry-run",
  "--path",
  "--branch",
  "--row",
  "--what",
  "--surface",
  "--needs",
  "--fresh-reset",
  "--fresh-reset-actual",
  "--requester-session",
  "--session",
  "--browser-tab",
  "--executor-session",
  "--result",
  "--evidence",
]);
for (const arg of argv) {
  if (arg.startsWith("-") && !ALLOWED_OPTIONS.has(arg)) {
    console.error(`unknown option "${arg}" — run \`bun scripts/dev.mjs --help\``);
    process.exit(1);
  }
}

const stdoutJson = (value) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
if (jsonOutput) {
  // Keep stdout parseable for agents: human progress and child output move to stderr.
  console.log = (...args) => console.error(...args);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function currentRunId() {
  try {
    const line = readFileSync(CURRENT_RUN_FILE, "utf8").trim();
    return line.split(/\s+/)[0] || null;
  } catch {
    return null;
  }
}

function actor() {
  const owner = value("--owner", process.env.NONAME_OWNER || null);
  const run = value("--run", process.env.NONAME_RUN_ID || null);
  if (!owner || !run) {
    throw new Error(
      "mutating commands require explicit identity: pass --owner <agent-id> --run <run-id> " +
        "or set NONAME_OWNER / NONAME_RUN_ID",
    );
  }
  return { owner, run };
}

function expectedLeaseGeneration() {
  const raw = value("--generation", process.env.NONAME_LEASE_GENERATION ?? null);
  if (raw === null) return null;
  const generation = Number(raw);
  if (!Number.isInteger(generation) || generation <= 0) {
    throw new Error("--generation expects a positive integer");
  }
  return generation;
}

function leaseTtlMs() {
  const raw = value("--ttl", null);
  if (raw === null) return DEFAULT_LEASE_TTL_MS;
  const minutes = Number(raw);
  if (!Number.isFinite(minutes) || minutes <= 0) {
    throw new Error("--ttl expects a positive number of minutes");
  }
  return minutes * 60_000;
}

function currentHead() {
  const result = spawnSync("git", ["rev-parse", "--short", "HEAD"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means it exists but is not ours to signal: still alive, still holding ports.
    return err.code === "EPERM";
  }
}

function currentLauncherPid() {
  try {
    const pid = Number(readFileSync(PID_FILE, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function previousRun() {
  const pid = currentLauncherPid();
  return pid && pid !== process.pid && pidAlive(pid) ? pid : null;
}

async function stopRun(pid) {
  if (!isLauncherImage(processImageName(pid))) {
    throw new Error(`refusing to stop pid ${pid}: it is not a verified bun/node launcher`);
  }
  console.log(`dev: taking over from a previous run (pid ${pid}) — stopping it first`);
  if (IS_WIN) spawnSync("taskkill", ["/PID", String(pid), "/F", "/T"], { stdio: "ignore" });
  else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
  const deadline = Date.now() + 10_000;
  while (pidAlive(pid) && Date.now() < deadline) await sleep(200);
}

function processImageName(pid) {
  if (IS_WIN) {
    const out = spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], {
      encoding: "utf8",
    });
    if (out.error || out.status !== 0) return null;
    const line = (out.stdout ?? "").split(/\r?\n/).find((entry) => entry.includes(`"${pid}"`));
    return line?.match(/^"([^"]+)"/)?.[1]?.toLowerCase() ?? null;
  }
  const out = spawnSync("ps", ["-p", String(pid), "-o", "comm="], { encoding: "utf8" });
  return out.status === 0 ? out.stdout.trim().toLowerCase() || null : null;
}

function isLauncherImage(name) {
  return Boolean(name) && /^(?:.*\/)?(?:bun|node)(?:\.exe)?$/.test(name);
}

function isStackServiceImage(name) {
  return (
    Boolean(name) && /^(?:.*\/)?(?:bun|bunx|node|workerd|wrangler|rspack)(?:\.exe)?$/.test(name)
  );
}

/** PIDs listening on a TCP port, cross-platform, without extra dependencies. */
function listeners(port) {
  if (IS_WIN) {
    const out = spawnSync("netstat", ["-ano", "-p", "tcp"], { encoding: "utf8" });
    if (out.error || out.status !== 0) {
      throw new Error(`cannot inspect listeners on port ${port}: netstat failed`);
    }
    const pids = new Set();
    for (const line of (out.stdout ?? "").split(/\r?\n/)) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 5) continue;
      const [, local, , state, pid] = cols;
      if (state === "LISTENING" && local.endsWith(`:${port}`)) pids.add(Number(pid));
    }
    return [...pids].filter((n) => Number.isInteger(n) && n > 0);
  }
  const out = spawnSync("lsof", ["-ti", `tcp:${port}`], { encoding: "utf8" });
  if (out.error) throw new Error(`cannot inspect listeners on port ${port}: lsof failed`);
  if (out.status !== 0 && out.status !== 1) {
    throw new Error(`cannot inspect listeners on port ${port}: lsof exited ${out.status}`);
  }
  return (out.stdout ?? "")
    .split(/\s+/)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
}

function free(port, label, noKill, allowedPids) {
  const pids = listeners(port);
  if (pids.length === 0) return true;
  if (noKill) {
    console.error(
      `[${label}] port ${port} is held by pid ${pids.join(", ")} and --no-kill was given`,
    );
    return false;
  }
  for (const pid of pids) {
    if (allowedPids && !allowedPids.has(pid)) {
      throw new Error(
        `[${label}] port ${port} is held by pid ${pid}, which is not part of the recorded stack; refusing to kill it`,
      );
    }
    const image = processImageName(pid);
    if (!isStackServiceImage(image)) {
      throw new Error(
        `[${label}] port ${port} is held by unverified pid ${pid} (${image ?? "unknown process"}); refusing to kill it`,
      );
    }
    console.log(`[${label}] freeing port ${port} (pid ${pid})`);
    const killed = IS_WIN
      ? spawnSync("taskkill", ["/PID", String(pid), "/F", "/T"], { stdio: "ignore" })
      : spawnSync("kill", ["-9", String(pid)], { stdio: "ignore" });
    if (killed.error || killed.status !== 0) {
      throw new Error(`[${label}] failed to stop pid ${pid} holding port ${port}`);
    }
  }
  return true;
}

const portFree = (port) =>
  new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => resolve(true));
    socket.setTimeout(800, () => {
      socket.destroy();
      resolve(true);
    });
  });

const healthy = async (url, timeoutMs = 10_000) => {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
};

const clientBundleReady = async () => {
  try {
    const res = await fetch(`http://127.0.0.1:${PORTS.client}/main.js`, {
      signal: AbortSignal.timeout(2500),
      headers: { accept: "text/javascript, application/javascript, */*" },
    });
    const ok = res.ok && /javascript/i.test(res.headers.get("content-type") ?? "");
    await res.body?.cancel();
    return ok;
  } catch {
    return false;
  }
};

function readStackState() {
  try {
    return JSON.parse(readFileSync(STACK_FILE, "utf8"));
  } catch {
    return null;
  }
}

function writeStackState(state, options = {}) {
  mkdirSync(dirname(STACK_FILE), { recursive: true });
  if (options.checkOwner) {
    const current = readStackState();
    if (
      current &&
      (current.launcherPid !== state.launcherPid || current.generation !== state.generation)
    ) {
      return false;
    }
  }
  const temporary = `${STACK_FILE}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(temporary, STACK_FILE);
  return true;
}

function killVerifiedPids(pids) {
  for (const pid of pids) {
    const image = processImageName(pid);
    if (!isStackServiceImage(image)) {
      throw new Error(`refusing to kill unverified pid ${pid} (${image ?? "unknown process"})`);
    }
    const killed = IS_WIN
      ? spawnSync("taskkill", ["/PID", String(pid), "/F", "/T"], { stdio: "ignore" })
      : spawnSync("kill", ["-9", String(pid)], { stdio: "ignore" });
    if (killed.error || killed.status !== 0) {
      throw new Error(`failed to stop stack process pid ${pid}`);
    }
  }
}

async function waitForPortsFree(timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const held = PORTS_LIST.flatMap(([name, port]) =>
      listeners(port).map((pid) => ({ name, pid })),
    );
    if (held.length === 0) return [];
    if (Date.now() >= deadline) return held;
    await sleep(200);
  }
}

async function stopStack() {
  const launcherPid = currentLauncherPid();
  const stateBefore = readStackState();
  const knownPids = new Set(
    [launcherPid, ...(stateBefore?.pids ?? [])].filter((pid) => Number.isInteger(pid)),
  );
  const hadLauncher = Boolean(launcherPid && pidAlive(launcherPid));
  if (hadLauncher) {
    if (!isLauncherImage(processImageName(launcherPid))) {
      throw new Error(
        `refusing to stop pid ${launcherPid}: it is not a verified bun/node launcher`,
      );
    }
    console.log(`dev: stopping stack launcher pid ${launcherPid}`);
    let killed;
    if (IS_WIN) {
      killed = spawnSync("taskkill", ["/PID", String(launcherPid), "/F", "/T"], {
        stdio: "ignore",
      });
    } else {
      try {
        process.kill(launcherPid, "SIGTERM");
        killed = { status: 0 };
      } catch (error) {
        killed = { error, status: 1 };
      }
    }
    if (killed.error || killed.status !== 0) {
      throw new Error(`failed to stop stack launcher pid ${launcherPid}`);
    }
    const deadline = Date.now() + 10_000;
    while (pidAlive(launcherPid) && Date.now() < deadline) await sleep(200);
    if (pidAlive(launcherPid)) {
      throw new Error(`stack launcher pid ${launcherPid} is still alive after stop`);
    }
  }
  let leftover = await waitForPortsFree(10_000);
  const freedPorts = leftover.length > 0;
  if (leftover.length > 0) {
    const unowned = leftover.filter(({ pid }) => !knownPids.has(pid));
    if (unowned.length > 0) {
      throw new Error(
        `stack ports are still held by unowned processes: ${unowned.map(({ name, pid }) => `${name}:${pid}`).join(", ")}; refusing to kill them`,
      );
    }
    console.log(
      `dev: freeing leftover stack ports: ${leftover.map(({ name, pid }) => `${name}:${pid}`).join(", ")}`,
    );
    killVerifiedPids([...new Set(leftover.map(({ pid }) => pid))]);
    leftover = await waitForPortsFree(5_000);
    if (leftover.length > 0) {
      throw new Error(
        `stack ports did not become free: ${leftover.map(({ name, pid }) => `${name}:${pid}`).join(", ")}`,
      );
    }
  }
  try {
    if (!launcherPid || Number(readFileSync(PID_FILE, "utf8").trim()) === launcherPid) {
      rmSync(PID_FILE, { force: true });
    }
  } catch {
    /* already gone */
  }
  const state = readStackState();
  if (state) {
    writeStackState(
      {
        ...state,
        state: "stopped",
        healthy: false,
        stoppedAt: new Date().toISOString(),
        pids: [],
      },
      { checkOwner: true },
    );
  }
  return { launcherPid, hadLauncher, freedPorts };
}

const PORTS_LIST = Object.entries(PORTS);

async function collectStatus() {
  const now = Date.now();
  const registry = readRegistry(CONTROL_FILE);
  const stackState = readStackState();
  const launcherPid = currentLauncherPid();
  const launcherAlive = Boolean(launcherPid && pidAlive(launcherPid));
  const [api, edge, client] = await Promise.all([
    healthy(READY.api, 2500),
    healthy(READY.edge, 2500),
    clientBundleReady(),
  ]);
  const leases = {};
  for (const resource of LEASE_RESOURCES)
    leases[resource] = leaseView(registry.leases[resource], now);
  const declaredState = stackState?.state ?? null;
  const anyHealthy = api || edge || client;
  let state = declaredState;
  if (state === "running" || state === "starting") {
    if (!launcherAlive) state = "stale";
    else if (state === "running" && !anyHealthy) state = "stale";
  } else if (!state) {
    state = launcherAlive || anyHealthy ? "running-untracked" : "stopped";
  }
  return {
    now: new Date(now).toISOString(),
    controlFile: CONTROL_FILE,
    stackFile: STACK_FILE,
    logFile: LOG_FILE,
    currentRun: currentRunId(),
    leases,
    worktrees: worktreeStatus(registry),
    head: currentHead(),
    stack: {
      state,
      generation: stackState?.generation ?? null,
      sha: stackState?.sha ?? null,
      lease: stackState?.lease ?? null,
      startedAt: stackState?.startedAt ?? null,
      stoppedAt: stackState?.stoppedAt ?? null,
      error: stackState?.error ?? null,
      launcherPid,
      launcherAlive,
      pids: stackState?.pids ?? [],
      ports: PORTS,
      healthy: { api, edge, client },
    },
  };
}

function printStatus(status) {
  if (jsonOutput) {
    stdoutJson(status);
    return;
  }
  const lines = [];
  lines.push(`control: ${status.controlFile}`);
  lines.push(`current run: ${status.currentRun ?? "(none)"}`);
  lines.push("leases:");
  for (const resource of LEASE_RESOURCES) {
    const lease = status.leases[resource];
    lines.push(
      lease
        ? `  ${resource}: ${lease.owner} / ${lease.run} · gen ${lease.generation} · ${lease.fresh ? "ACTIVE" : "ACTIVE (stale)"} · expires ${lease.expiresAt}`
        : `  ${resource}: none`,
    );
  }
  lines.push(`worktrees: ${status.worktrees.activeCount}/${status.worktrees.cap} active`);
  for (const entry of status.worktrees.entries) {
    lines.push(
      `  ${entry.lane}: ${entry.path} (${entry.branch}) · ${entry.owner} / ${entry.run} · ACTIVE`,
    );
  }
  const stack = status.stack;
  lines.push(
    `stack: ${stack.state}${stack.generation != null ? ` · gen ${stack.generation}` : ""}${stack.sha ? ` · ${stack.sha}` : ""}${stack.startedAt ? ` · started ${stack.startedAt}` : ""}`,
  );
  lines.push(
    `  launcher: ${stack.launcherPid ?? "none"} (${stack.launcherAlive ? "alive" : "not running"}) · log ${LOG_FILE}`,
  );
  if (stack.lease) {
    lines.push(
      `  stack lease: ${stack.lease.owner} / ${stack.lease.run} · generation ${stack.lease.generation}`,
    );
  }
  lines.push(
    `  api ${stack.healthy.api ? "ready" : "down"} (${stack.ports.api}) · edge ${stack.healthy.edge ? "ready" : "down"} (${stack.ports.edge}) · client ${stack.healthy.client ? "ready" : "down"} (${stack.ports.client})`,
  );
  if (stack.error) lines.push(`  error: ${stack.error}`);
  console.log(lines.join("\n"));
}

function requireEnvironmentLease() {
  const { owner, run } = actor();
  const expectedGeneration = expectedLeaseGeneration();
  const registry = readRegistry(CONTROL_FILE);
  const lease = registry.leases.environment;
  if (!leaseIsActive(lease) || lease.owner !== owner || lease.run !== run) {
    const held = leaseIsActive(lease) ? `held by ${lease.owner} (run ${lease.run})` : "not held";
    throw new Error(
      `environment lease is ${held}; run \`bun run env lease acquire environment --owner ${owner} --run ${run}\` first`,
    );
  }
  if (expectedGeneration !== null && lease.generation !== expectedGeneration) {
    throw new Error(
      `environment lease generation is ${lease.generation}, expected ${expectedGeneration}; the lease was handed off`,
    );
  }
  assertPeerLeaseOwnership(registry, "environment", owner, run);
  return { owner, run, lease, registry };
}

function assertPeerLeaseOwnership(registry, resource, owner, run, allowPeerMismatch = false) {
  if (allowPeerMismatch) return;
  for (const other of LEASE_RESOURCES) {
    if (other === resource) continue;
    const lease = registry.leases[other];
    if (leaseIsActive(lease) && (lease.owner !== owner || lease.run !== run)) {
      throw new Error(
        `${other} lease is held by ${lease.owner} (run ${lease.run}); one lead must hold both leases — ` +
          "hand off or release both before taking one",
      );
    }
  }
}

function ensureEnvironmentLease(options = {}) {
  const { owner, run } = options.actor ?? actor();
  const ttlMs = options.ttlMs ?? leaseTtlMs();
  const force = options.force ?? false;
  const expectedGeneration = options.expectedGeneration ?? expectedLeaseGeneration();
  return withRegistryLock(CONTROL_FILE, () => {
    const registry = readRegistry(CONTROL_FILE);
    assertPeerLeaseOwnership(registry, "environment", owner, run);
    const existing = registry.leases.environment;
    if (expectedGeneration !== null && (!existing || existing.generation !== expectedGeneration)) {
      throw new Error(
        `environment lease generation is ${existing?.generation ?? "absent"}, expected ${expectedGeneration}; the lease was handed off`,
      );
    }
    const lease = acquireLease(registry, "environment", { owner, run, ttlMs, force });
    writeRegistry(CONTROL_FILE, registry);
    return lease;
  });
}

function renewEnvironmentLease(owner, run, generation, ttlMs) {
  return withRegistryLock(CONTROL_FILE, () => {
    const registry = readRegistry(CONTROL_FILE);
    const lease = registry.leases.environment;
    if (lease && lease.owner === owner && lease.run === run && lease.generation === generation) {
      renewLease(registry, "environment", { owner, run, ttlMs, now: Date.now() });
      writeRegistry(CONTROL_FILE, registry);
      return true;
    }
    return false;
  });
}

function releaseEnvironmentLeaseIfOwned(owner, run, generation) {
  try {
    return withRegistryLock(CONTROL_FILE, () => {
      const registry = readRegistry(CONTROL_FILE);
      const lease = registry.leases.environment;
      if (!lease || lease.owner !== owner || lease.run !== run || lease.generation !== generation) {
        return false;
      }
      releaseLease(registry, "environment", { owner, run });
      writeRegistry(CONTROL_FILE, registry);
      return true;
    });
  } catch {
    return false;
  }
}

function startOptions() {
  const only = value("--only", "api,edge,client")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  for (const name of only) {
    if (!PORTS[name]) throw new Error(`unknown target "${name}" — expected api, edge or client`);
  }
  const timeoutSec = Number(value("--timeout", "300"));
  if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) {
    throw new Error("--timeout expects a positive number of seconds");
  }
  return {
    only,
    parallel: flag("--parallel"),
    noKill: flag("--no-kill"),
    foreground: flag("--foreground"),
    timeoutSec,
  };
}

function migrateClickHouse() {
  const result = spawnSync(BUN, ["clickhouse:migrate"], {
    cwd: ROOT,
    stdio: "inherit",
  });
  if (result.status !== 0) {
    console.warn(
      "dev: ClickHouse schema not applied — analytics and session replay will be empty. " +
        "Start ClickHouse (noname-dev step 0) and run: bun run clickhouse:migrate",
    );
  }
}

const CLIENT_COMPILED_RE = /compiled successfully|compiled with \d+ warning/i;
const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

async function startForeground(
  options,
  leaseOwner,
  leaseRun,
  leaseGeneration,
  leaseTtlMs,
  autoAcquired,
) {
  const { only, parallel, noKill, timeoutSec } = options;
  const existingState = readStackState();
  const previous = noKill ? null : previousRun();
  const knownPids = new Set(
    [previous, ...(existingState?.pids ?? [])].filter((pid) => Number.isInteger(pid)),
  );
  if (previous !== null) await stopRun(previous);

  // Preflight before claiming the pid/state files: a --no-kill refusal or a port still held by
  // another service must never clobber the live stack's recorded owner.
  for (const name of only) {
    if (!free(PORTS[name], name, noKill, knownPids)) {
      throw new Error(`[${name}] port ${PORTS[name]} is held and --no-kill was given`);
    }
  }

  mkdirSync(RUN_DIR, { recursive: true });
  writeFileSync(PID_FILE, String(process.pid));
  const generation = (readStackState()?.generation ?? 0) + 1;
  const stackState = {
    state: "starting",
    generation,
    sha: currentHead(),
    startedAt: new Date().toISOString(),
    ports: PORTS,
    lease: { owner: leaseOwner, run: leaseRun, generation: leaseGeneration },
    launcherPid: process.pid,
    pids: [],
    healthy: false,
  };
  writeStackState(stackState);

  const children = [];
  const readyFlags = { clientCompiled: false };
  const exited = new Set();
  let ready = false;
  const heartbeatMs = Math.max(1000, Math.min(60_000, Math.floor(leaseTtlMs / 3)));
  const heartbeat = setInterval(() => {
    try {
      if (!renewEnvironmentLease(leaseOwner, leaseRun, leaseGeneration, leaseTtlMs)) {
        shutdown(1, "environment lease lost; stopping stack");
      }
    } catch (error) {
      console.warn(
        `dev: could not renew environment lease: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }, heartbeatMs);
  heartbeat.unref?.();

  function shutdown(code, error) {
    ready = false;
    clearInterval(heartbeat);
    if (code !== 0 && autoAcquired) {
      releaseEnvironmentLeaseIfOwned(leaseOwner, leaseRun, leaseGeneration);
    }
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          if (IS_WIN)
            spawnSync("taskkill", ["/PID", String(child.pid), "/F", "/T"], { stdio: "ignore" });
          else child.kill("SIGTERM");
        } catch {
          /* ignore */
        }
      }
    }
    writeStackState(
      {
        ...stackState,
        state: code === 0 ? "stopped" : "failed",
        healthy: false,
        stoppedAt: new Date().toISOString(),
        error: error ?? null,
        pids: [],
      },
      { checkOwner: true },
    );
    process.exit(code);
  }
  process.on("SIGINT", () => shutdown(0));
  process.on("SIGTERM", () => shutdown(0));
  process.on("exit", () => {
    try {
      if (Number(readFileSync(PID_FILE, "utf8").trim()) === process.pid)
        rmSync(PID_FILE, { force: true });
    } catch {
      /* another run owns it, or it is gone */
    }
  });

  function start(name) {
    const { args, env } = SERVICES[name];
    const child = spawn(BUN, args, {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const tag = `[${name}]`.padEnd(9);
    const relay = (stream, write) => {
      let buffer = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => {
        buffer += chunk;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (line.trim() === "") continue;
          if (name === "client" && CLIENT_COMPILED_RE.test(line.replace(ANSI_RE, ""))) {
            readyFlags.clientCompiled = true;
          }
          write(`${tag} ${line}`);
        }
      });
    };
    relay(child.stdout, (line) => console.log(line));
    relay(child.stderr, (line) => console.error(line));
    child.on("exit", (code, signal) => {
      exited.add(name);
      console.error(`${tag} exited (code=${code ?? "null"}${signal ? `, signal=${signal}` : ""})`);
      if (ready) shutdown(1, `${name} exited after readiness`);
    });
    children.push(child);
    return child;
  }

  const started = Date.now();
  console.log(
    `dev: targets ${only.join(", ")} · readiness timeout ${timeoutSec}s · mode ${parallel ? "parallel" : "staggered api → edge → client"} · lease ${leaseOwner}/${leaseRun} · generation ${generation}`,
  );

  if (only.includes("api")) migrateClickHouse();

  const startOne = async (name) => {
    const deadline = Date.now() + 5000;
    while (!(await portFree(PORTS[name])) && Date.now() < deadline) await sleep(150);
    if (!(await portFree(PORTS[name]))) {
      shutdown(1, `[${name}] port ${PORTS[name]} is still held before start`);
    }
    start(name);
    console.log(`[${name}] started (port ${PORTS[name]})`);
  };

  const readyFor = async (name) => {
    if (name === "client") return readyFlags.clientCompiled || (await clientBundleReady());
    return READY[name] ? healthy(READY[name]) : portFree(PORTS[name]).then((freeNow) => !freeNow);
  };

  const waitFor = async (names, deadline) => {
    const pending = new Set(names);
    while (pending.size > 0 && Date.now() < deadline) {
      for (const name of [...pending]) {
        if (exited.has(name)) shutdown(1, `${name} exited before becoming ready`);
      }
      for (const name of [...pending]) {
        if (await readyFor(name)) {
          pending.delete(name);
          console.log(`[${name}] ready in ${((Date.now() - started) / 1000).toFixed(1)}s`);
        }
      }
      if (pending.size > 0) await sleep(700);
    }
    return [...pending];
  };

  const DEPENDENCY_ORDER = ["api", "edge", "client"];
  const stagger = !parallel;
  const stages = stagger
    ? DEPENDENCY_ORDER.filter((name) => only.includes(name)).map((name) => [name])
    : [only];
  for (const stage of stages) {
    for (const name of stage) await startOne(name);
    const late = await waitFor(stage, Date.now() + timeoutSec * 1000);
    if (late.length > 0) shutdown(1, `not ready within ${timeoutSec}s: ${late.join(", ")}`);
  }

  for (const name of only) {
    if (exited.has(name)) shutdown(1, `${name} exited before the final readiness check`);
    if (!(await readyFor(name))) shutdown(1, `${name} was not ready at the final readiness check`);
  }
  ready = true;
  if (
    !writeStackState(
      {
        ...stackState,
        state: "running",
        healthy: true,
        readyAt: new Date().toISOString(),
        pids: children.map((child) => child.pid),
      },
      { checkOwner: true },
    )
  ) {
    shutdown(1, "stack state was claimed by a newer supervisor");
  }

  console.log("");
  console.log(`stack ready in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  console.log(`  generation  ${generation}${stackState.sha ? ` · ${stackState.sha}` : ""}`);
  console.log(`  lease       ${leaseOwner} / ${leaseRun} · generation ${leaseGeneration}`);
  console.log("  storefront  http://yogastore.localhost:5173");
  console.log(`  api         http://127.0.0.1:${API_PORT}/ready`);
  console.log("  edge        http://127.0.0.1:8787/ready");
  console.log("  ctrl-c      stops the three processes started here");
}

function readLogTail(lines = 30) {
  try {
    const content = readFileSync(LOG_FILE, "utf8").trimEnd().split(/\r?\n/);
    return content.slice(-lines).join("\n");
  } catch {
    return "(no log file)";
  }
}

async function startDetached(
  options,
  leaseOwner,
  leaseRun,
  leaseGeneration,
  leaseTtlMs,
  quiet = false,
) {
  const killOwnedChild = (pid) => {
    if (IS_WIN) spawnSync("taskkill", ["/PID", String(pid), "/F", "/T"], { stdio: "ignore" });
    else {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        /* already gone */
      }
    }
  };
  const args = [
    join(ROOT, "scripts", "dev.mjs"),
    "__supervise",
    "--only",
    options.only.join(","),
    "--timeout",
    String(options.timeoutSec),
    "--owner",
    leaseOwner,
    "--run",
    leaseRun,
    "--generation",
    String(leaseGeneration),
    "--ttl",
    String(leaseTtlMs / 60_000),
  ];
  if (options.parallel) args.push("--parallel");
  if (options.noKill) args.push("--no-kill");
  mkdirSync(RUN_DIR, { recursive: true });
  if (!quiet) console.log(`dev: starting detached supervisor (log ${LOG_FILE})`);
  const logFd = openSync(LOG_FILE, "w");
  const child = spawn(BUN, args, {
    cwd: ROOT,
    detached: true,
    stdio: ["ignore", logFd, logFd],
    windowsHide: true,
    env: process.env,
  });
  closeSync(logFd);
  child.unref();
  const worstCaseSec =
    options.timeoutSec * (options.parallel ? 1 : Math.max(1, options.only.length)) + 60;
  const deadline = Date.now() + worstCaseSec * 1000;
  while (Date.now() < deadline) {
    const state = readStackState();
    if (state?.launcherPid === child.pid && state.state === "running") {
      if (
        state.lease?.owner !== leaseOwner ||
        state.lease?.run !== leaseRun ||
        state.lease?.generation !== leaseGeneration
      ) {
        killOwnedChild(child.pid);
        throw new Error("stack supervisor started without the expected lease generation");
      }
      return state;
    }
    if (state?.launcherPid === child.pid && state.state === "failed") {
      throw new Error(`stack failed to start:\n${readLogTail()}`);
    }
    if (child.exitCode !== null || child.signalCode !== null || !pidAlive(child.pid)) {
      throw new Error(`stack supervisor exited before ready:\n${readLogTail()}`);
    }
    await sleep(500);
  }
  killOwnedChild(child.pid);
  throw new Error(`stack did not become ready within ${worstCaseSec}s:\n${readLogTail()}`);
}

async function startStack(options, control = {}) {
  const quiet = control.quiet ?? false;
  const { owner, run } = actor();
  const autoAcquired = !readRegistry(CONTROL_FILE).leases.environment;
  const lease = ensureEnvironmentLease({
    actor: { owner, run },
    ttlMs: leaseTtlMs(),
    force: flag("--force"),
  });
  const leaseTtl = lease.ttlMs ?? leaseTtlMs();
  const foreground = options.foreground || command === "__supervise";
  if (foreground) {
    await startForeground(options, owner, run, lease.generation, leaseTtl, autoAcquired);
    return 0;
  }
  let state;
  try {
    state = await startDetached(options, owner, run, lease.generation, leaseTtl, quiet);
  } catch (error) {
    if (autoAcquired) releaseEnvironmentLeaseIfOwned(owner, run, lease.generation);
    throw error;
  }
  const status = await collectStatus();
  if (quiet) {
    return 0;
  }
  if (jsonOutput) {
    stdoutJson({ ...status, started: true, lease });
  } else {
    console.log(
      `stack ready: generation ${state.generation}${state.sha ? ` · ${state.sha}` : ""} · lease ${owner}/${run}`,
    );
    console.log("  status  bun run env status");
  }
  return 0;
}

async function cmdStatus() {
  const status = await collectStatus();
  printStatus(status);
  return 0;
}

async function cmdStop() {
  requireEnvironmentLease();
  const result = await stopStack();
  const status = await collectStatus();
  if (jsonOutput) stdoutJson({ ...status, stopped: result });
  else {
    console.log(
      result.hadLauncher
        ? `stopped stack (launcher ${result.launcherPid})`
        : "stack was not running",
    );
    console.log("  lease remains held; release it with `bun run env lease release` when done");
  }
  return 0;
}

async function cmdRestart() {
  requireEnvironmentLease();
  await stopStack();
  const options = startOptions();
  if (options.foreground) return startStack({ ...options, foreground: true });
  return startStack({ ...options, foreground: false });
}

async function cmdReset() {
  const dryRun = flag("--dry-run");
  if (!dryRun && !flag("--yes")) {
    throw new Error("reset is destructive; pass --yes (or --dry-run to inspect the target)");
  }
  const resetActor = dryRun ? null : actor();
  if (!dryRun) requireEnvironmentLease();
  if (process.env.NODE_ENV === "production") {
    throw new Error("refusing to reset with NODE_ENV=production");
  }
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error("DATABASE_URL is required for reset");
  const target = databaseTarget(databaseUrl);
  const allowedDatabase = process.env.NONAME_RESET_DATABASE?.trim() || "app";
  const actualDatabase = databaseName(databaseUrl);
  if (actualDatabase !== allowedDatabase) {
    throw new Error(
      `refusing to reset database "${actualDatabase ?? "unknown"}"; expected "${allowedDatabase}" ` +
        "(set NONAME_RESET_DATABASE only for an explicitly allowed dev database)",
    );
  }
  const steps = [
    ["migrate", ["--filter", "@noname/server", "db:migrate"]],
    ["platform accounts", ["run", "init:platform-accounts"]],
    ["start stack", null],
    ["seed demo", ["run", "seed:demo:full"]],
    ["seed admin registry", ["run", "seed:admin-registry"]],
    ["seed admin language", ["run", "seed:admin-language"]],
  ];
  const statusBefore = await collectStatus();
  const stackWasRunning =
    statusBefore.stack.launcherAlive ||
    statusBefore.stack.healthy.api ||
    statusBefore.stack.healthy.edge ||
    statusBefore.stack.healthy.client;
  if (dryRun) {
    const envLease = leaseView(readRegistry(CONTROL_FILE).leases.environment, Date.now());
    const summary = {
      command: "reset",
      dryRun: true,
      database: target,
      wouldStopStack: stackWasRunning,
      steps: steps.map(([label, args]) => ({ label, args })),
      lease: envLease
        ? { owner: envLease.owner, run: envLease.run, generation: envLease.generation }
        : null,
    };
    if (jsonOutput) stdoutJson(summary);
    else {
      console.log(
        envLease
          ? `reset target: ${target} (environment lease ${envLease.owner}/${envLease.run} gen ${envLease.generation})`
          : `reset target: ${target} (environment lease not held)`,
      );
      console.log(`would stop stack: ${stackWasRunning}`);
      for (const [label, args] of steps) {
        console.log(
          args === null
            ? `  ${label}: start the environment lease stack`
            : `  ${label}: bun ${args.join(" ")}`,
        );
      }
    }
    return 0;
  }
  const { owner, run } = resetActor;
  if (stackWasRunning) await stopStack();
  const statusAfterStop = await collectStatus();
  if (
    statusAfterStop.stack.launcherAlive ||
    statusAfterStop.stack.healthy.api ||
    statusAfterStop.stack.healthy.edge ||
    statusAfterStop.stack.healthy.client
  ) {
    throw new Error("stack is still running after stop; refusing to drop application schemas");
  }
  const cap = (text) => (text.length > 4000 ? `${text.slice(-4000)}\n… (truncated)` : text);
  const results = [];
  if (!jsonOutput)
    console.log(`reset: stopping stack if needed, then dropping public+drizzle on ${target}`);
  let SQL;
  try {
    ({ SQL } = await import("bun"));
  } catch {
    throw new Error("reset requires Bun (run `bun run env reset --yes`)");
  }
  if (!SQL) throw new Error("reset requires Bun SQL (run `bun run env reset --yes`)");
  const sql = new SQL(databaseUrl);
  try {
    await sql.begin(async (tx) => {
      await resetDatabaseSchemas(tx);
    });
  } finally {
    await sql.close();
  }
  for (const [label, args] of steps) {
    if (args === null) {
      if (!jsonOutput) console.log("reset: starting the stack for API-backed seeds");
      await startStack({ ...startOptions(), foreground: false }, { quiet: jsonOutput });
      results.push({ label, args: null, exitCode: 0 });
      continue;
    }
    if (!jsonOutput) console.log(`reset: ${label} — bun ${args.join(" ")}`);
    const result = spawnSync(BUN, args, {
      cwd: ROOT,
      env: process.env,
      stdio: jsonOutput ? ["ignore", "pipe", "pipe"] : "inherit",
      encoding: "utf8",
    });
    if (jsonOutput) {
      if (result.stdout) process.stderr.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
    }
    results.push({
      label,
      args,
      exitCode: result.status,
      output: jsonOutput ? cap(`${result.stdout ?? ""}${result.stderr ?? ""}`) : undefined,
    });
    if (result.error)
      throw new Error(`reset step ${label} failed to launch: ${result.error.message}`);
    if (result.status !== 0)
      throw new Error(`reset step ${label} failed with exit ${result.status}`);
  }
  const summary = {
    command: "reset",
    database: target,
    stackStopped: stackWasRunning,
    lease: { owner, run },
    steps: results,
  };
  if (jsonOutput) stdoutJson(summary);
  else {
    console.log(`reset complete on ${target}`);
    console.log("  stack is running; next: bun run env status --json");
  }
  return 0;
}

async function cmdLease() {
  const action = argv[0] && !argv[0].startsWith("-") ? argv[0] : "status";
  if (!["status", "check", "acquire", "renew", "release"].includes(action)) {
    throw new Error(
      `unknown lease action "${action}" — expected status, check, acquire, renew or release`,
    );
  }
  const resourcePositional = argv[1] && !argv[1].startsWith("-") ? argv[1] : null;
  if (resourcePositional && !LEASE_RESOURCES.concat("both").includes(resourcePositional)) {
    throw new Error(
      `unknown lease resource "${resourcePositional}" — expected ${LEASE_RESOURCES.join(", ")} or both`,
    );
  }
  const resourceArg = resourcePositional ?? "both";
  const resources = resourceArg === "both" ? LEASE_RESOURCES : [resourceArg];
  if (action === "status") {
    const now = Date.now();
    const registry = readRegistry(CONTROL_FILE);
    const leases = {};
    for (const resource of resources) leases[resource] = leaseView(registry.leases[resource], now);
    if (jsonOutput) stdoutJson({ file: CONTROL_FILE, leases });
    else {
      console.log(`leases: ${CONTROL_FILE}`);
      for (const resource of resources) {
        const lease = leases[resource];
        console.log(
          lease
            ? `  ${resource}: ${lease.owner} / ${lease.run} · gen ${lease.generation} · ${lease.fresh ? "ACTIVE" : "ACTIVE (stale)"} · expires ${lease.expiresAt}`
            : `  ${resource}: none`,
        );
      }
    }
    return 0;
  }
  const { owner, run } = actor();
  if (action === "check") {
    const expectedGeneration = expectedLeaseGeneration();
    const registry = readRegistry(CONTROL_FILE);
    const results = {};
    let ok = true;
    for (const resource of resources) {
      const lease = registry.leases[resource];
      const owned = Boolean(lease && lease.owner === owner && lease.run === run);
      const generationOk =
        expectedGeneration === null || (owned && lease.generation === expectedGeneration);
      results[resource] = {
        held: Boolean(lease),
        owned,
        generationOk,
        generation: lease?.generation ?? null,
        owner: lease?.owner ?? null,
        run: lease?.run ?? null,
        fresh: lease ? leaseIsFresh(lease) : false,
      };
      if (!owned || !generationOk) ok = false;
    }
    if (jsonOutput) stdoutJson({ file: CONTROL_FILE, owner, run, ok, leases: results });
    else {
      console.log(`lease check: ${owner}/${run} — ${ok ? "OK" : "NOT HELD"}`);
      for (const resource of resources) {
        const result = results[resource];
        console.log(
          result.owned && result.generationOk
            ? `  ${resource}: gen ${result.generation} held by caller`
            : `  ${resource}: not held by caller (owner=${result.owner ?? "none"}, run=${result.run ?? "none"}, gen=${result.generation ?? "none"})`,
        );
      }
    }
    return ok ? 0 : 1;
  }
  const ttlMs = leaseTtlMs();
  const force = flag("--force");
  const expectedGeneration = expectedLeaseGeneration();
  if (expectedGeneration !== null && resources.length > 1) {
    throw new Error("--generation requires a single lease resource");
  }
  const result = withRegistryLock(CONTROL_FILE, () => {
    const registry = readRegistry(CONTROL_FILE);
    const leases = {};
    const allowPeerMismatch = force && resources.length > 1;
    for (const resource of resources) {
      if (expectedGeneration !== null) {
        const existing = registry.leases[resource];
        if (!existing || existing.generation !== expectedGeneration) {
          throw new Error(
            `${resource} lease generation is ${existing?.generation ?? "absent"}, expected ${expectedGeneration}`,
          );
        }
      }
      if (action === "acquire") {
        assertPeerLeaseOwnership(registry, resource, owner, run, allowPeerMismatch);
        leases[resource] = acquireLease(registry, resource, { owner, run, ttlMs, force });
      } else if (action === "renew") {
        leases[resource] = renewLease(registry, resource, { owner, run, ttlMs });
      } else {
        const existing = registry.leases[resource];
        if (existing) {
          if (existing.owner !== owner || existing.run !== run) {
            throw new Error(
              `[control] ${resource} lease is held by ${existing.owner} (run ${existing.run})`,
            );
          }
          releaseLease(registry, resource, { owner, run });
          leases[resource] = existing;
        }
      }
    }
    writeRegistry(CONTROL_FILE, registry);
    return leases;
  });
  if (jsonOutput) stdoutJson({ file: CONTROL_FILE, action, leases: result });
  else {
    console.log(
      `lease ${action}: ${Object.keys(result).join(", ") || "(none)"} for ${owner}/${run}`,
    );
    for (const resource of resources) {
      const lease = result[resource];
      if (lease) {
        console.log(
          `  ${resource}: ${lease.owner} / ${lease.run} · gen ${lease.generation} · expires ${lease.expiresAt}`,
        );
      }
    }
  }
  return 0;
}

async function cmdWorktree() {
  const action = argv[0] && !argv[0].startsWith("-") ? argv[0] : "status";
  if (!["status", "acquire", "release"].includes(action)) {
    throw new Error(`unknown worktree action "${action}" — expected status, acquire or release`);
  }
  if (action === "status") {
    const registry = readRegistry(CONTROL_FILE);
    const status = worktreeStatus(registry);
    if (jsonOutput) stdoutJson({ file: CONTROL_FILE, ...status });
    else {
      console.log(`worktrees: ${status.activeCount}/${status.cap} active`);
      for (const entry of status.entries) {
        console.log(
          `  ${entry.lane}: ${entry.path} (${entry.branch}) · ${entry.owner} / ${entry.run} · ACTIVE`,
        );
      }
    }
    return 0;
  }
  const lane = argv[1] && !argv[1].startsWith("-") ? argv[1] : null;
  if (!lane) throw new Error(`worktree ${action} requires a lane name`);
  const { owner, run } = actor();
  const result = withRegistryLock(CONTROL_FILE, () => {
    const registry = readRegistry(CONTROL_FILE);
    if (action === "acquire") {
      const path = value("--path", null);
      const branch = value("--branch", null);
      if (!path) throw new Error("worktree acquire requires --path");
      if (!branch) throw new Error("worktree acquire requires --branch");
      const requestedPath = resolve(ROOT, path);
      if (!existsSync(requestedPath) || !statSync(requestedPath).isDirectory()) {
        throw new Error(
          `worktree path ${requestedPath} does not exist; create/retarget the worktree first`,
        );
      }
      const resolvedPath = realpathSync(requestedPath);
      const worktreeResult = spawnSync("git", ["-C", ROOT, "worktree", "list", "--porcelain"], {
        encoding: "utf8",
      });
      if (worktreeResult.status !== 0) {
        throw new Error("cannot list git worktrees");
      }
      const listed = parseWorktreePaths(worktreeResult.stdout).map((entry) => {
        try {
          return realpathSync(entry);
        } catch {
          return resolve(entry);
        }
      });
      const normalize = (entry) => entry.replace(/\\/g, "/").toLowerCase();
      const resolvedKey = normalize(resolvedPath);
      if (listed.length === 0 || normalize(listed[0]) === resolvedKey) {
        throw new Error("the primary checkout cannot be reserved as a lane worktree");
      }
      if (!listed.some((entry) => normalize(entry) === resolvedKey)) {
        throw new Error(`worktree path ${resolvedPath} is not a linked git worktree`);
      }
      const branchResult = spawnSync(
        "git",
        ["-C", resolvedPath, "rev-parse", "--abbrev-ref", "HEAD"],
        {
          encoding: "utf8",
        },
      );
      if (branchResult.status !== 0) {
        throw new Error(`worktree path ${resolvedPath} is not a git checkout`);
      }
      const actualBranch = branchResult.stdout.trim();
      if (actualBranch !== branch) {
        throw new Error(
          `worktree path ${resolvedPath} is on branch ${actualBranch}, not ${branch}`,
        );
      }
      const lease = acquireWorktree(registry, {
        lane,
        path: resolvedPath,
        branch,
        owner,
        run,
        now: Date.now(),
        force: flag("--force"),
      });
      writeRegistry(CONTROL_FILE, registry);
      return lease;
    }
    const lease = releaseWorktree(registry, lane, { owner, run });
    writeRegistry(CONTROL_FILE, registry);
    return lease;
  });
  if (jsonOutput) stdoutJson({ lane, action, lease: result });
  else {
    console.log(
      result
        ? `worktree ${action}: ${lane} ${action === "acquire" ? `→ ${result.path} (${result.branch})` : "released"}`
        : `worktree ${action}: lane ${lane} was not registered`,
    );
  }
  return 0;
}

function writeWalkDoc(walks) {
  mkdirSync(dirname(WALK_DOC_FILE), { recursive: true });
  const temporary = `${WALK_DOC_FILE}.${process.pid}.tmp`;
  writeFileSync(temporary, renderWalkDoc(walks, { now: Date.now() }));
  renameSync(temporary, WALK_DOC_FILE);
}

function walkIds(argument) {
  const ids = String(argument ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  if (ids.length === 0) {
    throw new Error("at least one walk id is required (comma-separated for a combined walk)");
  }
  return ids;
}

function walkEntryHuman(entry) {
  return [
    entry.id,
    `${entry.status} · ${entry.row}`,
    `date ${entry.date} · fresh reset ${entry.freshReset ? "needed" : "not needed"}`,
    `requested by ${entry.requestedBy.owner}/${entry.requestedBy.run}${entry.requesterSessionId ? ` · session ${entry.requesterSessionId}` : ""}`,
    entry.sessionId ? `walk session ${entry.sessionId}` : null,
    entry.stackSha
      ? `stack ${entry.stackSha}${entry.stackGeneration != null ? ` · gen ${entry.stackGeneration}` : ""}`
      : null,
    entry.evidence ? `evidence ${entry.evidence}` : null,
    entry.result ? `result ${entry.result}` : null,
    entry.freshResetActual !== undefined ? `fresh reset actual ${entry.freshResetActual}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

async function cmdWalk() {
  const action = argv[0] && !argv[0].startsWith("-") ? argv[0] : "list";
  if (!["list", "status", "session", "request", "claim", "complete", "doc"].includes(action)) {
    throw new Error(
      `unknown walk action "${action}" — expected list, status, session, request, claim, complete or doc`,
    );
  }
  const positional = argv[1] && !argv[1].startsWith("-") ? argv[1] : null;
  if (action === "list") {
    const walks = readWalks(WALKS_FILE);
    const payload = {
      file: WALKS_FILE,
      docFile: WALK_DOC_FILE,
      nextId: walks.nextId,
      nextSessionId: walks.nextSessionId,
      walks: walks.walks,
      sessions: walks.sessions,
    };
    if (jsonOutput) stdoutJson(payload);
    else {
      const entries = Object.values(walks.walks);
      if (entries.length === 0) console.log("no live walks requested");
      else for (const entry of entries) console.log(walkEntryHuman(entry));
      console.log(`doc: ${WALK_DOC_FILE}`);
    }
    return 0;
  }
  if (action === "status") {
    if (!positional) throw new Error("walk status requires a walk id");
    const walks = readWalks(WALKS_FILE);
    const entry = walks.walks[positional];
    if (!entry) throw new Error(`unknown walk ${positional}`);
    const session = entry.sessionId ? walks.sessions[entry.sessionId] : null;
    if (jsonOutput) stdoutJson({ file: WALKS_FILE, walk: entry, session });
    else
      console.log(
        `${walkEntryHuman(entry)}\n${session ? JSON.stringify(session, null, 2) : "no walk session yet"}`,
      );
    return 0;
  }
  if (action === "session") {
    if (!positional) throw new Error("walk session requires a walk session id");
    const walks = readWalks(WALKS_FILE);
    const session = walks.sessions[positional];
    if (!session) throw new Error(`unknown walk session ${positional}`);
    if (jsonOutput)
      stdoutJson({
        file: WALKS_FILE,
        session,
        walks: session.walkIds.map((id) => walks.walks[id]).filter(Boolean),
      });
    else console.log(JSON.stringify(session, null, 2));
    return 0;
  }
  if (action === "doc") {
    const walks = withRegistryLock(WALKS_FILE, () => {
      const state = readWalks(WALKS_FILE);
      writeWalkDoc(state);
      return state;
    });
    if (jsonOutput)
      stdoutJson({
        file: WALKS_FILE,
        docFile: WALK_DOC_FILE,
        entries: Object.keys(walks.walks).length,
      });
    else console.log(`wrote ${WALK_DOC_FILE} from ${Object.keys(walks.walks).length} walk(s)`);
    return 0;
  }
  const { owner, run } = actor();
  if (action === "request") {
    const entry = withRegistryLock(WALKS_FILE, () => {
      const walks = readWalks(WALKS_FILE);
      const created = requestWalk(walks, {
        row: value("--row", null),
        what: value("--what", null),
        surface: value("--surface", null),
        needs: value("--needs", null),
        freshReset: flag("--fresh-reset"),
        owner,
        run,
        requesterSessionId: value("--requester-session", null),
      });
      writeWalks(WALKS_FILE, walks);
      writeWalkDoc(walks);
      return created;
    });
    if (jsonOutput) stdoutJson(entry);
    else console.log(walkEntryHuman(entry));
    return 0;
  }
  if (action === "claim") {
    requireEnvironmentLease();
    const ids = walkIds(positional);
    const status = await collectStatus();
    if (
      status.stack.state !== "running" ||
      !status.stack.launcherAlive ||
      !status.stack.healthy.api ||
      !status.stack.healthy.edge ||
      !status.stack.healthy.client ||
      !status.stack.sha ||
      status.stack.sha !== status.head
    ) {
      throw new Error(
        `live walk claim requires a running stack at merged main SHA ${status.head ?? "unknown"}; ` +
          `stack is ${status.stack.state} at ${status.stack.sha ?? "unknown"} — run bun run env ensure/restart first`,
      );
    }
    const result = withRegistryLock(WALKS_FILE, () => {
      const walks = readWalks(WALKS_FILE);
      const claimed = claimWalks(walks, ids, {
        owner,
        run,
        session: value("--session", null),
        executorSessionId: value("--executor-session", null),
        browserTabId: value("--browser-tab", null),
        stackSha: status.stack.sha,
        stackGeneration: status.stack.generation,
        freshResetActual: flag("--fresh-reset-actual"),
      });
      writeWalks(WALKS_FILE, walks);
      writeWalkDoc(walks);
      return claimed;
    });
    if (jsonOutput) stdoutJson({ file: WALKS_FILE, ...result });
    else {
      console.log(`walk session ${result.session.id} claimed ${ids.join(", ")}`);
      for (const entry of result.walks) console.log(walkEntryHuman(entry));
    }
    return 0;
  }
  if (action === "complete") {
    requireEnvironmentLease();
    const ids = walkIds(positional);
    const session = value("--session", null);
    const result = value("--result", null);
    const evidence = value("--evidence", null);
    const stack = readStackState();
    const completed = withRegistryLock(WALKS_FILE, () => {
      const walks = readWalks(WALKS_FILE);
      const done = completeWalks(walks, ids, {
        owner,
        run,
        session,
        result,
        evidence,
        stackSha: stack?.sha,
        stackGeneration: stack?.generation,
        freshResetActual: flag("--fresh-reset-actual") ? true : undefined,
      });
      writeWalks(WALKS_FILE, walks);
      writeWalkDoc(walks);
      return done;
    });
    if (jsonOutput) stdoutJson({ file: WALKS_FILE, ...completed });
    else {
      console.log(`walk session ${session} completed ${ids.join(", ")} as ${result}`);
      for (const entry of completed.walks) console.log(walkEntryHuman(entry));
    }
    return 0;
  }
  throw new Error(`unsupported walk action ${action}`);
}

async function main() {
  if (command === "status") return cmdStatus();
  if (command === "stop") return cmdStop();
  if (command === "restart") return cmdRestart();
  if (command === "reset") return cmdReset();
  if (command === "lease") return cmdLease();
  if (command === "worktree") return cmdWorktree();
  if (command === "walk") return cmdWalk();
  if (
    command === "start" ||
    command === "up" ||
    command === "ensure" ||
    command === "__supervise"
  ) {
    const options = startOptions();
    if (options.foreground && jsonOutput) {
      throw new Error("--foreground cannot be combined with --json; use the detached default");
    }
    if (command === "ensure" && !options.foreground) {
      const { owner, run } = actor();
      const status = await collectStatus();
      const active = status.leases.environment;
      if (
        status.stack.state === "running" &&
        status.stack.launcherAlive &&
        status.stack.healthy.api &&
        status.stack.healthy.edge &&
        status.stack.healthy.client &&
        status.stack.lease?.owner === owner &&
        status.stack.lease?.run === run &&
        active?.owner === owner &&
        active?.run === run &&
        status.stack.lease?.generation === active.generation &&
        status.stack.sha === status.head
      ) {
        if (jsonOutput) stdoutJson({ ...status, alreadyRunning: true });
        else
          console.log(
            `stack already ready: generation ${status.stack.generation ?? "?"} · ${status.stack.sha ?? "?"}`,
          );
        return 0;
      }
    }
    if (command === "__supervise") options.foreground = true;
    if (command === "start" && !explicitCommand) options.foreground = true;
    return startStack(options);
  }
  throw new Error(`unsupported command ${command}`);
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
