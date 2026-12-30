/**
 * Machine-local coordination primitives for the Noname dev environment.
 *
 * The CLI in `dev.mjs` owns process lifecycle; this module owns the durable
 * facts it checks before touching a shared resource:
 *   - `.dsh/control/leases.json`: one integration and one environment holder;
 *   - the worktree pool reservation (hard cap 3);
 *   - the SQL used by the explicit, destructive DB reset command.
 *
 * Leases are authoritative until explicitly released or taken over with
 * `--force`; expiry is a freshness marker for renewal, never a silent release.
 * Run-scoped coordinator state remains evidence, not a lock.
 */
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

export const WORKTREE_CAP = 3;
export const DEFAULT_LEASE_TTL_MS = 30 * 60 * 1000;
export const LEASE_RESOURCES = ["environment", "integration"];

/**
 * Wrangler defaults its dev registry and log file to the user profile
 * (`%APPDATA%\xdg.config\.wrangler` on Windows), where this host intermittently returns EPERM when
 * the supervised dev stack launches it. Keep both paths under the repo run directory; an explicit
 * shell/env override still wins.
 */
export function wranglerConfigEnv(runDir, env = {}) {
  const pick = (value, fallback) => {
    const trimmed = typeof value === "string" ? value.trim() : "";
    return trimmed || fallback;
  };
  return {
    WRANGLER_REGISTRY_PATH: pick(env.WRANGLER_REGISTRY_PATH, join(runDir, "wrangler", "registry")),
    WRANGLER_LOG_PATH: pick(env.WRANGLER_LOG_PATH, join(runDir, "wrangler", "logs")),
  };
}
const RESOURCE_SET = new Set(LEASE_RESOURCES);
const LOCK_STALE_MS = 15_000;
const LOCK_TIMEOUT_MS = 20_000;
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

const sleepSync = (ms) => Atomics.wait(sleepBuffer, 0, 0, ms);
const iso = (ms) => new Date(ms).toISOString();

function assertResource(resource) {
  if (!RESOURCE_SET.has(resource)) {
    throw new Error(
      `[control] unknown lease resource "${resource}" (expected ${LEASE_RESOURCES.join(" or ")})`,
    );
  }
}

function assertHolder(owner, run) {
  if (!owner || !owner.trim()) throw new Error("[control] --owner is required");
  if (!run || !run.trim()) throw new Error("[control] --run is required");
}

export function emptyRegistry() {
  return { version: 1, leases: {}, worktrees: {}, generations: {} };
}

/** First `worktree <path>` record from `git worktree list --porcelain`; the main checkout is first. */
export function parseMainWorktree(porcelain, fallback) {
  return parseWorktreePaths(porcelain)[0] || fallback;
}

export function parseWorktreePaths(porcelain) {
  return String(porcelain ?? "")
    .split(/\r?\n/)
    .filter((entry) => entry.startsWith("worktree "))
    .map((entry) => entry.slice("worktree ".length).trim())
    .filter(Boolean);
}

export function readRegistry(file) {
  if (!existsSync(file)) return emptyRegistry();
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`[control] cannot read ${file}: ${error.message}`, { cause: error });
  }
  return {
    version: 1,
    leases: parsed?.leases && typeof parsed.leases === "object" ? parsed.leases : {},
    worktrees: parsed?.worktrees && typeof parsed.worktrees === "object" ? parsed.worktrees : {},
    generations:
      parsed?.generations && typeof parsed.generations === "object" ? parsed.generations : {},
  };
}

