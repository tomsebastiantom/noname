# Guard tooling and E2E test layout — decision evaluation

**Date:** 2026-12-14
**Status:** proposal with a recorded decision for the helper layout (see Update below);
nothing installed by this document.
**Scope:** how Noname should organize custom guards, test support, architecture-boundary checks,
and browser E2E tests, based on primary sources from large OSS projects.

## Problem

Noname currently has:

- five custom guard helpers in `packages/server/tools/` imported by server tests;
- CLI wrappers in `scripts/` (`route-contracts.mts`, `check-contracts.mts`, etc.);
- one runtime CronJob script that used to sit in the same folder (now moved);
- our own import/cycle scanner (`scripts/check-import-surface.mjs`) and a layering scanner
  (`packages/server/tools/layering.ts`);
- no automated browser E2E suite after `scripts/verify-ui.mjs` was removed.

Current gaps confirmed by reading the configs:

- `packages/server/tsconfig.json` excludes `src/**/*.test.ts` and does not include `tools/`;
  `pnpm -r typecheck` therefore does not consult the helper modules directly.
- `packages/server` **has** a `typecheck:test` script (`tsc --noEmit -p tsconfig.test.json`), and
  `packages/server/tsconfig.test.json` includes the test files (and, through their imports, the
  helpers) — but `pnpm verify` and `.github/workflows/ci.yml` never call it.
- `packages/client/tsconfig.json` includes only `src/**/*.ts(x)`; client guard tests run only via
  Vitest.
- Server tests (`boundary-casts.test.ts`, `path-literals.test.ts`, `no-hardcoded-copy.test.ts`)
  import `packages/client/tools/*` across package boundaries, so those guards have no clean
  owning package/typecheck surface.

**Update (owner decision, 2026-12-14):** the five server guard helpers were moved next to the
tests that import them as `packages/server/src/*.test-helper.ts` (with their `.snapshot.json` /
`.allow.json` data beside them). The `packages/server/tools` folder is gone. `tsconfig.build.json`
excludes `src/**/*.test-helper.ts`, so the helpers typecheck through the normal server tsconfig
but stay out of the emitted build; Vitest ignores them because they are not `*.test.ts`. The
`test-support` rename was therefore not needed. The remaining typecheck gap is the test files
themselves (`typecheck:test` is still not part of `verify`/CI), and client guard ownership is
unchanged.

Custom scanners are useful when the rule is Noname-specific, but generic import/layering rules
are already solved by standard tools. Big projects separate generic architecture rules
(standard engine) from domain-specific ratchets (small custom checks).

## What large OSS projects do

### Role split, not one universal folder name

- Angular Components keeps custom lint rules in `tools/tslint-rules/` and build/release tooling
  under `tools/`; executable commands live separately in `scripts/`. `tools/` has its own
  `tools/tsconfig.json`, and `tools/tsconfig-test.json` extends it to include specs — separate
  compiler programs for tools and their tests.
  - https://github.com/angular/components/tree/main/tools/tslint-rules
  - https://github.com/angular/components/blob/main/tools/tsconfig.json
  - https://github.com/angular/components/blob/main/tools/tsconfig-test.json
- ESLint separates runnable repository tooling in `tools/` (and internal lint rules in
  `tools/internal-rules/`) from test-only support in `tests/_utils/` ("Utilities used in tests").
  - https://github.com/eslint/eslint/tree/main/tools/internal-rules
  - https://github.com/eslint/eslint/tree/main/tests/_utils
- TypeScript keeps package-local custom ESLint rules under
  `packages/typescript/eslint/rules`, next to the package they police, and Go custom analysis
  under `tools/customlint/`.
  - https://github.com/microsoft/TypeScript/tree/main/packages/typescript/eslint/rules
  - https://github.com/microsoft/TypeScript/tree/main/tools/customlint
- Kubernetes keeps verification, generation and CI helper scripts in `hack/`, outside product
  code (`verify-*`, `hack/tools/`, ...).
  - https://github.com/kubernetes/kubernetes/tree/master/hack

Pattern: guard/test-support code is separated from executable entrypoints and from the runtime
graph, and each compilation surface is typechecked.

