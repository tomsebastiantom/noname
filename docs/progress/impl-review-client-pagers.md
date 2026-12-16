# impl-review-client-pagers — Standards review P1 client cursor-state fixes

**State:** complete in shared worktree; focused tests + client/catalog typecheck green; uncommitted (no commit/push per owner instruction)
**Branch / SHA:** main @ `f48631317fc151953937ae19c255694f761b5256` + working-tree changes (other lanes are also editing the shared tree; their audiences/flags/release/etc. files were not touched by this lane)
**Updated:** 2026-12-16T18:01:00-05:00

## Root cause fixed

The converted admin lists relied on hand-maintained `cursor`/`cursors` arrays in component state or actions. `FormsAdmin` (forms + submissions), `CommsInboxPanel`, `CommsContactsAdmin` and `CommsDeliveriesAdmin` pushed the next cursor into local history before the request succeeded; all of them, and the agent/webhook/picker lists, had no shared generation/abort invariant. `forms-admin.ts` and the webhook/agent/evidence actions cleared the current list/nextCursor/history in `catch` for **every** error (including Next/Previous), and no shared `CursorPager` owned history/reset/stale-response state. Pickers (`ReferenceFieldInput`, `RichTextTipTapEditor`, `PageEntryAdmin` content picker) also kept local cursor stacks and could rewrite the list with a superseded filter response.

## What changed

- Added `packages/client/src/core/actions/action-pager.ts`: thin action-to-store bridge for the existing `CursorPager` (no new pagination algorithm). It owns the pager subscription and exposes `applyPagerQuery`, `reloadOrFirst`, `nextPagerPage`, `previousPagerPage`, `pageCursors`.
- **Forms** (`core/actions/forms-admin.ts`, `FormsAdmin.tsx`, `core/admin-state.ts`):
  separate `formsPager` and `submissionsPager`; form list Next/Previous actions; submissions query includes form + filter/search/sort/limit and resets on query change; history mirrored to `forms.listCursors` / new `forms.submissionsCursors`; write reloads use `pager.reload()` and preserve on failure; domain extras (counts/retention/definitions) stay beside `{items,nextCursor}`.
- **Notifications/comms/webhooks** (`core/actions/integrations.ts`, `core/actions/notifications.ts`, `core/components/CommsInboxPanel.tsx`, `CommsDeliveriesAdmin.tsx`, `CommsContactsAdmin.tsx`, `WebhookSubscriptionsAdmin.tsx`, `core/login-state.ts`, `core/admin-state.ts`):
  action-owned `ActionPager`s for admin inbox, account inbox, deliveries, contacts, webhook subscriptions, webhook deliveries; separate admin/account inbox pagers; status/unread/filter changes call the pager query (reset to page one); refresh/retry/mark-read reload the pager's current page; cursor history lives only in shared state; new navigation/reload actions replace all component cursor arithmetic.
- **Agents** (`core/actions/agents.ts`, `core/actions/agent-review.ts`, `AgentsAdminForm.tsx`, `AgentDraftsAdmin.tsx`, `AgentPolicyForm.tsx`, `task-detail.tsx`): separate pagers for registry, tasks, per-task tool approvals, drafts, approval queue, kill switches. Registry and task pagers never share history. Per-list loading/error paths added (`tasksLoading/Error`, `registryLoading/Error`, `taskApprovalsLoading/Error`, `killSwitchesLoading`). Failed Next/Previous/reload keeps rows/history and exposes the error; task change resets approvals to page one; writes reload the current page.
- **Workflows** (`core/actions/workflows.ts`, `WorkflowsAdmin.tsx`): list moved off the ad hoc cursor stack to an action-owned `ActionPager`; Next/Previous use new actions; refresh reloads the current page (failed refresh keeps it).
- **Existing action-owned pagers reviewed/fixed** (`core/actions/analytics.ts`, `core/actions/replay.ts`, `core/actions/schedules.ts`): same-query refresh uses `reload()` (preserves current page/history on failure); schedules no longer clears `list` in a catch; schedule nav sets loading and maps pager error to its existing label code.
- **Hook-based pickers converted**: `ReferenceFieldInput.tsx`, `RichTextTipTapEditor.tsx` (`EntryPicker`), `PageEntryAdmin.tsx` (route content picker) now use `useCursorPager`; premature Next/Previous history mutation and local cursor state removed. `use-cursor-pager.ts` moved from `admin/components/shared/` to `components/use-cursor-pager.ts` (and its two admin imports updated) so shared content components never import an admin module.
- **HTTP client adapters**: optional `AbortSignal` threaded through notifications/webhooks/agents page fetchers so the shared pager's `AbortController` actually aborts superseded requests (generation guard still discards late responses).
- **Catalog** (`packages/catalog/src/admin-actions.ts`, `core.ts`): new nav/reload action schemas; removed account-inbox `unreadOnly` cursor params from load actions; account inbox nav/reload declared. Existing flat labels/copy untouched (no new user copy).

## Decisions

