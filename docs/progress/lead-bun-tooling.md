# lead-bun-tooling — Bun 1.5 migration

**State:** review
**Branch / SHA:** main @ ad3d2d6a + lint-fix working tree
**Wave:** —
**Owns:** `docs/2026-12-26/BUN-1.5-MIGRATION.md`, `docs/progress/lead-bun-tooling.md`
**Updated:** 2026-12-26T23:55:00-05:00

## Done

- Bun 1.5.0 is the only global Bun: `bun upgrade` reported it already latest; stale npm/scoop Bun
  installs and broken Program Files shims were removed. `C:\Users\TomSebastian\.bun\bin\bun.exe` is the
  only `bun` on PATH.
- Package manager moved to Bun: `bun.lock`, `workspaces`, `packageManager: bun@1.5.0`; `pnpm-lock.yaml`,
  `pnpm-workspace.yaml` removed.
- Removed Biome, tsx and Vitest packages. Tests still import `"vitest"` because Bun 1.5 provides it as a
  built-in module; each package and `scripts/` carries `bun-test.d.ts` pointing at
  `bun-types/vitest-globals`. The bulk `bun:test` import rewrite was reverted; Bun's docs say that
  `"vitest"` preserves Vitest behavior and types without installing Vitest.
- `bunfig.toml` has `[test]` globals/preload/ignore/coverage settings, `[fmt]` printWidth 100 + 2-space
  double-quote style, and `[lint]` rules matching the prior intent. `scripts/bun-test-preload.ts` sets
  `MANIFEST_STORE=memory`.
- Lint/format/typecheck/test scripts are Bun commands at root; per-package `lint`, `format` and `test`
  scripts were removed, while `typecheck`/`dev`/`build` remain. `verify` is exactly the owner's requested
  sequence: contracts + lint + format:check + test + typecheck.
- CI installs with `bun install --frozen-lockfile`; dev/container commands use Bun; Containerfiles use
  `oven/bun:1.5.0`. `dev.cmd`, `scripts/dev.mjs`, remote-infra/rancher/deploy-client scripts, CLI
  install/dev commands, README, CONTRIBUTING, AGENTS.md, active plan docs and all agent skills now use
  Bun commands. No skill/agent instruction invokes pnpm, Biome, tsc, tsx or Vitest.
- Fixed failing tests:
  - `org.test.ts`: replaced `toMatchObject` RegExp assertions with portable `.toMatch` assertions.
  - `replay.test.ts`: stubbed the browser-only global `Worker` undefined for the fake-timer tests.
  - `legacy-vocabulary-scan.test.ts`, `publish.test.ts`, `duplicate-seams-guard.test.ts`: root marker
    now `bun.lock` instead of `pnpm-workspace.yaml`.
  - `migration-index-safety.test.ts`: `db:migrate` expectation now `bun src/migrate.ts`.
  - `test-config.test.ts` now validates `bunfig.toml`/the Bun test script; `format:check` script added.
- `scripts/test-db.mjs` now launches Bun test; `check-contracts.mts` runs under Bun (2.06s);
  `scripts/ensure-sdk.mjs` is deleted (owner choice); client builds browser-sdk directly before
  build/typecheck.
- All **72 lint warnings fixed at root cause** (no lint-rule changes, no blanket suppressions):
  - 29 `no-useless-assignment`: removed/restructured dead stores; one do/while loop became a clean
    `while (true)` return so the final page's flag is the return value.
  - 26 `react-hooks/exhaustive-deps`: stabilized fallback arrays/objects with `useMemo`/module constants,
    moved derivations inside callbacks, destructured stable callbacks instead of unstable container
    objects, and captured refs at effect start.
  - 14 `preserve-caught-error`: thrown wrappers now pass `{ cause }`; the agent-client runtime redacts the
    caught error's message/stack before attaching it so a PAT/client secret cannot leak.
  - 2 `no-control-regex`: intentional ANSI/control patterns now built with `String.fromCharCode`; removed
    the stale `biome-ignore` comments.
  - 1 `no-empty`: explained the intentional unreadable-file skip.
- Full-parallel flakes found while rechecking after the warning fixes were fixed at root cause:
  - `admission.test.ts` now injects a fixed clock so four admits cannot straddle a 1 s window (it failed
    under load because the real clock crossed a window boundary between calls 3 and 4).
  - The temp-directory admin-language-pack test gets a 60 s load allowance (same precedent as the
    route-census probe) because Windows temp I/O can be starved past the global 15 s under full-suite
    parallel load (65 ms alone; 17.9 s during the failed run).

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| final full verify (lint fixes + flake fixes) | `bun run verify` | 0 | 184.82s; 9146 pass / 159 skip / 0 fail; 9305 tests / 1235 files; lint `No problems in 3065 files` (0 errors, 0 warnings); format all 3135 files; typecheck pass |
| earlier full verify (pre-warning-fix commit) | `bun run verify` | 0 | 197.41s; same test counts; lint 0 errors / 72 warnings |
| restored client build guard | `bun --no-env-file test packages/client/build-config.test.ts` | 0 | 3 pass / 0 fail (also included in full verify) |
| root scripts typecheck | `bun run check` | 0 | 301 files |

## Next

1. If "no tsc ever" is literal for build internals too, migrate `packages/server` + `packages/cli`
   tsc build emit and `packages/browser-sdk` declaration emit to Bun's build/`--dts`; verify runtime builds.
   Agent instructions currently never invoke tsc; `bun run build` still uses tsc/Vite/Rspack internally.
2. Decide whether to remove the remaining historical pnpm references (`apps/docs/pnpm-lock.yaml`,
   historical docs); active docs/skills/CI are Bun-only.

## Evidence

- `bun run verify` (lint-zero tree) log: `.dsh/scratch/final-verify5.log` (exit 0, 184.82s).
- Report: [BUN-1.5-MIGRATION.md](../2026-12-26/BUN-1.5-MIGRATION.md).
- Prior migration commits: `1bb4b8d9`, `ad3d2d6a` (pushed).
- Local tool versions: Bun 1.5.0, bun-types/@types/bun 1.5.0, TypeScript 7.0.2 (build emit only), Vite 8,
  Rspack 2.x.
