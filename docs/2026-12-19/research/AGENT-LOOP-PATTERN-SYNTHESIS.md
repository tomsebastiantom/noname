# Stage 0 synthesis — patterns for workstreams C and D

**Status:** **finalized decisions, 2026-12-19.** Research complete; C-1 to C-11 and D-1 to D-8 are
the accepted design baseline for workstreams C and D. Planning only; no production code.
**Consumes:** [ts-agent-loops.md](./ts-agent-loops.md) (R1), [agent-patterns-typed-multi.md](./agent-patterns-typed-multi.md) (R2), [workflow-agent-step-patterns.md](./workflow-agent-step-patterns.md) (R3).
**Brief:** [STAGE-0-AGENT-LOOP-RESEARCH-BRIEF.md](../STAGE-0-AGENT-LOOP-RESEARCH-BRIEF.md).
**Plan:** [AGENTIC-RUNTIME-BUILD-PLAN.md](../AGENTIC-RUNTIME-BUILD-PLAN.md) — workstream C (model gateway + native loop) and D (workflow `agent` step, wake, approval, trace).

C and D implementation lanes must cite the pattern IDs and test IDs below (or the source
research note) in their task/PR. The full reasoning, source links and line references live in the
three research notes; this document is the decision record and acceptance index.

## Versions read (pinned; details and commits in the three notes)

- **R1:** Mastra `@mastra/core@1.91.0` @ `654721f9` (Apache-2.0); OpenAI Agents SDK TS `@openai/agents@0.24.0` @ `3f3d0a68` (MIT); Vercel AI SDK `ai@7.1.15` @ `2c0eaadd` (Apache-2.0); LangGraph.js `@langchain/langgraph@1.8.1` @ `1ceacb84` (MIT).
- **R2:** Microsoft Agent Framework `python-1.29.0` (MIT); PydanticAI `v2.83.0` @ `673c8b24` (MIT); AG2 `v1.4.4` @ `958b34a` (Apache-2.0); CrewAI `1.15.54` (MIT); LlamaIndex Workflows `2.26.1` (MIT); Google ADK `v2.17.1` (Apache-2.0). AutoGen is archived — not used.
- **R3:** LangGraph 1.3.5 (`interrupt`/resume, Python reference; JS covered in R1); Temporal server v1.33.0 / TS SDK v1.28.0; Conductor OSS v3.34.12 (Apache-2.0); Windmill v1.917.0 (**AGPL/enterprise — docs-only, no code reuse**); Inngest JS 4.28.1 (server SSPL-1.0; SDK licence not verified).

Nothing was run against a live model; all behaviours are source/doc claims and must be proven by our tests.
Gaps/unverified items remain in each note's last section; none blocks C/D design.

## Adopted decisions — C (native loop + model gateway)

