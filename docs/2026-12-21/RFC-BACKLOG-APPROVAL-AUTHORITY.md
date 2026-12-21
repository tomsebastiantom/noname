# Backlog — approval authority, effect approvals, draft review

**Run:** `2026-12-21-approval-authority`
**RFC:** [RFC-APPROVAL-AUTHORITY-AND-DRAFT-REVIEW.md](./RFC-APPROVAL-AUTHORITY-AND-DRAFT-REVIEW.md)
**Status vocabulary:** OPEN → BUILT (walk owed — W-AA) → VERIFIED; owner-only rows are marked explicitly.

| Row | Scope | Files / surfaces | Depends on | Status |
|---|---|---|---|---|
| RFC-AA | Accepted RFC for authority ceiling, proposal/effect split, grouped approvals and draft review UX | `docs/2026-12-21/RFC-APPROVAL-AUTHORITY-AND-DRAFT-REVIEW.md` | — | Accepted |
| **AR-AA1** | Backend: authority ceiling + policy (`generate*Draft` auto, effect-only guarded calls, no pre-model park); request/item approval model + migration; per-call `toolCallId`/`argsHash`; decision API with one CAS resume/idempotency; draft review read + batch apply + request-review + reviewer queue; authority summary API; trace approval spans with real call IDs; update contracts/tests/eval corpus; transitional old approval route wrapper | `packages/contracts/src/agent.ts` + related contracts, `packages/server/src/domains/agent/**`, `packages/server/src/domains/workflows/**` where trace/approval wiring is needed, `packages/server/drizzle/**`, `packages/server/src/bootstrap.ts` (≤985), `packages/server/src/domains/agent-eval/**` corpus/tests | RFC-AA | **BUILT (walk owed — W-AA); merged `fa1d7491` (tag `l79-merged`; code `83867559`, silent-catch fix `56663442`)** |
| **AR-AA2** | UI: main admin dashboard **Create with AI** launcher + deep-link `/admin/agents/create` composer with authority summary/can-cannot; dedicated `/admin/agents/runs/:runId` workspace; grouped draft review with preview/diff and permission-aware approve/apply; batch approve+apply; request review; grouped effect approval card; reviewer queue; remove pre-generation tool approval UI/actions and transitional route; component/action tests + browser walk | `packages/client/src/**` (admin dashboard/manifest, agents/drafts/reviews, editor agent surfaces), `packages/client/src/core/actions/**`, shared contract types from AA1 | AR-AA1 merged | OPEN (lane L80) |
| **W-AA** | Coordinator live walk: "Build a landing page" as permitted starter (no proposal approval stops, drafts → grouped review → apply), restricted reviewer (cannot apply, request review), admin/owner permission gating, guarded effect grouped approval (one resume), trace/ClickHouse approval spans with real `toolCallId`, no authority widening; full gates/build | merged main + shared infra + running stack | AR-AA1, AR-AA2 | OPEN |
| **AR-AA-NOTIFY** | Eligible-reviewer notification for request-review: add an `agent-review-requested` notification trigger/template + org-directory reviewer enumeration in the existing notifications seam and subscribe it to the `agent.review.requested` audit event; recipient resolution must not read authority/run refs | `packages/server/src/domains/notifications/**`, composition/notifications wiring, contract/seed template if required | AR-AA1, AR-AA2 | OPEN (owner: coordinator/AA2) |

## Rules

- No new policy service, no per-tool admin, no quorum, no auto-apply/auto-publish, no Mastra, no
  approval widening. Dev-only; no feature flag or second authority model. The old
  `PUT /tool-approvals` route may exist only as a thin transitional adapter during the two-lane
  delivery and is removed in AR-AA2.
- Every lane gets standards + spec/DDD review; coordinator merges sequentially and runs the full
  gates and live walk. Worktree pool: L61/L62 (reused, merged branches only).
- Progress ledgers: `docs/progress/L79.md`, `docs/progress/L80.md`; coordinator ledger:
  `docs/progress/coordinator.md`; walk: `docs/2026-12-21/WALK-AR-AA.md`.
