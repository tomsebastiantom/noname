# fix2-L25 — remaining helper copy via label props

**State:** built, scoped gates green, committed on `lane/fix2-L25` (no push, no merge)
**Branch / SHA:** `lane/fix2-L25` @ this commit (base `f403468b`)
**Worktree:** `C:\Workspace\noname-lane-L25`
**Standard:** `.dsh/skills/spec-driven-ui` (flat props/labels, copy from label modules; no new compliance test/gate/ratchet)

## Done

- Moved residual helper copy to label defaults/props:
  - `data/session-replay.ts` 503 fallback → exported `sessionReplayAdminLabels.playerUnavailableLabel`.
  - `data/login-branding.ts` default title → login form label default (`DEFAULT_LOGIN_FORM_VIEWS.login.title`).
  - `documents/layout-entries.ts` invalid-spec error → `layoutDocumentLabels.invalidSpecMessage`.
  - `editor/agent/format-agent-task-error.ts` six sentences → `EditorShellLabels` (`agentTask*Message`), labels passed from `AgentAssistantBubble`.
  - `editor/agent/build-prompt-prefill.ts` prefill/placeholder templates → `EditorShellLabels`, labels passed from `AgentPanel`.
  - `editor/components/agent/AgentPanel.tsx` live status/welcome sentences → `EditorShellLabels`; removed `"Agent"` fallback literals.
  - `editor/lib/editor-overrides.ts` palette labels and seed copy → `editorComponentOverrideLabels` (layout-defaults).
  - `editor/hooks/use-layout-draft.ts`, `use-content-draft.ts` load/not-found/save errors → `EditorShellLabels` passed from orchestration (refs guard effect deps).
  - `editor/hooks/use-editor-persistence.ts` `"No layout to save"` → `shellLabels.noLayoutToSaveError`.
  - `editor/hooks/use-editor-shell-config.ts` missing-shell fallbacks → `EditorShellLabels`/`visualEditorShellLabels`.
  - `editor/actions.ts` parameter/not-found errors → `visualEditorShellLabels` (`editor*Error`/templates).
  - `admin/audience-authoring.ts` validation sentences → `AudiencesAdmin` flat labels via new `AudienceAuthoringLabels` parameter; schema + layout defaults updated.
  - `editor/collab/collab-peer-display.ts` fallback constants now read `visualEditorShellLabels` (public constant names preserved).
- Updated catalog schemas (`editorShellLabelsSchema`, `AudiencesAdmin` props) and `layout-defaults` labels/seed source; exported the helper/audience label bundles.
- Updated existing tests only (`format-agent-task-error.test.ts`, `audience-admin.test.ts`); no allowlist edit, no new compliance test/gate/ratchet.
- Untouched: forms/content lane files, action handler files owned by action lane, all allowlist removals.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-14 | Editor helper copy channel | shell props only (break hooks with no label context) · direct label bundle defaults · return codes and resolve in components | Editor strings added to `EditorShellLabels`; components/hooks receive labels; shell-missing fallback imports `visualEditorShellLabels` | matches existing editor pattern (`use-editor-persistence`/`use-document-activity` receive shell labels); defaults exist when no spec is loaded; no component API changes | revert commit |
| 2026-12-14 | Shared data/helper copy | return new machine codes (caller API/state changes) · label default bundle | `layoutDocumentLabels` for layout-document helper; `sessionReplayAdminLabels` export for replay data fallback; login title from login-form label defaults | helpers have no layout prop channel; preserves exact messages and function signatures | revert commit |
| 2026-12-14 | Block seed defaults in editor | move to editor shell schema+props (thread labels through edit-metadata/canvas/palette) · layout-defaults bundle | `editorComponentOverrideLabels` nested by component type; structure stays in `editor-overrides.ts` | avoids threading labels through palette/layer/panel internals; one copy source, behavior identical | revert commit |

## Violations fixed (base `f403468b` lines)

