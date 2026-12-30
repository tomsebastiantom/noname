#!/usr/bin/env bun
/**
 * Lead service CLI — protocol v1 control surface for the host-side stack keeper and
 * integration coordinator (see .lead/service.json and
 * docs/2026-12-30/RFC-GENERIC-DSH-LEAD-PLUGIN.md).
 *
 * Sessions only enqueue requests and read/wait on them; the long-lived `serve` process
 * owns both leases, the durable queue, stack/DB operations (always from origin/main) and
 * the only merge/push path to main.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  acquireLease,
  leaseView,
  readRegistry,
  releaseLease,
  renewLease,
  writeRegistry,
  withRegistryLock,
} from "./dev-control.mjs";
import {
  KNOWN_KINDS,
  PROTOCOL_VERSION,
  TERMINAL_STATUSES,
  cancel,
  claimNext,
  complete,
  enqueue,
  refreshMainCheckout,
  readStore,
  resolveHostRoot,
  summary,
  withStore,
} from "./lead-core.mjs";

const SCRIPT_FILE = fileURLToPath(import.meta.url);
const SCRIPT_ROOT = resolve(dirname(SCRIPT_FILE), "..");
const BUN = process.versions.bun ? process.execPath : "bun";
const HOST_ROOT = resolveHostRoot(process.cwd()) ?? resolveHostRoot(SCRIPT_ROOT) ?? SCRIPT_ROOT;
const CONFIG_FILE = join(HOST_ROOT, ".lead", "service.json");

const rawArgs = process.argv.slice(2);
const jsonOutput = rawArgs.includes("--json");
const log = (...parts) => console.error(...parts);

function parseConfig() {
  const defaults = {
    protocol: PROTOCOL_VERSION,
    identity: { owner: "lead-service", run: "host" },
    ttlMinutes: 120,
    stateDir: ".dsh/control/lead",
    stack: { command: ["bun", "scripts/dev.mjs"] },
    merge: { gates: [], push: true, autoStackRefresh: true },
    actions: {},
  };
  if (!existsSync(CONFIG_FILE)) return defaults;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
  } catch (error) {
    throw protocolError(`cannot read ${CONFIG_FILE}: ${error.message}`, 4);
  }
  if (parsed?.protocol !== PROTOCOL_VERSION) {
    throw protocolError(
      `unsupported service protocol ${parsed?.protocol ?? "missing"} at ${CONFIG_FILE} (expected ${PROTOCOL_VERSION})`,
      4,
    );
  }
  return {
    ...defaults,
    ...parsed,
    identity: { ...defaults.identity, ...(parsed.identity ?? {}) },
    stack: { ...defaults.stack, ...(parsed.stack ?? {}) },
    merge: { ...defaults.merge, ...(parsed.merge ?? {}) },
    actions: { ...(parsed.actions ?? {}) },
  };
}

function protocolError(message, exitCode) {
  const error = new Error(message);
  error.exitCode = exitCode;
  return error;
}

let config;
try {
  config = parseConfig();
} catch (error) {
  const payload = { protocol: PROTOCOL_VERSION, error: error.message };
  if (jsonOutput) process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  else log(error.message);
  process.exit(error.exitCode ?? 1);
}

const STATE_DIR = resolve(HOST_ROOT, config.stateDir);
const REQUESTS_FILE = join(STATE_DIR, "requests.json");
const PID_FILE = join(STATE_DIR, "service.pid");
const LOG_FILE = join(STATE_DIR, "service.log");
const CONTROL_FILE = join(HOST_ROOT, ".dsh", "control", "leases.json");
const STACK_FILE = join(HOST_ROOT, ".dsh", "run", "stack.json");
const IDENTITY = config.identity;
const ALLOWED_KINDS = new Set([...KNOWN_KINDS, ...Object.keys(config.actions ?? {})]);

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const stdoutJson = (value) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
const tail = (text, limit = 4000) => {
  const value = String(text ?? "");
  return value.length > limit ? `…${value.slice(-limit)}` : value;
};
const flag = (name) => rawArgs.includes(name);
function value(name, fallback = null) {
  const index = rawArgs.indexOf(name);
  if (index < 0) return fallback;
  const next = rawArgs[index + 1];
  if (next === undefined || next.startsWith("--"))
    throw protocolError(`${name} requires a value`, 2);
  return next;
}
const valueFlags = new Set([
  "--kind",
  "--payload",
  "--owner",
  "--run",
  "--requester",
  "--timeout",
  "--poll",
  "--request",
]);
function firstPositional() {
  for (let index = 1; index < rawArgs.length; index += 1) {
    const arg = rawArgs[index];
    if (arg.startsWith("--")) {
      if (valueFlags.has(arg)) index += 1;
      continue;
    }
    return arg;
  }
  return null;
}
function rejectUnknownOptions(allowed) {
  for (let index = 1; index < rawArgs.length; index += 1) {
    const arg = rawArgs[index];
    if (!arg.startsWith("--")) continue;
    if (arg === "--json") continue;
    if (!allowed.has(arg)) throw protocolError(`unknown option ${arg}`, 2);
    if (valueFlags.has(arg)) index += 1;
  }
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
function servicePid() {
  try {
    const pid = Number(readFileSync(PID_FILE, "utf8").trim());
    return pidAlive(pid) ? pid : null;
  } catch {
    return null;
  }
}
function writePidFile() {
  mkdirSync(STATE_DIR, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(PID_FILE, "wx");
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      return;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      let existing;
      try {
        existing = Number(readFileSync(PID_FILE, "utf8").trim());
      } catch {
        existing = null;
      }
      if (pidAlive(existing)) {
        throw protocolError(`lead service is already running (pid ${existing})`, 3);
      }
      try {
        unlinkSync(PID_FILE);
      } catch {
        /* another process removed it */
      }
    }
  }
  throw protocolError("could not create the lead service pid file", 3);
}
function removeOwnPidFile() {
  try {
    if (Number(readFileSync(PID_FILE, "utf8").trim()) === process.pid) unlinkSync(PID_FILE);
  } catch {
    /* already gone */
  }
}

