# lead — platform upgrade implementation

**State:** implementing (owner approved 2026-12-16T11:51:23-05:00); major backend and UI slices committed; verification/remaining sweep not complete
**Baseline:** main @ `5784d5c3` (forms admin list cursor; indexes `cb011d00`; UI/analytics `89ec525c`; runtime indexes `9aed2f8c`; search/runtime `e4e0de00`; localized/comms `1a6ebbfc`; workflow `75d78c45`; Wave 1 `068c36ca`)
**Plan:** `docs/2026-12-16/MASTER-EXECUTION-PLAN.md` (decisions A–G approved with the implementation request)
**Owned scope:** all approved plan workstreams; lanes write their own progress files.

## Done

- Recorded explicit owner approval to implement the complete approved plan.
- Created run-scoped state `.dsh/runs/2026-12-16-platform-upgrade/state.json` and `.dsh/current-run`.
- Dispatched Wave 1: `pagination-core` (L1 shared cursor contract/server/client helpers/tests) and `route-model` (L2 route document ownership) with disjoint paths. Neither has committed or started a server/browser/full gate.
- Wave 1 integrated/committed/pushed at `068c36ca`: shared pagination contracts/server codec/page builder/client CursorPager with 40 focused tests passing; reserved `route` document model/API/repository/namespace guard/migration/seeds/edge resolver; old page-binding/page_tree backend removed. Individual lane checks passed: client typecheck after test typing fix; server/catalog/layout-defaults/seeding/contracts typecheck reported by route lane; route tests 19 passed, contracts docs tests 13, edge 18; not yet full tree gates.
- Dispatched workflow-runs lane against foundation; its uncommitted edits include workflows contract/store/service/countRuns tests. Dispatched `localized-publishing` L3 against merged Wave 1; both are running.
- Workflow-runs lane completed and integrated at `75d78c45`: 13 focused files/159 tests pass; contracts/client typecheck clean; server typecheck errors then were only in concurrent localization WIP. Requires PAGINATION_CURSOR_KEYS in runtime env; migration 0006 not applied. Dispatched `sweep-forms-comms` after this commit.
- Localized publishing backend and forms/comms sweep integrated at `1a6ebbfc` (99 files): draft `documents.data`/revision + `document_publications` shared/per-locale published slices migration 0007; storefront reads published-only; scope-aware publish API with `{locales?|all?, expectedRevision}`, per-locale validation/status metadata; seeds/client wire/editor save-then-publish updated; temporary admin publish all locales until L11.
- Forms submissions fixed to composite `(createdAt DESC,id DESC)` keyset including exact microseconds; notifications deliveries/inbox/contacts/scheduled standard cursor pages; clients updated; migration 0008 with 9 keyset indexes. Focused tests passed per lanes (localization ~many suites, sweep 10 files/156 tests after fixes); full `pnpm -r typecheck` executed by coordinator exit 0 before commit. Residuals: GET /api/forms list/export presets still unpaged; UI localization tabs/publish dialog not built; search/admin list API not built; benchmark/live walks/full tests/build/reviews pending.
- Dispatched `content-search-api` (L10 Postgres admin search/read-model + list API) and `sweep-runtime-orders` (runtime instances/definitions + commerce orders cursor) after 1a6ebbfc; both running in shared main on disjoint files. Other domain sweeps and Routes/Layouts UI/Content UX remain not started.
- Content search/admin list and runtime/orders integrated at `e4e0de00` after full `pnpm -r typecheck` exit 0. New GET /api/admin/content/entries with slim fields, q/type/status/folder/sort/direction/cursor and Postgres content_admin_entries projection migration 0009 (tsvector GIN/trigram/indexes, transactional maintenance). Runtime definitions/instances standard cursor store queries with auth cart visibility; searchInstances/orders shared self-contained composite cursor. Focused tests passed per lanes; runtime migration indexes 0010 committed at `9aed2f8c`.
- Dispatched UI/remaining lanes: `content-ux` (L11 list/editor/locale tabs/publish dialog), `routes-layouts-ux` (Routes/Layouts APIs/clients/workspaces), `sweep-analytics-docs` (analytics/replay + docs ops/assets/snapshots + schedules). All running with uncommitted files; no completion claim.
- Integrated all three lanes at `89ec525c` after full workspace `pnpm -r typecheck` exit 0. Content UX now has full-width master list, search/type/status/folder/sort toolbar with shared pager, dedicated editor with locale tabs/fallback hints/dirty guards/publish dialog current-selected-all/shared notice. Routes/Layouts have paged APIs, partial indexes migration 0011 and rebuilt UI using shared cursor; old page-tree route alias renders Routes. Analytics events/replay, document assets/snapshots/ops, storefront content, schedules converted to standard cursor with client updates + tests. All lanes report focused tests green; residual details in lane progress files.
- Committed `cb011d00`: migration 0012 adds five Postgres indexes for analytics/documents/snapshots/schedules keysets. ClickHouse org-wide timestamp/id ordering remains documented residual (needs projection/table order change tested on disposable DB). Dispatched `sweep-remaining` for forms list/export presets, agent/evidence/webhooks/workflow management lists, old legacy content endpoint removal; in progress.
- `5784d5c3`: GET /api/forms admin list converted to shared cursor page end-to-end (contracts/server Postgres keyset updatedAt+id/client FormsAdmin cursor stack/Previous-Next, archived excluded, lazy env codec, tests). Forms list focused files 140/141 then new list tests 4/4; contracts/server/client/catalog typecheck 0 per lane. Needed new forms admin index DDL recorded but not yet added (partial documents org/updated/id where type=form status<>archived).
- Remaining residual from sweep-remaining: agent tasks/drafts/registry/tool approvals; evidence records/audit + platform audit; webhook subscriptions/outbound deliveries; workflows list/tokens SDK; legacy /api/documents/:type offset still used by auth settings/editor/prefs/content actions, backend deps; legacy /:type/search no client caller. Forms export presets exempt hard max 10. Evidence candidate indexes for these not yet added. No full suite/build/migrations apply/reset/seed/reviews/live walks yet.

## In flight

- No implementation agents active; goal remains active for next round.

## Next

1. Dispatch remaining domain lanes: agents/evidence/webhooks/workflows management lists + clients (cursor conversion shared codec/tests), forms admin list index migration 0013, old eval route cleanup, legacy `/api/documents/:type` client dependency removal.
2. Then full gates/build, dual reviews, reset/migrate/seed (migrations through 0012 applied only later), real-browser walks, 1M benchmark, closure. Do not close active goal.

## Gates / evidence

- Wave 1–2 lane scoped checks plus full workspace `pnpm -r typecheck` exit 0 after every integration including 89ec525c. Index lane checks after 0012: db:check, two schema-index test files 4 tests, migration-journal 4, server typecheck all 0. Forms list lane client/server/catalog/contracts typechecks 0. No full test/build, DB migration/reset/seed, browser walks, required reviews or benchmark yet.
- Heavy-work budget: max two scoped CPU-heavy commands globally; full-tree/benchmark/browser exclusive to coordinator.

## Resume

> Read the run state and master plan. Collect subagent results via list_agents/wait_agent, review changes in the shared tree, then integrate. Do not claim completion until the full plan gates and live walks pass.
