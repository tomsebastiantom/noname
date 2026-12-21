# W-AR-WORKFLOW-LIVE — live two-agent workflow, approvals, budget and trace

**Date:** 2026-12-20 (stack: local API `:3300`, edge `:8787`, client `:5173` against shared Debian k3s infra; main `3928e347` + docs)
**Workflow:** `live-two-agent-walk` id `562927fb-5978-42dc-be71-8156e172e41c` (published v1; trigger `order.paid`)
**Run:** `786cdc8f-01b3-4593-aed0-ff0bfb0966f2` — `status=done`, `currentStep=null`, `stepCount=2`, no error
**Children:** `a85caf05-4524-5690-835c-8043b470bb94` (site_builder), `2af4ead3-e668-560c-811a-6296c4fa3bd7` (localization)
**Model:** real provider `openai/gpt-4o-mini` through the native gateway

## Flow observed (browser-session HTTP API against running stack)

1. Created and published workflow with steps `draft` (`kind: agent`, agentType `site_builder`, prompt
   "Build a landing page for a yoga studio named sycamore-yoga"), `translate` (`kind: agent`,
   agentType `localization`, prompt "Translate the about page into French"), `done` (`end`).
2. `POST /api/workflows/runs` → 200 run `786cdc8f…`, parent parked `waiting` at `draft`; child
   `a85caf05…` created and parked `awaiting_approval` with error "Awaiting approval for:
   generateLayoutDraft, generateContentDraft".
3. Human (admin) approved both tools via `PUT /api/agents/tasks/:id/tool-approvals` → 200 rows;
   child resumed, ran `readContentInventory`/`generateLayoutDraft`/`generateContentDraft` (tokens
   5780, model `openai/gpt-4o-mini`), **completed**; parent woke and advanced to `translate`.
4. Localization child `2af4ead3…` parked `awaiting_approval` for
   `generateTranslatedContentDraft`; approved → resumed, read inventory + proposed translation,
   **completed** (tokens 3815, model `openai/gpt-4o-mini`); parent advanced and **done**.
5. Draft outcome for the seeded demo data: layout draft `4b9e12e7-5e24-4570-8922-b580efce05c0`
   created; content proposal for type `product` returned `proposed:false, reason:invalid_output`
   (missing required `productId`/`price`), and localization's product translation returned
   `invalid_output` because product fields are not localizable. These are validation refusals (no
   live writes) for the demo tenant's product schema; the live golden eval (fixture tenant) still
   produces valid layout+content/translation drafts 2/2. Orchestration, parking, approval, wake and
   child completion worked end-to-end.

## Evidence from shared Postgres/ClickHouse

- `run_refs`: parent id 786cdc8f (`kind=workflow`, depth 0, root itself, channel internal); both
  children id above (`kind=agent`, depth 1, same root 786cdc8f, parent 786cdc8f). Effective caps are
  narrowed per agent type: site_builder has `documents.content.propose`/`documents.layout.propose`
  but not `documents.content.translate`; localization has `documents.content.translate` but not
  the propose caps; both subset of parent caps (intersection).
- `budget_envelopes`: shared parent envelope id `c71f547f-f590-42ec-a760-032677c73642`; parent
  envelope token limit 150000, spent **8151**; children each have `parent_envelope_id` =
  c71f547f…, site_builder spent **4336**, localization spent **3815** (sum = parent 8151;
  planner/gateway tokens; run totals include tool tokens separately, as recorded).
- `trace_observations` for trace `898ee7f93c6dd68c8889e6a23e947200`: **23 spans** across three runs
  (parent 4 spans: agent-step/wake; site_builder 10 spans; localization 9 spans), names include
  `agent`, `agent-step`, `agent-wake`, `iteration`, `model_attempt`, `tool_call` with real
  start/end times from 19:49:39 to 19:53:23 UTC. Approval spans and a workflow run-level root span
  are still the documented deferrals; parent step/wake and child run/loop/tool spans are present.

## What this closes / what remains

- Closes the live two-different-typed-agents-in-one-workflow walk: native agents, capability
  tools, child grant intersection, shared budget envelope + child reservations, park/wake,
  human approval/resume, trace tree (excluding deferred approval/run-root spans).
- Remaining: approval spans (need approvalId+toolCallId bridge) and a workflow run-level trace
  span; live chain apply-then-translate remains fixture-only; demo tenant product-draft
  validation gaps noted above; F1 SLO tuning (SLO-F1-4 fail, SLO-F1-1 unstable) and final closure
  gates.