function stackView() {
  try {
    const state = JSON.parse(readFileSync(STACK_FILE, "utf8"));
    return {
      state: state.state ?? null,
      sha: state.sha ?? null,
      generation: state.generation ?? null,
      startedAt: state.startedAt ?? null,
      error: state.error ?? null,
    };
  } catch {
    return null;
  }
}
function leasesView() {
  const registry = readRegistry(CONTROL_FILE);
  const out = {};
  for (const resource of ["environment", "integration"]) {
    out[resource] = leaseView(registry.leases?.[resource], Date.now());
  }
  return out;
}

const ttlMs = Math.max(1, Number(config.ttlMinutes) || 120) * 60_000;

function acquireServiceLeases(takeover) {
  withRegistryLock(CONTROL_FILE, () => {
    const registry = readRegistry(CONTROL_FILE);
    for (const resource of ["environment", "integration"]) {
      try {
        acquireLease(registry, resource, {
          owner: IDENTITY.owner,
          run: IDENTITY.run,
          ttlMs,
          force: takeover,
        });
      } catch (error) {
        throw protocolError(error.message, 3);
      }
    }
    writeRegistry(CONTROL_FILE, registry);
  });
}
function renewServiceLeases() {
  withRegistryLock(CONTROL_FILE, () => {
    const registry = readRegistry(CONTROL_FILE);
    for (const resource of ["environment", "integration"]) {
      const lease = registry.leases?.[resource];
      if (lease?.owner !== IDENTITY.owner || lease?.run !== IDENTITY.run) {
        throw protocolError(
          `${resource} lease is no longer held by ${IDENTITY.owner}/${IDENTITY.run}`,
          3,
        );
      }
      renewLease(registry, resource, { owner: IDENTITY.owner, run: IDENTITY.run, ttlMs });
    }
    writeRegistry(CONTROL_FILE, registry);
  });
}
function releaseServiceLeases() {
  try {
    withRegistryLock(CONTROL_FILE, () => {
      const registry = readRegistry(CONTROL_FILE);
      for (const resource of ["environment", "integration"]) {
        const lease = registry.leases?.[resource];
        if (lease?.owner === IDENTITY.owner && lease?.run === IDENTITY.run) {
          releaseLease(registry, resource, { owner: IDENTITY.owner, run: IDENTITY.run });
        }
      }
      writeRegistry(CONTROL_FILE, registry);
    });
  } catch (error) {
    log(`lead: could not release leases: ${error.message}`);
  }
}