| ID | Decision | Source pattern(s) | Lands in | Acceptance tests |
|---|---|---|---|---|
| C-1 | **One pure loop**: call model → validate tool calls → run the batch (bounded; parallel only when safe) → append results → decide once whether to continue. One iteration = one model call + its tool batch. Re-entry/failed model attempts do not consume a step. | Mastra iteration pipeline; OpenAI turn loop; AI SDK ToolLoopAgent; LangGraph agent/tools graph | `AgentLoop` | R1 A1-A2, A5; R2-T30 |
| C-2 | **Explicit stop-cause enum** separate from provider finish reason: `model_finished, max_steps, stop_condition, budget_exhausted, cancelled, approval_required, failed, invalid_output`. Timeout is a failure distinct from caller abort; zero-output non-terminal finish is terminal (no spin to max). | Mastra stop causes; AI SDK `stoppedBy`; OpenAI maxTurns; R2 A5 | loop result + run status | R1 A3-A9; R2-T14, T21 |
| C-3 | **Tool errors are model-visible results** for invalid args, unknown/hidden tool, execution error, output validation failure, approval rejection — fixed/redacted message by default, only offered tools listed. **Authorization/policy denials are not tool results**: policy deny returns payload-free error and continues; grant/revocation failures abort the run. Abort is not a tool failure. | Mastra error-result taxonomy; OpenAI error formatters; AI SDK `tool-error`; LangGraph error ToolMessage; R2 A4/A11 | tool dispatch adapter | R1 A10-A21; R2-T08, T09, T11, T31 |
| C-4 | **Tool batch is atomic against limits** (a batch that exceeds remaining step/tool allowance runs nothing) and **sequential when any call needs approval/suspend** or for side-effect chains; parallel otherwise with a cap. Reserved model args (`resumeData`, background keys) stripped before validation; active tool set enforced. | OpenAI/Agents SDK; PydanticAI usage limits; Mastra tool concurrency; R2 A4 | loop batch executor | R1 A10-A11, A19-A21; R2-T13 |
| C-5 | **Per-call usage/charging**: gateway returns normalised usage (input/output/total, cache details when provider gives them, raw payload, unknown cost flagged) per model attempt; loop aggregates. Charge every provider attempt that reached the model (including failed/discarded attempts); suspended-step usage counted once. Budget is reserve→consume→release per call. | OpenAI usage; AI SDK usage/totalUsage; Mastra suspended usage-once; R2 A5 | `ModelGateway` + budget ledger | R1 A22-A24; R2-T14-T17 |
| C-6 | **Deterministic structured output**: validate final output against our schema; on failure at most **one bounded repair turn** with redacted validation feedback; then stop `invalid_output` (or explicit flagged fallback). No LLM judge or second-model parse as authorization/validation. Use a JSON-Schema-stable subset across processes; avoid `z.coerce`/preprocess surprises on the wire. Output retry budget is separate from tool retry budget. | Mastra `errorStrategy`; OpenAI `outputType`; AI SDK `Output.object`; PydanticAI output retry; AG2 content retries; R2 A2 | loop final-output validator | R1 A25-A28; R2-T03-T06 |
| C-7 | **Hook points**: before-run, before-model, after-model, before-tool, after-tool, after-iteration. Hooks return allow/block/replace/retry/approve or fail closed. Budget, kill-switch, grant re-check, trace and approval are enforced in the loop itself — not via a swallowed callback. `check before every model call`; `revoked grant stops next tool call`. | Mastra processors; OpenAI guardrails; AI SDK middleware/`prepareStep`; MS AF hooks; PydanticAI guardrails; R2 A4/A11 | loop hooks + worker integration | R1 A29-A33, A39-A42; R2-T07-T12 |
| C-8 | **Single retry owner in the gateway**: retry 408/425/429/5xx/network, not 400/401/403/404/409/quota/abort; honour `Retry-After` when < 60s; exponential backoff with cap + jitter; explicit max attempts; failed attempt discards pending tool calls/approvals. No tool side-effect retry unless idempotent; no model-call retry after a non-idempotent side effect. Attempt usage/cost recorded. | AI SDK attempt isolation; LangGraph retry classifier/backoff; Mastra error processor; R2 A3 | `ModelGateway` retry layer | R1 A34-A38; R2-T30 |
| C-9 | **Capability-derived tool shape**: canonical name, description, inspectable input/output JSON schema, `effect`/`approval`/`exposure` metadata, handler = `invokeCapability`; context (actor/run/grant/trace/abort) injected and excluded from the model-visible schema; structured result/error; active set enforced. Reject reserved keys in model args. | our capability contract; R1 C9; R2 A1 | tool adapter (workstream B + C) | R1 A12-A21; R2-T01, T02 |
| C-10 | **Own gateway, delegate transport and usage normalisation to a proven OSS provider adapter**: use Vercel AI SDK (`ai` + `@ai-sdk/openai` + `@ai-sdk/anthropic`, Apache-2.0) for the single-step model call — it returns normalised usage, finish reason and provider tool calls. We own credential/model resolution, allowlist, budget, retry/fallback policy, attempt accounting, trace and the whole loop; we do not use its agent loop, tool execution or state. No hosted gateway/proxy. Canonical transcript is ours (role, tool_call_id, result/error, content parts); preserve signed thinking blocks across resume; tool_call_id round-trip tested per provider. | OpenAI ModelProvider; AI SDK provider registry/middleware; Mastra model router; R1 C6/C10 | `ModelGateway` + message model | R1 A43-A46; R2-T29-T30 |
| C-11 | **Typed dependencies & validated outputs**: capability context/deps are typed and never in the tool JSON schema; handler registration fails fast on context type mismatch. | PydanticAI RunContext; AG2 DI; ADK ToolContext; R2 A1 | tool adapter/capability context | R2-T01-T02 |

