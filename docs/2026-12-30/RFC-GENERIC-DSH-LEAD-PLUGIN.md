# RFC — generic DSH lead plugin (control surface over a lead service)

**Status:** RFC for implementation by an agent with plugin-creator permission. This document does not implement the
plugin. It must work in **any repository** that runs a lead service, not just Noname.

**Context / companions:**
[STACK-KEEPER-AND-INTEGRATION-COORDINATOR](STACK-KEEPER-AND-INTEGRATION-COORDINATOR.md),
[STATUS-DOC-OWNERSHIP](STATUS-DOC-OWNERSHIP.md),
[REVIEW-POLICY-AND-TEMPLATE](REVIEW-POLICY-AND-TEMPLATE.md),
[REVIEW-RESIDUAL-AND-DUPLICATION-REGISTER](REVIEW-RESIDUAL-AND-DUPLICATION-REGISTER.md).

## 1. Problem

Sessions and subagents need a simple, identical way to ask the host-side lead service to merge a branch, refresh or
reset the dev stack, request a walk, and wait for the result — without holding leases, pushing `main`, editing shared
status docs, or each plugin re-implementing that logic. The plugin must stay generic: a thin DSH Host control
surface configured against a repo-local lead service. Authority, queue, leases, locks and push rights live in the
service on disk; the plugin holds none of them.

## 2. Service contract (protocol v1)

The plugin never reads service state files directly and never runs git/sql. It invokes one command configured per
repo and parses JSON from stdout. The service CLI owns repository resolution (so a caller in a lane worktree still
reaches the host service).

### 2.1 Discovery

- Look upward from the calling session's current directory for `.lead/service.json` (schema below), then for
  `$DSH_LEAD_SERVICE_CONFIG`; the plugin's own `config.serviceConfig` or `config.command` overrides discovery.
- `.lead/service.json`:
  ```json
  {
    "protocol": 1,
    "command": ["bun", "scripts/lead.mjs"],
    "cwd": ".",
    "kind": "lead-service"
  }
  ```
  `command` is an executable plus fixed args; no shell parsing. `cwd` is relative to the directory holding the
  file (default: repo root). The service itself resolves the primary checkout for worktree callers.
