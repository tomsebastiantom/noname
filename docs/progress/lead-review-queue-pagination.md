# lead-review-queue-pagination — L134 residual: review queue cap and exact counts

**State:** in progress (lead solo run; reviews only delegated)
**Branch / SHA:** `main` @ `3d17d2a3` (uncommitted docs from other work left untouched)
**Wave:** owner-requested L134 residual fix
**Owns:** contract/server/client/catalog/layout-defaults/seeding files for the agent review queue pagination and count API; this file
**Updated:** 2026-12-30T14:45:00Z

## Root cause

- `packages/server/src/domains/agent/http/routes/review.ts:631` calls
  `taskStorage.listOpenReviewRequests(orgId, 50)` and then projects only those rows. The list is
  hard-bounded at 50 before viewer filtering, and `counts` are accumulated from the same returned
  rows. A viewer's accessible queue beyond row 50 is invisible, and the top-bar/sidebar count is the
  count of that truncated first page rather than the whole accessible backlog.
- The queue also loaded full task + draft projections (including live diff/validation work per
  draft) for every scanned request before deciding visibility and section, so a count read was as
  expensive as rendering the whole backlog.
- Existing pagination infrastructure already in the repo: shared cursor contract
  (`@noname/contracts/pagination`), server keyset + encrypted cursor binding
  (`kernel/http/pagination`, `domains/agent/pagination`), shared client `CursorPager`/`ActionPager`
  and `PagerButtons`. The review queue was the remaining hand-rolled bounded read.

## Decision

- `GET /api/agents/reviews` becomes a strict standard cursor page
  (`{ items, nextCursor }`, `limit` default 50 / max 100, `cursor` bound to the viewer scope and
  `requestedAt DESC, id DESC` sort). Cursor position is the exact UTC microsecond `requested_at`
  literal plus request id, so equal timestamps page without skips or duplicates.
- A new `GET /api/agents/reviews/counts` returns the whole accessible per-section counts for the
  viewer. Both routes classify from one lightweight candidate read (open request + run gate facts +
  selected draft kind/status) rather than loading full task/draft DTOs; the page route loads full
  task/draft projection (diff, validation, provenance, actor resolution) only for the page's rows.
  Page selection happens after visibility/section filtering, so hidden or resolved-in-substance
  requests cannot create short pages or break the cursor.
- This mirrors the forms submission list precedent (`formSubmissionPageSchema`: standard cursor page
  with whole-collection counts beside it; counts are never page-local) and the flags precedent
  (separate count read for list chrome). The client uses the shared `ActionPager`/`CursorPager` and
  `PagerButtons`; the top-bar hook reads the lightweight counts route.
- Options considered:
  1. Keep a single combined response with page + counts: rejected because the top bar would have to
     download full page rows/diffs for one number and every page navigation would recompute the
     whole-backlog counts.
  2. Raise the cap / load all open rows: rejected — hides the scaling defect and still loads full
     projections.
  3. SQL-side per-viewer section classification in a view/query: rejected — duplicates the review
     visibility/apply rules in SQL (two sources of truth) and risks drifting from the draft service
     permission mapping. The lightweight candidate scan centralises classification in one TypeScript
     helper while still avoiding full task/draft loading for the backlog.
  4. Chosen: cursor page + lightweight candidate classification + separate counts route.

## Gates / evidence

- Pending implementation.

## Resume here

> Continue implementation in `packages/contracts/src/agent.ts`,
> `packages/server/src/domains/agent/**`, `packages/client/src/**`. No worker agents; only review
> agents later. Keep other uncommitted docs untouched.