## Adopted decisions — D (workflow `agent` step, wake, approval, trace)

Reuse the existing workflow child machinery, not a new one: `findChildRun(orgId, parentRunId, parentStepId)`
(`ports.ts:323-328`, `service.ts:593-646`), `settleParentOf` with `claimRun` CAS
(`service.ts:656-679`), `cancelDescendants` (`service.ts:688-706`), `advanceAndView(..., {resume:{reason:"child"}})`
and the stranded-parent recovery sweep. Approval reuses `agent_tasks.status='awaiting_approval'`,
`agent_approvals`, `parkForApproval`/`resumeFromApproval` CAS and the existing review routes
(`agent/adapters/postgres.ts`, `agent/http/routes/tasks.ts`). Do not build parallel equivalents.

| ID | Decision | Source pattern(s) | Lands in | Acceptance tests |
|---|---|---|---|---|
| D-1 | **`agent` step delegates, never runs the model loop.** New step kind in `document.ts`: input `agentType`, prompt/data ref, optional output mapping and timeout; result `{runId, output, draftIds}`. Execution: validate → find-or-create child by `(parentRunId, stepId)` → reserve budget → create/link child task/run with tree+grant+trace → persist link in facts → park parent (`waiting`). Parent's visible wait reason derived from child (running/awaiting_approval/cancelling); do not store a second copy. First slice is sync-wait; fire-and-forget/parallel deferred. | R3 D1; existing `runSubWorkflow` machinery; Inngest `step.invoke`; Temporal child workflows | workflow runner + agent task creation | R1 A47-A49; R3 tests (see note §7) |
| D-2 | **Find-or-create identity `(orgId, parentRunId, stepId)`**; stable idempotency key; link persisted in facts before returning; on retry `findChildRun` returns the existing child; terminal child handled by settle/resume. Reserve-before-create; reservation keyed to child/step, created once; usage read from gateway ledger, never re-applied by retry. Child creation + reservation in one transaction/creation path. Missing ack = re-read child/approval; never assume from lost event. **Do not apply nested-workflow "retry starts a fresh child after failure" to `agent`** — explicit opt-in attempt with fresh reservation only. | Temporal workflow IDs/`USE_EXISTING`; Conductor idempotencyKey; Inngest step IDs; existing `decideChildRun` | `agent` step + scheduling | R1 A48, A50; R2-T26; R3 D2 tests |
| D-3 | **Approval truth stays `agent_approvals` + existing UI.** Approval decision wakes the parked **agent child** (`resumeFromApproval` CAS + enqueue; only CAS winner enqueues); parent advances on child terminal only. Decisions bound to task + tool + guarded call args (decision must re-read row; args changed ⇒ new approval; never carry across runs/children). Duplicate/late decisions are no-ops via CAS/upsert. Rejection fed to child loop / terminal outcome. Parent cancel cascades to agent children (`cancelDescendants` + agent cancel path); late approvals refused. Timeout default deny/fail (`agent_timeout`/`agent_approval_timeout`), optional configured continue-on-denial; never auto-approve. | LangGraph approval-outside-graph; Temporal/Conductor/Windmill HITL semantics; AG2/PydanticAI approval rules; existing local code | workflow `agent` step + approval routes | R1 A53-A58; R2-T17-T25; R3 D3 tests |
| D-4 | **Authority & budget**: child created through workstream A's single creation path: grant = parent grant ∩ agent catalogue ∩ user permissions ∩ channel exposure, snapshot; delegating actor; org/user never change; depth cap. Narrow-only (input/prompt/parent cannot add capabilities; run params can only reduce limits). Reserve from parent remaining before child create; consume per model call; release unused once on completion/failure/cancel; reused child never re-reserves. Agent limits (turns/timeout/cost) inside child; step timeout parent-side bound; both recorded. | Conductor widen-is-definition-only; R2 A5-A8; plan workstream A | run tree + budget envelope | R1 A51-A52; R2-T15-T16, T28-T29; R3 D4 tests |
| D-5 | **One trace context across the step**: workflow step span under run span; child root span parent = step span; same traceId across park/wake; wake/outbox carries trace context or child terminal event is carrier. Spans around real execution: run → step → model call → tool call → approval; approval span links `approvalId` to tool call; waiting vs active time visible. Workflow facts/events store traceId/spanId refs only; trace store owns detail; OTel export only a layer. | Temporal/Inngest/Conductor span propagation; plan §4.5 | trace store + step/wake | R1 A59; R3 D5 tests |
| D-6 | **Failure semantics**: completed → step completes/apply output mapping; failed child → typed `agent_failed` step error (catchable), **no automatic re-run** — explicit retry creates new child+reservation; cancelled → mirror nested workflow: parent cancelled; parent step/flow timeout → cancel child best-effort, step `agent_timeout` catchable, late child terminal cannot advance parent; approval rejected/timeout → explicit outcomes; budget/kill → typed failure, no new child on retry. Only pre-child dispatch failures auto-retry in workflow. Crash in child worker = agent-retry owns; parent stays parked; crash between child terminal and parent wake settled once by recovery sweep. Lost wake → re-read. | Inngest/Temporal/Conductor failure models; R2 A6/A9/A10; R3 D6 table | workflow runner + worker | R1 A55-A57; R2-T18-T21; R3 D6 tests |
| D-7 | **Explicit push wake, not polling.** Child terminal transition calls workflow explicit resume hook (settle/advance) claiming parked parent with `claimRun` CAS, advances once. If terminal write and wake can be separated, write outbox/wake intent in same transaction or use existing event queue; consumer idempotent. Recovery sweep remains safety net, never primary. No `pollIntervalSeconds`. Duplicate wake safety on parent CAS + link validation; approval wake guarded by approval row + resume CAS; optional wake idempotency key `agent:{childRunId}:{terminalStatus}` / `approval:{approvalId}:{decision}`. Metrics: child-terminal→parent-advance latency, duplicates suppressed, approval-decision→resume latency, parked-on-agent backlog, approval age. | Temporal signals/timers; Inngest wait/event; existing local settle/recovery | workflow advance hook + outbox/event | R3 D7 tests; existing `subworkflow-park.test.ts` style |
| D-8 | **Deduplication guardrails — do not take**: state stores/checkpointers (LangGraph, Temporal history, Conductor, Windmill, Inngest); separate approval models/URLs/forms; polling; trace stores/dashboards; queues/rate-limit mechanisms (workstream F only); agent execution inside workflow engine; runtime-generated workflows/planner networks. | R3 D8 | review checklist | R2-T33; R3 D8 list |

