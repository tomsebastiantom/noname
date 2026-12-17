# impl-platform-admin-gatefix — post-merge gatefix for the platform-admin cutover

**State:** gates
**Branch / SHA:** lane/platform-admin-gatefix @ `3ae5760c` (ledger update follows on top; base `main` `4256a8ba`)
**Wave:** 2 — 2026-12-17 platform-admin
**Owns:** `docs/progress/impl-platform-admin-gatefix.md`; client admin panel test fixtures, server layout-service tests, boundary/home-layout guards, platform-admin service/test-store.
**Updated:** 2026-12-17T22:19:39Z

## Done

- Root cause of the 91 full-suite failures on main `4256a8ba`: the cutover removed the
  static admin entries from `LAYOUT_CATALOGUE`, but 14 client test files still read panel
  labels/specs through `layoutEntry("admin_*")`; two server layout tests still assumed
  `admin_*` keys were product-owned catalogue entries; the home-layout-key allowlist still
  exempted a static admin nav label that no longer exists. Fixing the test fixture source
  removed the cascading `undefined` label failures (content/workflows/team/replay/layout).
- 14 client test files now import the panel spec constants directly from
  `@noname/layout-defaults/specs` (`adminContentSpec`, `adminWorkflowsSpec`, `adminReplaySpec`,
  `adminScopeSpec`, `adminUsersSpec`, `adminLayoutSpec`). That is the same spec source the
  admin-registry seed imports; no static `LAYOUT_CATALOGUE` route/nav entry was reintroduced
  and no behaviour coverage was deleted.
- Server layout tests now use current product-owned keys: `no_access` (panel + `admin_shell`)
  for shared-core resolution and leftover-row rules, and `signup` for the platform-only
  surface gate.
- `home-layout-key.test-helper.ts`: removed the stale `packages/layout-defaults/src/labels.ts`
  allowlist entry. `home-layout-key-guard.test.ts` now asserts the removed static admin nav
  label stays gone; the root guard (`layoutKeyViolations() == []`) is unchanged.
- `boundary-parse.test.ts`: assert the real admin boundary now — `adminManifestSchema.safeParse`
  in `admin-manifest.ts`, and the hover prefetch consumes the validated manifest through
  `adminPanelSpecForRender` with no `edgeSchemaResponseSchema` call or raw response cast.