function runCommand(command, args, extraEnv = {}, timeoutMs = config.timeoutMs ?? 0) {
  if (!Array.isArray(command) || command.length === 0) {
    throw protocolError("service action has no command", 3);
  }
  const executable = command[0] === "bun" ? BUN : command[0];
  const result = spawnSync(executable, [...command.slice(1), ...args], {
    cwd: HOST_ROOT,
    encoding: "utf8",
    env: { ...process.env, ...extraEnv },
    maxBuffer: 20 * 1024 * 1024,
    timeout: timeoutMs > 0 ? timeoutMs : undefined,
  });
  return {
    exitCode: result.status ?? 1,
    stdout: (result.stdout ?? "").trim(),
    stderr: (result.stderr ?? result.error?.message ?? "").trim(),
  };
}
function assertCommand(command, label) {
  if (command.exitCode !== 0) {
    const detail = tail(command.stderr || command.stdout);
    throw new Error(`${label} failed (exit ${command.exitCode})${detail ? `: ${detail}` : ""}`);
  }
  return command;
}
function stackCommand(mode) {
  const base = config.stack?.command ?? ["bun", "scripts/dev.mjs"];
  const modeArgs = mode === "reset" ? ["reset", "--yes"] : [mode];
  return [
    ...base.slice(1),
    ...modeArgs,
    "--owner",
    IDENTITY.owner,
    "--run",
    IDENTITY.run,
    "--json",
  ];
}
function runStack(mode) {
  const base = config.stack?.command ?? ["bun", "scripts/dev.mjs"];
  const command = assertCommand(
    runCommand(base, stackCommand(mode), {}, config.stack?.timeoutMs ?? 0),
    `stack ${mode}`,
  );
  let parsed;
  try {
    parsed = command.stdout ? JSON.parse(command.stdout) : null;
  } catch {
    parsed = null;
  }
  return {
    mode,
    exitCode: command.exitCode,
    stack: parsed
      ? {
          state: parsed.stack?.state ?? parsed.state ?? null,
          sha: parsed.stack?.sha ?? parsed.sha ?? null,
          generation: parsed.stack?.generation ?? parsed.generation ?? null,
        }
      : stackView(),
  };
}

function handleStack(request) {
  if (request.kind === "stack_reset" && request.payload?.confirm !== true) {
    throw new Error('stack_reset requires payload {"confirm": true} (destructive reset + seed)');
  }
  const main = refreshMainCheckout(HOST_ROOT);
  const mode = request.kind === "stack_reset" ? "reset" : "ensure";
  return { ...runStack(mode), main };
}