## AR-T1 follow-up (lane L78 — implemented, live re-check owed)

- **Workflow run root span:** one persisted `run` span (name `workflow`) per workflow run, started
  on the first tick and closed exactly once on the terminal transition by the writer that won the
  conditional terminal UPDATE (done / failed / cancelled; a runner finish racing an operator
  cancel emits one span, and terminal rows no longer carry the open `__trace.spanRef`). No trace
  store -> no span.
- **Approval spans on this live walk:** the two-agent walk's first child park is the **pre-model**
  guarded-tool park, which happens before any model call; there is no provider `toolCallId` yet.
  Those approval spans therefore carry the explicit marker `synthetic:pre-model:<toolName>` with
  `metadata.toolCallIdKind = "synthetic_pre_model"` (never a fabricated provider id). The **loop**
  approval park path (`approvalRequired.toolCalls`) persists the provider's real `toolCallId`s and
  is covered by fixtures/mocked-loop tests; the coordinator's live re-check should expect synthetic
  markers for the pre-model parks it observes.
- **Decision spans:** emitted for every decision whose tool is in the persisted
  `output.__approvalPark`, with the real `agent_approvals.id`, decision approved/rejected,
  park-to-decision duration and the task's run/workflow trace context. Emission is idempotent per
  decision row (duplicate replacements and CAS no-ops emit nothing) and does not block the enqueue
  or response. Two tools approved from one park emit two spans without needing a second park.
- **Boundaries:** expired/timed-out approval waits have no approval row and E1 requires a UUID
  `approvalId`, so no `expired` span is emitted (documented boundary). For a top-level task (no
  `__workflowTrace`) a pre-model approval span is a root span because that execution has no run
  span; the loop path shares one execution trace with its run span. Nested workflow runs still get
  their own root trace. The ClickHouse re-check of the parent `run` span and approval spans is
  still owed after merge; this document records the earlier live walk without them.

## AR-T1 live re-check — 2026-12-21 (merged main `c963e3d7`)

After the Debian host returned, restarted the merged stack (`pnpm dev:stack` ready 33.3s) and
started the same published workflow again: run `f90c8210-8162-47aa-aa7f-02a231e95063`
(`status=done`, `stepCount=2`). Children: site_builder `fefb7794-19f6-58f5-9158-21d68e886bcb`
(completed, 6,283 tokens, `openai/gpt-4o-mini`) and localization
`227a206a-6c06-53a6-8fc4-58c70ee46bc2` (completed, 11,412 tokens, same model). Approvals were
recorded via `PUT /api/agents/tasks/:id/tool-approvals` (both site_builder guarded tools approved
from one park; localization's translated-draft tool approved after its park); the first approval
PUT for localization hit a transient shared-infra ECONNRESET/timeout right after host wake and
was retried successfully; no code change was made.

Shared ClickHouse trace `18d05f1c65b772b62e3239b8915a6eda` (all one tree):

- **36 spans total, 3 `run` spans, 3 `approval` spans** across parent + two agents.
- Parent root `run` span `name=workflow`: started `2026-12-21 13:26:33.973`, ended
  `13:29:12.441`, `duration_ms=158468`, `parent_span_id=null`, status ok.
- Approval spans (all mapped to the child `run` span as parent, traceId matches):
  - site_builder `c22e2f4b-ed35-428d-b67e-43c37cd2b208` — `generateLayoutDraft`,
    `synthetic:pre-model:generateLayoutDraft`, decision approved, duration 25,037 ms;
  - site_builder `0d3f79db-61cc-4d22-9cf2-85f6b994f806` — `generateContentDraft`,
    `synthetic:pre-model:generateContentDraft`, approved, 24,953 ms;
  - localization `b83bd36b-0828-452b-967f-527351927b43` — `generateTranslatedContentDraft`,
    `synthetic:pre-model:generateTranslatedContentDraft`, approved, 44,802 ms.
- Child run/model/tool spans (`run` agent, `iteration`, `model_attempt`, `tool_call`) are present
  under the agent step spans; the earlier deferred gaps (parent root span and approval spans) are
  now closed in the live trace. Pre-model toolCallIds remain the explicit synthetic markers
  documented above; timeout-expired approval spans and concurrent/top-level boundaries remain as
  recorded residuals.
