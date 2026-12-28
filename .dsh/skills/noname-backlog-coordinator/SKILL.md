---
name: noname-backlog-coordinator
description: >-
  Noname-specific overlay for the generic backlog-coordinator skill: the concrete backlog/contract paths, lane
  worktree and port layout, stack start/stop recipes, the A5/G3/A6 walks, and the traps found on the 2026-12 run.
  Load together with `backlog-coordinator` when working THIS repository's backlog.
whenToUse: >-
  When the task is to work the Noname backlog (docs/2026-12-04/RFC-BACKLOG-VERIFIED.md) or resume a Noname
  coordinator run. The method is in `backlog-coordinator`; this file supplies only Noname values.
---

# Noname overlay — values for the generic coordinator

Use `backlog-coordinator` for the method. Below are the inputs that skill asks you to pin, plus Noname-specific
recipes and traps.

## Pinned inputs

| Input | Noname value |
|---|---|
| `BACKLOG` | `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md` |
| `CONTRACT` | `docs/AGENT-OPERATING-CONTRACT.md` (binding; read before the first change) |
| `STATE` | `.dsh/runs/<run-id>/state.json` (run-scoped, untracked) + `.dsh/current-run` pointer; the legacy single `.dsh/run-state.json` is deprecated |
| `LEDGER_DIR` | `docs/progress/<lane>.md` (coordinator: `docs/progress/coordinator.md`) |
| `PLAN` | `docs/2026-12-04/LANE-PLAN.md`, `REMAINING-WORK-GROUPS.md`, `AGENT-CONTROL-PLANE.md`, `COORDINATOR-CONTINUITY.md` |
| `GATE_CMD` | `bun run verify` (contracts + lint + format + full Bun test + typecheck) |
| `UI_CMD` | Accepted real-browser walk on the merged revision (DSH sidebar). `scripts/verify-ui.mjs` was removed on 2026-12-14; do not cite 6/6. |
| `WALK_DIR` | `docs/2026-12-08/WALK-<row>.md`, indexed in `docs/progress/WALKS.md` |
| state snapshots | docs/progress/run-state-snapshots/<date>-close.json at each milestone (live file stays untracked) |
| closure | `docs/2026-12-08/FINAL-CLOSURE.md` |
| `HOST_LEASES` | `.dsh/control/leases.json` — environment + integration leases; live fences, not run state |
| control CLI | `bun run env status\|start\|ensure\|stop\|restart\|reset\|lease\|worktree` (`scripts/dev.mjs`; foreground `bun run dev:stack`) |

Lane worktrees: `C:\Workspace\noname-lane-L<N>`; reuse before creating (≤3); retarget with
`git fetch && git checkout -B lane/L<M> origin/main && git reset --hard origin/main`.

### Host preflight (2026-12-28)

```bash
bun run env status --json
bun run env lease acquire both --owner <agent-id> --run <run-id>
bun run env lease check integration --owner <agent-id> --run <run-id> --generation <N>
bun run env worktree acquire L<N> --path C:\Workspace\noname-lane-L<M> --branch lane/L<N> --owner <agent-id> --run <run-id>
bun run env walk request --row <id> --what "<claim>" --surface <area> --needs "<env>" --owner <agent-id> --run <run-id>
bun run env walk claim <walk-id>[,<walk-id>] --session <walk-session> --browser-tab <tab> --owner <agent-id> --run <run-id>
bun run env walk complete <walk-id>[,<walk-id>] --session <walk-session> --result passed --evidence docs/<date>/WALK-<row>.md --owner <agent-id> --run <run-id>
```

- Mutating commands require explicit `--owner`/`--run` (or `NONAME_OWNER`/`NONAME_RUN_ID`); there is no implicit shared
  identity. The host registry lives under the primary checkout, so the same lease is visible from every lane worktree.
- One environment lease and one integration lease per laptop. If another owner holds either, do not act as
  coordinator: own your worktree/branch, send `GATE REQUEST`, or run analysis-only. A second lead is not a second
  environment owner.
- **Solo run**: one active agent, no lanes, same leases/gates/walks. Reviews are mandatory and uncapped; analysis-only
  runs are read-only and need no lease.