function handleMerge(request) {
  const payload = request.payload ?? {};
  const target = payload.sha ?? payload.branch;
  if (!target || typeof target !== "string") {
    throw protocolError("merge requires payload.sha or payload.branch", 2);
  }
  const targetCommit = spawnSync(
    "git",
    ["-C", HOST_ROOT, "rev-parse", "--verify", `${target}^{commit}`],
    {
      encoding: "utf8",
    },
  );
  if (targetCommit.status !== 0) {
    throw new Error(`cannot resolve merge target ${target}: ${(targetCommit.stderr ?? "").trim()}`);
  }
  const main = refreshMainCheckout(HOST_ROOT);
  const base = main.sha;
  const merge = spawnSync(
    "git",
    ["-C", HOST_ROOT, "merge", "--no-ff", "--no-edit", targetCommit.stdout.trim()],
    {
      encoding: "utf8",
    },
  );
  if (merge.status !== 0) {
    spawnSync("git", ["-C", HOST_ROOT, "merge", "--abort"], { encoding: "utf8" });
    const error = new Error(`merge conflict or failure for ${target}: ${tail(merge.stderr)}`);
    error.blocked = true;
    throw error;
  }
  const merged = spawnSync("git", ["-C", HOST_ROOT, "rev-parse", "HEAD"], { encoding: "utf8" });
  const mergedSha = (merged.stdout ?? "").trim();
  const gateResults = [];
  try {
    for (const gate of config.merge?.gates ?? []) {
      if (!Array.isArray(gate) || gate.length === 0) continue;
      const result = runCommand(gate, [], {}, config.merge?.gateTimeoutMs ?? 0);
      gateResults.push({ command: gate, exitCode: result.exitCode });
      if (result.exitCode !== 0) {
        throw new Error(
          `merge gate failed: ${gate.join(" ")} (exit ${result.exitCode}): ${tail(result.stderr || result.stdout)}`,
        );
      }
    }
    if (config.merge?.push !== false) {
      const push = spawnSync("git", ["-C", HOST_ROOT, "push", "origin", "main"], {
        encoding: "utf8",
      });
      if (push.status !== 0) {
        throw new Error(`push origin main failed: ${tail(push.stderr || push.stdout)}`);
      }
    }
  } catch (error) {
    const rollback = spawnSync("git", ["-C", HOST_ROOT, "reset", "--keep", base], {
      encoding: "utf8",
    });
    if (rollback.status !== 0) {
      const blocked = new Error(
        `${error.message}; rollback to ${base.slice(0, 8)} also failed: ${tail(rollback.stderr)}`,
      );
      blocked.blocked = true;
      throw blocked;
    }
    throw error;
  }
  return {
    mergedSha,
    base,
    target,
    gates: gateResults.map(({ command, exitCode }) => ({ command: command.join(" "), exitCode })),
    pushed: config.merge?.push !== false,
  };
}

function handleWalkRequest(request) {
  const payload = request.payload ?? {};
  const required = ["row", "what", "surface", "needs"];
  for (const key of required) {
    if (!payload[key] || typeof payload[key] !== "string") {
      throw protocolError(`walk_request requires payload.${key}`, 2);
    }
  }
  const base = config.stack?.command ?? ["bun", "scripts/dev.mjs"];
  const args = [
    "walk",
    "request",
    "--row",
    payload.row,
    "--what",
    payload.what,
    "--surface",
    payload.surface,
    "--needs",
    payload.needs,
    "--owner",
    request.owner ?? IDENTITY.owner,
    "--run",
    request.run ?? IDENTITY.run,
    "--json",
  ];
  if (payload.freshReset === true) args.push("--fresh-reset");
  if (payload.requesterSession) args.push("--requester-session", payload.requesterSession);
  const result = assertCommand(runCommand(base, args), "walk request");
  let parsed;
  try {
    parsed = result.stdout ? JSON.parse(result.stdout) : null;
  } catch {
    parsed = null;
  }
  return { walk: parsed, exitCode: result.exitCode };
}

function handleAction(request) {
  const action = config.actions?.[request.kind];
  if (!action) throw protocolError(`no handler configured for request kind "${request.kind}"`, 2);
  const command = Array.isArray(action.command) ? action.command : config.stack?.command;
  const args = Array.isArray(action.args)
    ? action.args.map((arg) => {
        if (arg === "${payload}" || arg === "$PAYLOAD")
          return JSON.stringify(request.payload ?? {});
        if (arg === "$REQUEST_ID") return request.id;
        if (arg === "$KIND") return request.kind;
        return arg;
      })
    : [];
  const result = assertCommand(
    runCommand(command, args, {
      LEAD_REQUEST_ID: request.id,
      LEAD_KIND: request.kind,
      LEAD_PAYLOAD: JSON.stringify(request.payload ?? {}),
      LEAD_OWNER: request.owner ?? "",
      LEAD_RUN: request.run ?? "",
      LEAD_REQUESTER: request.requester ?? "",
    }),
    `action ${request.kind}`,
  );
  return { exitCode: result.exitCode, stdout: tail(result.stdout), stderr: tail(result.stderr) };
}

