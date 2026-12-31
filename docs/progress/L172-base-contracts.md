# L172 — base repair: record deliberate platform-LLM route census change

**State:** complete on the lane branch; committed, not merged and not pushed — awaiting lead-service merge
**Branch / SHA:** lane/L172-base-contracts @ this commit (base origin/main `fc3da70f625754048d7a64c43d0d1b6ba4bbda36`; worktree `C:\Workspace\noname-lane-L62`; shared task `task-10`)
**Wave:** base repair for the merge gate (contract census snapshot)
**Owns:** `packages/server/src/route-contracts.snapshot.json`, `docs/progress/L172-base-contracts.md`
**Updated:** 2026-12-31T17:15:18Z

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

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-31 | Stale route-contract census on base `fc3da70f` | (A) weaken/remove the census test — forbidden; (B) revert the deliberate LLM route consolidation `a50d7dbf` — out of scope and would undo product work; (C) record the deliberate census with the script's documented `--write` path. | **C** (`task-10`) | The script CLI documents `--write` as “record a deliberate change”; the report proved only `platform-routes.ts` drifted, so recording the snapshot is the least-new-surface fix and keeps the zero-loss ratchet intact. | Revert this snapshot commit; base census `469/376` returns (and the test fails again until the next deliberate record). |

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

## Blockers

- None. Residual warning: `bun lint` ignores JSON snapshot files because no ESLint configuration matches them
  (0 errors, exit 0); lint is not applicable to the snapshot. The route-contracts test is the authoritative
  check and passes 10/10.

## Resume here

> Branch from `fc3da70f`; lane HEAD is the single census-recording commit on `lane/L172-base-contracts`
> (snapshot + this progress file). Next action: the integrator submits the
> lead-service merge request for this branch — `bun run lead request --kind merge --payload
> '{"branch":"lane/L172-base-contracts"}'` — and the service merges/pushes; the lane does not merge or push.
> Re-run checks from `C:\Workspace\noname-lane-L62`:
> `bun scripts/route-contracts.mts` → exit 0 (468/375 matching snapshot);
> `bun --no-env-file test packages/server/src/route-contracts.test.ts` → exit 0 (10 pass);
> `bun fmt --no-script --check packages/server/src/route-contracts.snapshot.json` → exit 0. No remaining lane
> work; release the lane worktree/slot after the merge is done.
