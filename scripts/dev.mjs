#!/usr/bin/env node
/**
 * Deterministic local stack for the Noname dev loop.
 *
 * Why this exists: three terminals in prose produced three recurring failures — a stale process still
 * holding the API/edge/client ports ("restart again"), an API that needs ~2 minutes to boot while the browser is
 * already open ("Error: HTTP 400"), and no single place that says "the stack is ready". This script
 * frees the ports by port (not by process name), starts the three dev servers, waits for real health,
 * and prints one ready line. It owns exactly **one** infra act: the ClickHouse schema step, because a local stack has no
 * deploy Job to run it and a fresh clone otherwise loses analytics silently. Everything else
 * (Postgres/Redis/Keto/Zitadel) is `noname-dev`'s job, and `pnpm compose up -d` owns it.
 *
 * Usage:
 *   node scripts/dev.mjs                 # free ports, start api + edge + client, wait, print ready
 *   node scripts/dev.mjs --no-kill       # never kill an existing listener (fail loudly instead)
 *   node scripts/dev.mjs --only api,edge # start a subset
 *   node scripts/dev.mjs --timeout 240   # readiness timeout in seconds (default 300)
 *   node scripts/dev.mjs --help          # usage and exit
 *
 * Exit codes: 0 the stack reached readiness (children keep running until Ctrl+C), 1 failed to start.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnvFile } from "dotenv";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const IS_WIN = process.platform === "win32";

// The repo `.env` is the one place a developer keeps local addresses (database, ClickHouse, Jaeger, the edge). Read it
// here so the children inherit those values instead of each script growing its own defaults. Values already exported
// in the shell win, which is how you override one for a single run.
loadEnvFile({ path: join(ROOT, ".env"), quiet: true });
// The API port is `.env`'s PORT (3100 by default). Windows reserves moving 1,000-port blocks at boot
// (3081–3180 on 2026-12-14), so the port is configuration, not a hardcoded constant. The edge gets the
// same value via `--var API_ORIGIN` below, which keeps the browser→edge→API chain on one port.
const API_PORT = Number(process.env.PORT) || 3100;
const PORTS = { api: API_PORT, edge: 8787, client: 5173 };
const READY = {
  api: `http://127.0.0.1:${API_PORT}/health`,
  edge: "http://127.0.0.1:8787/health",
};
// Identity is environment-specific: the cluster may be the Debian k3s host or the Rancher fallback. Keep the worker's
// Zitadel settings on the same side of the wire as the API by forwarding them from the root `.env` instead of making
// `pnpm init:zitadel` rewrite a tracked wrangler.toml for every cluster switch.
const EDGE_ENV_VARS = [
  "ZITADEL_ISSUER",
  "ZITADEL_CLIENT_ID",
  "ZITADEL_PROJECT_ID",
  "ZITADEL_PLATFORM_PROJECT_ID",
];
const edgeArgs = [
  "--filter",
  "@noname/workers",
  "dev",
  "--var",
  `API_ORIGIN:http://127.0.0.1:${API_PORT}`,
];
for (const name of EDGE_ENV_VARS) {
  const value = process.env[name]?.trim();
  if (value) edgeArgs.push("--var", `${name}:${value}`);
}
const COMMANDS = {
  // One process runs API + workers + scheduler locally; the gate defaults off, so the stack opts in here.
  api: {
    args: ["--filter", "@noname/server", "dev"],
    env: { PORT: String(API_PORT), RUN_WORKERS: "true" },
  },
  edge: {
    args: edgeArgs,
    env: {},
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

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const value = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};

const timeoutSec = Number(value("--timeout", "300"));
const only = value("--only", "api,edge,client")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const noKill = flag("--no-kill");

// Usage lives with the parser so the Windows launcher (dev.cmd) never has to describe flags itself.
if (flag("--help") || flag("-h")) {
  console.log(`usage: pnpm dev:stack [options]

  no option          stop whatever holds the ports, then start api → edge → client, each waited for
  --only <list>      comma-separated subset of api,edge,client (default: all three)
  --no-kill          never stop an existing listener; fail loudly instead
  --parallel         start all three at once (loses to contention on 4 cores)
  --timeout <sec>    readiness timeout in seconds (default: 300)
  --help, -h         this text

ownership: a run that finds a previous dev:stack alive stops it first. Every run owns the ports, so a
second run started while the first is still booting cannot make the two kill each other's servers.

readiness is per service, not per port: api and edge must answer GET /health with 200, and the client
must report a successful compile or serve its compiled entry bundle. exit 0 means the stack reached
readiness and keeps serving until ctrl+c; exit 1 means a target never became ready.

the thin windows launcher is .\\dev.cmd — same flags, runs from any directory.`);
  process.exit(0);
}

for (const name of only) {
  if (!PORTS[name]) {
    console.error(`unknown target "${name}" — expected api, edge or client`);
    process.exit(1);
  }
}

/**
 * One owner at a time.
 *
 * Every server listens on a fixed port and `free()` below kills *by port*, so two runs started at once kill each
 * other's freshly spawned children in a loop: neither ever prints "compiled successfully" and both die on the
 * readiness timeout (observed 2026-12-12, one run from a terminal and one from an agent). The ports are a shared
 * resource with one legitimate owner — whoever typed the command last — so a new run stops the old one instead of
 * racing it, then proceeds normally.
 */