function runRequest(request) {
  switch (request.kind) {
    case "stack_ensure":
    case "stack_refresh":
    case "stack_reset":
      return handleStack(request);
    case "merge":
      return handleMerge(request);
    case "walk_request":
      return handleWalkRequest(request);
    default:
      return handleAction(request);
  }
}

function processOne() {
  const request = withStore(REQUESTS_FILE, (store) => claimNext(store));
  if (!request) return false;
  let outcome = null;
  try {
    const result = runRequest(request);
    outcome = { status: "done", result };
  } catch (error) {
    outcome = {
      status: error?.blocked ? "blocked" : "failed",
      error: error?.message ?? String(error),
    };
  }
  withStore(REQUESTS_FILE, (store) => complete(store, request.id, { ...outcome, now: Date.now() }));
  if (
    request.kind === "merge" &&
    outcome.status === "done" &&
    config.merge?.autoStackRefresh !== false
  ) {
    withStore(REQUESTS_FILE, (store) =>
      enqueue(store, {
        kind: "stack_refresh",
        payload: {},
        owner: IDENTITY.owner,
        run: IDENTITY.run,
        requester: "lead-service",
        allowedKinds: ALLOWED_KINDS,
      }),
    );
  }
  const line = `[${new Date().toISOString()}] ${request.id} ${request.kind} ${outcome.status}${outcome.error ? `: ${outcome.error}` : ""}`;
  log(line);
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileSync(LOG_FILE, `${line}\n`, { flag: "a" });
  } catch {
    /* logging must not fail the service */
  }
  return true;
}

