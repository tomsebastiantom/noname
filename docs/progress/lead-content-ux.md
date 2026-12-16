# lead — Content entries UX review (RFC for approval)

**State:** review written and committed; **awaiting owner approval; no product code started**
**Branch / SHA:** main @ `a5aff27e` (handoff commit, pushed; review document at `87af6ce1`; base `3f9d7474`)
**Owns:** `docs/2026-12-16/UX-REVIEW-CONTENT-ENTRIES.md`, `docs/progress/lead-content-ux.md`
**Updated:** 2026-12-16T09:37:56-05:00

## Done

- Wrote and committed the RFC-style UX review `docs/2026-12-16/UX-REVIEW-CONTENT-ENTRIES.md` at `87af6ce1` (docs only; one file).
- Recommended a Contentful-style Content entries workspace adapted to Noname: all entries by default, content type as a multi-select filter, full-canvas table with always-visible search/filter/sort controls, slim server-side list DTO, indexed search and cursor paging, and a dedicated full-canvas editor instead of the squeezed split view.
- Reviewed primary Contentful documentation for the master Content tab, table columns, search/filters/sort, saved views and cursor pagination. Sources are recorded in the review.
- Read-only authenticated API probe returned six types and counts: page 5, editor_prefs 0, notification_email 4, auth_provider 3, product 1. No content was created/edited/published/deleted.
- No product code, schema, seed or contract was changed. The workflow files/untracked tests in `git status` belong to another writer and were not staged or altered.

## In flight

- None. Work stops at the review gate until the owner approves or amends the recommendation.

## Next

1. Owner reads `docs/2026-12-16/UX-REVIEW-CONTENT-ENTRIES.md` and approves/amends D1–D5. Do not start implementation before that.
2. After explicit approval, implement the approved slice: server list query + indexes + cursor contract first, then full-width master list/toolbar and dedicated editor route; record the implementation round and gates in a new progress lane/update.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-16 | Entry model — **proposed**, not approved | Keep type-first picker; one all-entries list with type filter; grouped type sections | One all-entries list, type as filter | Contentful's Content tab is a master list and supports selecting multiple types; asking the operator to know the type first breaks cross-type find | None needed until approval; table is an additive read model |
| 2026-12-16 | Workspace/editor — **proposed** | Current split row; overlay drawer; full-width list + dedicated editor | Dedicated full-canvas editor opened from full-width list | Current max-w caps leave about 616 px for the form at a 1440 px viewport; matches existing workflow-editor precedent | UI-only; retain existing field components under the new host |
| 2026-12-16 | Query execution/paging — **proposed** | Client filter; offset pages; server read model with cursor paging | Server-executed search/filter/sort/paging with opaque cursor | Current list defaults to 200 with an ignored truncation header and no ORDER BY; Contentful's API guidance recommends cursor paging for large collections | Additive admin read route; existing `GET /api/documents/:type` callers remain |
| 2026-12-16 | First scope — **proposed** | Workspace only; + saved views; + bulk export/actions | Workspace only | Saved views/bulk/export need models or permissions not present; keep the slice small enough to verify | Add deferred items only under separate approved work |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Review document formatting | `node -e` trailing-whitespace/replacement-character check + `git diff --check` (before commit) | 0 | no trailing whitespace; 4 fenced markers; no replacement characters |
| Product tests/typecheck/build | not run | — | review only, no product code changed; not claimed as passed |
| Live signed-in browser walk | attempted, not completed | — | seeded login returned 503 on later browser attempts after shared API restart; no visual/pixel claim is made. Read-only authenticated API counts were captured before that outage. |

## Evidence

- Review: `docs/2026-12-16/UX-REVIEW-CONTENT-ENTRIES.md` (baseline code references are in §9).
- Source facts: `ContentEntryTypeList` uses `max-w-2xl`; `ContentEntryEditor` sits inside `max-w-4xl` and a fixed 256 px list; `listEntries` sends no limit; server defaults 200/max 500 and sets `x-content-truncated` without client handling; Postgres list has no `ORDER BY`; per-type search uses unindexed-looking `ILIKE %term%` on `meta.searchText`, limit 50; no search index for documents was found in checked-in SQL.
- Contentful sources read on 2026-12-16: [Content search](https://www.contentful.com/help/content-and-entries/content-search/), [Create content views](https://www.contentful.com/help/content-and-entries/create-content-views/), [Content modeling basics](https://www.contentful.com/help/content-models/content-modelling-basics/), [Collection resources and pagination](https://www.contentful.com/developers/docs/references/content-delivery-api/).
- Commit `87af6ce1`: docs-only, one file, 217 insertions. It did not include other agents' dirty files.
- Pushed `87af6ce1` and handoff commit `a5aff27e` to `origin/main`; `git rev-parse HEAD` and `git rev-parse origin/main` both returned `a5aff27e67e9d2266615670084f489b4bd63e969`. Unrelated workflow modifications remain uncommitted in the shared working tree and were not included.

## Blockers

- Owner approval is the explicit gate set by the user (“only write code after I approve”). Not an external blocker.

## Resume here

> Start from `a5aff27e` on `main` (the review content is at `87af6ce1`). Read `docs/2026-12-16/UX-REVIEW-CONTENT-ENTRIES.md` and get explicit owner approval/amendments. Until then the next action is **do not implement**; this is the complete requested review. After approval, run `git status --short` (expect unrelated workflow edits from other writers), re-read the approved D1–D5, and create the implementation lane/progress record before touching product files.