| Date | Decision | Options considered (incl. precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-16 | Where pager state lives | Component hook for every view; module-scoped action pager; duplicated local stacks | Action-owned `CursorPager` for action-driven screens + existing `useCursorPager` for local pickers/content lists | Matches existing analytics/replay pattern and "components display state only"; one source of truth per list; shared pager keeps history/generation/abort logic | Revert action modules/component wiring; shared `lib/pagination.ts` unchanged |
| 2026-12-16 | Next/Previous action vocabulary | Keep `cursor`/`cursors` params on load actions; new nav actions | New `next*`/`previous*` actions; load actions only apply query/refresh | Removes caller-supplied history (the ghost-history source) and keeps pager history private | Catalog + action handlers are local; revert together |
| 2026-12-16 | Failure behavior | Clear rows on error; leave last page | Shared pager preserves current page/history on Next/Prev/reload failure and exposes error; reset only on query change | RFC §5.1 and review requirement; Next stays retryable | Revert to previous clear-on-error behavior |

## Files changed by this lane

Client (`packages/client/src/`): `core/actions/{action-pager.ts,forms-admin.ts,integrations.ts,notifications.ts,agents.ts,agent-review.ts,workflows.ts,analytics.ts,replay.ts,schedules.ts}`, `core/admin-state.ts`, `core/login-state.ts`, `core/components/CommsInboxPanel.tsx`, `components/use-cursor-pager.ts` (moved), `components/content/ReferenceFieldInput.tsx`, `components/rich-text/RichTextTipTapEditor.tsx`, `admin/components/forms/FormsAdmin.tsx`, `admin/components/integrations/{CommsDeliveriesAdmin,CommsContactsAdmin,WebhookSubscriptionsAdmin}.tsx`, `admin/components/agents/{AgentsAdminForm,AgentDraftsAdmin,AgentPolicyForm,task-detail}.tsx`, `admin/components/pages/PageEntryAdmin.tsx`, `admin/components/layout/LayoutEntryAdmin.tsx`, `admin/components/workflows/WorkflowsAdmin.tsx`, `auth/{agents,notifications-settings,webhooks-settings}.ts`, tests listed below.
Catalog: `packages/catalog/src/{admin-actions.ts,core.ts}`.
Progress: this file.

Tests added: `packages/client/src/core/actions/{forms-admin-pagination,integrations-pagination,notifications-pagination,agents-pagination,agent-review-pagination,schedules-pagination}.test.ts`. Tests updated: `core/actions/{workflows.test,analytics.test,replay.test,agent-review-queue.test}.ts`.

## Gates actually run (sequential, no full suite/build/browser/DB)

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Focused pagination + related action tests (final) | `pnpm exec vitest run packages/client/src/core/actions/{forms-admin-pagination,integrations-pagination,notifications-pagination,agents-pagination,agent-review-pagination,schedules-pagination}.test.ts packages/client/src/core/actions/{workflows.test,analytics.test,replay.test,forms-admin-write.test,forms-admin-ai.test,agent-review-queue.test,agent-policy-write.test,admin-action-schemas.test}.ts packages/client/src/admin/agent-review-surface.test.ts packages/client/src/auth/agents-pagination.test.ts --config vitest.config.ts` | 0 | **16 files / 91 tests passed** (13.75s) |
| Client typecheck (final) | `pnpm --filter @noname/client typecheck` | 0 | `tsc --noEmit` clean |
| Catalog typecheck (final) | `pnpm --filter @noname/catalog typecheck` | 0 | `tsc --noEmit` clean |
| Storefront import-graph guard (after moving hook) | `pnpm exec vitest run packages/client/src/platform/registry-import-graph.test.ts --config vitest.config.ts` | 0 | 4/4 passed |
| Biome on all owned files (final) | `pnpm exec biome check <42 owned files>` | 0 | 42 files checked, no fixes applied |
| Intermediate focused batches | forms-admin-pagination, integrations-pagination, notifications-pagination, agents-pagination, agent-review-pagination, schedules-pagination, workflows/analytics/replay; then existing forms/agent-review/auth tests | 0 after fixing test harness and updating the old queue-set assertion | per-step counts in transcript; final run above is the evidence of record |

## Evidence of parent-failure regressions

The new tests name and assert the review findings:
- failed Next does **not** add history and keeps rows + `nextCursor` (forms list, forms submissions, comms deliveries/contacts/inbox, account inbox, agent tasks/registry/approvals, drafts/approval queue/kill switches, webhook subscriptions/deliveries, workflows, schedules);
- stale response after status/unreadOnly/task/filter change is ignored and the new query's page remains;
- failed reload/refresh keeps current rows, `nextCursor` and cursor history (forms list after publish reload, deliveries reload, workflows refresh, analytics replay, schedules, account inbox reload).

These scenarios fail on the parent by mechanism (premature local `setCursors`/`cursors` arguments in components; `loadForms`/webhook/agent catch blocks clearing state; local submissions/picker stacks with only an effect `cancelled` flag and no shared history guard). New tests use the new `next*`/`reload*` action vocabulary, so they were not executed unchanged against the parent (the parent has no such action names/signatures); existing action tests were updated where the API changed.

## Residual / explicit notes

- Action-owned pagers are module-scoped singletons matching the pre-existing analytics/replay/schedules pattern. They are generation/abort guarded and re-seed the store on attach, but there is **no per-component unmount dispose action** for them (tests reset them via `reset*PagersForTests`). Hook-based lists/pickers dispose on unmount. If the reviewer requires unmount disposal for action pagers, that is the remaining cleanup gap.
- No dedicated DOM/component tests for the three hook-based picker conversions (`ReferenceFieldInput`, `RichTextTipTapEditor` EntryPicker, `PageEntryAdmin` content picker); they rely on the shared `CursorPager` unit tests + client typecheck. No browser/live walk run per instruction.
- Concurrent lanes added/changed audiences/flags/release and other surfaces while this slice was in progress; those were not reviewed or modified here.
- No commit, push, stack, browser, full suite, build or DB run by this lane. Coordinator still owns those gates and the live walk.

## Resume here

> Working tree on `main @ f4863131` with this lane's uncommitted files plus other lanes' concurrent edits. Review/stage only the files listed above. Re-run the focused vitest batch and `pnpm --filter @noname/client typecheck` / `pnpm --filter @noname/catalog typecheck` after any further edit. Coordinator: run the required full/live gates from the merged revision; if accepted, decide whether action-pager unmount disposal is required before merge.
