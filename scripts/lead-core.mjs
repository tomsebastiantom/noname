/**
 * Durable request queue and git-checkout invariants for the Noname lead service.
 *
 * The lead service is the single long-lived owner of the environment and integration
 * leases. Sessions submit requests (merge, stack ensure/refresh/reset, walk) through
 * `scripts/lead.mjs`; this module holds the pure queue/state rules and the git checks
 * that keep the stack checkout on `origin/main`.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { withRegistryLock } from "./dev-control.mjs";

export const PROTOCOL_VERSION = 1;
export const TERMINAL_STATUSES = new Set(["done", "failed", "blocked", "cancelled"]);
export const KNOWN_KINDS = new Set([
  "merge",
  "stack_ensure",
  "stack_refresh",
  "stack_reset",
  "walk_request",
  "walk_claim",
  "walk_complete",
  "wave_gate",
]);

export function emptyStore() {
  return { version: 1, requests: {}, order: [] };
}

export function readStore(file) {
  if (!existsSync(file)) return emptyStore();
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`[lead] cannot read request store ${file}: ${error.message}`, { cause: error });
  }
  return {
    version: 1,
    requests: parsed?.requests && typeof parsed.requests === "object" ? parsed.requests : {},
    order: Array.isArray(parsed?.order) ? parsed.order.filter((id) => typeof id === "string") : [],
  };
}

export function writeStore(file, store) {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(store, null, 2)}\n`);
  renameSync(temporary, file);
}

/** Serialized read-modify-write of the request store across the service and CLI callers. */
export function withStore(file, fn) {
  let result;
  withRegistryLock(file, () => {
    const store = readStore(file);
    result = fn(store);
    writeStore(file, store);
  });
  return result;
}

const iso = (ms) => new Date(ms).toISOString();

export function enqueue(store, input) {
  const {
    kind,
    payload = {},
    owner,
    run,
    requester = null,
    now = Date.now(),
    allowedKinds = KNOWN_KINDS,
  } = input ?? {};
  if (!kind || typeof kind !== "string") throw new Error("[lead] request kind is required");
  if (!allowedKinds.has(kind)) {
    throw new Error(
      `[lead] unknown request kind "${kind}" (expected ${[...allowedKinds].join(", ")})`,
    );
  }
  const request = {
    id: `${now.toString(36)}-${randomUUID().slice(0, 8)}`,
    kind,
    payload: payload ?? {},
    owner: owner ?? null,
    run: run ?? null,
    requester: requester ?? null,
    status: "queued",
    phase: "queued",
    attempts: 0,
    createdAt: iso(now),
    updatedAt: iso(now),
  };
  store.requests[request.id] = request;
  store.order.push(request.id);
  return request;
}

export function claimNext(store, now = Date.now(), predicate = null) {
  for (const id of store.order) {
    const request = store.requests[id];
    if (request?.status !== "queued") continue;
    if (predicate && !predicate(request)) continue;
    request.status = "running";
    request.phase = "claimed";
    request.attempts = (request.attempts ?? 0) + 1;
    request.startedAt = iso(now);
    request.updatedAt = iso(now);
    return request;
  }
  return null;
}

export function complete(store, id, outcome) {
  const request = store.requests[id];
  if (!request) throw new Error(`[lead] unknown request ${id}`);
  const { status = "done", result = null, error = null, now = Date.now() } = outcome ?? {};
  if (TERMINAL_STATUSES.has(request.status)) return request;
  request.status = status;
  request.phase = status;
  request.result = result;
  request.error = error;
  request.finishedAt = iso(now);
  request.updatedAt = iso(now);
  return request;
}

export function cancel(store, id, actor) {
  const request = store.requests[id];
  if (!request) throw new Error(`[lead] unknown request ${id}`);
  if (request.status !== "queued") {
    throw new Error(
      `[lead] request ${id} is ${request.status}; only a queued request can be cancelled`,
    );
  }
  request.status = "cancelled";
  request.phase = "cancelled";
  request.updatedAt = iso(Date.now());
  request.cancelRequestedBy = actor ?? null;
  return request;
}

