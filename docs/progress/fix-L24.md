# fix-L24 — action/host residual error copy

**State:** built, scoped gates green, committed on `lane/fix-L24` (no push, no merge)
**Branch / SHA:** `lane/fix-L24` @ base `6d945109`
**Worktree:** `C:\Workspace\noname-lane-L24`
**Standard:** `.dsh/skills/spec-driven-ui` (flat props/labels, copy from label modules, server messages preserved; no new compliance test/gate/ratchet)

## Scope

- Action handlers in `packages/client/src/core/actions/*.ts` except `forms*.ts`, `content.ts`, `forms-ai-model.ts`.
- Non-test `.ts` host/auth modules under `packages/client/src/auth/` and `packages/client/src/platform/`.
- Supporting label/schema/component changes only where required to render codes from labels.
- Left untouched: `ReplayPlayer.tsx`, `SessionReplayAdmin.tsx`, workflow helper modules, and forms/content files owned by other lanes.

## Done

- Added `core/actions/action-error.ts`: actions keep the server/transport `Error.message`, otherwise write a stable
  machine code. No action state carries an invented English sentence.
- Platform, schedules, analytics, scope and traces action fallbacks now write namespaced codes
  (`PLATFORM_ERROR_CODES`, `SCHEDULE_ERROR_CODES`, `ANALYTICS_ERROR_CODES`, `SCOPE_ERROR_CODES`,
  `TRACE_ERROR_CODES`) instead of English fallbacks; server-provided messages still flow through unchanged.
- `platform.ts` `purgeSummary` now returns structured `PurgeSummary` data (`none` / `done` / `inProgress` / `stuck`
  with step/status/error); `PlatformTenantsAdmin` renders it from new flat purge labels.
- Added flat label props + catalog schema keys for the error fallbacks in `platformTenantsAdminLabels`,
  `schedulesAdminLabels`, `analyticsEventsAdminLabels`, `scopeAdminLabels`, `tracesAdminLabels`, and wired the
  five components to map codes to those props (`PlatformTenantsAdmin`, `SchedulesAdmin`, `AnalyticsEventsAdmin`,
  `ScopeAdminForm`, `TracesAdmin`).
- `team.ts` `UnconfirmedTeamMutationError` now carries a machine message
  (`TEAM_MUTATION_UNCONFIRMED:<reconcile>`); `TeamMemberDrawer` already maps `reconcile` to flat labels.
  `auth.ts` MFA and `layout.ts` branding guards now throw machine codes; `routing.ts` page-not-found throws
  `ROUTING_PAGE_NOT_FOUND`, and `PageEntryAdmin` maps that to its existing `pageNotFoundPrefix`/`pageNotFoundSuffix`
  labels.
- `actions/replay.ts`: removed the local "Chunk … is not stored …" sentence; a missing chunk is now rendered by the
  existing `ChunkOutcome` label-driven state, while unavailable/error chunk messages (server/transport data) still
  reach the panel alert. No ReplayPlayer/SessionReplayAdmin edits.
- Host/auth copy moved to label bundles in `layout-defaults`: new `authFlowLabels` (exported from
  `@noname/layout-defaults`) for `idp-login.ts`, `account-flows.ts`, `org.ts`, `session-snapshot.ts`; extended
  `hostShellLabels` for `use-app-page-loader.ts`, `admin-layout.ts`, `registry.ts` (same messages, label source).
- No allowlist edit, no new compliance test/gate/ratchet; forms/content/replay-player/workflow-helper files untouched.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-14 | Action error channel | keep literal fallbacks · shared helper writing catalog labels · machine codes resolved by components · structured objects replacing string state | machine code strings in existing string state, resolved by the owning component from flat label props | keeps the existing `string \| null` state shape (no incompatible state), leaves server messages untouched, and puts every fallback sentence in the layout label table (same pattern as the prior platform/schedules notice conversion) | restore fallback literals and component helpers |
| 2026-12-14 | Host/auth copy channel | fetch a layout label document before render · synchronous label bundle from `@noname/layout-defaults` · leave host exceptions | synchronous label bundles (`authFlowLabels`, extended `hostShellLabels`) | host/auth modules render before any edge schema exists and are not catalog components; same decision as the 2026-12-14 shell/auth lane; preserves exact error classification/messages | move strings back to the host/auth modules |
| 2026-12-14 | Replay missing-chunk copy | move the sentence into a label and edit `SessionReplayAdmin` · drop the duplicate panel error and use `ChunkOutcome` | drop the missing-chunk panel error; keep unavailable/error `chunk.message` | `ChunkOutcome` already renders the missing state from existing flat labels; removes local copy with zero component edits and no collision with the third lane | restore the old local explanation |
| 2026-12-14 | `agents.ts` / `integrations.ts` `String(err)` | convert to structured codes · leave as-is | leave as-is | lead clarification: those files have no hardcoded English copy; preserve existing error-message behavior | — |