async function cmdServe() {
  rejectUnknownOptions(new Set(["--once", "--poll", "--takeover"]));
  const once = flag("--once");
  const takeover = flag("--takeover");
  const pollMs = Math.max(50, Number(value("--poll", "1000")) || 1000);
  acquireServiceLeases(takeover);
  writePidFile();
  let stopping = false;
  let fatal = null;
  const stop = () => {
    stopping = true;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  let lastRenew = Date.now();
  const renewEvery = Math.max(1000, Math.min(ttlMs / 3, 10 * 60_000));
  try {
    while (!stopping) {
      if (Date.now() - lastRenew >= renewEvery) {
        try {
          renewServiceLeases();
          lastRenew = Date.now();
        } catch (error) {
          fatal = error;
          break;
        }
      }
      const handled = processOne();
      if (once) break;
      if (!handled) await sleep(pollMs);
    }
  } finally {
    removeOwnPidFile();
    releaseServiceLeases();
  }
  if (fatal) throw fatal;
  return 0;
}

function cmdStart() {
  rejectUnknownOptions(new Set(["--takeover"]));
  const running = servicePid();
  if (running) throw protocolError(`lead service is already running (pid ${running})`, 3);
  mkdirSync(STATE_DIR, { recursive: true });
  let fd;
  try {
    fd = openSync(LOG_FILE, "a");
  } catch {
    fd = "ignore";
  }
  const args = [SCRIPT_FILE, "serve"];
  if (flag("--takeover")) args.push("--takeover");
  const child = spawn(BUN, args, {
    cwd: HOST_ROOT,
    detached: true,
    stdio: ["ignore", fd, fd],
    env: process.env,
  });
  child.unref();
  if (typeof fd === "number") closeSync(fd);
  const deadline = Date.now() + 5000;
  let pid = null;
  while (Date.now() < deadline) {
    pid = servicePid();
    if (pid) break;
    spawnSync(BUN, ["-e", "await new Promise((r) => setTimeout(r, 100))"], { stdio: "ignore" });
  }
  if (!pid)
    throw protocolError(
      "lead service did not start within 5 s; check .dsh/control/lead/service.log",
      3,
    );
  return { started: true, pid, log: LOG_FILE };
}

function cmdStop() {
  const pid = servicePid();
  if (!pid) {
    releaseServiceLeases();
    return { stopped: false, pid: null };
  }
  try {
    process.kill(pid);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && pidAlive(pid)) {
    spawnSync(BUN, ["-e", "await new Promise((r) => setTimeout(r, 100))"], { stdio: "ignore" });
  }
  if (pidAlive(pid)) throw protocolError(`lead service pid ${pid} did not exit`, 3);
  removeStalePidFile();
  releaseServiceLeases();
  return { stopped: true, pid };
}
function removeStalePidFile() {
  try {
    const pid = Number(readFileSync(PID_FILE, "utf8").trim());
    if (!pidAlive(pid)) unlinkSync(PID_FILE);
  } catch {
    /* gone */
  }
}

async function cmdWait() {
  rejectUnknownOptions(new Set(["--timeout", "--poll"]));
  const id = firstPositional();
  if (!id) throw protocolError("wait requires a request id", 2);
  const timeoutMs = Math.max(1, Number(value("--timeout", "300")) || 300) * 1000;
  const pollMs = Math.max(50, Number(value("--poll", "250")) || 250);
  const start = Date.now();
  for (;;) {
    const store = readStore(REQUESTS_FILE);
    const request = store.requests[id];
    if (!request) throw protocolError(`unknown request ${id}`, 2);
    if (TERMINAL_STATUSES.has(request.status)) {
      return { protocol: PROTOCOL_VERSION, request: { ...request, timedOut: false } };
    }
    if (Date.now() - start >= timeoutMs) {
      const error = protocolError(`wait timed out for ${id} (status ${request.status})`, 1);
      error.request = request;
      throw error;
    }
    await sleep(pollMs);
  }
}

function cmdStatus() {
  rejectUnknownOptions(new Set(["--request"]));
  const id = value("--request", null) ?? firstPositional();
  const store = readStore(REQUESTS_FILE);
  let request = null;
  if (id) {
    request = store.requests[id];
    if (!request) throw protocolError(`unknown request ${id}`, 2);
  }
  const pid = servicePid();
  return {
    protocol: PROTOCOL_VERSION,
    service: { running: Boolean(pid), pid, owner: IDENTITY.owner, run: IDENTITY.run },
    queue: summary(store),
    leases: leasesView(),
    stack: stackView(),
    ...(request ? { request } : {}),
  };
}

function cmdRequest() {
  rejectUnknownOptions(new Set(["--kind", "--payload", "--owner", "--run", "--requester"]));
  const kind = value("--kind", null);
  if (!kind) throw protocolError("request requires --kind", 2);
  if (!ALLOWED_KINDS.has(kind)) {
    throw protocolError(
      `unknown request kind "${kind}" (expected ${[...ALLOWED_KINDS].join(", ")})`,
      2,
    );
  }
  let payload = {};
  const rawPayload = value("--payload", null);
  if (rawPayload !== null) {
    try {
      payload = JSON.parse(rawPayload);
    } catch (error) {
      throw protocolError(`--payload must be JSON: ${error.message}`, 2);
    }
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
      throw protocolError("--payload must be a JSON object", 2);
    }
  }
  const owner = value("--owner", IDENTITY.owner);
  const run = value("--run", IDENTITY.run);
  const requester = value("--requester", null);
  const request = withStore(REQUESTS_FILE, (store) =>
    enqueue(store, {
      kind,
      payload,
      owner,
      run,
      requester,
      allowedKinds: ALLOWED_KINDS,
    }),
  );
  return { protocol: PROTOCOL_VERSION, request };
}

