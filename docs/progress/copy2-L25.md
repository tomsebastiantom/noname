# copy2-L25 — host/auth spec-driven labels

**State:** gates
**Branch / SHA:** `lane/copy2-L25` @ this commit (base `b124baa8`)
**Owns:** `main.tsx`, `auth/callback-page.tsx`, `core/components/AuthBar.tsx`, `platform/catalog-ui-shell.tsx`,
`platform/editor-gate.tsx`, `platform/surface-boundary.tsx`, and their label/wiring support
**Updated:** 2026-12-14

## Done

- Evaluated all six assigned files against `.dsh/skills/spec-driven-ui` (host vs catalog boundary, layout seed, flat
  props/copy channels, fetch rules). All six are host-level shell/exception files, so no catalog registration or
  layout seed was added; the host copy now comes from label defaults in `layout-defaults/src/labels.ts`.
- Moved all user-visible copy out of the six files: `hostShellLabels` (main.tsx), `authBarLabels` (AuthBar),
  `authCallbackLabels` (callback-page), `surfaceBoundaryLabels` (surface-boundary), `editorGateLabels`
  (editor-gate). Exported the bundles from `@noname/layout-defaults`.
- Moved the AuthBar account-nav display names out of `auth/account-routes.ts` into `authBarLabels.nav`; the route
  module now keeps only the structure (`{ id, href }`), matching the props-contract structure/display-name split.
- Removed the `catalog-ui-shell.tsx` false-positive copy shape (`=> Record<`) with a `StateRecord` alias so the
  filtered `countCopy()` is empty.
- Updated the existing `client-boundary-guard.test.ts` assertion to follow `surfaceBoundaryLabels.backToSiteLabel`
  (the recovery affordance is still asserted; the sentence now lives in the label table).
- Did not edit `packages/client/src/lib/no-hardcoded-copy.allow.json` and added no new compliance test/gate/ratchet.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-14 | Host-level copy channel | fetch a small layout labels document before render · synchronous label bundle imported from layout-defaults (i18n message catalog loaded at boot, e.g. next-intl/react-intl) · allowlist exemption | synchronous label bundle imported from `@noname/layout-defaults` | host shell renders before any edge schema/document is available (its own loading/error copy must exist on first paint); one label table, no new endpoint/fetch, no allowlist exception | move the bundle back into the host files; additive only |
| 2026-12-14 | Account-nav display names | keep labels on `ACCOUNT_NAV_LINKS` · structure array + display-name record | `{ id, href }` structure in `account-routes.ts`, `authBarLabels.nav` display-name record | props-contract pattern for nav-like data; one source for the words, no copy in a `.ts` module | restore `label` on `AccountNavLink` |
| 2026-12-14 | `EditorGate` hint markup | keep `<code>?edit=true</code>` split labels · one full-sentence label | one full-sentence `editorGateLabels.errorHint` | the query token is user-visible copy too; one label, no markup-driven copy split | split the label if the code emphasis is needed |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Client typecheck | `pnpm --filter @noname/client typecheck` | 0 | clean |
| Catalog typecheck | `pnpm --filter @noname/catalog typecheck` | 0 | clean |
| Layout-defaults typecheck | `pnpm --filter @noname/layout-defaults typecheck` | 0 | clean |
| Targeted vitest (touched auth/platform/catalog/layout + guards) | `pnpm exec vitest run packages/client/src/auth packages/client/src/platform/{admin-layout,surface-coverage,registry,parsed-props,use-app-page-loader,use-app-page-loader.order,admin-spec-contract,admin-shell-parsed-props,block-markers,store-scope}.test.* packages/catalog/src packages/layout-defaults/src packages/server/src/{client-boundary-guard,label-single-source-guard,admin-chunk-deferred,admin-single-store}.test.ts packages/client/src/admin/label-encoding.test.ts --testTimeout=120000` | 0 | 29 files, 120 tests passed |
| Copy count | `pnpm exec tsx -e "...countCopy()..."` filtered to the six files | 0 | all six `null` (empty) |
| Biome check | `pnpm exec biome check` on the 10 changed source/test files | 0 | clean |

## Evidence

- `countCopy()` filtered: all six assigned files `null`.
- `packages/server/src/client-boundary-guard.test.ts` 4/4 passed after following the label reference.
- Existing guard `packages/server/src/label-single-source-guard.test.ts` 2/2 passed.

## Blockers / follow-ups

- `packages/client/src/platform/registry-import-graph.test.ts` fails on the untouched static-import path
  `main.tsx → platform/catalog-ui-shell.tsx → platform/handlers.ts → core/actions/index.ts → core/actions/workflows.ts →
  admin/components/workflows/{model,wire}.ts`; that edge exists at base `b124baa8` (added by `4b56aaec`), is outside
  this lane's six-file scope, and is not caused by these changes.
- The allowlist entries for the six files are now stale; coordinator lowers them after merge (per instruction).
- Out-of-scope observation: adjacent host/auth `.ts` modules still carry user-visible error copy (e.g.
  `packages/client/src/auth/idp-login.ts`, `packages/client/src/platform/use-app-page-loader.ts`); they are `.ts`
  (not counted by the `.tsx` copy proxy) and not in this lane's six files.

## Resume here

> Branch from `b124baa8` on `lane/copy2-L25`. Next: coordinator reviews, lowers the six allowlist entries, merges.
> Re-run the commands in the Gates table; `pnpm exec vitest run packages/client/src/no-hardcoded-copy.test.ts` stays
> red until the allowlist is lowered (expected).
