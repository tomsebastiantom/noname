# L172 — base repairs: route census and expired-override admission test

**State:** two base-repair commits complete on the lane branch; not merged and not pushed — awaiting lead-service merge
**Branch / SHA:** lane/L172-base-contracts @ this second commit (census commit `23eecb2e`; base origin/main `fc3da70f625754048d7a64c43d0d1b6ba4bbda36`; worktree `C:\Workspace\noname-lane-L62`; shared tasks `task-10`, `task-14`)
**Wave:** base repairs for the merge gate (contract census snapshot + stale LLM admission test)
**Owns:** `packages/server/src/route-contracts.snapshot.json`, `docs/progress/L172-base-contracts.md`; task-14 only: `packages/server/src/composition/llm-run-admission.test.ts`
**Updated:** 2026-12-31T17:38:37Z

## Root cause

Base `fc3da70f` fails `packages/server/src/route-contracts.test.ts` because the prior LLM commit
`a50d7dbf` deliberately replaced three model/governance routes with two
(`POST /providers/:providerId/models:manage`, `GET /org-policies`; removed
`PATCH /credentials/:credentialId/governance`, `POST /models`, `PATCH /models/availability`) — a net −1 parsed
route in `packages/server/src/domains/llm/http/platform-routes.ts` — and the route-contracts snapshot was not
recorded for that deliberate route change. The guard is not wrong; the stored census is stale.

## Change

- Ran `bun scripts/route-contracts.mts --write` in the lane to record the deliberate census.
- The snapshot diff is exactly the `packages/server/src/domains/llm/http/platform-routes.ts` entry:
  `routes` 27→26, `responders` 27→26, `parsed` 27→26. No other file entry changed, and no other file lost or
  changed parsed counts (the pre-write report listed only `platform-routes.ts`).
- The snapshot stores per-file entries only; totals are derived by `totals()` in
  `packages/server/src/route-contracts.test-helper.ts`, so the total changes implicitly from 469 routes / 376
  parsed to 468 routes / 375 parsed.
- No product route code, guard, test, or other file was edited. Nothing merged or pushed.

## Change (task-14: expired-override admission test)

