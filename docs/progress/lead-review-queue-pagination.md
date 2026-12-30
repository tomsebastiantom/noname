# lead-review-queue-pagination — L134 residual: review queue cap and exact counts

**State:** verified and committed; live walk passed on fresh reset/seed; review-fix delta reviewed (Spec PASS, Standards prior findings fixed; final delta of index predicate included)
**Branch / verified code SHA:** `main` @ `212c9495de8e77ba4f57c5230314394dd5c46cda` (implementation commits `2f853938`, `1ea71143`, `212c9495`; this ledger/ADR update follows as a docs commit)
**Base:** `f2c1651b` (parent of implementation; package code equals `3d17d2a3`)
**Wave:** owner-requested L134 residual fix (solo lead run; reviews only delegated)
**Owns:** agent review queue contract/server/client/catalog/layout-defaults/seeding files, `docs/2026-12-30/REVIEW-QUEUE-PAGINATION.md`, this file
**Updated:** 2026-12-30T16:05:00Z

## Done

- **Root cause closed.** The old route called `listOpenReviewRequests(orgId, 50)`, projected only
  those rows and derived counts from them. The queue was capped at 50 and the top-bar/landing count
  was page-local. The old bounded path and `{reviews, counts}` wire shape are deleted; every
  caller/test is updated in the same change.
- **Wire contract** (`packages/contracts/src/agent.ts`):
  `GET /api/agents/reviews` is a strict shared cursor page (`items`, `nextCursor`; query default
  limit 50/max 100; `offset`/unknown fields refused; `cursor` bound to viewer); new
  `GET /api/agents/reviews/counts` returns whole-queue per-section/actionable counts. No legacy
  fields or parallel shape.
- **Server** (`packages/server/src/domains/agent/**`):
  - `AgentTaskStorage.listReviewQueueCandidates(orgId, page)` applies the raw-column keyset
    `(requested_at, id) < (pos::timestamp AT TIME ZONE 'UTC', id::uuid)` in
    `requestedAt DESC, id DESC` order with `limit + 1` and returns only lightweight run-gate facts +
    selected draft kind/status (no full task/draft DTOs or diffs).
  - `createReviewQueueScanner` streams SQL keyset batches through one TypeScript classifier; hidden
    and resolved-in-substance rows are skipped by advancing the scan position without creating short
    pages. Counts route scans the same lightweight batches, never full projections.
  - Page route confirms full rows via `taskStorage.findById` + `draftService.listAllForTask` in
    order, refilling if a classified row became terminal/lost its run, until `limit + 1` confirmed
    rows or end; `pageFromRows` then chooses the returned page and cursor boundary. Full
    diff/validation/provenance projection runs only for returned page rows.
  - One shared review predicate (`canReviewAgentWork` in `task-review-guard.ts`, used by both async
    registry checks and the queue classifier) and shared draft predicates
    (`isOpenDraftStatus`/`canApplyDraftKind`).
- **Client**:
  - `fetchAgentReviewQueue({limit,cursor,signal})` parses the standard page;
    `fetchAgentReviewQueueCounts()` reads the counts route.
  - `agentReviewQueuePager` uses `ActionPager`/`CursorPager` for cursor history and stale-response
    discard; `previousAgentReviewQueuePage`/`nextAgentReviewQueuePage` actions added to the action
    registry and catalog schemas.
  - `AgentReviewQueue` shows Previous/Next via `PagerButtons` (also on an empty later page), section
    badges come only from whole-queue counts (no page-local fallback), and pager labels are in the
    label type/layout defaults/catalog schema.
  - Top-bar `useAdminWorkQueueCounts` and Admin Home attention item (`agent_reviews`, label
    "Draft reviews waiting") both read the exact actionable counts route; Admin Home's old bounded
    draft-row reads (`100+`) are deleted.
- **Docs/seed:** dated decision + evidence record `docs/2026-12-30/REVIEW-QUEUE-PAGINATION.md`;
  stale specs comment updated; fresh reset+seed published `admin_agents_review` rev 2 and
  `admin_home` rev 2 (fresh DB, so nested `itemLabels.agent_reviews` and queue pager labels are
  present).
- **Live walk:** fresh reset+seed simulated 55 open requests (53 needs + 2 ready) via
  `.dsh/scratch/lead-review-queue-fixtures.ts`; landing/top bar showed 55, queue first page showed
  50 rows with 53/0/2 headings, Next showed 5 rows (51–55), Previous returned to rows 1–50. Fixture
  removed with `--cleanup`.

## Review record

- Standards (initial `2f853938`): P1 in-memory pagination, P1 seed re-publication evidence, P2
  duplicated review/apply predicates, P2 stale ledger, P2 page-local badge fallback, P3
  tie-break/ADR. All fixed in `1ea71143`/`212c9495`/this ledger.
- Spec (initial `2f853938`): P1 landing count still bounded on Admin Home, P2 badge fallback, P2
  empty page pager disappears, P2 post-pagination drops, P3 tie-break/malformed cursor/docs. All
  fixed.
- Delta reviews on `1ea71143`: Spec PASS (no P0/P1/P2). Standards confirmed prior fixes, asked for
  fresh reset+seed evidence (done, generation 49) and index-friendly raw-column predicate (done in
  `212c9495`; EXPLAIN on a rolled-back 5000-row set chose
  `agent_review_requests_org_status_requested_idx` with the row comparison in `Index Cond`).
  Spec's minor dead-branch note fixed by using nullable `taskStorage.findById`.

## Decisions (summary; full options/precedent in the dated doc)

