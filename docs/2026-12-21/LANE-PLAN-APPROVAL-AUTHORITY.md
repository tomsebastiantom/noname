# Lane plan — approval authority + draft review

**Run:** `2026-12-21-approval-authority`
**Spec of record:** [RFC-APPROVAL-AUTHORITY-AND-DRAFT-REVIEW.md](./RFC-APPROVAL-AUTHORITY-AND-DRAFT-REVIEW.md)
**Backlog:** [RFC-BACKLOG-APPROVAL-AUTHORITY.md](./RFC-BACKLOG-APPROVAL-AUTHORITY.md)
**Base:** origin/main after the RFC/plan commit (push before basing lanes)

## Grouping

- **AR-AA1 (lane L79)** runs first and owns shared vocabulary: contracts, agent server approval
  model/ports/adapters/routes/storage, migration 0020, trace wiring, agent-eval corpus update.
  No UI lane runs while AA1 is open because both would edit the agent contracts and client
  approval actions; route/table vocabulary must be one writer.
- **AR-AA2 (lane L80)** starts only after AA1 is merged (and main pushed) and owns the UI surfaces,
  client actions, browser-facing flows, removal of old per-tool approval UI and the transitional
  adapter.
- **W-AA** is coordinator-only after both merges: migrations, full gates, build, live stack walk
  (starter + restricted reviewer + guarded effect + trace/ClickHouse), acceptance matrix/closure.

## AR-AA1 brief — backend authority, effect approvals, draft review APIs

Read the RFC (especially I1–I8, §5–§8, §11), `docs/AGENT-OPERATING-CONTRACT.md`,
`packages/contracts/src/agent.ts` (`AGENT_TOOL_GUARDS`, `APPROVAL_GUARDED_TOOLS`,
route table), `domains/agent/task-review-guard.ts`, `agent/approvals`/`agent_approval` schema,
native loop/executor approval park, tool-approvals/tasks routes, draft routes/services/apply
permission, workflow agent step/trace wiring, bootstrap (≤985), agent-eval corpus.

ROOT CAUSE already measured: `generate*Draft` is `human_approval` and the executor parks on
allowlist before model/tool args; per-tool `(task,tool)` approvals have no `toolCallId`/`argsHash`
and each tool is a separate PUT/CAS; the user sees two approvals for one intent and another
approval at draft apply. Reviewer authority is `AGENT_MANAGE`/owner, tool-agnostic; apply is the
only draft-kind permission.

SCOPE: contracts + server agent approval/authority/effect policy + draft review APIs + migration
0020 + trace + agent-eval corpus/fixtures + tests. Do not change Mastra-removal/native loop
semantics except removing the pre-model allowlist approval park and adapting effect-call parking;
do not touch client UI (AA2), F1, B3, release eval/Evidence, or add a policy service.

FIX (must match RFC):
1. Effect policy: reads + `generate*Draft` proposals auto; `nango_trigger`, `patchLayoutDraft`,
   `updateDraftField` approval per concrete call; `publish` denied. Add callable per-call policy if
   needed; fail closed on uninspectable args. No pre-model `blockedApprovalTools` park; do not
   park on allowlist. Guarded effect calls are offered within the actor ceiling; approval only
   pauses the actual call after parsed args.
2. Authority ceiling invariant I1/I2: one resolver for offer and dispatch,
   actor permissions ∩ catalogue ∩ channel ∩ parent grant ∩ runtime policy; approvals/reviewers
   never write authority. Ensure converted legacy tools and capability-seam tools enforce it;
   permission loss/revocation narrows.
3. Approval request/items: migration `0020` (new request + item tables; migrate legacy rows;
   no dual write), item `tool_call_id` + canonical `args_hash` + bounded `args_preview` + effect;
   one request per park; decisions (approve/reject all or subset) in one transaction; one CAS
   resume when fully decided; reject -> model-visible typed denial; timeout/cancel expired/cancelled
   with no fabricated approval spans; duplicate/late decisions idempotent/409. Read/decision APIs
   per RFC §8.2 with per-viewer `canDecide`.
4. Draft review/apply: authority summary endpoint (`GET /api/agents/authority`), grouped run
   review (`GET /api/agents/runs/:runId/review` or equivalent contract agreed in RFC), batch apply
   checking review gate + per-kind permission before applying any, reviewer-attributed audit;
   request-review + reviewer queue endpoint; existing single draft approve/apply retained.
