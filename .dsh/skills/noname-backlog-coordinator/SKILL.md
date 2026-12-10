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
| `GATE_CMD` | `pnpm verify` (typecheck + biome + contracts + full vitest) |
| `UI_CMD` | `node scripts/verify-ui.mjs` → 6/6 |
| `WALK_DIR` | `docs/2026-12-08/WALK-<row>.md`, indexed in `docs/progress/WALKS.md` |
| state snapshots | docs/progress/run-state-snapshots/<date>-close.json at each milestone (live file stays untracked) |
| closure | `docs/2026-12-08/FINAL-CLOSURE.md` |

Lane worktrees: `C:\Workspace\noname-lane-L<N>`; reuse before creating (≤3); retarget with
`git fetch && git checkout -B lane/L<M> origin/main && git reset --hard origin/main`.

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

API `:3100` with `RUN_WORKERS=true` · edge `:8787` (exactly one `wrangler dev`; kill stale `workerd`) · client
`:5173` (`yogastore.localhost`) · Postgres `:30432` (`app`, `noname`/`noname_dev`) · Redis `:30379` ·
ClickHouse `:30124` (query with `-u noname:noname_dev`, `app.analytics_events`) · S3 `:30900`
(`R2_ACCESS_KEY_ID=S3RVER`) · ZITADEL `:8080` (org `398655937176469540`, admin `admin@zitadel.localhost` /
`NonameAdmin1!`, clientId `399159788279169070`).

API/edge boot takes **60–100 s**; "down" is not a conclusion before that. Stop by killing the whole watcher tree,
then start once. Browser: one shared tab, ≤3, hand back at `/login`; React inputs need the native-setter trick.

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
“machine” (say “host”/“state graph”); pnpm hardlinks mean lane deletion frees little (prune store, clear npm/pip/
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
`skills/`, `scratch/`, `tmp/` afterwards.

## Finish line

`pnpm verify` 0 · `pnpm -r build` 0 · `verify-ui` **6/6** · A5 + G3 re-walked on the head · every non-suspended row
VERIFIED with a linked walk · owner-only rows (OPS/DEFERRED/SUSPENDED/SKIPPED) named with the exact owner action ·
honest residuals in the closure doc.
