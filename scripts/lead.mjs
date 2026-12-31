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
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  WORKTREE_CAP,
  acquireLease,
  readWalks,
  renderWalkDoc,
  leaseView,
  readRegistry,
  releaseLease,
  renewLease,
  writeWalks,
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
  stackCommandArgs,
  summary,
  withStore,
} from "./lead-core.mjs";
import { readJunitReport } from "./junit-report.mjs";

const SCRIPT_FILE = fileURLToPath(import.meta.url);
const SCRIPT_ROOT = resolve(dirname(SCRIPT_FILE), "..");
const BUN = process.versions.bun ? process.execPath : "bun";
const HOST_ROOT = resolveHostRoot(process.cwd()) ?? resolveHostRoot(SCRIPT_ROOT) ?? SCRIPT_ROOT;
const CONFIG_FILE = join(HOST_ROOT, ".lead", "service.json");

/**
 * Child processes of the service must not inherit the developer `.env` that may have been loaded
 * into the service process when it was launched through `bun run lead`. Gate tests run with
 * `--no-env-file` and assume a clean environment (as in CI); leaking local DB/Redis/auth settings
 * turns them into false failures. Stack commands load `.env` themselves through dev.mjs.
 */
function localEnvKeys() {
  try {
    return new Set(
      readFileSync(join(HOST_ROOT, ".env"), "utf8")
        .split(/\r?\n/)
        .map((line) => /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1])
        .filter(Boolean),
    );
  } catch {
    return new Set();
  }
}
const LOCAL_ENV_KEYS = localEnvKeys();

function serviceChildEnv(extraEnv = {}) {
  const env = { ...process.env };
  for (const key of LOCAL_ENV_KEYS) delete env[key];
  return { ...env, ...extraEnv };
}

const rawArgs = process.argv.slice(2);
const jsonOutput = rawArgs.includes("--json");
const log = (...parts) => console.error(...parts);

