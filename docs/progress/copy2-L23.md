# copy2-L23 — agents/integrations spec-driven labels

**State:** built, scoped gates green, committed on `lane/copy2-L23` (no push, no merge)
**Branch / SHA:** `lane/copy2-L23` @ base `b124baa8`
**Owns:** the nine assigned agents/integrations/scope/replay components and their catalog/label/seed/action wiring

## Done

- Evaluated all nine assigned files against `.dsh/skills/spec-driven-ui` (flat props, copy from label defaults + seed,
  catalog action/mount wiring, editable-draft keying, no direct wire calls).
- Agents:
  - `AgentsAdminForm.tsx`: `Dismiss` -> `labels.dismissLabel`; budget load/save and folder list moved to catalog
    actions (`loadAgentBudget`, `saveAgentBudget`, `listScopeCollections`) and `$state`.
  - `create-task-form.tsx`: prompt placeholder from flat `taskPromptPlaceholder`.
  - `registry-card.tsx`: slug/display-name placeholders from flat `slugPlaceholder` / `labelPlaceholder`.
  - `task-detail.tsx`: `Close` -> `labels.closeTaskLabel`; tool approvals load/record via new catalog actions
    (`loadAgentTaskApprovals`, `recordAgentTaskToolApproval`) and `$state`.
- Integrations:
  - `IntegrationsCommsForm.tsx` / `IntegrationsLlmForm.tsx`: provider option names from flat `providerLabels`
    record; inner draft fields keyed by `loaded.loadedAt`.
  - `WebhookSubscriptionsAdmin.tsx`: URL placeholder + event-types default from flat props; create/delete/retry
    moved to catalog actions (`createWebhookSubscription`, `deleteWebhookSubscription`,
    `retryWebhookOutboundDelivery`) with existing loaders reused for refreshes.
- Scope: `folders-section.tsx` parent aria-label and top-level option from `ScopeAdminLabels` flat keys.
- Replay: `SessionReplayAdmin.tsx` all optional fallback copy removed and registered as required flat props
  (schema + `layout-defaults` labels + seed spread), player copy comes from props instead of
  `DEFAULT_REPLAY_PLAYER_LABELS`, mount loads via `useMountAction`, retention drafts keyed by the loaded policy
  instead of a `useEffect` sync.
- `layout-defaults/src/labels.ts`, `catalog/src/admin-components.ts`, `catalog/src/admin-actions.ts`,
  `client/src/core/actions/{agents,integrations}.ts`, `client/src/core/admin-state.ts` updated for the above.
  `SessionReplayAdmin.test.tsx` now takes its props from the seeded `admin_replay` layout.
- Did not edit `packages/client/src/lib/no-hardcoded-copy.allow.json`; no new compliance test/gate/ratchet.

## Gates (all from this worktree after final edit)

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Client typecheck | `pnpm --filter @noname/client typecheck` | 0 | clean |
| Catalog typecheck | `pnpm --filter @noname/catalog typecheck` | 0 | clean |
| Layout-defaults typecheck | `pnpm --filter @noname/layout-defaults typecheck` | 0 | clean |
| Targeted vitest | `pnpm exec vitest run packages/client/src/admin/components/agents/AgentsAdminForm.test.tsx packages/client/src/admin/components/replay/SessionReplayAdmin.test.tsx packages/client/src/admin/components/team/scope-admin.test.tsx packages/catalog/src packages/layout-defaults/src packages/client/src/core/actions packages/server/src/label-single-source-guard.test.ts` | 0 | 21 files, 125 tests passed |
| Copy count (nine files) | `pnpm exec tsx -e "...countCopy()..."` filtered to the nine files | 0 | all nine `null` |
| Biome check | `pnpm exec biome check` on all 18 changed source/test files | 0 | clean |

Copy allowlist test is expected to report lower entries for the nine files until the coordinator updates
`no-hardcoded-copy.allow.json` after merge.

## Decisions

| Date | Decision | Options considered | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-14 | Agent budget and task approvals wiring | reuse `agentPolicy`/`agentReview` actions vs new catalog actions | new `loadAgentBudget`/`saveAgentBudget` and `loadAgentTaskApprovals`/`recordAgentTaskToolApproval` actions under `agents` state | keeps each panel's state independent and removes direct wire calls without touching other panels | remove actions and restore direct imports |
| 2026-12-14 | Provider display names | flat one-per-provider keys vs top-level display-name record | top-level `providerLabels` record (same shape as nav display-name records) | props contract allows a keyed display-name record as a sibling flat prop; no labels bucket | flatten into explicit keys |
| 2026-12-14 | Replay retention draft sync | keep `useEffect([retention])` sync vs keyed inner component | keyed `RetentionControls` initialized from loaded policy | follows the editable-draft pattern (key, not effect) with existing save/apply actions | restore parent draft state + effect |

## Remaining / out of scope

- `packages/client/src/admin/components/replay/ReplayPlayer.tsx` (not one of the nine assigned files) still carries
  its own default labels and inline detail-template copy. `SessionReplayAdmin` now passes complete labels from flat
  props, so this panel no longer depends on those defaults; the child file needs its own pass if in scope.

## Resume here

> Branch from `b124baa8` on `lane/copy2-L23`; the round's commit is the latest commit on this branch
> (`feat(client): agents/integrations spec-driven labels`). Next: coordinator reviews/lowers the hardcoded-copy
> allowlist and merges. Re-run the commands in the Gates table.