5. Trace: effect approval spans per item with item UUID/real provider toolCallId/decision/park→
   decision timing; one request-group span if supported by E1 types; no synthetic pre-model
   toolCallIds; trace failures observational. Remove/defer obsolete synthetic path.
6. Transitional adapter: keep `PUT /api/agents/tasks/:id/tool-approvals` for one tool as a thin
   adapter to the new request/item mechanism with the old response shape so the current client
   stays green until AA2; it must not restore proposal approvals or a second policy. Mark it
   deprecated/remove in AA2; tests assert the adapter uses the same request/CAS.
7. Contracts/evals: update `agentRouteTable`/response schemas, types, guard tests; recast
   proposal-approval cases in `agent-eval` corpus to real effects/draft review; bump suite version
   (likely 1.3.0); fixture golden stays green; live smoke can be re-run if credentials available
   but AA2/coordinator owns final live walk.

TESTS: parent-failing tests for proposal auto/no pre-park, effect per-call approval with
toolCallId/argsHash, batch request single resume, reject/approval/turn/timeout, duplicate/late/CAS,
no authority widening (admin approves but starter lacks effect -> not offered/denied), reviewer
gate/permission projection, draft batch apply permissions/audit, request-review queue, trace spans
and no duplicate, legacy adapter parity. Run scoped vitest/typecheck/biome/guards; DB-gated tests
via embedded Postgres if shared unavailable. No full-repo verify/build/full test in the lane.

LEDGER: `docs/progress/L79.md` with root cause, decisions/alternatives (effect classes, request
model, transitional adapter), migration, tests/exit codes, residuals, coordinator commands.

## AR-AA2 brief — UI for authority, draft review and effect approvals

Read RFC (§8–§9), AA1 contract/DTOs, current client agent/draft/review/approval actions and
components, `noname-dev`/`noname-test` conventions, `docs/AGENT-OPERATING-CONTRACT.md`.

SCOPE: `packages/client/src/**` agent/draft/review/editor surfaces + client action modules/tests;
user-facing copy/labels; no server changes (report contract bugs to coordinator). Remove old
`recordAgentToolApproval`/per-tool approval UI and transitional route usage; keep effect approvals
only via new requests.

FIX:
- Main dashboard entry (RFC §9.0): add the **Create with AI** launcher card at the top of `/admin`
  (above "What needs attention") with the quick action "Build a landing page" for `site_builder`,
  the authority line, and a permission-filtered "Drafts to review" count/link. Add a real
  deep-link composer route `/admin/agents/create` and a run workspace route
  `/admin/agents/runs/:runId` in the admin manifest; keep Agent settings as inventory/policy and
  the existing review route as the queue. The right-panel editor chat stays contextual editing,
  not the new-page creation entry. If the user cannot run an agent, render the disabled reason
  (and review link if eligible) rather than an empty card.
- Start/authority line from server authority endpoint; disabled start with server reason when no
  proposal path; no per-tool checkboxes; optional "Generate drafts" vs "Generate + request review".
- Run timeline: no proposal approval stops; grouped Effect approval card with per-item args/labels,
  Approve all/Reject all/subset, permission-gated buttons, one request/one resume, disabled +
  request-review when viewer lacks permission.
- Drafts ready: grouped by run; preview/diff/target/validation; permission-aware Approve & apply /
  Approve only / Reject; bulk Approve all & apply only for applyable drafts; authority line
  `You can apply: Layout ✓ Content ✗ (needs …)`; Request review/status; reviewer queue filtered by
  permission; admin/owner without kind permission cannot apply and is told who is needed.
- Notifications/copy: "Drafts ready for review", "Review requested", "Effect approval needed";
  never raw tool names as primary labels; no approval-needed for proposal generation.
- Component/integration tests for all states in RFC §9.5; update client tests that used old
  approval actions; browser walk as coordinator after merge (no own stack in lane).

GATES: client typecheck, scoped client tests, biome, guards. No full-repo gates/stack/browser in
lane. LEDGER `docs/progress/L80.md` with screens/states/copy, contract findings, tests, residuals.
