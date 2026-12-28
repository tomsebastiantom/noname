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