- A worktree has one active lane/branch; the reservation pool is hard-capped at 3 and does not expire silently. The
  path must already exist and be checked out on the named branch. The lane's own owner/run reserves and releases its
  slot (no environment lease needed); release at merge or closure; never delete an unmerged or active lane.
- The stack/DB/browser/full gates belong to the environment lease holder. `bun run env reset --yes` is explicit and
  destructive (drops `public`+`drizzle` only): use it for schema/seed/from-scratch claims, wave closure or an owner
  request, **not for every live walk**. Record `freshReset`. `--dry-run` is read-only; `--yes` needs the lease and
  allowlists the database name (`app`).
- `env lease check integration` is the pre-merge/pre-gate/pre-browser check; the CLI machine-fences stack lifecycle
  and reset, enforces the worktree reservation cap, while integration/gates/browser/`main` remain protocol-fenced.
- **Live walks** are requested by any lead/worker with `bun run env walk request` (details + `--fresh-reset` only when
  needed); only the environment lease holder `claim`s/`complete`s them from a healthy stack at merged `main` SHA.
  One walk session can claim/complete several IDs for a combined browser pass; pass requires evidence and, when
  requested, the actual fresh reset. The shared document is `docs/progress/LIVE-WALKS.md`; old `WALKS.md` is history.

### Stale state on this repo (2026-12-09 case)

The file left by the previous run was stale: `base c71c3fac` while `origin/main` had moved on, `coordinator.state =
stopped-per-owner`, heartbeat 2026-12-06, and L25/L27/L30 still flagged `building` although their branches were merged.
The correct action was: snapshot it (`docs/progress/run-state-snapshots/2026-12-09-stale-before-reset.json`), then write a
fresh state with `generation+1`, `base` = current `origin/main`, lanes rebuilt from `git worktree list` + merged tags.
A new Noname run MUST do this — never resume the old file.

## Stack (this host)

Test accounts: `admin@zitadel.localhost` / `NonameAdmin1!` (tenant admin) plus the seeded role matrix (editor, marketing,
publisher, access, analyst, replay, flags, trace) — full table in the **noname-dev** skill; platform surface needs the
`platform_operator` **service account**, not a password (see `packages/seeding/src/profiles/platform/demo-users.ts`).

API at configured `.env` `PORT` (currently **3300**; the old `:3100` note is stale) with `RUN_WORKERS=true` · edge `:8787` (exactly one `wrangler dev`; kill stale `workerd`) · client
`:5173` (`yogastore.localhost`) · Postgres `:30432` (`app`, `noname`/`noname_dev`) · Redis `:30379` ·
ClickHouse `:30124` (query with `-u noname:noname_dev`, `app.analytics_events`) · S3 `:30900`
(`R2_ACCESS_KEY_ID=S3RVER`) · ZITADEL `:8080` (org `398655937176469540`, admin `admin@zitadel.localhost` /
`NonameAdmin1!`, clientId `399159788279169070`).

API/edge boot takes **60–100 s**; "down" is not a conclusion before that. Stop by killing the whole watcher tree,
then start once. Browser: one shared tab, ≤3, hand back at `/login`; React inputs need the native-setter trick.

### Coordinator-only compute and stack budget