function cmdCancel() {
  rejectUnknownOptions(new Set(["--owner", "--run"]));
  const id = firstPositional();
  if (!id) throw protocolError("cancel requires a request id", 2);
  const actor = `${value("--owner", IDENTITY.owner)}/${value("--run", IDENTITY.run)}`;
  const request = withStore(REQUESTS_FILE, (store) => cancel(store, id, actor));
  return { protocol: PROTOCOL_VERSION, request };
}

function cmdDoctor() {
  const pid = servicePid();
  return {
    protocol: PROTOCOL_VERSION,
    hostRoot: HOST_ROOT,
    configFile: existsSync(CONFIG_FILE) ? CONFIG_FILE : null,
    identity: IDENTITY,
    stateDir: STATE_DIR,
    requestsFile: REQUESTS_FILE,
    pidFile: PID_FILE,
    logFile: LOG_FILE,
    service: { running: Boolean(pid), pid },
    leases: leasesView(),
    stack: stackView(),
    queue: summary(readStore(REQUESTS_FILE)),
    kinds: [...ALLOWED_KINDS],
  };
}

function human(valueToPrint, command) {
  if (jsonOutput) {
    stdoutJson(valueToPrint);
    return;
  }
  if (command === "request" && valueToPrint.request) {
    console.log(
      `${valueToPrint.request.id} ${valueToPrint.request.kind} ${valueToPrint.request.status}`,
    );
    return;
  }
  if (command === "wait" || command === "cancel") {
    const request = valueToPrint.request ?? valueToPrint;
    console.log(
      `${request.id} ${request.kind} ${request.status}${request.error ? ` — ${request.error}` : ""}`,
    );
    return;
  }
  if (command === "status" || command === "doctor" || command === "start" || command === "stop") {
    console.log(JSON.stringify(valueToPrint, null, 2));
    return;
  }
  console.log(JSON.stringify(valueToPrint, null, 2));
}

async function main() {
  const command = rawArgs[0];
  if (!command || command === "--help" || command === "-h") {
    console.log(`usage: bun scripts/lead.mjs <command> [options]

  status [requestId] [--request id] [--json]  service/queue/stack/lease status (read-only)
  request --kind K [--payload JSON] [--requester id] [--owner O] [--run R] [--json]
  wait <id> [--timeout seconds] [--json]      wait for a terminal request state
  cancel <id> [--json]                        cancel a queued request
  serve [--once] [--poll ms] [--takeover]     run the singleton service loop (owns both leases)
  start [--takeover] [--json]                 start the detached service
  stop [--json]                               stop the service and release its leases
  doctor [--json]                             diagnose config/leases/pid/queue

  protocol v1; service config: .lead/service.json (see docs/2026-12-30/RFC-GENERIC-DSH-LEAD-PLUGIN.md)`);
    return 0;
  }
  let valueToPrint;
  switch (command) {
    case "status":
      valueToPrint = cmdStatus();
      break;
    case "request":
      valueToPrint = cmdRequest();
      break;
    case "wait":
      valueToPrint = await cmdWait();
      break;
    case "cancel":
      valueToPrint = cmdCancel();
      break;
    case "serve":
      await cmdServe();
      return 0;
    case "start":
      valueToPrint = cmdStart();
      break;
    case "stop":
      valueToPrint = cmdStop();
      break;
    case "doctor":
      valueToPrint = cmdDoctor();
      break;
    default:
      throw protocolError(`unknown command "${command}"`, 2);
  }
  human(valueToPrint, command);
  return 0;
}

try {
  const code = await main();
  process.exit(code ?? 0);
} catch (error) {
  const exitCode = error?.exitCode ?? 1;
  const payload = { protocol: PROTOCOL_VERSION, error: error?.message ?? String(error) };
  if (jsonOutput) stdoutJson(payload);
  else log(payload.error);
  if (exitCode === 1) log("lead: command failed");
  process.exit(exitCode);
}