export function writeRegistry(file, registry) {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(registry, null, 2)}\n`);
  renameSync(temporary, file);
}

/**
 * Serialize read-modify-write on the registry across processes. A directory is
 * created atomically and carries a unique owner token; a lock is only removed
 * by the process that created it. A lock older than 60 seconds is presumed
 * abandoned and is renamed aside before takeover, so a stalled holder can
 * never delete the new holder's lock.
 */
export function withRegistryLock(file, fn, options = {}) {
  const timeoutMs = options.timeoutMs ?? LOCK_TIMEOUT_MS;
  const staleMs = options.staleMs ?? LOCK_STALE_MS;
  const lockDir = `${file}.lock`;
  const token = `${process.pid}-${randomUUID()}`;
  mkdirSync(dirname(file), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  let held = false;
  while (!held) {
    try {
      mkdirSync(lockDir);
      writeFileSync(join(lockDir, "owner"), token);
      held = true;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lockDir).mtimeMs > staleMs) {
          const staleDir = `${lockDir}.stale-${process.pid}-${randomUUID()}`;
          try {
            renameSync(lockDir, staleDir);
            rmSync(staleDir, { recursive: true, force: true });
          } catch (renameError) {
            if (renameError?.code !== "ENOENT" && renameError?.code !== "EPERM") throw renameError;
          }
          continue;
        }
      } catch (statError) {
        if (statError?.code !== "ENOENT") throw statError;
      }
      if (Date.now() > deadline) {
        throw new Error(`[control] timed out waiting for ${lockDir}`, { cause: error });
      }
      sleepSync(25);
    }
  }
  try {
    return fn();
  } finally {
    try {
      if (
        existsSync(join(lockDir, "owner")) &&
        readFileSync(join(lockDir, "owner"), "utf8") === token
      ) {
        rmSync(lockDir, { recursive: true, force: true });
      }
    } catch {
      /* another process already recovered this stale lock; never remove its lock */
    }
  }
}

/** A lease is authoritative while it exists; expiry only reports freshness. */
export function leaseIsActive(lease) {
  return Boolean(lease);
}

export function leaseIsFresh(lease, now = Date.now()) {
  return (
    Boolean(lease) &&
    Number.isFinite(Date.parse(lease.expiresAt)) &&
    Date.parse(lease.expiresAt) > now
  );
}

export function leaseView(lease, now = Date.now()) {
  return lease ? { ...lease, active: true, fresh: leaseIsFresh(lease, now) } : null;
}

export function acquireLease(registry, resource, options) {
  assertResource(resource);
  const {
    owner,
    run,
    ttlMs = DEFAULT_LEASE_TTL_MS,
    now = Date.now(),
    force = false,
  } = options ?? {};
  assertHolder(owner, run);
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new Error("[control] lease TTL must be positive");
  }
  const existing = registry.leases[resource];
  const sameHolder = existing?.owner === owner && existing?.run === run;
  if (existing && !force) {
    if (!sameHolder) {
      throw new Error(
        `[control] ${resource} lease is held by ${existing.owner} (run ${existing.run}); ` +
          "release it or use --force only for an explicit handoff",
      );
    }
    return renewLease(registry, resource, { owner, run, ttlMs, now });
  }
  const lease = {
    owner,
    run,
    generation: Math.max(registry.generations?.[resource] ?? 0, existing?.generation ?? 0) + 1,
    ttlMs,
    acquiredAt: iso(now),
    heartbeatAt: iso(now),
    expiresAt: iso(now + ttlMs),
  };
  registry.leases[resource] = lease;
  registry.generations = registry.generations ?? {};
  registry.generations[resource] = lease.generation;
  return lease;
}

export function renewLease(registry, resource, options) {
  assertResource(resource);
  const { owner, run, ttlMs, now = Date.now() } = options ?? {};
  assertHolder(owner, run);
  const lease = registry.leases[resource];
  if (!lease || lease.owner !== owner || lease.run !== run) {
    throw new Error(`[control] ${resource} lease is not held by ${owner} (run ${run})`);
  }
  lease.ttlMs = ttlMs ?? lease.ttlMs ?? DEFAULT_LEASE_TTL_MS;
  if (!Number.isFinite(lease.ttlMs) || lease.ttlMs <= 0) {
    throw new Error("[control] lease TTL must be positive");
  }
  lease.heartbeatAt = iso(now);
  lease.expiresAt = iso(now + lease.ttlMs);
  return lease;
}

export function releaseLease(registry, resource, options) {
  assertResource(resource);
  const { owner, run } = options ?? {};
  assertHolder(owner, run);
  const lease = registry.leases[resource];
  if (!lease) return null;
  if (lease.owner !== owner || lease.run !== run) {
    throw new Error(`[control] ${resource} lease is held by ${lease.owner} (run ${lease.run})`);
  }
  registry.generations = registry.generations ?? {};
  registry.generations[resource] = Math.max(
    registry.generations[resource] ?? 0,
    lease.generation ?? 0,
  );
  delete registry.leases[resource];
  return lease;
}

/** Worktree slots are explicit-release-only: an unmerged lane must keep its slot. */
export function activeWorktreeLeases(registry) {
  return Object.entries(registry.worktrees ?? {});
}

export function worktreeStatus(registry) {
  const entries = Object.values(registry.worktrees ?? {}).map((lease) => ({
    ...lease,
    active: true,
  }));
  return { cap: WORKTREE_CAP, activeCount: entries.length, entries };
}

export function acquireWorktree(registry, options) {
  const { lane, path, branch, owner, run, now = Date.now(), force = false } = options ?? {};
  assertHolder(owner, run);
  if (!lane || !path || !branch) {
    throw new Error("[control] worktree acquire requires lane, path and branch");
  }
  const existing = registry.worktrees[lane];
  const pathKey = (value) => value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  if (existing) {
    const sameHolder = existing.owner === owner && existing.run === run;
    if (!sameHolder && !force) {
      throw new Error(
        `[control] worktree lane ${lane} is held by ${existing.owner} (run ${existing.run})`,
      );
    }
    if (pathKey(existing.path) === pathKey(path) && existing.branch === branch) {
      existing.heartbeatAt = iso(now);
      return existing;
    }
    if (!force) {
      throw new Error(
        `[control] worktree lane ${lane} already holds ${existing.path} (${existing.branch})`,
      );
    }
  }
  const others = activeWorktreeLeases(registry).filter(([key]) => key !== lane);
  if (others.length >= WORKTREE_CAP) {
    throw new Error(
      `[control] worktree cap is ${WORKTREE_CAP}; release a lane before acquiring ${lane}`,
    );
  }
  const conflict = others.find(
    ([, lease]) => pathKey(lease.path) === pathKey(path) || lease.branch === branch,
  );
  if (conflict) {
    throw new Error(
      `[control] worktree ${path} or branch ${branch} is already leased by ${conflict[0]}`,
    );
  }
  const lease = {
    lane,
    path,
    branch,
    owner,
    run,
    acquiredAt: iso(now),
    heartbeatAt: iso(now),
  };
  registry.worktrees[lane] = lease;
  return lease;
}

export function releaseWorktree(registry, lane, options) {
  const { owner, run } = options ?? {};
  assertHolder(owner, run);
  const lease = registry.worktrees[lane];
  if (!lease) return null;
  if (lease.owner !== owner || lease.run !== run) {
    throw new Error(`[control] worktree lane ${lane} is held by ${lease.owner} (run ${lease.run})`);
  }
  delete registry.worktrees[lane];
  return lease;
}

export function emptyWalks() {
  return { version: 1, nextId: 1, nextSessionId: 1, walks: {}, sessions: {} };
}

export function readWalks(file) {
  if (!existsSync(file)) return emptyWalks();
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`[walk] cannot read ${file}: ${error.message}`, { cause: error });
  }
  return {
    version: 1,
    nextId: Number.isInteger(parsed?.nextId) && parsed.nextId > 0 ? parsed.nextId : 1,
    nextSessionId:
      Number.isInteger(parsed?.nextSessionId) && parsed.nextSessionId > 0
        ? parsed.nextSessionId
        : 1,
    walks: parsed?.walks && typeof parsed.walks === "object" ? parsed.walks : {},
    sessions: parsed?.sessions && typeof parsed.sessions === "object" ? parsed.sessions : {},
  };
}

export function writeWalks(file, walks) {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(walks, null, 2)}\n`);
  renameSync(temporary, file);
}