- If no config is found, the tool returns an actionable error ("no .lead/service.json; run the service setup or
  set DSH_LEAD_SERVICE_CONFIG") — no implicit `git`/`bun` fallback.

### 2.2 Commands

Every command accepts `--json` (JSON only on stdout; human text on stderr). Required shape:

- `status [--requester <session-id>] --json` → `{ protocol: 1, service: { running, pid, owner, run,
  startedAt, heartbeatAt, maintenance, maintenanceReason }, queue: {...}, stack: { state, sha, generation,
  healthy }, walkWindow?, requests?: [...] }`
  - `--requester <session-id>` returns `requests` for that requester (newest/queued view), letting a restarted or
    compacted session find its pending request ids without remembering them.
- `request --kind <kind> --payload <json> --owner <owner> --run <run> --requester <session-id> --json`
  → `{ protocol: 1, request: { id, kind, status: "queued", phase: "queued", createdAt } }`
  - Known kinds for protocol v1: `merge`, `wave_gate`, `stack_ensure`, `stack_refresh`, `stack_reset`,
    `walk_request`, `walk_claim`, `walk_complete`, `cancel`. Kinds are interpreted by the service; the plugin
    forwards them unchanged.
  - `request` is durable: the service may accept it into the queue while the daemon is stopped, so the plugin must
    check `status.service.running` and report "service not running — start it" rather than implying it will run.
- `wait <request-id> --timeout <seconds> --json`
  → `{ protocol: 1, request: { id, kind, status, result?, error?, updatedAt } }`
  - Exits 0 when terminal (`done`, `failed`, `blocked`, `cancelled`), non-zero on timeout/unknown/stdin error.
- `cancel <request-id> --json` → same request shape; allowed only while queued.
- `ensure --json` → `{ protocol: 1, started, running: true, pid, maintenance? }`; starts the detached service only
  when it is not running and returns the existing pid when it is (same-identity ownership is reused; no takeover).
- `pause [--reason text] --json` / `resume --json` → maintenance flag; `pause` stops dispatch while the current
  request finishes; `resume` re-enables dispatch.
- `drain [--timeout seconds] --json` → `pause` then wait until no request is `running`; returns `{ drained: true,
  maintenance: true, queue }` or exits non-zero on timeout.
- `doctor --json` (optional but recommended) → config/lease/singleton/service diagnostics.

Common: `protocol: 1` must be present; exit code 0 on success, `2` on validation/unknown request, `3` on
unavailable/not-running, `4` on protocol mismatch. No secrets in argv or logs. The service may return optional
`message` strings; the plugin displays `error`/`message` verbatim.

## 3. Plugin shape (DSH Host-only bundle)

- One package (name suggestion `@local/dsh-lead`, not claiming an official DSH namespace), `type: module`,
  `dsh.bundle.patch: ./cordis.patch.yml`, Host-only `apply(ctx, config)` with `inject: ["tools"]`. No client UI in
  v1. Display metadata per `dsh-doc` requirements: `locale/en.json` `meta.title` ("Lead service control") and a
  description, original icon via `./icon`, optional detail doc.
- Tools registered (prefix configurable, default `lead`):
  - `lead_status` — no args or `{ requestId }`; returns current service/queue/stack summary or one request.
  - `lead_request` — `{ kind, payload?, waitSeconds? }`; resolves caller identity (owner/run from config or
    session/agent context), enqueues, returns request id; if `waitSeconds` is set, waits and returns the result.
  - `lead_wait` — `{ requestId, timeoutSeconds? }`; bounded wait with polling/backoff.
  - `lead_cancel` — `{ requestId }` while queued.
  - The tools never expose lease acquire/release, reset SQL, git or arbitrary shell.
- Exclude Noname names: no `stack` hardcoded paths; tool descriptions stay repo-agnostic. Kinds are opaque strings
  from the service protocol; document the known list but forward unknown kinds to the service which validates.
- Config schema (validated via `Config`): `{ command?: string[], cwd?: string, serviceConfig?: string,
  requestTimeoutMs?: number (default 15000), waitPollMs?: number (default 1000), waitTimeoutMs?: number
  (default 600000, capped 3600000), supervision?: { enabled: boolean (default true), intervalMs: number
  (default 5000, min 1000) } }`. Keep spans short; spawn the service CLI per call via the Host subprocess
  facility, honor the calling signal, and do not block the Host event loop.
- Caller identity: the service config's `identity` is the **daemon's lease identity** (e.g. `lead-service`/`host`),
  never the caller's. For `request`/`cancel`, pass `owner`/`run` from the plugin's configured identity if non-empty,
  else from the calling session/agent (e.g. owner = agent name or session id, run = session id); always send
  `requester` = session id. `status`/`wait` need no caller identity. Never use an implicit shared `lead`.
- **Structured gate failures:** `request.result` for gate/merge/`wave_gate` requests may carry
  `failedStep`, `failedTests` (`[{ file, suite, name, message }]`), `totals`, `diagnostics` (string list),
  `junitAvailable`, `junit` / `gateReport` typed `parsed|missing|invalid`, `logFile`, `junitFile`,
  `gateResultFile`, `missingReport`, and `gateResults`. `lead_wait` errors and notifications should render
  these compact fields; the plugin must not parse JUnit XML or text logs and must not read artifact files.

### 3.1 Host-plugin service supervision (minimal, chosen model)

The service authority stays a disk-backed host process, and the DSH Host plugin provides its minimal supervision
instead of an OS service:

- On `apply`, if `supervision.enabled` and a service target resolves, the plugin calls `<command> ensure --json`
  once and then starts a timer (`unref`/cleanup in `ctx.effect`) every `supervision.intervalMs` calling `ensure`
  again (or `status --json` then `ensure` on `running === false`).
- `ensure` starts the detached service only when no live pid exists. If the service exits/crashes while the Host is
  alive, the next tick restarts it under the same identity; its leases are reused (same owner/run) and its journaled
  request recovery runs at startup. If the service is already running, `ensure` returns `started:false` — no
  duplicate process.
- On plugin reload/HMR the fresh plugin instance calls `ensure`, finds the running service and reattaches; the
  previous plugin's timer is disposed. **Dispose must not kill the service** (it is detached and owns stack/leases);
  only an explicit `lead stop` stops it. When DSH is closed the service may keep running; if it has stopped, the next
  Host launch restarts it.
- Supervision failures are logged via the Host logger and surfaced by `lead_status`; they never mutate request or
  lease authority inside the plugin. The plugin must not read the service state files directly.
- `lead_status` with no `requestId` passes the calling session id as `--requester` so a restarted/new session sees
  its pending requests; with `requestId` it looks up that one. Supervision calls use the same discovery/target as
  tools and stay silent when no service config exists (tools will report it on use).

## 4. Behaviour and errors

- `lead_request` returns immediately (queued) unless `waitSeconds` requested; a wait is bounded and re-readable via
  `lead_wait` — a session that is compacted can look up its request id later.
- If the service is not running/unavailable: supervision tries `ensure`; if that fails the plugin says how to start
  it (from config/`doctor`), reports that a queued request stays pending until then, and never silently retries
  request mutations or acquires anything.
- Timeout, unknown request, cancelled, failed and blocked map to clear messages; no swallowed errors.
- Concurrent calls from many sessions/subagents are safe: request ids are service-generated, durable, and
  serialized; the plugin stores nothing.
- Protocol mismatch (missing/unknown `protocol`): reject before using any field; display required service version.
- The plugin must not write files, take leases, push git refs, call the DB, or edit docs.

## 5. Acceptance tests (independent of Noname)

Use a temporary repository and a stub lead-service CLI implementing protocol v1 (no DSH internals needed for most):

1. Manifest/bundle loads; metadata, icon, locale present; tools registered in a new session.
2. Discovery finds `.lead/service.json` upward from a subdirectory and from a linked worktree; override by env and
   plugin config; missing config gives the actionable error.
3. `lead_request` enqueues and returns id; `lead_status` shows queued; stub marks done; `lead_wait` returns done.
4. Wait timeout returns bounded failure; cancellation of a queued request; unknown id/kind from service surfaces
   the service error message.
5. Service down (command exits 3) → clear unavailable error, no fallback, no retry storm.
6. Concurrent requests from two sessions both complete in service order; plugin adds no state.
7. Protocol (`protocol: 2`) mismatch rejected.
8. Verify generic claim: a second throwaway repo with a different packaged command and different kinds works with
   only its `.lead/service.json`; the plugin contains no Noname-specific paths/strings.
9. Supervision: on apply with no service running, `ensure` is called and the service starts; a second apply/reload
   reattaches without a duplicate; killing the service while the Host plugin lives results in the next tick
   restarting it under the same ownership identity; disposing/reloading the plugin does not kill a running service;
   a service that cannot start logs an actionable error without crashing the Host.
10. `lead_status` with no requestId includes the calling session's pending requests (`--requester`), so a restarted
    session finds its request id.

## 6. Non-goals

- Not implementing the lead service itself; the service contract above is the boundary (the plugin supervises its
  lifecycle only).
- No plugin-owned lease/queue/merge logic; no direct git/DB/stack operations; no UI panel in v1.
- No automatic worktree creation or session-cwd changes (sessions start in their lane worktree; the plugin only
  locates the service).
- No compatibility shims for protocol v0.

## 7. Precedent

Language-server/client split (the editor/plugin is a thin client of an authority process); GitHub `gh` as a CLI
over a remote authority; systemd-style single-writer services with a thin control surface. The DSH Host-only bundle
pattern (patch inserts a row, tools registered in `apply`, display metadata/icons per the installed DSH docs).

## 8. Handoff

Implementer: agent with DSH plugin-creator permission. Deliver the bundle in a reusable location (e.g., its own
package/repo path chosen by the owner), tests from §5, a short README with `.lead/service.json` example, and an
installation report per DSH plugin docs. Noname's lead service (implemented separately in `scripts/lead*`) will
serve the same protocol; the plugin must not depend on Noname code.
