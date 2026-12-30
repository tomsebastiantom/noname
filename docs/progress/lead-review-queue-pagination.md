# lead-review-queue-pagination — L134 residual: review queue cap and exact counts

**State:** verified; SQL classification/counts implemented, TypeScript backlog classifier removed completely; live walk passed
**Branch / verified code SHA:** `main`; review-queue code commits `2f853938`, `1ea71143`, `212c9495`, `e82acba4`, `14036e1b`, `89c34908` (live walk at `89c34908`, stack gen 55; this ledger/ADR commit follows). Other lanes' commits are interleaved on main and left untouched.
**Base:** `f2c1651b` (pre-task code for the original queue cap)
**Wave:** owner-requested L134 residual fix (solo lead run; reviews only delegated)
**Owns:** agent review queue contract/server/client/catalog/layout-defaults/seeding files, `docs/2026-12-30/REVIEW-QUEUE-PAGINATION.md`, this file
**Updated:** 2026-12-30T17:05:00Z

## Done

- **Root cause closed.** The old route called `listOpenReviewRequests(orgId, 50)`, projected only
  those rows and derived counts from them. The queue was capped at 50 and the top-bar/landing
  count was page-local. The old bounded path and `{reviews, counts}` wire shape are deleted; every
  caller/test is updated in the same change.
- **Final shape — one SQL classification projection.** `reviewQueueClassificationCte` in
  `packages/server/src/domains/agent/adapters/postgres.ts` classifies viewer visibility
  (`agent:manage` OR registered-agent owner OR human run starter), excludes missing runs/no-open-draft
  requests (resolved in substance), and assigns needs/ready/waiting in SQL from selected drafts and the
  allowed draft kinds derived from `AGENT_DRAFT_KINDS` + `draftService.permissionFor` + viewer grants.
  - `listReviewQueuePage(scope, page)` applies the raw-column keyset
    `(r.requested_at, r.id) < ((pos::timestamp AT TIME ZONE 'UTC'), id::uuid)` in the base CTE,
    orders `requestedAt DESC, id DESC`, returns at most `limit + 1` visible classified rows.
  - `countReviewQueueSections(scope)` aggregates the same CTE with SQL `FILTER` counts, returning
    only the four counts; no candidate rows reach the API process and no full task/draft projection
    or diff is computed for counts.
  - **The TypeScript backlog classifier/scanner (`classifyReviewQueueCandidate`,
    `createReviewQueueScanner`, `countReviewQueue`, `listReviewQueueCandidates`,
    `AgentReviewQueueCandidate`) is deleted.** No dual path, legacy shim or fallback remains.
- **Wire contract:** `GET /api/agents/reviews` strict shared cursor page (`items`, `nextCursor`; query
  default limit 50/max 100; offset/unknown fields refused; cursor bound to viewer); new
  `GET /api/agents/reviews/counts` whole-queue counts.
- **Page route:** confirms full task/selected drafts in SQL keyset order via nullable
  `taskStorage.findById` + `draftService.listAllForTask`, refills across SQL batches until `limit + 1`
  confirmed rows or end, then `pageFromRows` chooses returned rows/cursor boundary (no post-pagination
  drops). Diff/validation/provenance projection runs only for returned page rows, and per-draft
  review+validate plus per-row projection use bounded concurrency (8 workers) so a 50-row page does not
  serialize 100+ remote reads past the edge budget. Whole-queue section badges and top-bar/landing counts
  never use page-local row counts.
- **Client:** `fetchAgentReviewQueue({limit,cursor,signal})` parses the standard page; `ActionPager`/
  `CursorPager` own cursor history/stale discard; `previousAgentReviewQueuePage`/`nextAgentReviewQueuePage`
  added to action registry/catalog; `PagerButtons` shows Previous/Next (also on empty later page);
  `useAdminWorkQueueCounts` and Admin Home (`agent_reviews`) read `fetchAgentReviewQueueCounts().actionable`.
  Labels/catalog/layout-defaults updated; old `agent_drafts` landing count removed.
- **Docs/seed:** dated decision + evidence `docs/2026-12-30/REVIEW-QUEUE-PAGINATION.md`; fresh reset+seed
  published `admin_agents_review` and `admin_home` rev 2 (all 35 panels/46 routes), giving the nested
  `itemLabels.agent_reviews` and flat pager labels.
- **Live walk (final SQL code):** fresh reset/seed gen 54 -> 55 open requests (53 needs + 2 ready) -> stack
  gen 55 at SHA `89c34908`; `/admin` landing and top bar both showed **55**; review page first page showed
  **50 rows (1–50)** with headings **53 / 0 / 2**, Previous disabled/Next enabled; Next showed **5 rows
  (51–55)** same headings; Previous restored **50 rows**; fixtures removed with `--cleanup`.

## Review record