### E2E uses a real test runner and its own config/tsconfig

- Playwright Test's documented config has `testDir`, `baseURL`, `projects`, `retries`, `trace`,
  `outputDir`, and `webServer`; it also supports `globalSetup`/`globalTeardown`.
  - https://playwright.dev/docs/test-configuration
- Playwright fixtures encapsulate setup/teardown, are composable, and worker fixtures can set up
  a shared service once per worker.
  - https://playwright.dev/docs/test-fixtures
- Playwright's own repository keeps tests in top-level `tests/`, grouped by area, with
  `tests/tsconfig.json`. Its package scripts select per-suite configs, and a `test-types` script
  runs `tsc -p ./tests/`.
  - https://github.com/microsoft/playwright/tree/main/tests
  - https://github.com/microsoft/playwright/blob/main/tests/tsconfig.json
  - https://github.com/microsoft/playwright/blob/main/package.json
- Nx keeps E2E in a top-level `e2e/` tree organized by area.
  - https://github.com/nrwl/nx/tree/master/e2e
- Cal.com keeps its browser suite in `apps/web/playwright/` with `fixtures/`, `auth/`,
  `eventType/`, `apps/`, `oauth/`, and snapshot folders — a folder of tests and fixtures.
  - https://github.com/calcom/cal.com/tree/main/apps/web/playwright

### Generic boundary rules use a standard engine

- Nx enforces tags through `@nx/enforce-module-boundaries` (ESLint/Oxlint) and a
  language-agnostic conformance check (`nx conformance:check` in CI).
  - https://nx.dev/features/enforce-module-boundaries
- dependency-cruiser validates dependencies against user-defined rules, reports violations,
  detects cycles/orphans/unresolvable imports, and supports TypeScript inference. Its official
  examples include React, Yarn Berry, Commander and tslint. It also supports a baseline file;
  `baseline.mode: 'shrink-only'` refuses new violations while allowing existing ones to be
  removed, and stale baseline entries can be made to fail — a built-in ratchet.
  - https://github.com/sverweij/dependency-cruiser
  - https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md
  - https://github.com/sverweij/dependency-cruiser/blob/main/doc/real-world-samples.md
  - https://github.com/sverweij/dependency-cruiser/blob/main/doc/options-reference.md
- eslint-plugin-boundaries (JS Boundaries) classifies files/folders into element types and
  expresses allow/deny policies as ESLint rules, so violations show in the editor and CI.
  - https://github.com/javierbrea/eslint-plugin-boundaries
- ArchUnit is the JVM reference for "architecture rules are unit tests" (layers, slices,
  cycles); it is Java-specific, so it is a pattern precedent, not a direct tool.
  - https://www.archunit.org/userguide/html/000_Index.html
- ESLint's bulk suppressions write `eslint-suppressions.json`; unused suppressions fail until
  pruned — a reviewed, stale-entry-checked baseline model. Noname uses Biome, but the same model
  applies to its snapshot/allow-list JSON files.
  - https://eslint.org/docs/latest/use/suppressions

## Options for Noname

| Option | Fit | Cost | Verdict |
|---|---|---|---|
| **dependency-cruiser** for layering/cycles | Standalone Node CLI, TypeScript support, no ESLint required; fits a pnpm/Biome repo | Add one dev dependency + one config + one `pnpm depcruise` in `verify` | **Recommended** |
| **eslint-plugin-boundaries** | Strong policy model and IDE errors, but needs ESLint; repo already uses Biome | Adds a second lint toolchain | Second choice; reconsider if ESLint is adopted |
| **Nx enforce-module-boundaries** | Powerful tags/conformance, but assumes an Nx workspace graph | Workspace migration | Not justified for this repo |
| **ArchUnit** | Great model, JVM only | N/A | Inspiration only |
| **Keep custom `layering.ts`** | Exact rule, zero deps, but our own scanner to maintain | Already paid | Replace with dependency-cruiser; keep only if the rule is not expressible |

### Recommendation