- Base `fc3da70f` also failed `packages/server/src/composition/llm-run-admission.test.ts >
  "refuses an expired override's model with LLM_OVERRIDE_EXPIRED and ignores its limits"`: the test seeded the
  removed platform `allowedModels` and asserted the obsolete `LLM_OVERRIDE_EXPIRED` refusal for an available
  platform model. The current contract is in tracked source: `policy.ts:208-238` (`resolveOverrideState` returns
  `active: false, state: "expired"` once `expiresAt <= now`; `policy.ts:204-207` states that only an active
  override contributes grants and otherwise platform defaults apply), `policy.ts:368-388`
  (`policyAllowlistLayers` pushes the override's `allowedModels` layer only when `override.active`),
  `policy.ts:401-425` (`availableModelsForPool` offers every available model of an active eligible provider that
  passes those layers — no platform-wide allowlist), `policy.ts:503-511` (the override's default model is a
  candidate only when `override.active`, before the platform default), and `policy.ts:571-578` (the override's
  `limits` replace platform limit defaults only when `override.active`). `selection.ts:723-739` resolves an
  explicit requested model against that effective allowlist, and `policy.ts:815-835`
  (`modelWouldNeedExpiredOverride`) emits `LLM_OVERRIDE_EXPIRED` only when the current policy does not already
  allow the model. The owner decision doc `docs/2026-12-30/DECISION-PLATFORM-PROVIDER-SETUP-SELECTED-MODELS.md`
  is untracked in the primary checkout and absent from the lane tree, so it is not cited as evidence here.
- Updated only that test (title `"ignores an expired override's grants and applies platform defaults"`):
  seeded platform default `GPT_B`, `limitDefaults.monthlyTokens: 1000`, `hardCaps.monthlyTokens: 10_000`, and an
  expired per-org override with `allowedModels: [GPT_A]`, default `GPT_A`, `limits.monthlyTokens: 5000`.
  `hardCaps` is above the override's 5000 so the limit assertions discriminate override limits (5000) from
  platform defaults (1000).
- Assertions now check the current contract through the real admission path:
  - explicit `GPT_A` request is admitted (no `LLM_OVERRIDE_EXPIRED`), resolves `model: GPT_A`,
    `funding: "platform"`, `override.state: "expired"`, and org/user `monthlyTokens: 1000` (platform default,
    not the expired override's 5000);
  - default path (no model requested) resolves `model: GPT_B`, `modelSource: "platform"` and org/user
    `monthlyTokens: 1000`, proving the expired override's default `GPT_A` and limits are ignored.
- No product code was changed; the rest of the test file is untouched.

## In flight

- Nothing lane-side. Both commits on `lane/L172-base-contracts` are ready for the lead-service merge request.

## Next

1. Integrator submits a lead-service merge request for `lane/L172-base-contracts` and does not push/merge from the
   lane. Both commits are base repairs for pre-existing base failures (route census + stale admission test
   alignment) and should be treated as gate unblocks, not new product scope (integrator to decide review per the
   service's merge policy).
2. If the repaired files change before merge, re-run the scoped checks from the worktree root (table below):
   route-contracts report/test, admission test, scoped lint, scoped fmt check, server test-tsconfig typecheck.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-31 | Stale route-contract census on base `fc3da70f` | (A) weaken/remove the census test — forbidden; (B) revert the deliberate LLM route consolidation `a50d7dbf` — out of scope and would undo product work; (C) record the deliberate census with the script's documented `--write` path. | **C** (`task-10`) | The script CLI documents `--write` as “record a deliberate change”; the report proved only `platform-routes.ts` drifted, so recording the snapshot is the least-new-surface fix and keeps the zero-loss ratchet intact. | Revert this snapshot commit; base census `469/376` returns (and the test fails again until the next deliberate record). |
| 2026-12-31 | Stale expired-override admission test | (A) restore `LLM_OVERRIDE_EXPIRED` in product code — forbidden, stale against selected-model policy; (B) delete the test — loses coverage; (C) rewrite only the stale test to the current contract, keeping expired-grant-ignored coverage with platform defaults and raising `hardCaps` above the override limit so the limit assertion discriminates. | **C** (`task-14`) | Current product contract (`resolveOverrideState` is inactive when expired; `policyAllowlistLayers` applies the override allowlist only when active; platform allows all available active-provider models) already ignores expired grants. The test now proves model and limits come from platform defaults, not the expired override; no product code changed. | Revert the task-14 commit only; the census commit is independent. |

## Checks

| Check | Command (lane worktree root) | Exit | Counts |
|---|---|---|---|
| Baseline census report | `bun scripts/route-contracts.mts` | 1 | `now 468 routes, 375 parsed, 71 without a payload contract (snapshot: 469/376)`; only drift line: `packages/server/src/domains/llm/http/platform-routes.ts: {"routes":27,"responders":27,"parsed":27} → {"routes":26,"responders":26,"parsed":26}` |
| Baseline route-contracts test | `bun --no-env-file test packages/server/src/route-contracts.test.ts` | 1 | 8 pass, 2 fail, 13 expect() calls: `does not lose a parsed payload` (375 < 376) and `leaves no file with a contract it no longer has` (`platform-routes.ts: 27 → 26`) — the only two census assertions |
| Record snapshot | `bun scripts/route-contracts.mts --write` | 0 | `recorded`; only `packages/server/src/route-contracts.snapshot.json` modified |
| Census report after write | `bun scripts/route-contracts.mts` | 0 | `now 468 routes, 375 parsed, 71 without a payload contract (snapshot: 468/375)`; no drift lines |
| Route-contracts test after write | `bun --no-env-file test packages/server/src/route-contracts.test.ts` | 0 | 10 pass, 0 fail, 13 expect() calls |
| Scoped format check | `bun fmt --no-script --check packages/server/src/route-contracts.snapshot.json` | 0 | 1 file is formatted |
| Scoped lint (informational) | `bun lint --no-script packages/server/src/route-contracts.snapshot.json` | 0 | `Linted 0 files`; 1 warning: JSON file ignored because no matching ESLint configuration (expected, not a failure) |
| Admission test, baseline before edit | `bun --no-env-file test packages/server/src/composition/llm-run-admission.test.ts` | 1 | 10 pass, 1 fail, 25 expect() calls: `refuses an expired override's model with LLM_OVERRIDE_EXPIRED and ignores its limits` — expected rejection, received resolved promise |
| Admission test, after edit | same command | 0 | 11 pass, 0 fail, 34 expect() calls; new case `override expiry through the run path > ignores an expired override's grants and applies platform defaults` passes |
| Scoped lint on test | `bun lint --no-script packages/server/src/composition/llm-run-admission.test.ts` | 0 | No problems in 1 file |
| Scoped format check on test | `bun fmt --no-script --check packages/server/src/composition/llm-run-admission.test.ts` | 0 | 1 file is formatted |
| Server test-tsconfig typecheck | `bun check --no-script -p tsconfig.test.json` (run in `packages/server`) | 1 | 735 pre-existing errors in 224 files (base-wide stale test types / 2 uninstalled dependencies, 2,123 files checked); **zero errors in `src/composition/llm-run-admission.test.ts`** |

## Evidence

- Pre-write report named exactly one drifting file (`platform-routes.ts` 27→26 in routes, responders and parsed);
  no other file entry appears in the report or in the snapshot diff.
- `git diff -- packages/server/src/route-contracts.snapshot.json`: one hunk, entry
  `packages/server/src/domains/llm/http/platform-routes.ts` changed from `routes: 27, responders: 27, parsed: 27`
  to `routes: 26, responders: 26, parsed: 26` (3 lines changed). No totals key exists in the snapshot; totals
  come from `totals()` (`route-contracts.test-helper.ts:129`), so the derived total moves 469/376 → 468/375.
- Guard (`packages/server/src/route-contracts.test.ts` and `route-contracts.test-helper.ts`) untouched; product
  routes untouched.
- Only `packages/server/src/route-contracts.snapshot.json` and this progress file are in the commit.
- Task-14 diff: `packages/server/src/composition/llm-run-admission.test.ts` only in the second commit (plus this
  progress file). The obsolete `LLM_OVERRIDE_EXPIRED` rejection was removed, platform `allowedModels` seed
  removed, `hardCaps` raised to 10_000 for a discriminating limit assertion, and new assertions cover explicit
  `GPT_A` admission under platform defaults (1000) and default-path `GPT_B`/`modelSource: "platform"`/1000.
  No product code changed; the first (census) commit was not amended.

## Blockers

- None. Residual warning: `bun lint` ignores JSON snapshot files because no ESLint configuration matches them
  (0 errors, exit 0); lint is not applicable to the snapshot. The route-contracts test is the authoritative
  check and passes 10/10.
- Task-14 residual: the server `typecheck:test` tsconfig is red on base with 735 pre-existing errors in 224
  unrelated files (and 2 dependencies not installed in this worktree); the edited test file has zero typecheck
  errors. Full-package test typecheck is out of lane scope and remains an integrator/base concern.

## Resume here

> Starting SHA `fc3da70f`; census commit `23eecb2e`; lane HEAD is the task-14 test-alignment commit on
> `lane/L172-base-contracts` (parent `23eecb2e`; test file + this progress file). Next action: the integrator
> submits the lead-service merge request for this branch — `bun run lead request --kind merge --payload
> '{"branch":"lane/L172-base-contracts"}'` — and the service merges/pushes; the lane does not merge or push.
> Re-run checks from `C:\Workspace\noname-lane-L62`:
> `bun --no-env-file test packages/server/src/composition/llm-run-admission.test.ts` → exit 0 (11 pass);
> `bun scripts/route-contracts.mts` → exit 0 (468/375 matching snapshot);
> `bun --no-env-file test packages/server/src/route-contracts.test.ts` → exit 0 (10 pass);
> `bun fmt --no-script --check packages/server/src/composition/llm-run-admission.test.ts` → exit 0. No remaining
> lane work; release the lane worktree/slot after the merge is done.