## Violations fixed (base `6d945109` line references)

- `packages/client/src/core/actions/platform.ts`: 26–35 (`purgeSummary` sentences), 92, 120, 138, 153, 168, 195, 210, 226, 239, 254 (error fallbacks).
- `packages/client/src/core/actions/schedules.ts`: 33, 64, 83, 102, 121, 147, 160.
- `packages/client/src/core/actions/analytics.ts`: 19.
- `packages/client/src/core/actions/scope.ts`: 46, 61, 87.
- `packages/client/src/core/actions/traces.ts`: 17, 34, 43.
- `packages/client/src/core/actions/team.ts`: 47–48 (error messages); `team.test.ts` assertion updated to the machine code.
- `packages/client/src/core/actions/auth.ts`: 161; `packages/client/src/core/actions/layout.ts`: 78;
  `packages/client/src/core/actions/routing.ts`: 39.
- `packages/client/src/core/actions/replay.ts`: 76–77.
- `packages/client/src/auth/account-flows.ts`: 17, 93; `idp-login.ts`: 21, 42, 53, 58, 76, 80; `org.ts`: 10, 38;
  `session-snapshot.ts`: 47.
- `packages/client/src/platform/admin-layout.ts`: 24, 32, 37; `use-app-page-loader.ts`: 70, 289, 432, 458, 469,
  507, 523, 532; `registry.ts`: 68, 77.

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Client typecheck | `pnpm --filter @noname/client typecheck` | 0 | clean |
| Catalog typecheck | `pnpm --filter @noname/catalog typecheck` | 0 | clean |
| Layout-defaults typecheck | `pnpm --filter @noname/layout-defaults typecheck` | 0 | clean |
| Targeted vitest | `pnpm exec vitest run packages/client/src/core/actions packages/client/src/auth packages/client/src/platform packages/client/src/admin/components/team/scope-admin.test.tsx packages/client/src/admin/components/team/users-admin.test.tsx packages/client/src/no-hardcoded-copy.test.ts packages/layout-defaults/src packages/catalog/src packages/server/src/label-single-source-guard.test.ts packages/client/src/admin/label-encoding.test.ts --testTimeout=120000` | 0 | 39 files, 256 tests passed |
| Biome check | `pnpm exec biome check` on all changed files | 0 | 29 files clean |

## Evidence

- `no-hardcoded-copy.test.ts` 2/2 (`countCopy()` empty).
- `layout-defaults/src/validate-spec.test.ts` 6/6 (every seeded layout validates with the new label/schema keys).
- `core/actions/team.test.ts` 12/12; `platform/registry.test.ts` 6/6; `platform/use-app-page-loader.test.ts` 11/11;
  `platform/admin-layout.test.ts` 5/5; `platform/admin-spec-contract.test.ts` 4/4; `auth/*.test.ts` all green.
- Targeted scan of in-scope `.ts` files after the change shows only comments/console diagnostics and the
  lead-exempt `String(err)` outcomes in `agents.ts`/`integrations.ts`.

## Remaining known strings / blockers

- Out-of-scope residuals observed but not touched (not in this lane's scope or owned by another lane):
  `packages/client/src/data/session-replay.ts:105` (`"Replay storage is unavailable."`), editor helper copy under
  `packages/client/src/editor/**` (e.g. `agent/format-agent-task-error.ts`, `hooks/use-layout-draft.ts`,
  `lib/editor-overrides.ts`), `packages/client/src/admin/audience-authoring.ts` validation sentences,
  `packages/client/src/documents/layout-entries.ts:112`, and the forms/content files owned by the forms lane.
- `packages/client/src/core/actions/agents.ts` / `integrations.ts` intentionally keep
  `err instanceof Error ? err.message : String(err)` per coordinator clarification.
- No live browser walk in this lane; coordinator owns merged live gate.

## Resume here

> Branch from `6d945109` on `lane/fix-L24`. Next: coordinator reviews the diff, rebases/merges sequentially, and
> runs the merged gates + live walk. Re-run the Gates table commands from the lane worktree.