- `platform-admin/test-store.ts`: replaced the two raw `throw new Error` seed-collision throws
  with typed `ConflictError` (matching the real adapter's collision path). Raw `throw new Error`
  ratchet stays at `1` (remaining site is the pre-existing provisioning service).
- `platform-admin/service.ts`: `stringifyAnnotation` catch reports through
  `noteSwallowed("platform-admin.stringify-annotation", cause)`; the manifest extension lookup
  `.catch` reports `noteSwallowed("platform-admin.manifest#extensions", cause)` and still
  returns an empty set (fail closed). Silent-catch ceiling stays `0`; no waiver added.
- Preserved all prior review fixes: manifest permission projection, extension-gated routes,
  non-destructive seed runner, capability registry, and system-route locks were not changed.

## In flight

- Nothing running. No stack/DB/browser/full-suite/build/contract check was run in this lane.

## Next

1. Coordinator reviews `3ae5760c` on `lane/platform-admin-gatefix`, merges into `main`, and
   reruns the full suite plus the live walk.
2. Re-run the originally failing file list if anything changes after merge:
   `pnpm vitest run packages/server/src/home-layout-key-guard.test.ts packages/client/src/lib/boundary-parse.test.ts packages/server/src/platform/error-taxonomy.test.ts packages/server/src/platform/silent-catch.test.ts packages/client/src/core/workflows/json-schema.test.ts packages/client/src/admin/components/content/content-entry-editor.test.tsx packages/client/src/admin/components/content/content-publish-dialog.test.tsx packages/client/src/admin/components/layout/LayoutEntryAdmin.test.tsx packages/client/src/admin/components/replay/SessionReplayAdmin.test.tsx packages/client/src/admin/components/team/scope-admin.test.tsx packages/client/src/admin/components/team/users-admin.test.tsx packages/client/src/admin/components/workflows/ParamEditor.test.tsx packages/client/src/admin/components/workflows/preview.test.ts packages/client/src/admin/components/workflows/RunHistory.test.tsx packages/client/src/admin/components/workflows/runs.test.ts packages/client/src/admin/components/workflows/WorkflowBuilder.test.tsx packages/client/src/admin/components/workflows/WorkflowDialogs.test.tsx packages/server/src/domains/documents/services/layouts.resolve.test.ts packages/server/src/domains/documents/services/layouts.service.test.ts --testTimeout=180000`

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-17 | Admin test label source | Re-add static catalogue admin entries; copy labels into tests; import specs from `layout-defaults/specs` (same source seed data imports). | Import the exported spec constants. | Matches the existing updated account/auth/agent tests, keeps one spec source, restores no static route/nav fallback. | Revert test-only edits. |
| 2026-12-17 | Layout service fixture keys | Keep removed `admin_*` keys by re-listing them in the product catalogue; delete ownership tests; use current product keys. | Use `no_access` and `signup`. | Admin panels are now platform-owned `admin_panel`/`admin_route` docs, not product layouts; product-key ownership rules still need coverage. | Revert test edits. |
| 2026-12-17 | Raw-throw ratchet offenders | Add `test-store.ts` to the fixture exclusion list; raise `MAX_RAW_THROWS`; replace with typed error. | Typed `ConflictError` in the test store. | Keeps the ceiling at 1 without touching the guard; mirrors the real adapter's duplicate constraint semantics and keeps seeded-collision tests meaningful. | Revert to raw `Error` if the fixture truly needs an untyped throw (it does not). |
| 2026-12-17 | Silent catches in platform-admin | Leave stringify catch with a waiver; remove the catch; report through `noteSwallowed`. | `noteSwallowed` with a named site. | A circular/BigInt annotation must still degrade to a string, but the swallowed failure must be observable; no waiver. Extension lookup likewise reports while remaining fail-closed. | Revert the two `noteSwallowed` calls. |
| 2026-12-17 | Missing build artefact | Run a build; leave client typecheck red; restore the ignored `dist` artefact from the same-SHA main worktree. | Copy `packages/browser-sdk/dist` from `C:\Workspace\noname` (same `4256a8ba`, clean for that package). | Environment/tooling: the lane worktree had no package `dist` output; the artifact is untracked/ignored and does not change source. No build was run. | Delete the copied `dist`; a fresh install/build will regenerate it. |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Server guard + layout batch | `pnpm vitest run packages/server/src/home-layout-key-guard.test.ts packages/server/src/platform/error-taxonomy.test.ts packages/server/src/platform/silent-catch.test.ts packages/server/src/domains/documents/services/layouts.resolve.test.ts packages/server/src/domains/documents/services/layouts.service.test.ts --testTimeout=180000` | 0 | 5 files, 27 tests passed |
| Client admin batch A | `pnpm vitest run packages/client/src/lib/boundary-parse.test.ts packages/client/src/admin/components/content/content-entry-editor.test.tsx packages/client/src/admin/components/content/content-publish-dialog.test.tsx packages/client/src/admin/components/layout/LayoutEntryAdmin.test.tsx packages/client/src/admin/components/replay/SessionReplayAdmin.test.tsx packages/client/src/admin/components/team/scope-admin.test.tsx packages/client/src/admin/components/team/users-admin.test.tsx --testTimeout=180000` | 0 | 7 files, 49 tests passed |
| Client workflows batch B | `pnpm vitest run packages/client/src/core/workflows/json-schema.test.ts packages/client/src/admin/components/workflows/ParamEditor.test.tsx packages/client/src/admin/components/workflows/preview.test.ts packages/client/src/admin/components/workflows/RunHistory.test.tsx packages/client/src/admin/components/workflows/runs.test.ts packages/client/src/admin/components/workflows/WorkflowBuilder.test.tsx packages/client/src/admin/components/workflows/WorkflowDialogs.test.tsx --testTimeout=180000` | 0 | 7 files, 58 tests passed |
| Platform-admin + seed regression | `pnpm vitest run packages/server/src/domains/platform-admin packages/seeding/src/profiles/platform/admin-registry-seed.test.ts --testTimeout=180000` | 0 | 3 files, 44 tests passed |
| **All 19 originally failing files** | `pnpm vitest run` over the exact 19-file list in *Next* (same list as the main failure set) | 0 | **19 files, 134 tests passed — 0 failed** (was 19 files / 91 failed) |
| Typecheck server | `pnpm --filter @noname/server typecheck` | 0 | clean |
| Typecheck seeding | `pnpm --filter @noname/seeding typecheck` | 0 | clean |
| Typecheck layout-defaults | `pnpm --filter @noname/layout-defaults typecheck` | 0 | clean |
| Typecheck client | `pnpm --filter @noname/client typecheck` | 0 | clean after restoring missing `packages/browser-sdk/dist` from main at `4256a8ba`; before restore it failed only on `Cannot find module '@noname/browser-sdk'` in untouched browser-observability files |

## Evidence

- Baseline failure log read: `C:\Workspace\noname\.dsh\scratch\platform-admin-full-tests.log` —
  `Test Files 19 failed | 945 passed | 22 skipped (986)`,
  `Tests 91 failed | 6416 passed | 77 skipped (6584)`.
- Failure distribution: `users-admin.test.tsx` 22, `runs.test.ts` 19,
  `SessionReplayAdmin.test.tsx` 10, `layouts.service.test.ts` 5, `WorkflowBuilder.test.tsx` 4,
  `scope-admin.test.tsx` 4, `WorkflowDialogs.test.tsx` 4, `content-entry-editor.test.tsx` 4,
  `layouts.resolve.test.ts` 3, `RunHistory.test.tsx` 3, `content-publish-dialog.test.tsx` 3,
  `ParamEditor.test.tsx` 2, `home-layout-key-guard.test.ts` 2, plus one each in
  `boundary-parse.test.ts`, `LayoutEntryAdmin.test.tsx`, `error-taxonomy.test.ts`,
  `json-schema.test.ts`, `preview.test.ts`, `silent-catch.test.ts`.
- All 19 originally failing files now pass: **19 files / 134 tests, 0 failed**, exit 0.
- `error-taxonomy.test.ts` raw `throw new Error` total is now 1 (the single allowed existing
  site); `silent-catch.test.ts` total is 0; both guards ran green.
- No live URL, browser walk, DB apply/seed, build, full suite or contract check was run in
  this lane (coordinator owns those).

## Residuals

- Client typecheck depends on the untracked `packages/browser-sdk/dist` build artefact; this
  worktree had no package `dist` output. Restored from same-SHA main for the typecheck only.
- Manager UI exposure of `requiredAnyPermissions` / `nav` / `requiredExtension` remains the
  documented follow-up from the client cutover lane; not changed by this gatefix.
- Full-suite, build, live browser walk and merge remain coordinator-owned.

## Blockers

- none.

## Resume here

> Start from `3ae5760c` on `lane/platform-admin-gatefix` (base `main` `4256a8ba`); the ledger
> commit follows. Coordinator: review the 20-file diff, merge into `main`, then run the full
> suite and the live walk. No push, stack, DB, browser, build or full suite was run in this
> lane. Focused rerun command is in *Next*.