/** Shared calendar date for every walk entry (repository local zone). */
export function walkDate(now = Date.now(), timeZone = "America/New_York") {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(now));
}

export function requestWalk(walks, options) {
  const {
    row,
    what,
    surface,
    needs,
    freshReset = false,
    owner,
    run,
    requesterSessionId = null,
    now = Date.now(),
  } = options ?? {};
  assertHolder(owner, run);
  for (const [label, value] of [
    ["row", row],
    ["what", what],
    ["surface", surface],
    ["needs", needs],
  ]) {
    if (!value || !String(value).trim()) throw new Error(`[walk] ${label} is required`);
  }
  const date = walkDate(now);
  const id = `W-${date.replace(/-/g, "")}-${String(walks.nextId).padStart(3, "0")}`;
  walks.nextId += 1;
  const entry = {
    id,
    date,
    row: String(row).trim(),
    what: String(what).trim(),
    surface: String(surface).trim(),
    needs: String(needs).trim(),
    freshReset: Boolean(freshReset),
    requestedBy: { owner, run },
    requesterSessionId: requesterSessionId ? String(requesterSessionId).trim() : null,
    createdAt: iso(now),
    status: "requested",
  };
  walks.walks[id] = entry;
  return entry;
}

function sessionContext(walks, options) {
  const { session, owner, run, executorSessionId, browserTabId, stackSha, stackGeneration, now } =
    options ?? {};
  const existing = walks.sessions[session];
  if (existing) {
    if (existing.status !== "claimed") {
      throw new Error(`[walk] session ${session} is ${existing.status}`);
    }
    if (existing.executor.owner !== owner || existing.executor.run !== run) {
      throw new Error(
        `[walk] session ${session} belongs to ${existing.executor.owner}/${existing.executor.run}`,
      );
    }
    if (
      stackSha !== undefined &&
      existing.executor &&
      existing.stackSha &&
      existing.stackSha !== stackSha
    ) {
      throw new Error(`[walk] session ${session} is pinned to SHA ${existing.stackSha}`);
    }
    if (executorSessionId != null) existing.dshSessionId = executorSessionId;
    if (browserTabId != null) existing.browserTabId = browserTabId;
    if (stackGeneration != null) existing.stackGeneration = stackGeneration;
    return existing;
  }
  const created = {
    id: session,
    executor: { owner, run },
    dshSessionId: executorSessionId ?? null,
    browserTabId: browserTabId ?? null,
    stackSha: stackSha ?? null,
    stackGeneration: stackGeneration ?? null,
    freshResetActual: false,
    status: "claimed",
    startedAt: iso(now),
    completedAt: null,
    result: null,
    evidence: null,
    walkIds: [],
  };
  walks.sessions[session] = created;
  return created;
}