D-boundary detail (authority, budget, failure semantics, wake) is fully enumerated in R3 §6
(D1–D8) and its 52 named tests in §7; R2 supplies 33 tests (`R2-T01`–`R2-T33`) and R1 supplies 61
(A46 loop + B15 step). Implementation lanes should use those test names directly, deduplicating
by assertion.

## Rejected / deferred (do not re-litigate in C/D lanes)

- **Rejected:** open networks / group chat / debate / supervisor-hierarchical swarms; handoff as
  default routing (no triage chat product); LLM guardrails or LLM-mapped free-form feedback as
  authorization; unlimited/infinite retry/caps; engine-owned durable stores or checkpoints as
  second run state; event bus as a veto control plane; in-process background agent handles lost
  after restart / non-proxied child approvals; approval "always" crossing runs or children;
  AutoGen as a dependency (archived).
- **Deferred with trigger:** streaming with buffered output guardrails (when UI streaming in
  scope); provider-native JSON-schema mode selection (when gateway supports multiple providers);
  handoff/triage & parallel agent steps (concrete product requirement); durable-execution adapter
  (only if workflow SLOs fail); in-run durable wait inside a single agent run (currently parent
  parks); event-bus/OTel telemetry middleware adoption (trace store design first); single-step
  `wait_for_event` inside a capability (park at step boundary instead); external Agent Hooks spec.
- **Out of scope — do not build:** fork/join & parallel foreach (until concrete batch flow),
  cron/webhook triggers (unless concrete flow; domain-event→workflow wiring to verify),
  >30-day waits (raise deliberately with tests), generic `task` step unless needed, polyglot
  workers, replacing the workflow engine, open multi-agent networks. See build plan §6.

## Acceptance suite index (canonical references)

Use the research notes' named tests as the suite. C/D lanes must ensure each item is either
implemented as a test or explicitly marked N/A with a reason in their PR.