| Date | Decision | Options/precedent | Why |
|---|---|---|---|
| 2026-12-30 | Standard cursor page + separate counts read | Combined page+counts; raise cap; SQL section view | Keeps top bar cheap, page bounded in SQL, one TypeScript classifier; follows forms submission whole-form counts and flags count-read precedent |
| 2026-12-30 | Raw-column keyset predicate | Expression-wrapped timestamptz comparison | Uses `agent_review_requests_org_status_requested_idx` directly; EXPLAIN confirms Index Cond |
| 2026-12-30 | Confirm rows before page slice | Drop rows after `pageFromRows` | No short page or cursor jump on concurrent terminal transitions; page cursor boundary is the last returned row |
| 2026-12-30 | Shared predicates | Duplicate review/apply logic | Prevents `ready_to_apply` drifting from per-draft `canApply`/action flags |
| 2026-12-30 | Counts O(open backlog) lightweight scan | SQL aggregate | Exact viewer/section counts need gate/draft logic; keeps one source of truth; recorded residual risk, no full projections/diffs |

## Gates

| Gate | Command | Exit | Evidence |
|---|---|---|---|
| Focused contract/server/client | `bun test packages/contracts/src/agent.test.ts packages/server/src/domains/agent/http/routes/review-routes.test.ts packages/server/src/domains/agent/task-review-guard.test.ts packages/client/src/core/actions/agent-workspace.test.ts packages/client/src/core/actions/overview.test.ts packages/client/src/core/hooks/useAdminWorkQueueCounts.test.tsx packages/client/src/admin/components/agents/agent-surfaces.test.tsx packages/client/src/admin/agent-review-surface.test.ts --timeout=15000` | 0 | 158 pass / 0 fail (final before `212c9495`; route+guard+SQL integration rerun after) |
| Server route + guard (final) | `bun test packages/server/src/domains/agent/http/routes/review-routes.test.ts packages/server/src/domains/agent/task-review-guard.test.ts --timeout=15000` | 0 | 42 pass / 0 fail |
| Real DB integration | `bun test packages/server/src/domains/agent/approvals.integration.test.ts --timeout=30000` | 0 | 10 pass / 0 fail (incl. candidate fields, SQL equal-timestamp keyset) |
| Full client suite | `bun test packages/client/src --timeout=15000` | 0 | 1823 pass / 0 fail across 252 files |
| Agent-domain server suite | `bun test packages/server/src/domains/agent --timeout=15000` | 0 | 772 pass / 2 skip / 0 fail across 96 files (before final 2-line lookup/index tweak; route+integration+guard rerun after) |
| Parent-red | focused 7-file tests against parent implementation, tests kept | 1 | 64 fail / 70 pass / 1 error; `.dsh/scratch/lead-review-queue/parent-red.txt` |
| Contracts | `bun run check:contracts` | 0 | routes 464, responders 442, validated 371, 71 unvalidated baseline |
| Typecheck | `bun run --filter @noname/contracts --filter @noname/server --filter @noname/catalog --filter @noname/layout-defaults --filter @noname/seeding --filter @noname/client typecheck` | 0 | no errors (contracts 88, catalog 99, layout 134, server 1252, client 877, seeding 444 files) |
| Lint / format | `bun lint --no-script <changed>`; `bun fmt --no-script --check <changed>` | 0 | no problems / all 26 source files formatted |
| Fresh reset+seed | `bun run env reset --yes --owner lead --run 2026-12-26-admin-ux-rollout` | 0 | stack gen 49 @ `212c9495`; all panels/routes seeded; `admin_agents_review`/`admin_home` rev 2; credential-audit warning noted in ADR |
| Live walk | DSH sidebar browser on gen 49 @ `212c9495`, `freshReset: true` | — | landing/top bar 55; first page 50 rows, headings 53/0/2; Next -> 5 rows (51–55); Previous -> 50 rows; fixtures cleaned up |
| EXPLAIN | rolled-back 5000-row `EXPLAIN` (scratch scripts) | 0 | `Index Scan using agent_review_requests_org_status_requested_idx`, row comparison in Index Cond |

## Residuals / risk

- The counts read is exact but linear in open review requests per request; it loads only lightweight
  candidate rows (no task/draft full DTOs or diffs). A future SQL aggregate can replace it without a
  wire change. Recorded in the ADR.
- Page rendering still computes diff/validation/provenance for the returned page's rows (50 default).
  The live 55-row fixture's first page took ~25s through the full local stack; this is the pre-existing
  per-row projection cost now bounded to one page, not introduced by pagination. Next/Previous on the
  5-row page were fast (~0.4s). A first-paint optimization (project only the selected row) is a
  separate follow-up.
- Admin Home's item changed from draft-row count to exact actionable review-request count so it
  matches the top bar and queue destination; old `agent_drafts` label key is replaced by
  `agent_reviews` (`mergeMissingPanelStringProps` cannot merge nested `itemLabels`, hence fresh reset).
- No full `bun run verify` / `bun run build` was run for this owner-requested residual; full client
  suite, affected server suites/integration, typecheck, contracts, lint and format were run. No push
  was performed; local `main` also contains unrelated pre-existing L161/L162/L70/f2 docs commits ahead
  of `origin/main`, and the primary checkout has unrelated uncommitted docs left untouched.

## Resume here

> Verified code is `212c9495de8e77ba4f57c5230314394dd5c46cda`; primary working tree is `main` with this
> docs ledger/ADR commit on top. Stack is running at generation 49 @ `212c9495` (fixtures removed).
> Next action: hand the owner this verified fix; if pushing, do so only with the owner's instruction
> because local main contains unrelated commits ahead of origin/main. Do not re-open the L134 cap
> residual; do not edit another lane's progress file.