export function claimWalks(walks, ids, options) {
  const {
    owner,
    run,
    session = null,
    executorSessionId = null,
    browserTabId = null,
    stackSha = null,
    stackGeneration = null,
    freshResetActual = false,
    now = Date.now(),
  } = options ?? {};
  assertHolder(owner, run);
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new Error("[walk] at least one walk id is required");
  }
  for (const id of ids) {
    const entry = walks.walks[id];
    if (!entry) throw new Error(`[walk] unknown walk ${id}`);
    if (entry.status !== "requested" && entry.status !== "claimed") {
      throw new Error(`[walk] ${id} is ${entry.status}; only requested walks can be claimed`);
    }
    if (entry.freshReset && !freshResetActual) {
      throw new Error(
        `[walk] ${id} requires a fresh reset; run env reset --yes and claim with --fresh-reset-actual`,
      );
    }
    if (entry.status === "claimed" && entry.sessionId && entry.sessionId !== session) {
      throw new Error(`[walk] ${id} is already claimed by session ${entry.sessionId}`);
    }
  }
  const date = walkDate(now);
  const walkSessionId =
    session ?? `WS-${date.replace(/-/g, "")}-${String(walks.nextSessionId).padStart(3, "0")}`;
  if (!session) walks.nextSessionId += 1;
  const sessionRecord = sessionContext(walks, {
    session: walkSessionId,
    owner,
    run,
    executorSessionId,
    browserTabId,
    stackSha,
    stackGeneration,
    now,
  });
  if (freshResetActual) sessionRecord.freshResetActual = true;
  for (const id of ids) {
    const entry = walks.walks[id];
    entry.status = "claimed";
    entry.claimedBy = { owner, run };
    entry.sessionId = walkSessionId;
    entry.claimedAt = iso(now);
    entry.stackSha = stackSha ?? sessionRecord.stackSha;
    entry.stackGeneration = stackGeneration ?? sessionRecord.stackGeneration;
    if (!sessionRecord.walkIds.includes(id)) sessionRecord.walkIds.push(id);
  }
  return { session: sessionRecord, walks: ids.map((id) => walks.walks[id]) };
}