- Standards + Spec initial review (`2f853938`) findings fixed in `1ea71143`/`212c9495`.
- User then required removing the TypeScript whole-backlog scan and using one SQL setup (pre-prod, no
  legacy). Delta `e82acba4`: Spec PASS; Standards PASS on code delta with P3 notes (stale comment + DB
  parity test) — fixed in `14036e1b`; concurrency improvement for the 50-row page live timeout in
  `89c34908` (delta code reviewed before concurrency; route/typecheck/tests rerun after).
- SQL/TypeScript visibility parity is pinned in `approvals.integration.test.ts` (SQL `canReview` vs
  `canReviewAgentDraft` for owner/admin/starter/stranger).
- Parent-red: original new-test red against parent implementation **64 fail / 70 pass / 1 error**;
  final SQL-delta red (server route + guard + real-DB integration against pre-SQL route/ports)
  **20 fail / 32 pass**, exit 1 (`.dsh/scratch/lead-review-queue/parent-red-sql.txt`).

## Gates

| Gate | Command | Exit | Evidence |
|---|---|---|---|
| SQL integration | `bun test packages/server/src/domains/agent/approvals.integration.test.ts --timeout=30000` | 0 | 10 pass / 0 fail; classification owner/admin/starter/stranger/allowed-kind matrix, SQL keyset ties, SQL-vs-guard parity |
| Route suite | `bun test packages/server/src/domains/agent/http/routes/review-routes.test.ts --timeout=15000` | 0 | 37 pass / 0 fail |
| Guard tests | `bun test packages/server/src/domains/agent/task-review-guard.test.ts --timeout=15000` | 0 | pass (included in 42 route+guard run) |
| Full client suite | `bun test packages/client/src --timeout=15000` | 0 | 1823 pass / 0 fail across 252 files (client unchanged after this run except no client changes in SQL commits) |
| Agent-domain server suite | `bun test packages/server/src/domains/agent --timeout=15000` | 0 | 775 pass / 2 skip / 0 fail across 96 files |
| Contracts | `bun run check:contracts` | 0 | routes 464, responders 442, validated 371, 71 unvalidated baseline |
| Typecheck | `bun run --filter @noname/contracts --filter @noname/server --filter @noname/catalog --filter @noname/layout-defaults --filter @noname/seeding --filter @noname/client typecheck` | 0 | contracts 88, catalog 99, layout 134, server 1252, client 879, seeding 444 files |
| Lint / format (task files) | `bun lint --no-script <task files>`; `bun fmt --no-script --check <task files>` | 0 | no problems / all 26 task files formatted |
| EXPLAIN | rolled-back 5000-row `EXPLAIN` scripts `.dsh/scratch/explain-review-sql.ts` | 0 | page: `Index Scan using agent_review_requests_org_status_requested_idx` with raw row comparison in `Index Cond`, plus `agent_drafts_org_task_created_id_idx`; counts: single SQL Aggregate |
| Fresh reset+seed | `bun run env reset --yes --owner lead --run 2026-12-26-admin-ux-rollout` | 0 | gen 54 @ `f45f4984`; 35 panels/46 routes rev 2; credential-audit warning noted in ADR |
| Live walk | DSH sidebar browser, gen 55 @ `89c34908` | — | landing/top bar 55; page 50 rows 53/0/2; Next 5 rows 51–55; Previous 50 rows; first page no edge timeout after concurrent projection; fixtures cleaned |

## Residuals / risk

- Counts are exact and aggregated in SQL, but the aggregate still inspects the org's open review requests
  and selected drafts in the database (unavoidable for exact viewer-specific counts); it returns only four
  numbers and no rows to the API. The page read is keyset-bounded. A future projection table could make
  counts O(1) if needed.
- Page rows still load full drafts/diffs/validation for the returned page (50 default), now bounded-concurrent;
  live first page loads within the browser wait and no longer trips the 30s edge budget. A selected-row-only
  projection is a separate optimization if page weight becomes an issue.
- Admin Home's item changed from draft-row count to exact actionable review-request count; old `agent_drafts`
  label key replaced by `agent_reviews` (nested `itemLabels` requires fresh reset, which was run).
- No full `bun run verify` / `bun run build` was run for this owner-requested residual; full client suite,
  agent-domain server suite, real-DB integration, route/guard tests, contracts, typecheck, lint/format were
  run. No push was performed; local main contains other lanes' commits ahead of `origin/main` and the primary
  checkout's unrelated uncommitted README/doc changes were left untouched.

## Resume here

> Verified code is `89c34908` (included in current main; later commits are other lanes' docs/code). Stack is
> running at generation 55 / SHA `89c34908` with those lanes' subsequent commits not yet restarted into it;
> DB is seeded and fixtures removed. Next action: hand the owner this verified fix; push only with owner
> instruction because other lanes' commits are interleaved ahead of origin/main. Start at
> `packages/server/src/domains/agent/adapters/postgres.ts` `reviewQueueClassificationCte` and
> `docs/2026-12-30/REVIEW-QUEUE-PAGINATION.md`.
