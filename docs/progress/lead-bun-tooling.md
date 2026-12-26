# lead-bun-tooling — Bun 1.5 tooling trial (typecheck + test runner)

**State:** review
**Branch / SHA:** main @ 9227daedd7c944e40293c735f8530f2698a292d6 (+ working-tree trial changes)
**Wave:** —
**Owns:** `docs/2026-12-26/BUN-1.5-TOOLING-TRIAL.md`, `docs/progress/lead-bun-tooling.md`
**Updated:** 2026-12-26T16:55:00-05:00

## Done

- Trial complete and written up: [BUN-1.5-TOOLING-TRIAL.md](../2026-12-26/BUN-1.5-TOOLING-TRIAL.md).
- `bun check` vs local `tsc` on `packages/server`, interleaved:
  - local `tsc --noEmit` (TypeScript 7.0.2 native): 26.14s / 41.11s / 38.96s (median 38.96s)
  - `bun check --no-script` (Bun 1.5.0): 6.34s / 5.04s / 6.45s (median 6.34s)
  - both exit 0, no diagnostics; Bun 1.5 loaded 4253 / checked 1230 files; ~6.1x median wall-time win.
- Added `happy-dom` 20.11.1 as a root devDependency (`pnpm add -Dw happy-dom@20.11.1 --offline`). It had no
  `package.json` declaration and was only reachable by Vitest through pnpm's hidden hoist; Bun could not resolve
  it, breaking every `@vitest-environment happy-dom` file.
- Full Bun suite progression (all with `--globals=vitest --timeout=15000 --parallel packages scripts`):
  - baseline: 8769 pass / 4 skip / 458 fail / 1 error, 1230 files, 221.46s
  - + happy-dom: 9156 / 4 / 71 / 1, 1230 files, 206.96s
  - + `--no-env-file`: 9071 / 154 / 6 / 1, 1230 files, 157.21s
  - + `--path-ignore-patterns='**/dist/**'`: **9050 pass / 154 skip / 5 fail**, 1224 files, **123.01s**
- Positive controls under Bun: `team.test.ts` 14/14, `AccountNotificationPrefsForm.test.tsx` 4/4, `org-identity-guard.test.ts` 6/6.
- Targeted Vitest verification: `pnpm exec vitest run` on the four files holding the failing Bun tests → 4 files, 30 tests, 30 pass, 4.24s.
- Vitest full baseline started but stopped at 282 of 1224 files after ~8.5 min (user reports ~40 min full run); log kept below.
- No runner/script/config switch. `vitest.config.ts`, `tsconfig*.json`, package scripts and test sources unchanged.

## In flight

- none

## Next

1. Decide whether to push Bun to green: make the two `toMatchObject({ error: /regex/ })` assertions in
   `packages/server/src/platform/org.test.ts` portable, and root-cause the three `replay.test.ts` failures
   (fake-timer async drain / cross-test pending send).
2. Restrict Bun discovery to Vitest scope: ignore `**/dist/**` and `scripts/check-deploy.test.mjs` (node:test,
   run separately by `pnpm test:deploy`). Current final run still included `check-deploy.test.mjs`.
3. If Bun test is green, rerun the full Bun suite (≈2 min), then complete a full Vitest baseline (~40 min) before
   switching any `test`/`typecheck` script. Only add a reviewed `test:bun`/`typecheck:bun` first if preferred.
4. If Bun is not pursued, keep Vitest and optionally benchmark the previous session's config
   (`pool: "threads"`, `isolate: false`); that was not tested on this repo.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-26 | Keep current `tsc`/Vitest scripts; Bun is a trial only | A: switch both to Bun now; B: keep both current; C: adopt `bun check` only; D: Bun for tests/Vitest for types | D-leaning trial only; keep current scripts, add explicit `happy-dom` devDependency | `bun check` wins ~6.1x with matching result, but Bun test is still 5 failures short of green; owner rule: no switch until both pass. `happy-dom` was an undeclared implicit dependency (fixes real resolution bug). | Revert `package.json` + `pnpm-lock.yaml` happy-dom entry; keep/remove docs as desired |
| 2026-12-26 | Do not auto-load `.env` for test parity | A: load `.env` in Bun tests; B: disable env for tests; C: create `.env.test` | B: `--no-env-file` for trial | Bun auto-loading `.env` changes the contract (WORKER_SERVER_SECRET, EXTENSION_BACKENDS); Vitest runs without it and skips DB integration tests. | Remove flag; tests will see repo `.env` again and 401-sensitive tests will fail |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| local tsc, server | `packages/server/node_modules/.bin/tsc.CMD --noEmit` | 0 | 3 rounds; median 38.96s; no diagnostics |
| Bun check, server | `bun check --no-script` (from `packages/server`) | 0 | 3 rounds; median 6.34s; 1230 checked |
| Bun full, baseline | `bun test --globals=vitest --timeout=15000 --parallel packages scripts` | 1 | 8769 / 4 / 458 / 1; 1230 files; 221.46s |
| Bun full, happy-dom | same | 1 | 9156 / 4 / 71 / 1; 1230 files; 206.96s |
| Bun full, happy-dom + no env | `bun --no-env-file test ...` | 1 | 9071 / 154 / 6 / 1; 1230 files; 157.21s |
| Bun full, final | `bun --no-env-file test --globals=vitest --timeout=15000 --parallel --path-ignore-patterns='**/dist/**' packages scripts` | 1 | **9050 pass / 154 skip / 5 fail**; 1224 files; **123.01s wall (123.18s process)** |
| targeted Vitest | `pnpm exec vitest run` on 4 files above | 0 | 4 files, 30 tests pass, 4.24s |

## Evidence

- Completed report: [BUN-1.5-TOOLING-TRIAL.md](../2026-12-26/BUN-1.5-TOOLING-TRIAL.md)
- Bun 1.5.0 binary: `C:\Users\TomSebastian\.bun\bin\bun.exe --version` (other PATH shims are older/broken).
- Local versions: TypeScript 7.0.2 native; Vitest 4.1.10; Vite 8.1.4; Node 24.19.0; pnpm 11.12.0.
- Final 5 failures: `packages/server/src/platform/org.test.ts:95,106` (RegExp inside `toMatchObject`);
  `packages/browser-sdk/src/modules/replay.test.ts:137,225,284` (async send not drained by Bun fake timers).
- Vitest baseline wasn't completed: 282/1224 files in ~8.5 min, log
  `.dsh/scratch/vitest-test-full-20261226.log`.
- Bun logs: `.dsh/scratch/bun-test-full-20261226.log`,
  `.dsh/scratch/bun-test-full-20261226-happydom.log`,
  `.dsh/scratch/bun-test-full-20261226-happydom-noenv.log`,
  `.dsh/scratch/bun-test-full-20261226-final.log`.

## Blockers

- none external; remaining work is Bun 1.5 runner compatibility (documented above), which is why no switch was made.

## Resume here

> Branch from `9227daedd7c944e40293c735f8530f2698a292d6`. Read
> [BUN-1.5-TOOLING-TRIAL.md](../2026-12-26/BUN-1.5-TOOLING-TRIAL.md). Do not switch scripts/configs until both
> `bun check` and `bun test` are green. Next action: make the two `toMatchObject` RegExp assertions portable and
> investigate the three `replay.test.ts` fake-timer failures, then rerun the full Bun suite with
> `--no-env-file --path-ignore-patterns='**/dist/**'` and ignore `scripts/check-deploy.test.mjs`.
