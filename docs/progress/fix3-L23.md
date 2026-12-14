# fix3-L23 — content field direct-wire cleanup via actions

**State:** built, scoped gates green, committed on `lane/fix3-L23` (no push, no merge)
**Branch / SHA:** `lane/fix3-L23` @ this commit (base `a48e0f91`)
**Worktree:** `C:\Workspace\noname-lane-L23`
**Standard:** `.dsh/skills/spec-driven-ui` (components read `props`/`$state` and emit catalog actions; no new compliance test/gate/ratchet)

## Done

- `components/content/MediaFieldInput.tsx`: removed direct `getAsset`/`uploadAsset` calls. Preview loads through the new `loadContentAsset` catalog action + `useMountAction` and reads `$state` via `contentAssetPreviewPath`; upload uses the existing `uploadContentAsset` action and reads its keyed result via `useStateStore().get` (same pattern as the rich-text asset picker). Required marker now reads the existing `fieldRequiredSuffix` label prop instead of a TSX literal.
- `components/content/ReferenceFieldInput.tsx`: removed direct `listEntries`/`getContentType` calls. The no-`referenceOptions` case loads through the new `loadContentReferenceOptions` action + `useMountAction` and reads per-content-type `$state` via `contentReferenceOptionsPath`; loading/error state now comes from that `$state` slot. Existing `referenceOptions` prop path (admin central load) is unchanged. Required marker uses the label prop.
- `components/rich-text/use-rich-text-collab.ts`: removed the direct `mintRichTextCollabTicket` wire call from the component helper. Ticket minting goes through the editor catalog action `requestRichTextCollabTicket` with a keyed state path; the hook executes and reads the ticket like the forms upload-ticket pattern. Cursor fallback name uses `COLLAB_HUMAN_FALLBACK` instead of a literal.
- Supporting wiring: `core/admin-state.ts` (`assetPreviews`/`referenceOptions` paths + helpers), `core/actions/content-assets.ts` (`loadContentAsset`, `loadContentReferenceOptions`; shared by admin and editor action maps), `editor/actions.ts` + `catalog/editor-actions.ts` (`requestRichTextCollabTicket`), new `editor/collab/rich-text-collab-state.ts` keyed path. `catalog/admin-actions.ts` declares the two new content action param schemas.
- `components/content/content-entry-field-input.tsx` and `editor/components/panel/EditorFieldControl.tsx` pass the existing required-suffix label prop into the two field widgets.
- Audited all non-test files in `components/content/**`, `components/rich-text/**`, `admin/components/content/**`, `core/components/forms/**`: no remaining direct API calls in a catalog-rendered component. The only left transport call in those trees is the documented binary storage PUT in `core/components/forms/field-file.tsx:120` (`browserUploadTransport`), untouched. No `config`/`labels` split or catalog-registration/seed changes were required; schemas remain flat and seeds already carry all label keys used.

## Root cause

- Media/reference fields were carried over from the pre-action content admin and imported the domain helpers directly. That bypassed the catalog action boundary (no schema-visible side-channel; loading/error lived per component) and had no action for a single-asset read or per-reference-target read. Reusing the rich-text picker's single `richTextPicker` slot for references would race when two reference fields target different types, so the fix adds dedicated, keyed action + `$state` paths rather than overloading an unrelated shape.
- Rich-text collab ticket minting was also an imported API helper inside a component-level hook. The editor action map already shares content asset actions with the catalog, so a keyed ticket action fits the existing editor action vocabulary; the socket stays a component-level long-lived realtime channel (action handlers only write state).

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-14 | Single-asset preview read | reuse `loadMediaAssets` list (changes request/behavior) · keep `getAsset` in component · add action + per-asset state path | `loadContentAsset` action writes `contentAssetPreviewPath(assetId)` | preserves GET `/assets/:id` behavior, keeps component read-only on `$state`; keyed slot avoids cross-field overwrite (same keyed-record precedent as forms upload tickets) | revert commit |
| 2026-12-14 | Reference picker read | reuse `richTextPicker` slot (races between targets) · component-local state fetch · new per-content-type action + state path | `loadContentReferenceOptions` action writes `contentReferenceOptionsPath(contentType)` | one catalog vocabulary for admin and editor (`contentAssetActions` is shared by both), preserves `listEntries` + `getContentType` calls, no shared-slot race | revert commit |
| 2026-12-14 | Collab ticket mint | put handler in `contentAssetActions` (core → editor import layering break) · keep direct `apiFetch` in hook · editor action + keyed state path | `requestRichTextCollabTicket` in `editor/actions.ts`, schema in `catalog/editor-actions.ts`, state helper in `editor/collab/rich-text-collab-state.ts` | collab is editor-only (collab-scope guard); keeps core/action layering intact and matches the forms upload-ticket execute-then-get pattern | revert commit |
| 2026-12-14 | Required marker copy | keep `" *"` literal (violates copy-from-label rule) · add a new catalog label (schema+seed churn) · thread existing `fieldRequiredSuffix` prop | pass existing label prop into `MediaFieldInput`/`ReferenceFieldInput` | existing flat label already exists in every caller's label bundle (`contentFieldLabels` / `EditorShellLabels`); no schema/seed change | revert commit |

