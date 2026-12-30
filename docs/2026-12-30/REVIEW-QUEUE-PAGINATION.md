# Review queue pagination and whole-queue counts (2026-12-30)

**Status:** accepted; implements the L134 residual fix with one SQL classification projection (no
TypeScript backlog classifier remains).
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

The first implementation kept a TypeScript classifier/scanner over lightweight candidates. That was a
shortcut: every page/counts read still walked the open backlog in the API process. The final shape deletes
that path completely (pre-production, no legacy/dual path): one SQL CTE classifies the queue, the page query
selects a keyset page from it, and the counts query aggregates the same CTE in SQL.

## Decision

1. **One SQL classification projection.** `reviewQueueClassificationCte` in
   `packages/server/src/domains/agent/adapters/postgres.ts` derives viewer visibility
   (`agent:manage` OR registered-agent owner OR human run starter), excludes missing runs and requests
   with no open selected drafts (all-terminal = resolved in substance), and assigns
   `needs_my_review` / `ready_to_apply` / `waiting_on_someone_else`. Allowed draft kinds are the
   draft-service permission mapping filtered by the viewer's grants (`AGENT_DRAFT_KINDS` +
   `canApplyDraftKind`), so the section rule and per-draft `canApply` share one kind→permission mapping.
   The raw-column keyset `(r.requested_at, r.id) < ((pos::timestamp AT TIME ZONE 'UTC'), id::uuid)` is
   applied in the base request scan, before the lateral draft aggregate; the page query orders
   `requested_at DESC, id DESC` and returns at most `limit + 1` visible classified entries.
2. **Counts aggregate the same CTE in SQL.** `countReviewQueueSections` runs one SQL `FILTER` aggregate
   over `classified` and returns only the four counts. No candidate rows are transferred to or scanned
   in TypeScript; no full task/draft DTO or diff is loaded. The top bar, Admin Home landing item and
   section badges use this whole-queue count, never a page-local value.
3. **Confirm rows before choosing the page.** The page route asks SQL for visible rows in order, confirms
   the full task + selected drafts for each (`taskStorage.findById` nullable + `draftService.listAllForTask`),
   skips a row that became terminal/lost its run, and advances the SQL keyset position until it confirms
   `limit + 1` rows or reaches the end. `pageFromRows` then chooses the returned page and `nextCursor`
   from confirmed rows, so no post-pagination drop can shorten a page or move the cursor past a returned
   row. Diff/validation/provenance projection runs only for returned page rows and is bounded-concurrent
   (8 workers) so a 50-row page does not serialize 100+ remote reads past the edge budget.
4. **Client uses the existing pager.** `fetchAgentReviewQueue({limit,cursor,signal})` parses the standard
   page; `ActionPager`/`CursorPager` own cursor history and stale-response discard;
   `previousAgentReviewQueuePage`/`nextAgentReviewQueuePage` navigate; `PagerButtons` renders Previous/Next
   even when a later page is empty; the top-bar hook and Admin Home attention item read
   `fetchAgentReviewQueueCounts().actionable`. The old `{reviews, counts}` shape,
   `listOpenReviewRequests`, `listReviewQueueCandidates`, the TypeScript classifier and scanner are deleted,
   with every caller/test updated in the same change.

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
- **Rejected — keep the TypeScript whole-backlog classifier/scanner (first pass):** it keeps two
  classification paths and still walks every open request in the API process. The single SQL CTE is the
  chosen pre-production shape; no TypeScript fallback remains.
- **Residual/known tradeoff:** the counts query is still an aggregate over the org's open review requests
  and their selected drafts in the database (the count is exact, so it must inspect them), but it returns
  four numbers and uses the `agent_review_requests_org_status_requested_idx` / `agent_drafts_org_task_*`
  indexes; the page query is bounded by keyset + limit. A future projection table could make counts O(1)
  if the backlog becomes very large; it is not a compatibility path and no wire change is needed. Admin
  Home's previous draft-row counter (capped at 100 per status with `+`) is replaced by the exact actionable
  review-request count so the landing item matches the top bar and destination queue.

## Evidence (2026-12-30)

- **Fresh reset + seed:** `bun run env reset --yes --owner lead --run 2026-12-26-admin-ux-rollout`
  completed twice during this work; the final reset ran at stack generation 54 on `f45f4984` (which
  contains the SQL code commit) and published all 35 panels / 46 routes at revision 2, including
  `admin_agents_review` (queue pager labels) and `admin_home` (nested `agent_reviews` label). The
  platform-accounts step logged the non-blocking credential-audit warning
  (`service-account token exchange failed: 400 invalid assertion`); demo/admin registry/language seeds
  completed.
- **Live walk on the final SQL code** (`freshReset: true`, fixture RQ-PAG-55, 55 open requests =
  53 needs_my_review + 2 ready_to_apply for `admin@zitadel.localhost`, stack generation 55 at SHA
  `89c34908` after restart, then code unchanged except comment/test commit):
  - `/admin` landing attention item and top bar both showed `55`.
  - `/admin/settings/agents/review` first page showed 50 rows (Queue pagination row 1–50), headings
    `Needs my review 53`, `Waiting on someone else 0`, `Ready to apply 2`; Previous disabled, Next enabled.
  - Next loaded 5 rows (row 51–55), same whole-queue headings, Previous enabled, Next disabled.
  - Previous replayed `/api/agents/reviews` (no cursor) and restored rows 1–50 with Previous disabled,
    Next enabled. The fixture was removed with `--cleanup`.
- **Query plans (rolled-back 5000-row dataset):** the page query chose
  `Index Scan using agent_review_requests_org_status_requested_idx` with the raw row comparison in
  `Index Cond` (`org_id`, `status`, `ROW(requested_at, id) < ROW(pos::timestamp AT TIME ZONE 'UTC', id::uuid)`)
  and `agent_drafts_org_task_created_id_idx` for the selected-draft aggregate; the counts query is a single
  SQL `Aggregate` over the same classification (no rows returned to the API).
- **Tests:** SQL classification integration matrix (owner / admin / starter / stranger / allowed-kind
  subset) and equal-timestamp keyset 10 pass on the real DB; route suite 37 pass; full agent-domain server
  suite 775 pass / 2 skip; full client suite 1823 pass from the earlier commit (client unchanged since);
  affected-package typecheck/lint/format clean; parent-red evidence from the new tests against parent
  implementation is 64 fail / 70 pass / 1 error; `bun run check:contracts` exit 0 (routes 464,
  responders 442, validated 371, 71 unvalidated baseline).