export function summary(store) {
  const counts = { queued: 0, running: 0, done: 0, failed: 0, blocked: 0, cancelled: 0 };
  for (const request of Object.values(store.requests)) {
    if (request?.status && request.status in counts) counts[request.status] += 1;
  }
  return {
    total: store.order.length,
    counts,
    pending: store.order.filter((id) => {
      const status = store.requests[id]?.status;
      return status === "queued" || status === "running";
    }),
  };
}

export function git(root, args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  return {
    status: result.status ?? 1,
    stdout: (result.stdout ?? "").trim(),
    stderr: (result.stderr ?? result.error?.message ?? "").trim(),
  };
}

/** The primary checkout for a repository root or linked worktree (git common dir's parent). */
export function resolveHostRoot(cwd) {
  const result = spawnSync(
    "git",
    ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"],
    {
      encoding: "utf8",
    },
  );
  if (result.status !== 0) return null;
  const common = (result.stdout ?? "").trim();
  if (!common) return null;
  const match = /^(.*)[\\/]\.git$/.exec(common);
  return match ? match[1] : null;
}

/**
 * Arguments appended to the configured stack command (e.g. ["bun", "scripts/dev.mjs"]).
 * The script path belongs to the base command only; repeating it here made dev.mjs treat the
 * script path as its subcommand ("unknown command scripts/dev.mjs") and broke stack refresh.
 */
export function stackCommandArgs(mode, owner, run) {
  const modeArgs = mode === "reset" ? ["reset", "--yes"] : [mode];
  return [...modeArgs, "--owner", owner, "--run", run, "--json"];
}

export function checkoutState(root) {
  const branch = git(root, ["symbolic-ref", "--short", "HEAD"]);
  const head = git(root, ["rev-parse", "HEAD"]);
  const originMain = git(root, ["rev-parse", "origin/main"]);
  const status = git(root, [
    "status",
    "--porcelain",
    "--",
    ".",
    ":(exclude)docs",
    ":(exclude).dsh",
    ":(exclude).lead",
  ]);
  return {
    branch: branch.status === 0 ? branch.stdout : null,
    head: head.status === 0 ? head.stdout : null,
    originMain: originMain.status === 0 ? originMain.stdout : null,
    dirty: status.status === 0 ? status.stdout : status.stderr,
  };
}

function assertMain(root) {
  const state = checkoutState(root);
  if (state.branch !== "main") {
    throw new Error(
      `[lead] stack checkout must be on main (currently ${state.branch ?? "detached HEAD"})`,
    );
  }
  if (!state.head) throw new Error("[lead] cannot resolve HEAD of the stack checkout");
  if (!state.originMain)
    throw new Error("[lead] origin/main is not available; fetch the remote first");
  if (state.dirty) {
    throw new Error(
      `[lead] working tree has changes outside docs/.dsh; refusing to serve origin/main: ${state.dirty.split("\n")[0]}`,
    );
  }
  return state;
}

/**
 * Fetch the remote and move the primary checkout to origin/main when it is behind.
 * Refuses when the checkout is not main, has source changes outside docs/.dsh, has
 * unpushed local commits, or has diverged.
 */
export function refreshMainCheckout(root) {
  if (git(root, ["fetch", "origin"]).status !== 0) {
    throw new Error("[lead] git fetch origin failed");
  }
  const state = assertMain(root);
  if (state.head === state.originMain) return { moved: false, sha: state.head };
  const ancestor = git(root, ["merge-base", "--is-ancestor", state.head, state.originMain]);
  if (ancestor.status !== 0) {
    throw new Error(
      `[lead] local main (${state.head.slice(0, 8)}) is ahead of or diverged from origin/main (${state.originMain.slice(0, 8)}); push or reset it before serving`,
    );
  }
  const merge = git(root, ["merge", "--ff-only", "origin/main"]);
  if (merge.status !== 0)
    throw new Error(`[lead] fast-forward to origin/main failed: ${merge.stderr}`);
  const after = checkoutState(root);
  return { moved: true, sha: after.head };
}