- `scripts/dev.mjs` runs three app services: the **API** (`bun --filter @noname/server dev`, `bun --watch src/index.ts`) with `RUN_WORKERS=true`, the **edge** (`wrangler dev`, :8787), and the **client** (`rspack serve`, :5173). API routes, background workers and the scheduler share the single API process. That API process plus the client are the main CPU/RAM consumers and the API watcher restarts on source edits.
- **Only the environment lease holder** starts/restarts/stops the API, edge, client, browsers/devtools or databases; runs migrations/reset/seed; runs `bun run verify`, full typecheck/lint/build, the scale benchmark, or final live walks. Use `bun run env` (or foreground `bun run dev:stack`); the CLI refuses stack lifecycle/reset without the lease. Check `env lease check both` before gates/merge/browser. A lane must not start its own stack/browser, spawn a second API/worker process, or run a full-tree gate.
- On this 4-core/16 GB host, allow at most **two scoped CPU-heavy commands globally** across lanes, tracked by the coordinator as slots/locks in run state. Full-tree commands, final builds, benchmark and browser walk are **exclusive** (one heavy process, no lane tests alongside). Light reads are fine; "we have eight agents" is not a compute budget.
- Do not treat the dev watcher as a stable acceptance environment while other agents edit shared source. Before final gates/benchmark, pause unnecessary watchers/browsers; restart once from merged head and run live walks after writers stop. If the API returns 503 or slows, check contention/restart first using fresh health—not a product verdict. Never kill another lane's process or modify another lane's files to free capacity.
- Code review and live e2e are mandatory gates: every lane gets standards + spec/DDD review; the final merged revision gets review sign-off, full gates and actual real-browser walks. Findings block completion until fixed and rechecked; skipping for speed is not allowed.
- **Wave gates** (see `backlog-coordinator` §6): the environment lease holder runs full `bun run verify` + `bun run build` once on the merged head per planned wave, and before closure or a walk that claims the wave — not after every individual merge; docs-only merges need no gate. Lanes run only scoped tests/typecheck/lint. This preserves cross-lane regression evidence without repeated full suites (L134's missing required shell label surfaced only in the full client suite).

## Walks that prove the product

- **A5 money path** — `/api/runtime/cart/start` **201** → `addToCart` **200** → capability `commerce.checkout` **200**
  with a real `cs_test_…` URL → signed Nango `checkout.session.completed` (`payment_status=paid`, `amount_total`) →
  cart `paid` → refund events → `refunded` (revision bumps) → invalid `addToCart` **400**.
- **G3 signup** — `POST /api/signup` always **202** → verification link in the API log → `/api/signup/verify` 200 →
  status `ready` with all five steps `directory, identity, eval_account, layouts, invite`.
- **A6 replay sweep** — schedule dry-run count must equal the applied count, next tick 0; delete an old session's
  blobs ⇒ next tick removes exactly its rows (orphan rule: keeps only chunks actually stored).

## Noname traps already hit

Hono first-match route shadowing (page-entry save vs page-tree — fixed by a distinct `routing/pages` resource);
`@json-render/core` drops `null` action params (clear-override no-op — needs an explicit command);
null-prototype object reaching Drizzle (`{ ...value }` at the boundary); missing form `Content-Type` on Stripe
calls; ESM registry cycle (aggregator imports the registry first); rename migrations drifting from code (audit
`pgTable` names vs the live DB; DB-gated tests skip silently); the legacy-vocabulary scan flags the English word
“machine” (say “host”/“state graph”); install-store hardlinks mean lane deletion frees little (prune store, clear npm/pip/
temp/Cypress caches; `C:\Workspace\cleanup-lanes.ps1 -NodeModulesOnly`).

## Scratch (one folder, per run)

Tracked evidence (lane plan, walks, closure) goes to a dated doc folder — `docs/<YYYY-MM-DD>/` is the repo convention
(e.g. `docs/2026-12-08/`), or beside the spec of record. Only *temporary* files are forbidden as new siblings.


Temporary files go to `.dsh/scratch/<run-id>/` — never new top-level dirs such as `tmp/`, `regression/` or
`<feature>-export/` in `.dsh` or `docs`. Delete the run's scratch at close; `git status` must then show only intentional
untracked files (the two 2026-12-05 concurrent-writer docs are the known exception).

## Close: archive then delete

Copy `.dsh/runs/<run-id>/state.json` to `docs/progress/run-state-snapshots/<date>-close.json`, **commit it**, then
delete `.dsh/runs/<run-id>` (and any legacy `.dsh/run-state.json`) and clear `.dsh/current-run`. `.dsh` keeps only
`skills/`, `scratch/`, `tmp/` afterwards. Release the environment/integration leases with
`bun run env lease release --owner <agent-id> --run <run-id>` and release any worktree reservations (by their
owner/run); do not leave an active run claiming the host.

## Finish line

`bun run verify` 0 · `bun run build` 0 · standards + spec/DDD reviews signed off on the final revision · actual
DSH-sidebar browser walks on the merged head with writers stopped (the removed `verify-ui` 6/6 script is not a gate)
· every non-suspended row VERIFIED with linked live evidence · owner-only rows (OPS/DEFERRED/SUSPENDED/SKIPPED)
named with the exact owner action · honest residuals in the closure doc. Missing review or live evidence is not done.