**C — loop / gateway**
- Loop & stop: `R1-A1`–`A9`; `R2-T21`.
- Tool batch/errors/approval: `R1-A10`–`A21`, `A39`–`A42`; `R2-T08`–`T11`, `T13`, `T31`.
- Usage/budget: `R1-A22`–`A24`; `R2-T14`–`T17`.
- Structured output: `R1-A25`–`A28`; `R2-T03`–`T06`.
- Hooks/guardrails: `R1-A29`–`A33`; `R2-T07`–`T12`, `T32`.
- Retry/attempts: `R1-A34`–`A38`; `R2-T30`.
- Messages/transcript/provider: `R1-A43`–`A46`; `R2-T01`–`T02`, `T29`.
- Not building: `R2-T33` (handoff/network absent).

**D — workflow `agent` step**
- Step contract & idempotency: `R1-A47`–`A50`; `R2-T26`–`T27`; R3 §7 `d.agent_step.*` tests.
- Authority/budget/cancel: `R1-A51`–`A52`, `A55`–`A58`; `R2-T15`–`T20`, `T28`–`T29`; R3 §7.
- Approval/HITL: `R1-A53`–`A54`, `A57`–`A58`; `R2-T22`–`T25`; R3 §7.
- Trace & cross-org: `R1-A59`–`A61`; R3 D5 tests.
- Explicit wake/duplicate/late wake: R3 D7 tests (`explicit_wake_resumes_parent_once_duplicate_wake_is_noop`, etc.).
- Failure/timeout/lost-wake/crash windows: R3 D6 table + its named tests; `R2-T18`–`T21`.
- Existing local tests to keep green: `subworkflow-park.test.ts`, `cancel-race.test.ts`, agent
  approval route tests (`tasks.ts` approval/resume), `reclaim-stale.integration.test.ts`.

## Open items before/during implementation (none blocks starting Stage 1)

- **Provider token-detail field names (verify at implementation):** providers report usage in
  different shapes and the docs do not always agree with the exact pinned SDK types — e.g.
  input/output/total naming, cached-input and cache-write counts, reasoning/output-detail counts,
  and whether cached tokens are included in the input total or separate. R1 saw the AI SDK
  detail names in a docs example, not in the pinned `@ai-sdk/provider` source, and did not read
  the pinned OpenAI/Anthropic client types in full. Wrong field names would under-count spend,
  double-count cached tokens or silently record zero. Close it by pinning the provider SDK
  versions we use, reading their usage types, and adding recorded-response fixture tests per
  provider asserting the normalised `{input, output, total, cacheRead?, cacheWrite?,
  reasoning?, raw, costUnknown?}` shape; unknown/absent details stay flagged unknown, never
  silently zero. Our gateway owns normalisation; official SDKs own the wire shape.
- **Exact retry defaults (our policy to set, not to copy from research):** the notes report
  candidate defaults from LangGraph/AI SDK docs but did not verify every upstream default or
  the official provider SDK's own retry behaviour. Since we own the gateway, set the numbers in
  our contract/tests — proposed default: 3 attempts total (2 retries), exponential backoff with
  jitter (base ~500 ms, factor 2, cap ~128 s), Retry-After honoured when < 60 s; retry only
  408/425/429/5xx/network, never 400/401/403/404/409/quota/abort; per-attempt timeout and a
  total run deadline distinct. Crucially, disable or align the official SDK's internal retries
  so there is exactly one retry layer (otherwise attempts multiply), and record/charge every
  attempt that reached the model. Test with a fake provider that returns 429/5xx/4xx fixtures.
  Our numbers are our policy; Mastra's unverified defaults are irrelevant once Mastra is removed.
- Mastra default `maxRetries` / model-router HTTP retries unverified — irrelevant once removed;
  do not model our policy on it.
- Inngest JS SDK licence unconfirmed; we take no code from it (patterns only). Windmill is
  AGPL/enterprise — docs-only.
- Confirm metrics names/emit points with workstream E/F; no code reuse from reference engines.
- Grouped test lists here are references; full statements are in the notes. If an R1/R2/R3 test
  conflicts, the stricter fail-closed behaviour in this synthesis wins and the conflict is
  recorded in the implementation task.

## Next action

Workstream C/D design + implementation lanes start from this synthesis (not from zero), cite the
adopted pattern IDs above, and check their tests against the named suite. Stage 0 is done; Stage 1
(workstreams A/B/E/F foundation) is the next build work.