- `packages/client/src/data/session-replay.ts`: 105.
- `packages/client/src/data/login-branding.ts`: 36.
- `packages/client/src/editor/agent/format-agent-task-error.ts`: 3, 7, 9, 13, 17, 21.
- `packages/client/src/editor/agent/build-prompt-prefill.ts`: 10, 13, 16, 18, 21, 35, 38, 41.
- `packages/client/src/editor/components/agent/AgentPanel.tsx`: 103–104, 107, 110, 113, 115, 141.
- `packages/client/src/editor/collab/collab-peer-display.ts`: 8–9.
- `packages/client/src/editor/hooks/use-layout-draft.ts`: 41, 61, 84, 112.
- `packages/client/src/editor/hooks/use-content-draft.ts`: 43, 52.
- `packages/client/src/editor/hooks/use-editor-persistence.ts`: 77, 113.
- `packages/client/src/editor/hooks/use-editor-shell-config.ts`: 35, 38.
- `packages/client/src/editor/actions.ts`: 24, 26, 36, 43, 52, 54, 58, 71, 78.
- `packages/client/src/editor/lib/editor-overrides.ts`: 31–181 (all `label`/`seedLabels` copy).
- `packages/client/src/documents/layout-entries.ts`: 112.
- `packages/client/src/admin/audience-authoring.ts`: 18, 32, 49, 64, 66, 68, 71, 78, 139, 142.

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Client typecheck | `pnpm --filter @noname/client typecheck` | 0 | clean |
| Catalog typecheck | `pnpm --filter @noname/catalog typecheck` | 0 | clean |
| Layout-defaults typecheck | `pnpm --filter @noname/layout-defaults typecheck` | 0 | clean |
| Targeted vitest | `pnpm exec vitest run packages/client/src/editor packages/client/src/data packages/client/src/documents packages/client/src/admin/audience-admin.test.ts packages/client/src/no-hardcoded-copy.test.ts packages/layout-defaults/src packages/catalog/src packages/server/src/label-single-source-guard.test.ts packages/client/src/admin/label-encoding.test.ts --testTimeout=120000` | 0 | 33 files, 131 tests passed |
| Boundary/chunk guards | `pnpm exec vitest run packages/server/src/admin-chunk-deferred.test.ts packages/server/src/client-boundary-guard.test.ts --testTimeout=120000` | 0 | 2 files, 7 tests passed |
| Biome check | `pnpm exec biome check` on 23 changed files | 0 | clean |
| Diff whitespace | `git diff --check` | 0 | clean |

## Evidence

- `no-hardcoded-copy.test.ts` 2/2 (`countCopy()` empty) inside the targeted run.
- `layout-defaults/src/validate-spec.test.ts` 6/6 (all seeded layouts validate after new schema/seed keys).
- `label-single-source-guard.test.ts` 2/2; `label-encoding.test.ts` 2/2.
- Targeted scan of edited `.ts` helpers leaves only comments, route/header/state codes, punctuation separators, event key names, internal provider/collab invariant errors, and schema descriptions outside this lane's scope.

## Remaining known strings / blockers

- Internal developer invariants/diagnostics left unchanged (not user-facing product copy): `editor/collab/layout-collab-document-id.ts:20`, `editor/lib/spec-utils.ts:301`, `editor/hooks/editor-session.tsx:126,134`, `editor/hooks/use-editor-prefs.tsx:253`, `editor/collab/layout-collab-ws-adapter.ts:58` console diagnostic.
- Data/protocol strings left unchanged: `HTTP ${status}` / `HEAD` / `If-Match` / route paths / `UNAUTHORIZED` / `Assertion failed` matching patterns / event keys / separators / `CAD` / placeholder URL.
- `ComponentPalette` renders catalog schema `description` metadata; those descriptions live in `packages/catalog` schemas and were not moved in this lane.
- No blockers. No live browser walk in this lane; coordinator owns merge gates and live verification.

## Resume here

> Branch from `f403468b` on `lane/fix2-L25`. The fix is complete in this commit; next: coordinator review/merge, then rerun the Gates table from the merged SHA. Do not push from the lane.
