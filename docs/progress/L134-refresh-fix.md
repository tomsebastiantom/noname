# L134 refresh-fix — review-queue refresh from nested handler state

**State:** fixed and committed; full client suite + scoped typecheck/lint/format green; coordinator merge/full gates/live re-walk owed
**Branch / SHA:** `lane/L134-review-refresh-fix` @ `af942d4117b73d9f2532c31d2f9a956093d8e119` (code + tests; this ledger commit follows)
**Base:** `fc7f4a383be1c013bb544b8100cbac106a9682ea` (`origin/main` after the L134 refresh-fix rebase)
**Worktree / reservation:** `C:\Workspace\noname-lane-L61`, `L134FIX`
**Owns:** `packages/client/src/core/actions/agent-workspace.ts`, `agent-workspace.test.ts`, this file
**Updated:** 2026-12-28T19:20:00-05:00

## Root cause (measured on run 2026-12-26-admin-ux-rollout stack gen 11)

`json-render` gives action handlers the nested state snapshot
`{ admin: { agentReview: { reviews, counts }, agentRun: { runId, ... } } }`, not a flat map of path
strings. Two helper lookups read the flat keys:

- `refreshLoadedSurfaces` (`agent-workspace.ts:272`) checked
  `state[ADMIN_STATE.agentReview.reviews] !== undefined`. In production that was always `undefined`,
  so after approve/apply/reject/request-changes the queue reload was skipped. The write's
  `POST /api/agents/drafts/:id/reject` and the other follow-up reads ran, but no
  `GET /api/agents/reviews` followed; the queue rows, shared counts, top-bar entry and Agents badge
  stayed stale until refresh/navigation.
- `loadRunWorkspaceState` (`agent-workspace.ts:204`) used the same flat lookup for
  `ADMIN_STATE.agentRun.runId`, so a reload with the same run id always reset task/approvals/review
  before refetching.

This matches the established nested-snapshot rule already documented in
`packages/client/src/core/actions/flags.ts:125-128` (`getByPath(state, ...)`).

The existing tests passed a flat state fixture into the handlers, which hidden the production
shape and kept the skip green.

## Fix

- Imported `getByPath` from `@json-render/core`.
- `loadRunWorkspaceState` compares `getByPath(state, ADMIN_STATE.agentRun.runId)` to the requested id.
- `refreshLoadedSurfaces` checks `getByPath(state, ADMIN_STATE.agentReview.reviews) !== undefined`
  before `loadReviewQueueState`.
- No other action files were touched; their flat lookups are separate observations, as directed.
- Tests now build the real nested snapshot with `createStateStore` (same precedent as
  `flags.test.ts`) and keep a flat write capture only for assertions; handler state is no longer
  flat. Existing tests that exercise refresh actions pass nested snapshots.

### New/strengthened regression cases

1. `applies only the selected draft ids and refreshes the run review` — nested snapshot with the queue
   loaded; apply reloads the queue (asserts `fetchAgentReviewQueue`).
2. `still supports the historical single-draft approve, apply and reject wrappers` — nested snapshot;
   approve/apply/reject each reload the queue.
3. `reloads the queue and shared counts from the real nested snapshot after requesting changes` —
   nested snapshot holds the pre-change counts; after Request changes the queue reload replaces both
   reviews and shared `counts.actionable` (the value the shell observes for top bar/badge).
4. `keeps the loaded workspace when the nested snapshot already holds the same run id` — asserts the
   same-id load does not reset task/review; covers the second flat lookup.
5. All refresh-action tests use nested snapshots; parent-red confirms the old flat lookups fail them.

## Confirmation the reproduction is closed (code path + tests)

- The live repro path is: queue action (Request changes) → `refreshLoadedSurfaces`. With the nested
  snapshot, `getByPath(state, "/admin/agent-review/reviews")` now finds the loaded queue, so
  `loadReviewQueueState` calls `GET /api/agents/reviews`, sets reviews + shared counts, and the shell
  subscription (`AdminShell` → `useAdminWorkQueueCounts`) drives top-bar/badge/landing from the new
  `counts.actionable`.
- Test 3 proves the queue reload and shared-count replacement for the Request changes action; test 2
  proves it for approve/apply/reject; the existing AdminShell shared-count test proves clear-to-zero
  hides the top-bar entry without focus/route change.
- No live browser walk was run from this lane (prohibited by lane brief); coordinator owns the
  re-walk from the merged SHA.

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Full client suite | `bun test packages/client/src --timeout=15000` | 0 | 1681 pass / 0 fail across 234 files; evidence `.dsh/scratch/L134/client-full-refresh.txt` |
| Scoped typecheck | `bun run --filter @noname/client typecheck` | 0 | 836 files, no type errors; `.dsh/scratch/L134/client-typecheck-refresh.txt` |
| Lint | `bun lint --no-script packages/client/src/core/actions/agent-workspace.ts packages/client/src/core/actions/agent-workspace.test.ts` | 0 | 0 problems |
| Format check | `bun fmt --no-script --check <same two files>` | 0 | both formatted |
| Parent-red | same test file against parent `fc7f4a38` with only `agent-workspace.ts` reverted | 1 | 4 fail / 30 pass; `.dsh/scratch/L134/refresh-parent-red.txt` |
| Not run (coordinator) | full `bun run verify`, `bun run build`, stack/DB/browser/live walk, merge | — | — |

Parent-red cases (4): loaded-workspace same-run-id test; apply queue reload; historical
approve/apply/reject queue reload; Request changes queue/shared-count reload.

## Known residual — editor-starter disabled copy (not fixed in this lane)

In a waiting row viewed by the run starter without the review gate (`editor@zitadel.localhost`),
the draft card still says the apply needs `content:draft_write` and the reject is disabled with
`You cannot reject this draft`. The editor has `content:draft_write`; the actual blocker is the
missing review gate (`canReview:false`, so server projects `canApprove:false`/`canApply:false`).
This is a copy/disabled-reason projection clarity gap in `AgentDraftReview`/queue labels, separate
from the refresh defect and not changed here. Recorded as `UX-DISC-01` in
`docs/2026-12-25/ADMIN-UX-ISSUE-REGISTER.md` (owner: lead; standalone copy follow-up or attached to
`UX-AGENT-07`); it does not affect the refresh fix or permissions.

Separately, the 50-open-request bound on `listOpenReviewRequests(orgId, 50)` remains documented in
`docs/progress/L134.md` (counts reflect returned rows; a >50 backlog needs a server count endpoint).

## Resume here

> Branch from `af942d4117b73d9f2532c31d2f9a956093d8e119` (this ledger commit follows) on
> `lane/L134-review-refresh-fix`. Coordinator: review/merge then full verify/build and re-walk the
> live reproduction on the merged SHA. Start at
> `packages/client/src/core/actions/agent-workspace.ts` `refreshLoadedSurfaces` /
> `loadRunWorkspaceState`, and run `bun test packages/client/src/core/actions/agent-workspace.test.ts`.
