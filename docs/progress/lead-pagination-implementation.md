# lead — platform upgrade implementation

**State:** implementing (owner approved 2026-12-16T11:51:23-05:00); backend search/runtime slices committed; UI and analytics/docs lanes running
**Baseline:** main @ `9aed2f8c` (runtime indexes pushed; search/runtime `e4e0de00`; localized/comms `1a6ebbfc`; workflow `75d78c45`; Wave 1 `068c36ca`; parent `d756af54`)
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

## In flight

- content-ux: Content entries master list/dedicated editor/localized publish UX; in progress, uncommitted.
- routes-layouts-ux: Routes and Layouts list API/client/UI; in progress, uncommitted.
- sweep-analytics-docs: analytics/replay and remaining documents/schedules pagination; in progress, uncommitted.

## Next

1. Collect/integrate `content-ux`, `routes-layouts-ux`, `sweep-analytics-docs` after scoped checks; inspect for conflicts/residuals.
2. Then sweep remaining domains (agents/evidence/webhooks etc, forms list), all UI cleanup, then full gates/review, reset/migrate/seed, benchmark and live walks. Do not close the active goal short.

## Gates / evidence

- Wave 1–2 lane scoped checks plus full workspace `pnpm -r typecheck` exit 0 after search/runtime integration. No full test/build, DB migration/reset/seed, benchmark, dual code review or live browser walks yet. No completion claim.
- Heavy-work budget: max two scoped CPU-heavy commands globally; full-tree/benchmark/browser exclusive to coordinator.

## Resume

> Read the run state and master plan. Collect subagent results via list_agents/wait_agent, review changes in the shared tree, then integrate. Do not claim completion until the full plan gates and live walks pass.