1. **Adopt dependency-cruiser for generic import/layering rules**:
   - `platform/utils` must stay a leaf (replaces `packages/server/test-support/layering.ts`
     after the helper folder is renamed);
   - client value cycles (currently the `--cycles` mode of `scripts/check-import-surface.mjs`);
   - forbidden deep-import/architecture edges that are expressible as path rules.
   - Run `dependency-cruiser` in `pnpm verify` and add its config under the existing tooling
     structure. Keep `check-import-surface.mjs` only for rules dependency-cruiser cannot express
     (deep import surface is the candidate to verify before removing). **One authority per rule:**
     do not keep `layering.ts` and a dependency-cruiser rule for the same edge.
   - If a baseline is ever needed, use `baseline.mode: 'shrink-only'` and fail on stale entries;
     never let a `--baseline` rewrite silently accept new violations.
2. **Keep custom ratchets** where the metric is Noname-specific:
   - `route-contracts.ts` + snapshot (route/responder validation census);
   - `contract-type-homes.ts` + allow-list (contract type redeclarations);
   - `vocabulary-homes.ts` (single home for comms vocabulary);
   - `home-layout-key.ts` (layout key constants);
   - client `boundary-casts.ts`, `path-literals.ts`, `no-hardcoded-copy.ts`.
   - Each ratchet must fail on a new violation **and** on a stale allow-list entry; updates only
     through the reviewed `--write` command.
3. **Fix the test-support structure** (independent of tool choice):
   - done for helpers: co-locate them with their tests as `src/*.test-helper.ts`; exclude
     `src/**/*.test-helper.ts` from `tsconfig.build.json`; typecheck via the main server tsconfig;
   - still to do: wire `typecheck:test` into `pnpm verify` and CI so test files are typechecked
     too;
   - Give client ratchets an owner: move their guard tests under `packages/client` (with a
     client test tsconfig) or move shared guard logic to one root test-support home. Stop
     reaching into `packages/client/tools` from server tests as an accidental convention.
4. **Add Playwright Test for browser E2E**:
   - `e2e/playwright.config.ts`, `e2e/fixtures.ts` (or `support/`), `e2e/*.spec.ts`, and
     `e2e/tsconfig.json` (the Playwright/Nx precedent);
   - `package.json` script `e2e` (`playwright test`), separate from `scripts/`;
   - a separate typecheck (`tsc -p e2e`) and CI job; `forbidOnly`, retries, trace, reporter and
     projects in the config, not in test files;
   - tests run against the existing dev stack; `webServer` is optional (the Rancher infra stack
     is outside Playwright's control).
   - This replaces the deleted `scripts/verify-ui.mjs` with a real, isolated, reportable suite.
5. **Do not create a new Nx workspace for this.** The standard tool that fits the existing
   pnpm + Biome + Vitest setup is dependency-cruiser for dependencies and Playwright Test for
   browser tests. Re-evaluate `eslint-plugin-boundaries` only if the repo adopts ESLint.

## Precedent summary

| Concern | Big OSS pattern | Noname pick |
|---|---|---|
| Custom guard logic | Dedicated test-support/tool tree with own tsconfig (Angular Components, Playwright, ESLint); custom lint rules for repo-specific rules | `src/*.test-helper.ts` next to the test, excluded from `tsconfig.build.json` |
| Generic layering/cycles | Nx boundary tags, dependency-cruiser, ESLint boundaries | dependency-cruiser |
| Browser E2E | Playwright Test config/fixtures/own tsconfig; root `tests/` or `e2e/` (Playwright, Nx) or app-local (Cal.com) | Playwright Test in `e2e/` with its own tsconfig + CI job |
| Runtime/ops scripts | Separate from test tooling (Kubernetes `hack/`, root scripts) | `scripts/` for job entry points |

## Rollback

- dependency-cruiser: remove dev dependency/config and the `depcruise` entry; restore
  `layering.ts` / cycle check from git if needed.
- test-support rename: git revert of the rename commit; no runtime behavior changes.
- Playwright: remove `e2e/`, the dev dependency, and the `e2e` script; no production code touched.

## Source research note

Working notes with the full primary-source list: `.dsh/scratch/oss-guard-structure.md`.
