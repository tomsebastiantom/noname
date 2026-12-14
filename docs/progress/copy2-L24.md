# copy2-L24 — spec-driven UI labels for the visual editor family

**State:** built, scoped gates green, committed on `lane/copy2-L24` (no push, no merge)
**Base:** `b124baa8` · **Branch:** `lane/copy2-L24`
**Worktree:** `C:\Workspace\noname-lane-L24`
**Standard:** `.dsh/skills/spec-driven-ui` (flat props, copy from editor shape labels + `visual_editor` layout seed, host/catalog boundary; the visual editor `?edit=true` is the named loading exception).

## Scope (as assigned)

The ten editor entry-point files and their supporting catalog/label/seed/action wiring only:
`AgentChatAvatar.tsx`, `AgentLiveSteps.tsx`, `AgentSendIcon.tsx`, `PropsPanel.tsx`,
`EditorChromeRail.tsx`, `CollabPeerIcons.tsx`, `SaveBar.tsx`, `EditorCanvasPreviewBar.tsx`,
`PreviewReviewPanel.tsx`, `editor-session.tsx`.

## Done

- Evaluated all ten against the skill checklist. Copy now comes from the flat `EditorShellLabels`
  shape (`packages/catalog/src/editor-components.ts`, +100 keys) seeded in
  `packages/layout-defaults/src/labels.ts` (`visualEditorShellLabels`, exported from the package index).
- Icon/step components: removed rendered `<title>` / `Running…` literals; titles and running label are
  props supplied by callers from `EditorShellLabels` (`AgentChatAvatar`, `AgentSendIcon`,
  `CollabPeerIcons`, `AgentLiveSteps`, plus wiring in `AgentPanel`, `AgentAssistantBubble`,
  `AgentUserMessage`, `CollabPresenceBar`, `CollabRemoteCursors`).
- `EditorCanvasPreviewBar`: all toolbar/selector/share copy moved to labels; option builders
  (`preview-context.ts`), `usePreviewContext`, and `usePreviewReview` take labels for option labels,
  notices, and errors (`SHARE_NEEDS_CHANGESET` constant removed; `labels.previewShareNeedsChangesetMessage`).
  `usePreviewReview` reads labels through a ref so the mount effect does not refetch on a new labels object.
- `PreviewReviewPanel`: props carry flat `labels`; section/toggle/counts/hints/composer/thread/state/
  author/carried/action/trace copy comes from labels; `review-model.ts` label sentences/step labels/
  trace headlines/revision/summary/group labels take labels.
- Removed the false-positive `countCopy` matches (`> Promise`) in `PropsPanel`, `EditorChromeRail`,
  `SaveBar`, `editor-session` via a local `AsyncVoid = Promise<void>` alias, so all ten files are
  absent from `countCopy()`.
- Updated existing editor tests for the label signatures/label keys (no new compliance test/gate);
  did not edit `no-hardcoded-copy.allow.json`.
- Behavior, actions, and API endpoints unchanged; the visual editor loading exception is untouched.

## Decisions

| Date | Decision | Options considered | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-14 | Where new editor copy lives | inline literals vs per-component props vs extend `EditorShellLabels` + seed | extend the existing flat editor shell label shape and seed | matches the sibling editor pattern and the skill's "editorShellLabelsSchema + layout seed" rule; no nested label buckets | revert keys and component references |
| 2026-12-14 | Preview/review pure helpers | keep strings in helpers vs return codes vs accept labels | accept `EditorShellLabels` and format with labels | keeps rendered copy label-driven without adding a second label table or changing fetch/API behavior | restore literal returns and old signatures |

## Gates

| Gate | Command | Exit | Counts / notes |
|---|---|---|---|
| Client typecheck | `pnpm --filter @noname/client typecheck` | 0 | clean |
| Catalog typecheck | `pnpm --filter @noname/catalog typecheck` | 0 | clean |
| Layout-defaults typecheck | `pnpm --filter @noname/layout-defaults typecheck` | 0 | clean |
| Targeted vitest | `pnpm exec vitest run packages/client/src/editor packages/client/src/layout-catalogue.test.ts packages/layout-defaults/src packages/catalog/src packages/server/src/label-single-source-guard.test.ts` | 0 | 26 files, 110 tests passed |
| Copy count | `countCopy()` filtered to the ten assigned files | 0 | all ten absent (empty) |
| Biome check | `pnpm exec biome check` on all 26 changed files | 0 | clean |

## Resume here

> Branch `lane/copy2-L24` from `b124baa8`. Next: coordinator reviews and updates
> `no-hardcoded-copy.allow.json` after merge, then runs the merged gates. Re-run the table commands.