function finalizeSession(walks, sessionId, now) {
  const session = walks.sessions[sessionId];
  if (!session) return null;
  const entries = session.walkIds.map((id) => walks.walks[id]).filter(Boolean);
  const finished = entries.every((entry) => ["passed", "failed", "blocked"].includes(entry.status));
  if (!finished || entries.length === 0) return session;
  session.status = "completed";
  session.completedAt = iso(now);
  session.result = entries.some((entry) => entry.status === "failed")
    ? "failed"
    : entries.some((entry) => entry.status === "blocked")
      ? "blocked"
      : "passed";
  session.evidence = entries.find((entry) => entry.evidence)?.evidence ?? null;
  return session;
}

export function completeWalks(walks, ids, options) {
  const {
    owner,
    run,
    session,
    result,
    evidence,
    stackSha,
    stackGeneration,
    freshResetActual,
    now = Date.now(),
  } = options ?? {};
  assertHolder(owner, run);
  if (!session || !String(session).trim()) throw new Error("[walk] --session is required");
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new Error("[walk] at least one walk id is required");
  }
  if (!["passed", "failed", "blocked"].includes(result)) {
    throw new Error("[walk] --result must be passed, failed or blocked");
  }
  if (!evidence || !String(evidence).trim()) throw new Error("[walk] --evidence is required");
  const sessionRecord = walks.sessions[session];
  if (!sessionRecord) throw new Error(`[walk] unknown session ${session}`);
  if (sessionRecord.status !== "claimed") {
    throw new Error(`[walk] session ${session} is ${sessionRecord.status}`);
  }
  if (sessionRecord.executor.owner !== owner || sessionRecord.executor.run !== run) {
    throw new Error(
      `[walk] session ${session} belongs to ${sessionRecord.executor.owner}/${sessionRecord.executor.run}`,
    );
  }
  const actual =
    freshResetActual === undefined
      ? Boolean(sessionRecord.freshResetActual)
      : Boolean(freshResetActual);
  for (const id of ids) {
    const entry = walks.walks[id];
    if (!entry) throw new Error(`[walk] unknown walk ${id}`);
    if (entry.status !== "claimed") {
      throw new Error(`[walk] ${id} is ${entry.status}; claim it before completing it`);
    }
    if (entry.sessionId !== session) {
      throw new Error(`[walk] ${id} is claimed by session ${entry.sessionId ?? "unknown"}`);
    }
    if (entry.freshReset && result === "passed" && !actual) {
      throw new Error(
        `[walk] ${id} was requested with a fresh reset; pass requires --fresh-reset-actual`,
      );
    }
  }
  for (const id of ids) {
    const entry = walks.walks[id];
    entry.status = result;
    entry.result = result;
    entry.evidence = String(evidence).trim();
    entry.completedAt = iso(now);
    entry.completedBy = { owner, run };
    entry.sessionId = session;
    entry.freshResetActual = actual;
    if (stackSha !== undefined) entry.stackSha = stackSha;
    if (stackGeneration !== undefined) entry.stackGeneration = stackGeneration;
  }
  sessionRecord.freshResetActual = sessionRecord.freshResetActual || actual;
  finalizeSession(walks, session, now);
  return { session: sessionRecord, walks: ids.map((id) => walks.walks[id]) };
}

