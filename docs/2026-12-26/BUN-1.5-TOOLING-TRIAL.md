# Bun 1.5 tooling trial: `bun check` and `bun test` against Noname

| | |
|---|---|
| **Date** | 2026-12-26 |
| **Branch / SHA** | main @ 9227daedd7c944e40293c735f8530f2698a292d6 |
| **Scope** | Tooling benchmark only; no runner switch |
| **Status** | Trial complete. Bun test suite is still 5 failures short of green. |

## Outcome

- **`bun check` wins the typecheck benchmark.** On `packages/server` against local TypeScript 7.0.2 native:
  `tsc --noEmit` median **38.96 s**, `bun check --no-script` median **6.34 s** (~6.1x), both exit 0 and
  report no diagnostics. Bun loaded 4253 files and checked 1230 of them.
- **`bun test` is dramatically faster but not green.** After the two environment fixes below, the full
  suite ran **9209 tests in 1224 files in 123.0 s** (vitest-parity discovery also needs `check-deploy.test.mjs`
  excluded). Result: **9050 pass, 154 skip, 5 fail**.
- **No runner switch was made.** Root scripts, `vitest.config.ts` and `tsconfig` files are unchanged. The only
  repository change kept is declaring `happy-dom` at the root (below).
- **Vitest full baseline was not completed.** It reached 282 of 1224 files in ~8.5 min before being stopped to
  free the machine; this is consistent with the owner's report that the full Vitest run takes ~40 min. Targeted
  Vitest verification (4 files, 30 tests) passed in 4.24 s.

## Current toolchain (verified)

| Tool | Resolution | Version |
|---|---|---|
| Node | PATH | 24.19.0 |
| pnpm | PATH | 11.12.0 |
| `tsc` | local per-package `node_modules/.bin/tsc`; `pnpm -r typecheck` | TypeScript 7.0.2 native (`tsc.exe`) |
| Vitest | root devDependency, `pnpm test` | 4.1.10 on Vite 8.1.4 |
| Bun | `C:\Users\TomSebastian\.bun\bin\bun.exe` (other PATH shims are 1.3.5/broken) | 1.5.0 |
| `happy-dom` | root devDependency (added by this trial) | 20.11.1 |

There is no global `tsc` or `vitest`. Root has no TypeScript dependency; run `pnpm -r typecheck`, not bare
`tsc` at the repo root. Root `tsconfig.json` only covers `scripts/**/*.ts`.

## Typecheck benchmark: `bun check` vs local `tsc`

Package: `packages/server` (`@noname/server`, 562-byte tsconfig, 1840 source files under `src`).
Commands were run in `packages/server`, interleaved, process startup included:

```powershell
.\node_modules\.bin\tsc.CMD --noEmit
& "$env:USERPROFILE\.bun\bin\bun.exe" check --no-script
```

| Run | `tsc --noEmit` | `bun check --no-script` |
|---|---:|---:|
| warm-up | 28.84 s | 5.65 s |
| round 1 | 26.14 s | 6.34 s |
| round 2 | 41.11 s | 5.04 s |
| round 3 | 38.96 s | 6.45 s |
| **median** | **38.96 s** | **6.34 s** |

Both exit 0; `tsc` printed nothing, Bun printed its clean summary. Even the fastest `tsc` round (26.14 s) was
slower than the slowest Bun round (6.45 s). Bun's `--timing` output: `4253 files loaded in 2627.4ms, 1230 checked
in 3193.8ms`.

Two gotchas:

1. Bare `bun check` at the repo root runs the root `"check": "biome check"` script. Use `--no-script` or run
   from inside the package.
2. Bun 1.5 reports diagnostics as **TypeScript 7.1**, while the repo pins 7.0.2. No difference appeared on the
   clean server tree, but a switch should watch for new diagnostics.

`bun compile`'s "`tsc` 3.4x faster" result is for compiled **TypeScript 6** (5.2 s vs 17.9 s on Bun JIT and
18.2 s on Node 26); TypeScript 7.1 Go one-thread was 4.0 s in the same Bun benchmark. We already run TypeScript 7
native, so AOT compiling `tsc` is not our lever. `bun check` is.

## `bun test` trial

Command shape, from the repo root:

```powershell
$env:MANIFEST_STORE = "memory"
& "$env:USERPROFILE\.bun\bin\bun.exe" --no-env-file test `
  --globals=vitest --timeout=15000 --parallel `
  --path-ignore-patterns='**/dist/**' packages scripts
```

| Stage | Command delta | pass | skip | fail | error | files | wall |
|---|---|---:|---:|---:|---:|---:|---:|
| 1. first full run | none | 8769 | 4 | 458 | 1 | 1230 | 221.46 s |
| 2. + `happy-dom` declared | none | 9156 | 4 | 71 | 1 | 1230 | 206.96 s |
| 3. + `--no-env-file` | disable Bun's `.env` autoload | 9071 | 154 | 6 | 1 | 1230 | 157.21 s |
| 4. + `--path-ignore-patterns='**/dist/**'` | stop running compiled tests | 9050 | 154 | 5 | 0 | 1224 | 123.01 s |

The 5 failures left are Bun-specific; the same four files pass under Vitest (`pnpm exec vitest run ...` gave
30/30 in 4.24 s):

```powershell
pnpm exec vitest run packages/server/src/platform/org-identity-guard.test.ts `
  packages/server/src/platform/org.test.ts `
  packages/client/src/core/actions/team.test.ts `
  packages/browser-sdk/src/modules/replay.test.ts
```