const RUN_DIR = join(ROOT, ".dsh", "run");
const PID_FILE = join(RUN_DIR, "dev-stack.pid");

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means it exists but is not ours to signal: still alive, still holding ports.
    return err.code === "EPERM";
  }
}

function previousRun() {
  try {
    const pid = Number(readFileSync(PID_FILE, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 && pid !== process.pid && pidAlive(pid) ? pid : null;
  } catch {
    return null;
  }
}

async function stopRun(pid) {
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
  while (pidAlive(pid) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
  }
}

const previous = noKill ? null : previousRun();
if (previous !== null) await stopRun(previous);

/** PIDs listening on a TCP port, cross-platform, without extra dependencies. */
function listeners(port) {
  if (IS_WIN) {
    const out = spawnSync("netstat", ["-ano", "-p", "tcp"], { encoding: "utf8" });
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
  return (out.stdout ?? "")
    .split(/\s+/)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
}

function free(port, label) {
  const pids = listeners(port);
  if (pids.length === 0) return true;
  if (noKill) {
    console.error(
      `[${label}] port ${port} is held by pid ${pids.join(", ")} and --no-kill was given`,
    );
    return false;
  }
  for (const pid of pids) {
    console.log(`[${label}] freeing port ${port} (pid ${pid})`);
    if (IS_WIN) spawnSync("taskkill", ["/PID", String(pid), "/F", "/T"], { stdio: "ignore" });
    else spawnSync("kill", ["-9", String(pid)], { stdio: "ignore" });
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

const healthy = async (url) => {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
    return res.ok;
  } catch {
    return false;
  }
};

/**
 * The compile line is the primary readiness signal, but a terminal that misses it (ANSI/Progress formatting,
 * a child whose stdout was inherited differently, an already-warm cache) must not fail an otherwise healthy
 * client. Rspack's dev server only answers its entry bundle once the first build exists, so a successful GET
 * of `/main.js` is an independent, HTTP-level proof of readiness.
 */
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

const children = [];
const readyFlags = { clientCompiled: false };
const exited = new Set();
const CLIENT_COMPILED_RE = /compiled successfully|compiled with \d+ warning/i;
const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

function start(name) {
  const { args, env } = COMMANDS[name];
  const child = spawn("pnpm", args, {
    cwd: process.cwd(),
    shell: IS_WIN,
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
        // The dev server binds the port before its first bundle exists: a TCP check would call the
        // client "ready" ~9 s early and a page load would race the build. The compile line is the
        // only honest readiness signal the client emits.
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
  });
  children.push(child);
  return child;
}

function shutdown(code) {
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
  process.exit(code);
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

// Claim ownership before touching a port, and only ever clear *our own* claim: a newer run may already have
// replaced this pid file while this process was shutting down.
mkdirSync(RUN_DIR, { recursive: true });
writeFileSync(PID_FILE, String(process.pid));
process.on("exit", () => {
  try {
    if (Number(readFileSync(PID_FILE, "utf8").trim()) === process.pid)
      rmSync(PID_FILE, { force: true });
  } catch {
    /* another run owns it, or it is gone */
  }
});

const started = Date.now();
console.log(
  `dev: targets ${only.join(", ")} · readiness timeout ${timeoutSec}s · mode ${flag("--parallel") ? "parallel" : "staggered api → edge → client"}`,
);

for (const name of only) {
  if (!free(PORTS[name], name)) shutdown(1);
}

/**
 * ClickHouse schema before the API boots.
 *
 * The migration is deliberately not boot code: ClickHouse has no transactional DDL, so replicas racing
 * `ALTER` is how a bad migration becomes a crash loop. But a *local* stack has no deploy Job to run it,
 * and without this step a fresh clone silently loses analytics and replay until somebody remembers the
 * command. So: run it here, once, before starting anything — and if it cannot run (ClickHouse not
 * forwarded/available), say so loudly and keep going, because the product still works without analytics.
 */
const migrateClickHouse = () => {
  const result = spawnSync(IS_WIN ? "pnpm.cmd" : "pnpm", ["clickhouse:migrate"], {
    cwd: ROOT,
    stdio: "inherit",
    shell: IS_WIN,
  });
  if (result.status !== 0) {
    console.warn(
      "dev: ClickHouse schema not applied — analytics and session replay will be empty. " +
        "Start ClickHouse (noname-dev step 0) and run: pnpm clickhouse:migrate",
    );
  }
};
if (only.includes("api")) migrateClickHouse();

const startOne = async (name) => {
  // A port that is still busy now was freed by another process a moment ago; wait it out.
  const deadline = Date.now() + 5000;
  while (!(await portFree(PORTS[name])) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
  }
  start(name);
  console.log(`[${name}] started (port ${PORTS[name]})`);
};

const readyFor = async (name) => {
  if (name === "client") return readyFlags.clientCompiled || (await clientBundleReady());
  return READY[name] ? healthy(READY[name]) : portFree(PORTS[name]).then((free) => !free);
};

const waitFor = async (names, deadline) => {
  const pending = new Set(names);
  while (pending.size > 0 && Date.now() < deadline) {
    for (const name of [...pending]) {
      if (exited.has(name)) {
        console.error(`dev: ${name} exited before becoming ready — see the ${name} logs above`);
        shutdown(1);
      }
    }
    for (const name of [...pending]) {
      if (await readyFor(name)) {
        pending.delete(name);
        console.log(`[${name}] ready in ${((Date.now() - started) / 1000).toFixed(1)}s`);
      }
    }
    if (pending.size > 0) await new Promise((r) => setTimeout(r, 700));
  }
  return [...pending];
};

// Start order is the dependency order, not a preference: the client proxies `/api` to the edge, the edge calls the
// API. Starting the edge and the client together (the old behaviour) let the client bind 5173 and answer a browser
// that is already open while the edge was still booting, so every early request logged
// `[HPM] ... ECONNREFUSED to http://127.0.0.1:8787/` — a proxy error for a target that simply had not started yet.
// On a 4-core box the stages also cost less than a concurrent start (measured 64 s concurrent vs 44 s staged).
const DEPENDENCY_ORDER = ["api", "edge", "client"];
const stagger = !flag("--parallel");
const stages = stagger
  ? DEPENDENCY_ORDER.filter((name) => only.includes(name)).map((name) => [name])
  : [only];

for (const stage of stages) {
  for (const name of stage) await startOne(name);
  const late = await waitFor(stage, Date.now() + timeoutSec * 1000);
  if (late.length > 0) {
    console.error(
      `dev: not ready within ${timeoutSec}s: ${late.join(", ")} — see the prefixed logs above`,
    );
    shutdown(1);
  }
}

console.log("");
console.log(`stack ready in ${((Date.now() - started) / 1000).toFixed(1)}s`);
console.log("  storefront  http://yogastore.localhost:5173");
console.log(`  api         http://127.0.0.1:${API_PORT}/health`);
console.log("  edge        http://127.0.0.1:8787/health");
console.log("  ctrl-c      stops the three processes started here");