const mdCell = (value) =>
  String(value ?? "—")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ");

export function renderWalkDoc(walks, options = {}) {
  const generatedDate = walkDate(options.now ?? Date.now());
  const entries = Object.values(walks.walks ?? {}).sort((a, b) =>
    String(a.createdAt).localeCompare(String(b.createdAt)),
  );
  const rows = entries.map((entry) => {
    const session = entry.sessionId ? walks.sessions?.[entry.sessionId] : null;
    const performer = entry.claimedBy
      ? [
          `${entry.claimedBy.owner}/${entry.claimedBy.run}`,
          entry.sessionId,
          session?.dshSessionId,
          session?.browserTabId ? `tab ${session.browserTabId}` : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : "—";
    const stack = entry.stackSha
      ? `${entry.stackSha}${entry.stackGeneration != null ? ` · gen ${entry.stackGeneration}` : ""}`
      : "—";
    const fresh = `${entry.freshReset ? "needed" : "not needed"} → ${
      entry.freshResetActual
        ? "actual"
        : entry.status === "requested" || entry.status === "claimed"
          ? "pending"
          : "not actual"
    }`;
    const requester = `${entry.requestedBy.owner}/${entry.requestedBy.run}${entry.requesterSessionId ? ` · ${entry.requesterSessionId}` : ""}`;
    return `| ${mdCell(entry.id)} | ${mdCell(entry.date)} | ${mdCell(entry.completedAt?.slice(0, 10))} | ${mdCell(entry.row)} | ${mdCell(entry.what)} | ${mdCell(entry.surface)} | ${mdCell(entry.needs)} | ${fresh} | ${mdCell(entry.status)} | ${mdCell(requester)} | ${mdCell(performer)} | ${mdCell(stack)} | ${mdCell(entry.evidence)} |`;
  });
  const lines = [
    "# Live walk queue and evidence",
    "",
    `Generated from the host control state by \`bun run env walk ...\` on ${generatedDate}; do not hand-edit the`,
    "table. The shared date is America/New_York. A walk is only **passed** when the environment lease holder ran it",
    "from the merged `main` SHA with writers stopped and recorded the evidence. Fresh reset is explicit: request it",
    "only when the claim needs it, and record whether it actually ran.",
    "",
    "| ID | Date | Completed | Row | What the walk proves | Surface | Needs | Fresh reset | Status | Requested by | Performer / session | Stack SHA · gen | Evidence |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...(rows.length > 0 ? rows : ["| _none_ | | | | | | | | | | | | |"]),
    "",
  ];
  return lines.join("\n");
}

/** Never prints credentials; only host, port and database path. */
export function databaseTarget(url) {
  try {
    const parsed = new URL(url);
    const port = parsed.port ? `:${parsed.port}` : "";
    return `${parsed.protocol}//${parsed.hostname}${port}${parsed.pathname}`;
  } catch {
    return "unparseable DATABASE_URL";
  }
}

/** The database name reset is allowed to drop; path components only. */
export function databaseName(url) {
  try {
    return new URL(url).pathname.replace(/^\//, "");
  } catch {
    return null;
  }
}

/**
 * The application schema is disposable in this pre-production repo. The reset
 * drops only the public and drizzle schemas; it never touches other databases
 * or infrastructure volumes.
 */
export async function resetDatabaseSchemas(sql) {
  await sql`DROP SCHEMA IF EXISTS drizzle CASCADE`;
  await sql`DROP SCHEMA IF EXISTS public CASCADE`;
  await sql`CREATE SCHEMA public`;
}
