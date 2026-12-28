# Bun 1.5 migration

Date: 2026-12-26. Base: `fb8b3fbe`; migration commits `1bb4b8d9` and `ad3d2d6a`, followed by the lint-fix
round.

## Result

The repository runs its package manager, scripts, test runner, typechecker, linter and formatter through
Bun 1.5.0. The final owner-requested gate is:

```text
bun run verify
  = bun run check:contracts
  && bun run lint
  && bun run format:check
  && bun run test
  && bun run typecheck
```

It exited **0** in **184.82 s**: contracts passed, lint reported **no problems in 3065 files** (0 errors,
0 warnings), all **3135** files were formatted, tests reported **9146 pass / 159 skip / 0 fail** across
**1235 files (9305 tests)**, and the workspace typecheck passed. A previously deleted client build guard
(`packages/client/build-config.test.ts`) was restored and its 3 tests are included in the full run.

All 72 initial lint warnings were fixed at root cause without changing lint rules: 29 dead assignments
removed or restructured, 26 hook dependency causes stabilized, 14 thrown wrappers preserve their `cause`,
2 intentional control-character regexes are built with `String.fromCharCode`, and 1 intentional skip has
an explanatory comment. Two full-parallel flakes were fixed at root cause too: admission-control tests
inject a fixed clock, and the temp-dir language-pack test gets a 60 s load allowance.

## Key decisions

- **Vitest is gone as a package, not as an import name.** Tests import from `"vitest"`, which Bun 1.5
  provides as a built-in module exactly so Vitest-authored tests keep Vitest behavior. The earlier bulk
  rewrite to `"bun:test"` was reverted after it changed matcher types and broke typechecking. Types come
  from `bun-types/vitest-globals` via `bun-test.d.ts` in each package and `scripts/`.
- **Typecheck is `bun check`.** `bun run typecheck` runs `bun check --no-script` in every workspace via
  Bun's filter; `bun run check` typechecks the root scripts. Agent instructions no longer mention `tsc`.
- **Build emit still needs build tools.** `bun check` does not emit JavaScript or declarations; server/CLI
  builds still invoke `tsc` and the browser SDK still uses Vite, while the client still uses Rspack 2.x.
  These are invoked only by `bun run build` / package build scripts, never as agent commands. Rspack stays
  because the tenant catalog compiler uses Rspack + Module Federation; Vite stays because browser-sdk
  emits a dual ESM/IIFE library with a worker bundle. Moving those to Bun's bundler is a separate change.
- **Vitest config is gone.** `bunfig.toml` carries the test globals, preload, ignore and coverage settings;
  `test-config.test.ts` validates the Bun configuration instead of `vitest.config.ts`.
- **Per-package `lint`, `format`, `test` scripts were removed.** Root scripts run those tools once across
  `packages scripts`; per-package `typecheck` is kept for the root workspace filter, and `dev`/`build`
  stay where meaningful.
- **`scripts/test-db.mjs` remains** as the explicit real-database gate (it now spawns `bun test` and refuses
  without `DATABASE_URL`); **`scripts/check-contracts.mts` remains** as the fast contract preflight (2.06 s
  under Bun); `scripts/ensure-sdk.mjs` was deleted by the owner, so client build/typecheck now runs the
  browser-sdk build directly.
- **CI**: install with `bun install --frozen-lockfile`; verify with `bun run verify`; DB job uses
  `bun run verify:db` and `bun --filter @noname/server db:migrate`; Containerfiles use `oven/bun:1.5.0`.
- **Agent docs**: AGENTS.md, CONTRIBUTING.md, the operating contract, active plan docs, all `.dsh/skills`
  files, README and the demo launcher now use Bun commands only.

## Residuals

- Historical docs and the separate docs site (`apps/docs/pnpm-lock.yaml` and its pnpm examples) still
  contain old package-manager text; they are documentation, not agent instructions.
- Build emit still uses `tsc`, Vite and Rspack rather than `bun build`, but as of 2026-12-28 every
  workspace build/dev script launches those node-shebang CLIs with `bunx --bun`, so `bun run build`
  depends on Bun 1.5 and not on the host's `node` version. That closing change is recorded in
  `docs/2026-12-28/BUN-BUILD-AND-FRCA-PLATFORM-PACK.md` and guarded by `scripts/build-tooling.test.ts`.
- Removing `tsc`, Vite and Rspack entirely (for example migrating server/CLI build emit and browser-sdk
  declarations to `bun build`, including worker/MF behavior) remains a separate tooling migration.