### Root causes found

1. **`happy-dom` was not resolvable by Bun.** No `package.json` declared it; it existed only as a transitive package
   in pnpm's hidden `.pnpm/node_modules` hoist, which Vitest can reach but root-level Bun cannot. Every
   `// @vitest-environment happy-dom` file therefore failed with `sessionStorage`/`document`/`window` undefined.
   `pnpm why happy-dom` showed it only under `vitest@4.1.10` / `@vitest/coverage-v8`. Fixing this fixed 387 failures
   (458 -> 71) and left 14/14 `team.test.ts` and 4/4 `AccountNotificationPrefsForm.test.tsx` passing.
   Declared with `pnpm add -Dw happy-dom@20.11.1 --offline`.
2. **Bun auto-loads `.env`; Vitest does not.** The repo `.env` carries `WORKER_SERVER_SECRET`,
   `EXTENSION_BACKENDS`, etc. Tests such as `org-identity-guard` expect an unconfigured environment and got a
   401 instead of 503. `bun --no-env-file test ...` matches Vitest; `org-identity-guard` then passed 6/6. The
   154 skips are DB-integration files that also skip under Vitest when `DATABASE_URL` is absent (the partial
   Vitest baseline showed the same integration files skipped). If integration tests are wanted, provide the DB
   environment explicitly.
3. **Bun discovers tests Vitest excludes.** Bun ran six compiled `packages/cli/dist/**/*.test.js` files, and
   one of them read `../commands/eval.ts` (absent in `dist`), producing a failure and an error. Vitest's config
   includes only `.test.ts`/`.test.tsx`/`.test.mts` under `packages`/`scripts`. `--path-ignore-patterns='**/dist/**'`
   removed all six and fixed the error.
4. **One extra file is still in Bun's scope.** `scripts/check-deploy.test.mjs` is a `node:test` file run by
   `pnpm test:deploy`; Vitest excludes it, but Bun's default discovery ran it (and it passed). A Bun switch should
   ignore it too, or the same test runs twice in `pnpm verify`.

### Remaining 5 failures (all Bun 1.5.0 runner behavior)

| Test | Symptom | Likely cause |
|---|---|---|
| `org.test.ts:95` "refuses an assertion minted for a different organization" | `toMatchObject({ error: /different organization/ })` fails: Bun received the correct string `"Identity assertion is for a different organization"` | Bun's `toMatchObject` does not treat a RegExp as a pattern; Vitest does |
| `org.test.ts:106` "refuses the old v1 assertion..." | `toMatchObject` fails on `error: /Invalid identity assertion/`, again actual string is correct | same |
| `replay.test.ts:137` "flushes on a timer..." | expected >= 3 chunks, got 2 | async send chain (`gzipReplayPayload` -> `fetch`) not fully drained by `vi.advanceTimersByTimeAsync` |
| `replay.test.ts:225` "sends a >64 KiB chunk..." | `fetchMock` called 0 times, expected 1 | same async drain difference |
| `replay.test.ts:284` "beacons gzipped bytes on unload..." | payload `sessionId` is `"session-1"`, expected `"session-unload"` | previous test's still-pending send completes under the next test's fetch stub |

The two `org.test.ts` assertions can be made portable without weakening them (assert the status/text separately
or use `toMatch`). The three replay tests need a real root cause in the Bun fake-timer/async ordering before
changing anything. Per the owner's rule, nothing is switched until these are green.

## What changed on disk

- Root `package.json`: added `"happy-dom": "20.11.1"` to `devDependencies`.
- `pnpm-lock.yaml`: matching importer entry and the lockfile's optional-flag adjustments from the same install.
- No changes to `vitest.config.ts`, `tsconfig*.json`, package scripts, Bun config, or test source.

## Decision and next step

Keep the current toolchain until Bun test is green. `bun check` is a measured win, but `bun test` still fails
5 tests and needs explicit discovery/environment flags; switching now would turn a fast local trial into a red
gate. The fallback for test speed without leaving Vitest remains the prior session's measured setting
(`pool: "threads"`, `isolate: false`), which is untested on this repo.

Next, when continuing:

1. Make the two `org.test.ts` assertions portable, and determine whether the replay tests need a Bun fake-timer
   fix or a test-side await; verify each under **both** runners.
2. Add the exact discovery scope (`**/dist/**` and `scripts/check-deploy.test.mjs`) so Bun matches Vitest.
3. Re-run the full Bun suite (≈2 min) for green, then run one completed full Vitest baseline for a clean
   apples-to-apples total.
4. Only then switch `test`/`typecheck` scripts (or add a reviewed `test:bun` first) and document the gate.

Evidence logs (scratch, not committed):

- `.dsh/scratch/bun-test-full-20261226.log` — first full run
- `.dsh/scratch/bun-test-full-20261226-happydom.log` — happy-dom only
- `.dsh/scratch/bun-test-full-20261226-happydom-noenv.log` — + `--no-env-file`
- `.dsh/scratch/bun-test-full-20261226-final.log` — + dist ignore
- `.dsh/scratch/vitest-test-full-20261226.log` — partial Vitest baseline, stopped

References: [Bun 1.5 blog](https://bun.com/blog/bun-v1.5), [`bun check` docs](https://bun.com/docs/runtime/check),
[`bun test` docs](https://bun.com/docs/test/writing-tests), [test configuration](https://bun.com/docs/test/configuration).
