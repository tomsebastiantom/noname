# Review queue pagination and whole-queue counts (2026-12-30)

**Status:** accepted; implements the L134 residual fix.
**Wire change:** `GET /api/agents/reviews` is a strict cursor page; `GET /api/agents/reviews/counts` is new.
**Seed change:** `AgentReviewQueue` gains required `previousLabel`/`nextLabel`; the Admin Home attention label
key changes from `agent_drafts` to `agent_reviews` with copy matching the request count.

## Root cause

`packages/server/src/domains/agent/http/routes/review.ts` called
`taskStorage.listOpenReviewRequests(orgId, 50)`, then projected only those rows and derived `counts` from
the same truncated set. The queue was invisible beyond row 50 and the top-bar/landing count was the count
of the first page, not the viewer's actionable backlog. The same route also loaded full task/draft
projections (including live diff/validation work) before applying the viewer's visibility gates and section
rules. The repo already had the shared pagination contract, encrypted cursor codec, `pageFromRows`,
`CursorPager`/`ActionPager` and `PagerButtons`; the review queue was the remaining hand-rolled bounded read.

## Decision

1. **Page in SQL, classify in one TypeScript helper.** `AgentTaskStorage.listReviewQueueCandidates(orgId, page)`
   applies the `(requested_at AT TIME ZONE 'UTC', id) < (position)` keyset predicate in the
   `agent_review_requests_org_status_requested_idx` order (`requestedAt DESC, id DESC`) and fetches at most
   `limit + 1` lightweight candidates (open request + run gate facts + selected draft kind/status; no full
   task/draft DTOs, no diffs). The route scans SQL keyset batches only until it has enough
   viewer-visible candidates; hidden or resolved-in-substance rows advance the scan position without
   filling a page or leaking into counts. The cursor position is the exact UTC microsecond
   `requested_at` literal plus request id, bound to the viewer and the fixed sort.
2. **Confirm rows before choosing the page.** The page route reads full task/selected drafts only for
   candidate rows in order, skips a row that became terminal/lost its run before projection, and keeps
   scanning until it confirms `limit + 1` rows or reaches the end. `pageFromRows` then chooses the
   returned page and `nextCursor` from confirmed rows, so no post-pagination drop can shorten a page or
   move the cursor past a row that was not returned. Diff/validation/provenance projection runs only for
   the returned page's rows.
3. **Counts are a separate whole-queue read.** `GET /api/agents/reviews/counts` scans the same lightweight
   candidate batches to count every viewer-visible open request by section. This is deliberately O(open
   backlog) in lightweight rows, but never loads full task/draft projections or computes diffs; it is the
   recorded exception to the page's bounded scan and is the single source for the top bar, Admin Home
   landing attention item and queue section badges. Counts are never page-local.
4. **One review/apply rule.** `canReviewAgentWork` in `task-review-guard.ts` is shared by the async
   registry-backed review checks and the queue classifier; `canApplyDraftKind` and `isOpenDraftStatus`
   are shared by the classifier and the per-draft `canApply`/`canApplyAll` projection.
5. **Client uses the existing pager.** `fetchAgentReviewQueue({limit,cursor,signal})` parses the standard
   page; `ActionPager`/`CursorPager` own cursor history and stale-response discard;
   `previousAgentReviewQueuePage`/`nextAgentReviewQueuePage` navigate; `PagerButtons` renders Previous/Next
   even when a later page is empty; the top-bar hook and Admin Home attention item read
   `fetchAgentReviewQueueCounts().actionable`. The old `{reviews, counts}` shape and
   `listOpenReviewRequests` are deleted, with every caller/test updated in the same change.

## Precedent and alternatives

- **Precedent:** the forms submission list (`formSubmissionPageSchema`) is a standard cursor page with
  whole-form counts beside it; its comments state counts are never the filtered page. Flags use a separate
  count read for list chrome (`GET .../count`) while the list stays a cursor page. The converted agent
  task/draft/registry/kill-switch lists all apply the keyset predicate in SQL and call `pageFromRows`;
  this change follows that pattern, including the encrypted viewer-bound cursor.
- **Rejected — single combined page + counts response:** the top bar would download page rows and diffs
  for one number, and every page navigation would recompute the whole-backlog counts.
- **Rejected — raise the cap / load all open rows in the route:** hides the scaling defect in one read
  and still loads full projections for the backlog.
- **Rejected — SQL-side viewer/section classification in a view:** duplicates review/apply authority rules
  in SQL and can drift from the draft service permission mapping; the lightweight candidate port keeps one
  TypeScript classifier while keeping the page query bounded in SQL.
- **Residual risk:** the counts endpoint is exact but linear in open review requests per read; its rows are
  lightweight and the page read itself is keyset-bounded. A future SQL aggregate can replace it without
  changing the wire shape. Admin Home's previous draft-row counter (capped at 100 per status with `+`) is
  replaced by the exact actionable review-request count so the landing item matches the top bar and the
  destination queue.