function parseConfig() {
  const defaults = {
    protocol: PROTOCOL_VERSION,
    identity: { owner: "lead-service", run: "host" },
    ttlMinutes: 120,
    stateDir: ".dsh/control/lead",
    walkWindowMinutes: 30,
    stack: { command: ["bun", "scripts/dev.mjs"] },
    merge: { push: true, autoStackRefresh: true, maxBatch: 5 },
    gate: { checkout: "../noname-gate", setup: [], profiles: {} },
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
    gate: { ...defaults.gate, ...(parsed.gate ?? {}) },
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
const RUN_LOG_DIR = join(STATE_DIR, "logs");
const CONTROL_FILE = join(HOST_ROOT, ".dsh", "control", "leases.json");
const STACK_FILE = join(HOST_ROOT, ".dsh", "run", "stack.json");
const WALKS_FILE = join(HOST_ROOT, ".dsh", "control", "walks.json");
const WALK_DOC_FILE = join(HOST_ROOT, "docs", "progress", "LIVE-WALKS.md");
const STATUS_DOC_FILE = join(HOST_ROOT, "docs", "progress", "COORDINATION-STATUS.md");
const WALK_WINDOW_FILE = join(STATE_DIR, "walk-window.json");
const SERVICE_STATE_FILE = join(STATE_DIR, "service-state.json");
const GATE_CACHE_FILE = join(STATE_DIR, "gate-cache.json");
const IDENTITY = config.identity;
const ALLOWED_KINDS = new Set([...KNOWN_KINDS, ...Object.keys(config.actions ?? {})]);

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const stdoutJson = (value) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
const tail = (text, limit = 4000) => {
  const value = String(text ?? "");
  return value.length > limit ? `…${value.slice(-limit)}` : value;
};

let ACTIVE_COMMAND_LOG = null;

function logSlug(command) {
  return (
    command
      .slice(0, 3)
      .map(String)
      .join(" ")
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "command"
  );
}

function beginRequestLog(requestId, attempt = 1) {
  const safeId = String(requestId ?? "request").replace(/[^A-Za-z0-9._-]/g, "_");
  const safeAttempt = Number.isInteger(attempt) && attempt > 0 ? attempt : 1;
  const active = {
    requestId: safeId,
    attempt: safeAttempt,
    dir: join(RUN_LOG_DIR, safeId, String(safeAttempt)),
    sequence: 0,
    files: [],
    artifactSequence: 0,
    artifacts: [],
  };
  ACTIVE_COMMAND_LOG = active;
  return active;
}

function endRequestLog() {
  const active = ACTIVE_COMMAND_LOG;
  ACTIVE_COMMAND_LOG = null;
  return active;
}

function allocateCommandLog(command) {
  const active = ACTIVE_COMMAND_LOG;
  if (!active) return null;
  active.sequence += 1;
  const file = join(
    active.dir,
    `${String(active.sequence).padStart(2, "0")}-${logSlug(command)}.log`,
  );
  try {
    mkdirSync(active.dir, { recursive: true });
    active.files.push(file);
    return file;
  } catch {
    return null;
  }
}

function allocateGateArtifact(stepName, extension) {
  const active = ACTIVE_COMMAND_LOG;
  if (!active) return null;
  active.artifactSequence += 1;
  const safeStep =
    String(stepName ?? "step")
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "step";
  const file = join(
    active.dir,
    `artifact-${String(active.artifactSequence).padStart(2, "0")}-${safeStep}.${extension}`,
  );
  try {
    mkdirSync(active.dir, { recursive: true });
    active.artifacts.push(file);
    return file;
  } catch {
    return null;
  }
}

function readGateResultReport(file) {
  if (!file) return { status: "missing", file: null, error: "no gate-result path was supplied" };
  if (!existsSync(file)) {
    return { status: "missing", file, error: "gate result file was not created" };
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return { status: "invalid", file, error: error?.message ?? String(error) };
  }
  if (!parsed || typeof parsed !== "object" || parsed.protocol !== 1) {
    return { status: "invalid", file, error: "gate result file has no protocol 1 object" };
  }
  return { status: "parsed", file, ...parsed };
}

function writeCommandLog(file, command, cwd, startedAt, finishedAt, result, rawStdout, rawStderr) {
  const active = ACTIVE_COMMAND_LOG;
  const lines = [
    "# lead command log",
    `# request: ${active?.requestId ?? ""}`,
    `# attempt: ${active?.attempt ?? ""}`,
    `# command: ${JSON.stringify(command)}`,
    `# cwd: ${cwd}`,
    `# startedAt: ${startedAt}`,
    `# finishedAt: ${finishedAt}`,
    `# exitCode: ${result.status ?? "null"}`,
    `# signal: ${result.signal ?? "null"}`,
    `# timedOut: ${result.error?.code === "ETIMEDOUT"}`,
    `# captureError: ${result.error?.message ?? ""}`,
    "--- stdout ---",
    rawStdout,
    "--- stderr ---",
    rawStderr,
    "",
  ];
  try {
    writeFileSync(file, lines.join("\n"));
    return "";
  } catch (error) {
    return error?.message ?? String(error);
  }
}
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
function walkWindowView() {
  const window = readWalkWindow();
  if (!window) return null;
  return { ...window, expired: Date.parse(window.expiresAt) <= Date.now() };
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

function readWalkWindow() {
  try {
    const parsed = JSON.parse(readFileSync(WALK_WINDOW_FILE, "utf8"));
    if (!parsed || typeof parsed.session !== "string" || !Array.isArray(parsed.ids)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeWalkWindow(window) {
  mkdirSync(STATE_DIR, { recursive: true });
  const temporary = `${WALK_WINDOW_FILE}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(window, null, 2)}\n`);
  renameSync(temporary, WALK_WINDOW_FILE);
}

function readServiceState() {
  try {
    const parsed = JSON.parse(readFileSync(SERVICE_STATE_FILE, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeServiceState(patch = {}) {
  const now = Date.now();
  const next = {
    ...readServiceState(),
    ...patch,
    updatedAt: new Date(now).toISOString(),
  };
  mkdirSync(STATE_DIR, { recursive: true });
  const temporary = `${SERVICE_STATE_FILE}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(temporary, SERVICE_STATE_FILE);
  return next;
}

function tickServiceHeartbeat() {
  return writeServiceState({ pid: process.pid, heartbeatAt: new Date().toISOString() });
}

function serviceStateView() {
  const pid = servicePid();
  const state = readServiceState();
  return {
    running: Boolean(pid),
    pid,
    owner: IDENTITY.owner,
    run: IDENTITY.run,
    startedAt: state.startedAt ?? null,
    heartbeatAt: state.heartbeatAt ?? null,
    maintenance: Boolean(state.maintenance),
    maintenanceReason: state.maintenanceReason ?? null,
  };
}

function clearWalkWindow() {
  try {
    unlinkSync(WALK_WINDOW_FILE);
  } catch {
    /* already gone */
  }
}

function writeGeneratedWalkDoc(walks, now = Date.now()) {
  mkdirSync(dirname(WALK_DOC_FILE), { recursive: true });
  const temporary = `${WALK_DOC_FILE}.${process.pid}.tmp`;
  writeFileSync(temporary, renderWalkDoc(walks, { now }));
  renameSync(temporary, WALK_DOC_FILE);
}

/**
 * Expire a walk window whose session never completed it: release only the walk
 * entries still claimed by that session back to `requested`, mark the walk
 * session expired, regenerate LIVE-WALKS.md and drop the window.
 */
function expireWalkWindowIfStale(now = Date.now()) {
  const window = readWalkWindow();
  if (!window) return null;
  if (Date.parse(window.expiresAt) > now) return window;
  withRegistryLock(WALKS_FILE, () => {
    const walks = readWalks(WALKS_FILE);
    let changed = false;
    for (const id of window.ids) {
      const entry = walks.walks?.[id];
      if (entry?.status === "claimed" && entry.sessionId === window.session) {
        entry.status = "requested";
        delete entry.claimedBy;
        delete entry.sessionId;
        delete entry.claimedAt;
        delete entry.stackSha;
        delete entry.stackGeneration;
        changed = true;
      }
    }
    const session = walks.sessions?.[window.session];
    if (session?.status === "claimed") {
      session.status = "expired";
      session.completedAt = new Date(now).toISOString();
      session.result = "blocked";
      session.evidence = "lead-service: walk window expired";
      changed = true;
    }
    if (changed) {
      writeWalks(WALKS_FILE, walks);
      writeGeneratedWalkDoc(walks, now);
    }
  });
  clearWalkWindow();
  log(
    `[${new Date(now).toISOString()}] walk window ${window.session} expired (requester ${window.requester ?? "unknown"}); claimed walks released`,
  );
  return null;
}

function normalizeWalkIds(raw) {
  const values = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [];
  const ids = values
    .filter((value) => typeof value === "string")
    .map((value) => value.trim())
    .filter(Boolean);
  if (ids.length === 0) {
    throw protocolError(
      "walk ids are required (payload.ids array or comma-separated payload.id)",
      2,
    );
  }
  return [...new Set(ids)];
}

function checkpointRequest(request, phase, journalPatch = {}) {
  const journal = { ...(request.journal ?? {}), ...journalPatch };
  request.phase = phase;
  request.journal = journal;
  withStore(REQUESTS_FILE, (store) => {
    const current = store.requests[request.id];
    if (!current || current.status !== "running") return;
    current.phase = phase;
    current.journal = { ...(current.journal ?? {}), ...journalPatch };
    current.updatedAt = new Date().toISOString();
  });
}

function runCommand(
  command,
  args,
  extraEnv = {},
  timeoutMs = config.timeoutMs ?? 0,
  cwd = HOST_ROOT,
) {
  if (!Array.isArray(command) || command.length === 0) {
    throw protocolError("service action has no command", 3);
  }
  const executable = command[0] === "bun" ? BUN : command[0];
  const startedAt = new Date().toISOString();
  const logFile = allocateCommandLog(command);
  const argv = [...command.slice(1), ...args];
  let result;
  let rawStdout = "";
  let rawStderr = "";
  let spawned = false;
  if (logFile) {
    const stdoutFile = `${logFile}.stdout.tmp`;
    const stderrFile = `${logFile}.stderr.tmp`;
    let stdoutFd;
    let stderrFd;
    try {
      stdoutFd = openSync(stdoutFile, "w");
      stderrFd = openSync(stderrFile, "w");
      result = spawnSync(executable, argv, {
        cwd,
        env: serviceChildEnv(extraEnv),
        stdio: ["ignore", stdoutFd, stderrFd],
        timeout: timeoutMs > 0 ? timeoutMs : undefined,
      });
      spawned = true;
    } catch {
      /* fall back to captured-pipe execution below */
    } finally {
      if (stdoutFd !== undefined) closeSync(stdoutFd);
      if (stderrFd !== undefined) closeSync(stderrFd);
    }
    if (spawned) {
      try {
        rawStdout = readFileSync(stdoutFile, "utf8");
        rawStderr = readFileSync(stderrFile, "utf8");
      } catch {
        /* leave the command result intact even if reading the capture fails */
      }
      try {
        unlinkSync(stdoutFile);
      } catch {
        /* temporary capture file */
      }
      try {
        unlinkSync(stderrFile);
      } catch {
        /* temporary capture file */
      }
    }
  }
  if (!spawned) {
    result = spawnSync(executable, argv, {
      cwd,
      encoding: "utf8",
      env: serviceChildEnv(extraEnv),
      maxBuffer: 20 * 1024 * 1024,
      timeout: timeoutMs > 0 ? timeoutMs : undefined,
    });
    rawStdout = result.stdout ?? "";
    rawStderr = result.stderr ?? result.error?.message ?? "";
  }
  if (!rawStderr && result.error?.message) rawStderr = result.error.message;
  const finishedAt = new Date().toISOString();
  const logError = logFile
    ? writeCommandLog(
        logFile,
        [executable, ...command.slice(1), ...args],
        cwd,
        startedAt,
        finishedAt,
        result,
        rawStdout,
        rawStderr,
      )
    : "";
  return {
    exitCode: result.status ?? 1,
    stdout: rawStdout.trim(),
    stderr: rawStderr.trim(),
    ...(logFile ? { logFile } : {}),
    ...(logError ? { logError } : {}),
  };
}
function assertCommand(command, label) {
  if (command.exitCode !== 0) {
    const detail = tail(command.stderr || command.stdout);
    const error = new Error(
      `${label} failed (exit ${command.exitCode})${detail ? `: ${detail}` : ""}`,
    );
    if (command.logFile) error.logFile = command.logFile;
    if (command.logError) error.logError = command.logError;
    throw error;
  }
  return command;
}
function readGateCache() {
  try {
    const parsed = JSON.parse(readFileSync(GATE_CACHE_FILE, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : { version: 1, entries: {} };
  } catch {
    return { version: 1, entries: {} };
  }
}
function writeGateCache(cache) {
  mkdirSync(STATE_DIR, { recursive: true });
  const temporary = `${GATE_CACHE_FILE}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(cache, null, 2)}\n`);
  renameSync(temporary, GATE_CACHE_FILE);
}
function expandGateArg(arg, vars) {
  return arg
    .replaceAll("${base}", vars.base ?? "")
    .replaceAll("${head}", vars.head ?? "")
    .replaceAll("${tree}", vars.tree ?? "")
    .replaceAll("${profile}", vars.profile ?? "");
}
function ensureGateCheckout() {
  const configured = config.gate?.checkout;
  if (!configured) {
    throw new Error(
      "gate.checkout is not configured; the merge train needs a dedicated clean checkout",
    );
  }
  const gatePath = resolve(HOST_ROOT, configured);
  const inside = spawnSync("git", ["-C", gatePath, "rev-parse", "--is-inside-work-tree"], {
    encoding: "utf8",
  });
  if (inside.status === 0 && inside.stdout.trim() === "true") {
    const hostCommon = spawnSync(
      "git",
      ["-C", HOST_ROOT, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { encoding: "utf8" },
    );
    const gateCommon = spawnSync(
      "git",
      ["-C", gatePath, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { encoding: "utf8" },
    );
    if (
      hostCommon.status === 0 &&
      gateCommon.status === 0 &&
      hostCommon.stdout.trim() !== gateCommon.stdout.trim()
    ) {
      throw new Error(`gate checkout ${gatePath} belongs to a different git repository`);
    }
    return gatePath;
  }
  if (existsSync(gatePath)) {
    throw new Error(`gate checkout path ${gatePath} exists but is not a git checkout`);
  }
  const fetch = spawnSync("git", ["-C", HOST_ROOT, "fetch", "origin"], { encoding: "utf8" });
  if (fetch.status !== 0) {
    throw new Error(`cannot fetch origin to create gate checkout: ${tail(fetch.stderr)}`);
  }
  const add = spawnSync(
    "git",
    ["-C", HOST_ROOT, "worktree", "add", "--detach", gatePath, "origin/main"],
    { encoding: "utf8" },
  );
  if (add.status !== 0) {
    throw new Error(`cannot create gate checkout ${gatePath}: ${tail(add.stderr)}`);
  }
  for (const setup of config.gate?.setup ?? []) {
    const command = Array.isArray(setup) ? setup : setup?.command;
    if (!Array.isArray(command) || command.length === 0) continue;
    assertCommand(
      runCommand(command, [], {}, config.gate?.setupTimeoutMs ?? 0, gatePath),
      `gate setup ${command.join(" ")}`,
    );
  }
  return gatePath;
}
function prepareGateCheckout(gatePath) {
  const fetch = spawnSync("git", ["-C", gatePath, "fetch", "origin"], { encoding: "utf8" });
  if (fetch.status !== 0) throw new Error(`gate checkout fetch failed: ${tail(fetch.stderr)}`);
  const reset = spawnSync("git", ["-C", gatePath, "reset", "--hard", "origin/main"], {
    encoding: "utf8",
  });
  if (reset.status !== 0) throw new Error(`gate checkout reset failed: ${tail(reset.stderr)}`);
  spawnSync("git", ["-C", gatePath, "clean", "-fd"], { encoding: "utf8" });
  const head = spawnSync("git", ["-C", gatePath, "rev-parse", "HEAD"], { encoding: "utf8" });
  const sha = (head.stdout ?? "").trim();
  const tree = spawnSync("git", ["-C", gatePath, "rev-parse", `HEAD^{tree}`], {
    encoding: "utf8",
  });
  return { sha, treeSha: (tree.stdout ?? "").trim() };
}
function gateFailureDetails(profileName, vars, step, stepResult, missingReason = null) {
  const gateReport = stepResult.gateReport?.status === "parsed" ? stepResult.gateReport : null;
  const failedStep = gateReport?.failedStep ?? step.name;
  return {
    profile: profileName,
    treeSha: vars.tree,
    step: step.name,
    failedStep,
    exitCode: stepResult.exitCode,
    failedTests: stepResult.junit?.status === "parsed" ? stepResult.junit.failedTests : null,
    totals: stepResult.junit?.status === "parsed" ? stepResult.junit.totals : null,
    diagnostics: gateReport?.diagnostics ?? null,
    junitAvailable: stepResult.junit?.status === "parsed",
    junit: stepResult.junit ?? null,
    gateReport: stepResult.gateReport ?? null,
    logFile: stepResult.logFile ?? null,
    logError: stepResult.logError ?? null,
    junitFile: stepResult.junitFile ?? null,
    gateResultFile: stepResult.gateResultFile ?? null,
    ...(missingReason ? { missingReport: missingReason } : {}),
  };
}
function gateErrorMessage(profileName, step, details, rawOutput) {
  const where =
    details.failedStep && details.failedStep !== step.name
      ? `${step.name} → ${details.failedStep}`
      : step.name;
  const parts = [`gate profile ${profileName} failed at ${where} (exit ${details.exitCode})`];
  if (details.missingReport) parts.push(details.missingReport);
  const wrapperFailedStep =
    details.gateReport?.status === "parsed" ? details.gateReport.failedStep : null;
  const failedAtTest = wrapperFailedStep === null ? true : wrapperFailedStep === "test";
  if (
    step.junit &&
    details.junit &&
    details.junit.status !== "parsed" &&
    !details.missingReport &&
    failedAtTest
  ) {
    parts.push(
      `JUnit report ${details.junit.status}${details.junit.error ? `: ${details.junit.error}` : ""}`,
    );
  }
  if (details.failedTests?.length) {
    const names = details.failedTests
      .slice(0, 3)
      .map((test) => `${test.file ?? test.suite ?? "?"} > ${test.name}`)
      .join("; ");
    parts.push(`${details.failedTests.length} failed test(s): ${names}`);
  }
  const diagnostic = details.diagnostics?.[0];
  if (diagnostic) parts.push(diagnostic);
  else if (!details.failedTests?.length && rawOutput) parts.push(tail(rawOutput, 500));
  return parts.join(" — ");
}
function runGateProfile(profileName, gatePath, vars, checkpoint) {
  const profile = config.gate?.profiles?.[profileName];
  if (!profile) {
    throw new Error(`gate profile "${profileName}" is not configured in .lead/service.json`);
  }
  const steps = (profile.steps ?? []).map((step) => {
    const command = Array.isArray(step) ? step : step?.command;
    if (!Array.isArray(command) || command.length === 0) {
      throw new Error(`gate profile "${profileName}" has an invalid step`);
    }
    const name = Array.isArray(step) ? command.join(" ") : (step.name ?? command.join(" "));
    return {
      name,
      command: command.map((arg) => expandGateArg(String(arg), vars)),
      junit: Boolean(step.junit),
      gateResult: Boolean(step.gateResult),
    };
  });
  const configHash = createHash("sha256")
    .update(JSON.stringify({ profileName, profile, setup: config.gate?.setup ?? [] }))
    .digest("hex")
    .slice(0, 16);
  const cacheKey = `${profileName}:${vars.tree}:${configHash}`;
  const cache = readGateCache();
  const cachedEntry = cache.entries?.[cacheKey];
  if (cachedEntry?.passed) {
    checkpoint("gates", {
      profile: profileName,
      treeSha: vars.tree,
      gateResults: cachedEntry.results,
      cached: true,
    });
    return {
      profile: profileName,
      treeSha: vars.tree,
      cached: true,
      results: cachedEntry.results,
    };
  }
  const results = [];
  for (const step of steps) {
    checkpoint("gates", { profile: profileName, treeSha: vars.tree, gateResults: results });
    const junitFile = step.junit ? allocateGateArtifact(step.name, "junit.xml") : null;
    const gateResultFile = step.gateResult ? allocateGateArtifact(step.name, "result.json") : null;
    const extraEnv = {};
    if (junitFile) extraEnv.LEAD_JUNIT_FILE = junitFile;
    if (gateResultFile) extraEnv.LEAD_GATE_RESULT_FILE = gateResultFile;
    const result = runCommand(
      step.command,
      [],
      extraEnv,
      config.gate?.stepTimeoutMs ?? config.merge?.gateTimeoutMs ?? 0,
      gatePath,
    );
    const junit = step.junit ? readJunitReport(junitFile) : { status: "not-requested", file: null };
    const gateReport = step.gateResult
      ? readGateResultReport(gateResultFile)
      : { status: "not-requested" };
    const stepResult = {
      name: step.name,
      command: step.command.join(" "),
      exitCode: result.exitCode,
      ...(result.logFile ? { logFile: result.logFile } : {}),
      ...(result.logError ? { logError: result.logError } : {}),
      ...(junitFile ? { junitFile } : {}),
      ...(gateResultFile ? { gateResultFile } : {}),
      junit,
      gateReport,
    };
    results.push(stepResult);
    checkpoint("gates", { profile: profileName, treeSha: vars.tree, gateResults: results });
    let missingReason = null;
    if (result.exitCode === 0) {
      if (step.junit && junit.status !== "parsed") {
        missingReason = `required JUnit report ${junit.status}${junit.error ? `: ${junit.error}` : ""}`;
      } else if (step.gateResult && gateReport.status !== "parsed") {
        missingReason = `required verify result ${gateReport.status}${gateReport.error ? `: ${gateReport.error}` : ""}`;
      }
    }
    if (result.exitCode !== 0 || missingReason) {
      const details = gateFailureDetails(profileName, vars, step, stepResult, missingReason);
      details.gateResults = results;
      const error = new Error(
        gateErrorMessage(profileName, step, details, result.stderr || result.stdout),
      );
      error.details = details;
      error.gateResults = results;
      if (result.logFile) error.logFile = result.logFile;
      if (result.logError) error.logError = result.logError;
      throw error;
    }
  }
  const entry = {
    passed: true,
    treeSha: vars.tree,
    profile: profileName,
    configHash,
    at: new Date().toISOString(),
    results,
  };
  writeGateCache({
    version: 1,
    entries: { ...(cache.entries ?? {}), [cacheKey]: entry },
  });
  return { profile: profileName, treeSha: vars.tree, cached: false, results };
}
function stackCommand(mode) {
  return stackCommandArgs(mode, IDENTITY.owner, IDENTITY.run);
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
    ...(command.logFile ? { logFile: command.logFile } : {}),
    ...(command.logError ? { logError: command.logError } : {}),
    ...(parsed?.logFile ? { stackLogFile: parsed.logFile } : {}),
    stack: parsed
      ? {
          state: parsed.stack?.state ?? parsed.state ?? null,
          sha: parsed.stack?.sha ?? parsed.sha ?? null,
          generation: parsed.stack?.generation ?? parsed.generation ?? null,
        }
      : stackView(),
  };
}

function handleStack(request, checkpoint) {
  if (request.kind === "stack_reset" && request.payload?.confirm !== true) {
    throw new Error('stack_reset requires payload {"confirm": true} (destructive reset + seed)');
  }
  const mode = request.kind === "stack_reset" ? "reset" : "ensure";
  checkpoint("refreshing", { mode });
  const main = refreshMainCheckout(HOST_ROOT);
  checkpoint("running", { mode, mainSha: main.sha });
  return { ...runStack(mode), main };
}

function gitIn(cwd, args) {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  return {
    status: result.status ?? 1,
    stdout: (result.stdout ?? "").trim(),
    stderr: (result.stderr ?? "").trim(),
  };
}

function handleWaveGate(_request, checkpoint) {
  const gatePath = ensureGateCheckout();
  const base = prepareGateCheckout(gatePath);
  checkpoint("gates", {
    profile: "wave",
    base: base.sha,
    mergedSha: base.sha,
    treeSha: base.treeSha,
  });
  const gate = runGateProfile(
    "wave",
    gatePath,
    { base: base.sha, head: base.sha, tree: base.treeSha, profile: "wave" },
    checkpoint,
  );
  return {
    profile: "wave",
    base: base.sha,
    treeSha: base.treeSha,
    cached: gate.cached,
    gates: gate.results,
  };
}

function handleMergeBatch(requests) {
  const gatePath = ensureGateCheckout();
  const outcomes = [];
  const setOutcome = (request, status, patch) => {
    outcomes.push({ id: request.id, status, ...patch });
  };
  const checkpointSubset = (items, phase, patch) => {
    for (const item of items) {
      checkpointRequest(item.request, phase, {
        ...patch,
        target: item.target,
        targetCommit: item.targetCommit,
      });
    }
  };
  function processGroup(group) {
    if (group.length === 0) return;
    prepareGateCheckout(gatePath);
    const base = gitIn(gatePath, ["rev-parse", "HEAD"]).stdout;
    const merged = [];
    for (const request of group) {
      const payload = request.payload ?? {};
      const target = payload.sha ?? payload.branch;
      if (!target || typeof target !== "string") {
        setOutcome(request, "failed", {
          error: "merge requires payload.sha or payload.branch",
        });
        continue;
      }
      const targetCommit = gitIn(gatePath, ["rev-parse", "--verify", `${target}^{commit}`]);
      if (targetCommit.status !== 0) {
        setOutcome(request, "failed", {
          error: `cannot resolve merge target ${target}: ${targetCommit.stderr}`,
        });
        continue;
      }
      const targetSha = targetCommit.stdout;
      checkpointRequest(request, "merging", {
        target,
        targetCommit: targetSha,
        base,
        mergedSha: null,
        treeSha: null,
      });
      const merge = gitIn(gatePath, ["merge", "--no-ff", "--no-edit", targetSha]);
      if (merge.status !== 0) {
        gitIn(gatePath, ["merge", "--abort"]);
        setOutcome(request, "blocked", {
          error: `merge conflict or failure for ${target}: ${merge.stderr}`,
        });
        continue;
      }
      merged.push({ request, target, targetCommit: targetSha });
      checkpointRequest(request, "merging", { target, targetCommit: targetSha, base });
    }
    if (merged.length === 0) {
      gitIn(gatePath, ["reset", "--hard", base]);
      return;
    }
    const candidate = gitIn(gatePath, ["rev-parse", "HEAD"]).stdout;
    const treeSha = gitIn(gatePath, ["rev-parse", "HEAD^{tree}"]).stdout;
    checkpointSubset(merged, "gates", { base, mergedSha: candidate, treeSha });
    let gate;
    try {
      gate = runGateProfile(
        "merge",
        gatePath,
        { base, head: candidate, tree: treeSha, profile: "merge" },
        (phase, patch) => {
          for (const item of merged) {
            checkpointRequest(item.request, phase, {
              ...patch,
              base,
              mergedSha: candidate,
              treeSha,
              target: item.target,
              targetCommit: item.targetCommit,
            });
          }
        },
      );
    } catch (error) {
      gitIn(gatePath, ["reset", "--hard", base]);
      if (merged.length === 1) {
        setOutcome(merged[0].request, "failed", {
          error: error.message,
          ...(error.details ? { result: error.details } : {}),
        });
        return;
      }
      const mid = Math.ceil(merged.length / 2);
      processGroup(merged.slice(0, mid).map((item) => item.request));
      processGroup(merged.slice(mid).map((item) => item.request));
      return;
    }
    const push =
      config.merge?.push !== false
        ? gitIn(gatePath, ["push", "origin", "HEAD:main"])
        : { status: 0, stdout: "", stderr: "" };
    if (push.status !== 0) {
      gitIn(gatePath, ["reset", "--hard", base]);
      for (const item of merged) {
        setOutcome(item.request, "failed", {
          error: `push origin main failed: ${push.stderr || push.stdout}`,
        });
      }
      return;
    }
    for (const item of merged) {
      checkpointRequest(item.request, "pushing", { base, mergedSha: candidate, treeSha });
      setOutcome(item.request, "done", {
        result: {
          mergedSha: candidate,
          base,
          treeSha,
          target: item.target,
          gates: gate.results,
          cached: gate.cached,
          pushed: config.merge?.push !== false,
          batchSize: merged.length,
        },
      });
    }
  }
  processGroup(requests);
  for (const request of requests) {
    if (!outcomes.some((outcome) => outcome.id === request.id)) {
      outcomes.push({
        id: request.id,
        status: "failed",
        error: "merge train produced no outcome",
      });
    }
  }
  return outcomes;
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
  return {
    walk: parsed,
    exitCode: result.exitCode,
    ...(result.logFile ? { logFile: result.logFile } : {}),
    ...(result.logError ? { logError: result.logError } : {}),
  };
}

function handleWalkClaim(request) {
  const payload = request.payload ?? {};
  const ids = normalizeWalkIds(payload.ids ?? payload.id);
  const requester = String(payload.executorSession ?? request.requester ?? "").trim();
  if (!requester) {
    throw protocolError(
      "walk_claim requires a caller session id (--requester or payload.executorSession)",
      2,
    );
  }
  expireWalkWindowIfStale();
  const active = readWalkWindow();
  if (active) {
    const error = new Error(
      `walk window is active for session ${active.session} (requester ${active.requester}); ` +
        `expires ${active.expiresAt}; complete it before claiming another walk`,
    );
    error.blocked = true;
    throw error;
  }
  refreshMainCheckout(HOST_ROOT);
  const base = config.stack?.command ?? ["bun", "scripts/dev.mjs"];
  const args = [
    "walk",
    "claim",
    ids.join(","),
    "--owner",
    IDENTITY.owner,
    "--run",
    IDENTITY.run,
    "--executor-session",
    requester,
    "--json",
  ];
  if (payload.session) args.push("--session", String(payload.session));
  if (payload.browserTab) args.push("--browser-tab", String(payload.browserTab));
  if (payload.freshResetActual === true) args.push("--fresh-reset-actual");
  const result = assertCommand(runCommand(base, args), "walk claim");
  let parsed;
  try {
    parsed = result.stdout ? JSON.parse(result.stdout) : null;
  } catch {
    throw new Error("walk claim returned non-JSON output");
  }
  const sessionId = parsed?.session?.id;
  if (!sessionId) throw new Error("walk claim response omitted session.id");
  const now = Date.now();
  const minutes = Number(config.walkWindowMinutes);
  const ttlMs = (Number.isFinite(minutes) && minutes > 0 ? minutes : 30) * 60_000;
  const window = {
    session: sessionId,
    requester,
    ids,
    owner: IDENTITY.owner,
    run: IDENTITY.run,
    stackSha: parsed.session.stackSha ?? null,
    stackGeneration: parsed.session.stackGeneration ?? null,
    openedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttlMs).toISOString(),
  };
  writeWalkWindow(window);
  return {
    walkWindow: window,
    claim: parsed,
    ...(result.logFile ? { logFile: result.logFile } : {}),
    ...(result.logError ? { logError: result.logError } : {}),
  };
}

function handleWalkComplete(request) {
  const payload = request.payload ?? {};
  const outcome = payload.result;
  if (!["passed", "failed", "blocked"].includes(outcome)) {
    throw protocolError("walk_complete requires payload.result passed|failed|blocked", 2);
  }
  const evidence = typeof payload.evidence === "string" ? payload.evidence.trim() : "";
  if (!evidence) throw protocolError("walk_complete requires payload.evidence", 2);
  const window = expireWalkWindowIfStale();
  if (!window) throw new Error("no active walk window; claim a walk first with walk_claim");
  if (request.requester !== window.requester) {
    const error = new Error(
      `walk window ${window.session} belongs to requester ${window.requester}; ` +
        `it cannot be completed by ${request.requester ?? "an unidentified caller"}`,
    );
    error.blocked = true;
    throw error;
  }
  if (payload.session && payload.session !== window.session) {
    throw protocolError(
      `walk_complete session ${payload.session} does not match the active window ${window.session}`,
      2,
    );
  }
  const ids = payload.ids === undefined ? window.ids : normalizeWalkIds(payload.ids);
  const expectedIds = [...window.ids].sort().join(",");
  const actualIds = [...ids].sort().join(",");
  if (expectedIds !== actualIds) {
    throw protocolError(
      `walk_complete must complete exactly the window's walks (${window.ids.join(", ")})`,
      2,
    );
  }
  const base = config.stack?.command ?? ["bun", "scripts/dev.mjs"];
  const args = [
    "walk",
    "complete",
    ids.join(","),
    "--owner",
    IDENTITY.owner,
    "--run",
    IDENTITY.run,
    "--session",
    window.session,
    "--result",
    outcome,
    "--evidence",
    evidence,
    "--json",
  ];
  if (payload.freshResetActual === true) args.push("--fresh-reset-actual");
  const command = assertCommand(runCommand(base, args), "walk complete");
  let parsed;
  try {
    parsed = command.stdout ? JSON.parse(command.stdout) : null;
  } catch {
    throw new Error("walk complete returned non-JSON output");
  }
  clearWalkWindow();
  return {
    walkWindowClosed: true,
    complete: parsed,
    ...(command.logFile ? { logFile: command.logFile } : {}),
    ...(command.logError ? { logError: command.logError } : {}),
  };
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
  return {
    exitCode: result.exitCode,
    stdout: tail(result.stdout),
    stderr: tail(result.stderr),
    ...(result.logFile ? { logFile: result.logFile } : {}),
    ...(result.logError ? { logError: result.logError } : {}),
  };
}

function runRequest(request, checkpoint) {
  switch (request.kind) {
    case "stack_ensure":
    case "stack_refresh":
    case "stack_reset":
      return handleStack(request, checkpoint);
    case "wave_gate":
      return handleWaveGate(request, checkpoint);
    case "walk_request":
      return handleWalkRequest(request);
    case "walk_claim":
      return handleWalkClaim(request);
    case "walk_complete":
      return handleWalkComplete(request);
    default:
      return handleAction(request);
  }
}

const WALK_EXCLUSIVE_KINDS = new Set([
  "merge",
  "wave_gate",
  "stack_ensure",
  "stack_refresh",
  "stack_reset",
]);

function failureJournalPatch(error) {
  const patch = {};
  if (error?.logFile) patch.lastLogFile = error.logFile;
  if (error?.logError) patch.lastLogError = error.logError;
  if (Array.isArray(error?.gateResults)) patch.gateResults = error.gateResults;
  if (error?.details) Object.assign(patch, detailsJournalPatch(error.details));
  return patch;
}
function detailsJournalPatch(details) {
  if (!details || typeof details !== "object") return {};
  const patch = {};
  for (const key of [
    "failedStep",
    "failedTests",
    "totals",
    "diagnostics",
    "junitAvailable",
    "junitFile",
    "gateResultFile",
    "junit",
    "gateReport",
    "missingReport",
  ]) {
    if (details[key] !== undefined) patch[key] = details[key];
  }
  return patch;
}

function processOne() {
  const walkActive = Boolean(readWalkWindow());
  const eligible = walkActive ? (request) => !WALK_EXCLUSIVE_KINDS.has(request.kind) : null;
  const request = withStore(REQUESTS_FILE, (store) => claimNext(store, Date.now(), eligible));
  if (!request) return false;
  if (request.kind === "merge") {
    const maxBatch = Math.max(1, Number(config.merge?.maxBatch) || 5);
    const batch = [request];
    withStore(REQUESTS_FILE, (store) => {
      while (batch.length < maxBatch) {
        const next = claimNext(store, Date.now(), (candidate) => candidate.kind === "merge");
        if (!next) break;
        batch.push(next);
      }
    });
    const active = beginRequestLog(batch[0].id, batch[0].attempts ?? 1);
    try {
      let outcomes;
      try {
        outcomes = handleMergeBatch(batch);
      } catch (error) {
        const journalPatch = failureJournalPatch(error);
        outcomes = batch.map((item) => ({
          id: item.id,
          status: "failed",
          error: error?.message ?? String(error),
          journal: journalPatch,
          ...(error?.details ? { result: error.details } : {}),
        }));
      }
      let refreshed = false;
      for (const outcome of outcomes) {
        const source = batch.find((item) => item.id === outcome.id);
        const journalPatch = {
          ...(outcome.journal ?? {}),
          ...(outcome.result ? detailsJournalPatch(outcome.result) : {}),
          ...(active.files.length > 0 ? { logFiles: active.files } : {}),
        };
        if (source && Object.keys(journalPatch).length > 0) {
          checkpointRequest(
            source,
            outcome.status === "done" ? "finalizing" : outcome.status,
            journalPatch,
          );
        }
        withStore(REQUESTS_FILE, (store) =>
          complete(store, outcome.id, {
            status: outcome.status,
            result: outcome.result ?? null,
            error: outcome.error ?? null,
            now: Date.now(),
          }),
        );
        appendServiceLog(
          `[${new Date().toISOString()}] ${outcome.id} ${source?.kind ?? "merge"} ${outcome.status}${outcome.error ? `: ${outcome.error}` : ""}`,
        );
        if (outcome.status === "done") refreshed = true;
      }
      if (refreshed && config.merge?.autoStackRefresh !== false) {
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
      return true;
    } finally {
      endRequestLog();
    }
  }
  const active = beginRequestLog(request.id, request.attempts ?? 1);
  try {
    let outcome = null;
    try {
      const checkpoint = (phase, journalPatch) => checkpointRequest(request, phase, journalPatch);
      const result = runRequest(request, checkpoint);
      outcome = { status: "done", result };
      if (active.files.length > 0) {
        checkpointRequest(request, "finalizing", { logFiles: active.files });
      }
    } catch (error) {
      const journalPatch = {
        ...failureJournalPatch(error),
        ...(active.files.length > 0 ? { logFiles: active.files } : {}),
      };
      if (Object.keys(journalPatch).length > 0) {
        checkpointRequest(request, error?.blocked ? "blocked" : "failed", journalPatch);
      }
      outcome = {
        status: error?.blocked ? "blocked" : "failed",
        error: error?.message ?? String(error),
        ...(error?.details ? { result: error.details } : {}),
      };
    }
    withStore(REQUESTS_FILE, (store) =>
      complete(store, request.id, { ...outcome, now: Date.now() }),
    );
    const line = `[${new Date().toISOString()}] ${request.id} ${request.kind} ${outcome.status}${outcome.error ? `: ${outcome.error}` : ""}`;
    appendServiceLog(line);
    return true;
  } finally {
    endRequestLog();
  }
}

function appendServiceLog(line) {
  log(line);
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileSync(LOG_FILE, `${line}\n`, { flag: "a" });
  } catch {
    /* logging must not fail the service */
  }
}

function requeueInterrupted(request, action, now = Date.now()) {
  withStore(REQUESTS_FILE, (store) => {
    const current = store.requests[request.id];
    if (!current || current.status !== "running") return;
    current.status = "queued";
    current.phase = "queued";
    current.error = null;
    current.result = null;
    current.finishedAt = null;
    current.journal = {
      ...(current.journal ?? {}),
      recovery: { at: new Date(now).toISOString(), action },
    };
    current.updatedAt = new Date(now).toISOString();
  });
}

/**
 * Reconcile requests left `running` by a previous service process. A merge whose
 * merged SHA is already on origin/main is complete; any local merge not pushed is
 * rolled back to the journaled base and requeued. Stack actions are idempotent and
 * requeue; other interrupted kinds are failed so the requester retries explicitly.
 */
function recoverInterruptedRequests() {
  const store = readStore(REQUESTS_FILE);
  const running = store.order
    .map((id) => store.requests[id])
    .filter((request) => request?.status === "running");
  if (running.length === 0) return false;
  spawnSync("git", ["-C", HOST_ROOT, "fetch", "origin"], { encoding: "utf8" });
  let changed = false;
  for (const request of running) {
    const now = Date.now();
    if (request.kind === "merge") {
      const journal = request.journal ?? {};
      const mergedSha = journal.mergedSha ?? null;
      const base = journal.base ?? null;
      if (mergedSha) {
        const onOrigin = spawnSync(
          "git",
          ["-C", HOST_ROOT, "merge-base", "--is-ancestor", mergedSha, "origin/main"],
          { encoding: "utf8" },
        );
        if (onOrigin.status === 0) {
          withStore(REQUESTS_FILE, (current) =>
            complete(current, request.id, {
              status: "done",
              result: {
                mergedSha,
                base,
                target: journal.target ?? null,
                gates: journal.gateResults ?? [],
                pushed: true,
                recovered: true,
              },
              now,
            }),
          );
          appendServiceLog(
            `[${new Date(now).toISOString()}] recovered ${request.id} merge: ${mergedSha.slice(0, 8)} already on origin/main`,
          );
          changed = true;
          continue;
        }
      }
      if (!base) {
        if (mergedSha) {
          withStore(REQUESTS_FILE, (current) =>
            complete(current, request.id, {
              status: "blocked",
              error: `interrupted merge has journaled mergedSha ${mergedSha.slice(0, 8)} but no base; reconcile manually and retry`,
              now,
            }),
          );
          appendServiceLog(
            `[${new Date(now).toISOString()}] recovered ${request.id} merge: blocked (merged merge without base)`,
          );
        } else {
          requeueInterrupted(request, "requeued: merge had not journaled a base", now);
          appendServiceLog(
            `[${new Date(now).toISOString()}] recovered ${request.id} merge: requeued`,
          );
        }
        changed = true;
        continue;
      }
      const headResult = spawnSync("git", ["-C", HOST_ROOT, "rev-parse", "HEAD"], {
        encoding: "utf8",
      });
      const head = (headResult.stdout ?? "").trim();
      if (head === base) {
        requeueInterrupted(request, "requeued: main is at the journaled base", now);
        changed = true;
        continue;
      }
      const descendant = spawnSync(
        "git",
        ["-C", HOST_ROOT, "merge-base", "--is-ancestor", base, head],
        { encoding: "utf8" },
      );
      if (descendant.status !== 0) {
        withStore(REQUESTS_FILE, (current) =>
          complete(current, request.id, {
            status: "blocked",
            error: `interrupted merge cannot be reconciled: main ${head.slice(0, 8)} is not based on journaled base ${base.slice(0, 8)}`,
            now,
          }),
        );
        appendServiceLog(
          `[${new Date(now).toISOString()}] recovered ${request.id} merge: blocked (unrecognised main)`,
        );
        changed = true;
        continue;
      }
      const rollback = spawnSync("git", ["-C", HOST_ROOT, "reset", "--keep", base], {
        encoding: "utf8",
      });
      if (rollback.status !== 0) {
        withStore(REQUESTS_FILE, (current) =>
          complete(current, request.id, {
            status: "blocked",
            error: `interrupted merge rollback to ${base.slice(0, 8)} failed: ${tail(rollback.stderr)}`,
            now,
          }),
        );
        changed = true;
        continue;
      }
      requeueInterrupted(request, "requeued after rolling back an unpushed local merge", now);
      appendServiceLog(
        `[${new Date(now).toISOString()}] recovered ${request.id} merge: rolled back to ${base.slice(0, 8)} and requeued`,
      );
      changed = true;
      continue;
    }
    if (["stack_ensure", "stack_refresh", "stack_reset"].includes(request.kind)) {
      requeueInterrupted(request, "requeued: stack actions are idempotent", now);
      appendServiceLog(
        `[${new Date(now).toISOString()}] recovered ${request.id} ${request.kind}: requeued`,
      );
      changed = true;
      continue;
    }
    withStore(REQUESTS_FILE, (current) =>
      complete(current, request.id, {
        status: "failed",
        error: `interrupted ${request.kind} before completion; retry the request`,
        now,
      }),
    );
    appendServiceLog(
      `[${new Date(now).toISOString()}] recovered ${request.id} ${request.kind}: failed (retry required)`,
    );
    changed = true;
  }
  return changed;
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
    const priorState = readServiceState();
    writeServiceState({
      pid: process.pid,
      startedAt: new Date().toISOString(),
      heartbeatAt: new Date().toISOString(),
      maintenance: Boolean(priorState.maintenance),
      maintenanceReason: priorState.maintenanceReason ?? null,
    });
    recoverInterruptedRequests();
    safeWriteCoordinationStatusDoc();
    while (!stopping) {
      tickServiceHeartbeat();
      const hadWindow = Boolean(readWalkWindow());
      expireWalkWindowIfStale();
      if (hadWindow && !readWalkWindow()) safeWriteCoordinationStatusDoc();
      if (Date.now() - lastRenew >= renewEvery) {
        try {
          renewServiceLeases();
          lastRenew = Date.now();
        } catch (error) {
          fatal = error;
          break;
        }
      }
      const handled = readServiceState().maintenance ? false : processOne();
      if (handled) safeWriteCoordinationStatusDoc();
      if (once) break;
      if (!handled) await sleep(pollMs);
    }
  } finally {
    removeOwnPidFile();
    releaseServiceLeases();
    writeServiceState({ pid: null, stoppedAt: new Date().toISOString() });
    safeWriteCoordinationStatusDoc();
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
    env: serviceChildEnv(),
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
function cmdEnsure() {
  rejectUnknownOptions(new Set(["--takeover"]));
  const running = servicePid();
  if (running) {
    return {
      protocol: PROTOCOL_VERSION,
      started: false,
      running: true,
      pid: running,
      maintenance: Boolean(readServiceState().maintenance),
    };
  }
  const started = cmdStart();
  return { protocol: PROTOCOL_VERSION, ...started, running: true };
}

function cmdPause() {
  rejectUnknownOptions(new Set(["--reason"]));
  const reason = value("--reason", "maintenance");
  const state = writeServiceState({ maintenance: true, maintenanceReason: reason });
  return {
    protocol: PROTOCOL_VERSION,
    maintenance: true,
    maintenanceReason: reason,
    updatedAt: state.updatedAt,
  };
}

function cmdResume() {
  rejectUnknownOptions(new Set());
  writeServiceState({ maintenance: false, maintenanceReason: null });
  return { protocol: PROTOCOL_VERSION, maintenance: false, maintenanceReason: null };
}

async function cmdDrain() {
  rejectUnknownOptions(new Set(["--timeout", "--poll", "--reason"]));
  const timeoutMs = Math.max(1, Number(value("--timeout", "300")) || 300) * 1000;
  const pollMs = Math.max(50, Number(value("--poll", "250")) || 250);
  const reason = value("--reason", "cutover drain");
  writeServiceState({ maintenance: true, maintenanceReason: reason });
  const started = Date.now();
  for (;;) {
    const store = readStore(REQUESTS_FILE);
    const running = Object.values(store.requests).filter((request) => request.status === "running");
    if (running.length === 0) {
      return {
        protocol: PROTOCOL_VERSION,
        drained: true,
        maintenance: true,
        maintenanceReason: reason,
        queue: summary(store),
      };
    }
    if (Date.now() - started >= timeoutMs) {
      throw protocolError(
        `drain timed out: ${running.length} request(s) still running (${running.map((request) => request.id).join(", ")})`,
        1,
      );
    }
    await sleep(pollMs);
  }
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

function statusSnapshot(requestId = null, requester = null) {
  const store = readStore(REQUESTS_FILE);
  let request = null;
  if (requestId) {
    request = store.requests[requestId];
    if (!request) throw protocolError(`unknown request ${requestId}`, 2);
  }
  const requests = requester
    ? store.order.map((id) => store.requests[id]).filter((item) => item?.requester === requester)
    : null;
  return {
    protocol: PROTOCOL_VERSION,
    service: serviceStateView(),
    queue: summary(store),
    leases: leasesView(),
    stack: stackView(),
    walkWindow: walkWindowView(),
    ...(requests ? { requester, requests } : {}),
    ...(request ? { request } : {}),
  };
}

function renderCoordinationStatus(status, now = Date.now()) {
  const leases = status.leases ?? {};
  const leaseLines = ["environment", "integration"].map((resource) => {
    const lease = leases[resource];
    return lease
      ? `- ${resource}: ${lease.owner}/${lease.run} · gen ${lease.generation} · ${lease.fresh ? "fresh" : "stale"} · expires ${lease.expiresAt}`
      : `- ${resource}: none`;
  });
  const registry = readRegistry(CONTROL_FILE);
  const lanes = Object.entries(registry.worktrees ?? {}).filter(
    ([, entry]) => entry?.active !== false,
  );
  const store = readStore(REQUESTS_FILE);
  const pending = (status.queue?.pending ?? [])
    .map((id) => store.requests[id])
    .filter(Boolean)
    .map(
      (request) =>
        `- ${request.id} · ${request.kind} · ${request.status} · requester ${request.requester ?? "unknown"} · owner ${request.owner ?? "unknown"}/${request.run ?? "unknown"} · created ${request.createdAt}`,
    );
  const stack = status.stack;
  const walkWindow = status.walkWindow;
  const lines = [
    "# Coordination status",
    "",
    "Generated from host state by the lead service (`bun run lead serve`) or `bun run lead status --write-doc`.",
    "Do not hand-edit; the service regenerates this view on state changes. Live walks are in",
    "[LIVE-WALKS.md](LIVE-WALKS.md).",
    "",
    `Generated: ${new Date(now).toISOString()}`,
    "",
    "## Service",
    "",
    `- running: ${status.service.running ? "yes" : "no"}${status.service.pid ? ` · pid ${status.service.pid}` : ""}`,
    `- identity: ${status.service.owner}/${status.service.run}`,
    `- maintenance: ${status.service.maintenance ? `yes${status.service.maintenanceReason ? ` (${status.service.maintenanceReason})` : ""}` : "no"}`,
    `- heartbeat: ${status.service.heartbeatAt ?? "none"}${status.service.startedAt ? ` · started ${status.service.startedAt}` : ""}`,
    "",
    "## Leases",
    "",
    ...leaseLines,
    "",
    "## Stack",
    "",
    stack
      ? `- state: ${stack.state ?? "unknown"}${stack.sha ? ` · sha ${stack.sha}` : ""}${stack.generation != null ? ` · gen ${stack.generation}` : ""}${stack.startedAt ? ` · started ${stack.startedAt}` : ""}${stack.error ? ` · error ${stack.error}` : ""}`
      : "- no stack state recorded",
    "",
    "## Request queue",
    "",
    `- total ${status.queue.total} · queued ${status.queue.counts.queued} · running ${status.queue.counts.running} · done ${status.queue.counts.done} · failed ${status.queue.counts.failed} · blocked ${status.queue.counts.blocked} · cancelled ${status.queue.counts.cancelled}`,
    ...(pending.length > 0 ? pending : ["- pending: none"]),
    "",
    "## Walk window",
    "",
    walkWindow
      ? `- session ${walkWindow.session} · requester ${walkWindow.requester ?? "unknown"} · walks ${walkWindow.ids.join(", ")} · expires ${walkWindow.expiresAt}${walkWindow.expired ? " · EXPIRED" : ""}${walkWindow.stackSha ? ` · stack ${walkWindow.stackSha}${walkWindow.stackGeneration != null ? ` gen ${walkWindow.stackGeneration}` : ""}` : ""}`
      : "- none",
    "",
    `## Active lane worktrees (${lanes.length}/${WORKTREE_CAP})`,
    "",
    ...(lanes.length > 0
      ? lanes.map(
          ([lane, entry]) =>
            `- ${entry.lane ?? lane}: ${entry.path} (${entry.branch}) · owner ${entry.owner}/${entry.run}`,
        )
      : ["- none"]),
    "",
  ];
  return lines.join("\n");
}

function writeCoordinationStatusDoc(now = Date.now()) {
  const status = statusSnapshot();
  const content = renderCoordinationStatus(status, now);
  mkdirSync(dirname(STATUS_DOC_FILE), { recursive: true });
  const temporary = `${STATUS_DOC_FILE}.${process.pid}.tmp`;
  writeFileSync(temporary, content);
  renameSync(temporary, STATUS_DOC_FILE);
  return STATUS_DOC_FILE;
}

function safeWriteCoordinationStatusDoc() {
  try {
    writeCoordinationStatusDoc();
  } catch (error) {
    log(`lead: could not generate coordination status: ${error.message}`);
  }
}

function cmdStatus() {
  rejectUnknownOptions(new Set(["--request", "--requester", "--write-doc"]));
  const id = value("--request", null) ?? firstPositional();
  const requester = value("--requester", null);
  const status = statusSnapshot(id, requester);
  if (flag("--write-doc")) {
    writeCoordinationStatusDoc();
    status.statusDoc = STATUS_DOC_FILE;
  }
  return status;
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
  return {
    protocol: PROTOCOL_VERSION,
    hostRoot: HOST_ROOT,
    configFile: existsSync(CONFIG_FILE) ? CONFIG_FILE : null,
    identity: IDENTITY,
    stateDir: STATE_DIR,
    requestsFile: REQUESTS_FILE,
    pidFile: PID_FILE,
    logFile: LOG_FILE,
    service: serviceStateView(),
    leases: leasesView(),
    stack: stackView(),
    walkWindow: walkWindowView(),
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

  status [requestId] [--request id] [--write-doc] [--json]  service/queue/stack/lease status
                             --write-doc regenerates docs/progress/COORDINATION-STATUS.md
  request --kind K [--payload JSON] [--requester id] [--owner O] [--run R] [--json]
  wait <id> [--timeout seconds] [--json]      wait for a terminal request state
  cancel <id> [--json]                        cancel a queued request
  serve [--once] [--poll ms] [--takeover]     run the singleton service loop (owns both leases)
  start [--takeover] [--json]                 start the detached service
  ensure [--takeover] [--json]                start the service only if it is not running (plugin supervision)
  stop [--json]                               stop the service and release its leases
  pause [--reason text] [--json]              enter maintenance (stop dispatching new requests)
  resume [--json]                             leave maintenance and resume dispatch
  drain [--timeout seconds] [--json]          enter maintenance and wait for running requests to finish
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
    case "ensure":
      valueToPrint = cmdEnsure();
      break;
    case "stop":
      valueToPrint = cmdStop();
      break;
    case "pause":
      valueToPrint = cmdPause();
      break;
    case "resume":
      valueToPrint = cmdResume();
      break;
    case "drain":
      valueToPrint = await cmdDrain();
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