## Violations fixed (base `a48e0f91` lines)

- `packages/client/src/components/content/MediaFieldInput.tsx`: 7–8 (direct helper imports), 54 (`getAsset`), 71 (`uploadAsset`), 95 (`" *"` copy literal).
- `packages/client/src/components/content/ReferenceFieldInput.tsx`: 8–9 (direct helper imports), 110 (`listEntries`/`getContentType`), 141 (`" *"` copy literal).
- `packages/client/src/components/rich-text/use-rich-text-collab.ts`: 7 (direct collab API import), 56 (`mintRichTextCollabTicket` wire call), 131 (`"Editor"` literal fallback).
- Supporting (no violation on base): `content-entry-field-input.tsx:97,110`, `EditorFieldControl.tsx:75` pass label suffix; new action/schema/state files listed above.

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Client typecheck | `pnpm --filter @noname/client typecheck` | 0 | clean |
| Catalog typecheck | `pnpm --filter @noname/catalog typecheck` | 0 | clean |
| Layout-defaults typecheck | `pnpm --filter @noname/layout-defaults typecheck` | 0 | clean |
| Targeted vitest | `pnpm exec vitest run packages/client/src/components/content packages/client/src/components/rich-text packages/client/src/admin/components/content packages/client/src/core/components/forms packages/client/src/core/actions packages/client/src/editor packages/catalog/src packages/layout-defaults/src packages/client/src/no-hardcoded-copy.test.ts packages/server/src/label-single-source-guard.test.ts packages/client/src/admin/label-encoding.test.ts --testTimeout=120000` | 0 | 52 files, 342 tests passed |
| No hardcoded copy | inside the targeted run (`no-hardcoded-copy.test.ts`) | 0 | 2/2 passed (`countCopy()` empty) |
| Biome check | `pnpm exec biome check` on all 11 changed files | 0 | clean |

## Remaining known strings / blockers

- `use-rich-text-collab.ts` still owns the long-lived y-websocket connection and the internal diagnostic strings `"Rich text collab connection failed"` and `"Rich text collab ticket unavailable"`. These are not rendered as UI copy (the editor renders `richTextCollabOfflineNote` from labels); the socket is editor-only realtime transport and cannot be owned by a state-writing action handler. The visual editor is the skill's named bespoke surface and collab is opt-in only there.
- `field-file.tsx:120` binary storage PUT remains the documented File-bytes exception (owner instruction: do not touch).
- Punctuation separators remain as literals in form field required markers (`field-file.tsx:199`, `field-controls.tsx:35,476`) and the reference arrow (`ReferenceFieldInput.tsx:126`), consistent with the repo's prior "punctuation separators" convention; no user-facing sentence/copy was left in touched files.
- No blockers. No live browser walk in this lane; coordinator owns merge gates and live verification.

## Resume here

> Branch from `a48e0f91` on `lane/fix3-L23`. The fix is complete in this commit; next: coordinator review/merge, then rerun the Gates table from the merged SHA. Do not push from the lane.
