# Agentic runtime — build plan (inside Noname)

**Status:** agreed direction + Stage 0 research finalized, 2026-12-19. C/D design decisions are
finalized in [AGENT-LOOP-PATTERN-SYNTHESIS.md](./research/AGENT-LOOP-PATTERN-SYNTHESIS.md).
Planning only — nothing in this document is implemented yet.
**Supersedes:** the "extract / port to Agentic OS" idea and the "adopt Mastra durable/workflow/evals"
idea. Neither is part of this plan.
**Working analysis / decision history:** [AGENTIC-RUNTIME-EVALUATION-NOTES.md](./AGENTIC-RUNTIME-EVALUATION-NOTES.md)
(moved here from scratch on 2026-12-19 so it is kept in the repo). This file is the canonical plan.

## 1. What we are building and why

The value is **the user getting a cross-specialist outcome through one governed request** — for
example a page drafted by one agent and translated by another, under one run, one budget, one
approval trail, one trace. Siloed single-agent demos are not the product.

We build the smallest set of primitives that delivers that, owned by Noname:

- one capability catalogue owned by the domains (what an agent may do);
- one agent loop we own, with one model gateway;
- our existing durable task + workflow engines as the only run-state owners;
- one trace tree and a golden eval suite that proves behaviour;
- one workflow `agent` step so agents compose deterministically.

We are not building a general agent framework. Primitives are generic **over agent types and
workflow steps**, so they extend to every specialist and chain we add; they are not generic
purpose machinery for features nobody asked for.

### End state

- The agent domain runs on our own model gateway, tool adapter and loop; `@mastra/core` is gone
  from the runtime. Tool definitions are domain capabilities, not Mastra tools.
- Any domain can expose capabilities on the same catalogue. Agents and workflows reach all of
  them through `invokeCapability` with actor/run authority. Cross-domain work is composed by our
  workflow `agent` steps and, when the user should not pick the chain, `callAgent` — not by
  open-ended networks.
- Every run is bounded and proven: run/step/model/tool traces, golden evals, per-run step/token/
  cost limits, parent→child budget envelopes, cancellation/kill switch, human approval for writes.
- External agents (MCP) use the same invocation path with an explicit actor record: distinct
  connection identity + per-user grant + channel, default deny (zero scopes at creation),
  effective set = user permissions ∩ connection grant ∩ capability exposure/resource policy,
  connection-filtered `tools/list`, and immediate revocation. Same idempotency and audit rows,
  attributed to connection, user and run. New domains are not exposed to MCP until this
  enforcement is implemented and tested.

## 2. Current baseline (code-verified, 2026-12-19)

- Agent runtime: `packages/server/src/domains/agent` — Postgres tasks/drafts/approvals/budgets/kill
  switches, BullMQ worker (default concurrency 4), Mastra tool loop. 20 hand-registered Mastra tools
  call domain services directly; the agent domain does not use `invokeCapability`.
- Capability registry: 18 registered capabilities — 8 commerce (typed tool descriptors) + 10 forms
  (registered at `bootstrap.ts:926`, generic object schema). Same `invokeCapability` path for HTTP
  and MCP: actor resolution, org membership, permission, extension gate, resource `authorize`,
  command idempotency (shared store), evidence audit.
- AI generation: separate `ai-generation` pipeline with its own `LLMProvider` port and providers;
  Mastra planner has separate model resolution and token counting. Two model paths.
- Workflow engine: `domains/workflows` — durable runs, `send/resolve/transform/wait/await/switch/
  foreach/workflow/export/end`, retries, nested workflows, resume sweeps. **No AI/agent step.**
- Traces: step records are summaries with `durationMs: 0` and `startedAt` set after the run; OTel
  spans emitted after the fact from those records. No per-step tokens/model/prompt/result detail.
- Eval: existing `eval` domain/package is an application-release gate (HTTP/browser assertions),
  not LLM/agent quality evaluation. No golden tasks, task-success or tool-accuracy metrics.
- Multi-tenant scaling gaps: one global FIFO agent queue; process-local rate limiter; monthly token
  budget checked at step boundaries (no reservation); provider quota shared when using env keys.

## 3. Scope rules

**In scope (only what serves the use cases):** single-agent loop; capability dispatch with actor
authority; deterministic multi-agent chains through the workflow engine; budget envelopes; human
approval/proposal flow; run/step/tool traces; golden evals; per-tenant fairness for the queue.

**Out of scope (do not build without a concrete product reason):** open-ended agent networks,
group chat/debate/consensus, autonomous self-improvement, memory/RAG platform, Studio/dashboard,
a generic workflow DSL replacement, MCP server changes beyond more capability registrations,
Agentic OS port, Mastra workflow/durable/checkpoint adoption.

**Dependency rule:** design against latest stable patterns; exact-pin runtime dependencies in the
lockfile; upgrade deliberately with tests. "Reference version" is recorded in the prior-art note
for reproducibility only — we do not preserve old Mastra behaviour or chase bug-for-bug parity.
The old loop is a baseline for comparison, not the specification.

## 4. Contracts to freeze before code

Names are working names; shapes are what matter. All new rows are org-scoped.

### 4.1 Capability and tool definition (owned by the domain)

```
CapabilityDefinition {
  name: "namespace.action"
  description
  kind: "query" | "command"
  inputSchema / outputSchema (JSON schema; server validates with the domain's parser)
  permission?, extension?
  authorize?(input, ctx) -> boolean          // resource-level, runs before idempotency replay
  effect: "read" | "propose" | "apply"
  exposure: "internal" | "external" | "public"
  approval: "none" | "human"                 // agent-invoked writes propose; apply is human
  handler(input, ctx) -> output
}
```

`CapabilityContext` gains:

```
actor: { userId? | public, agent: { kind: "internal" | "external", id? },
         grantId?, scopes?, channel: "http" | "mcp" | "internal" }
run:   { runId, rootRunId, parentRunId?, depth }
```

The existing `invokeCapability` (permission, extension, authorize, idempotency, audit) stays the
**single** invocation path for HTTP, MCP, internal agents and workflows. Agent tools are
capability definitions plus a thin adapter; no hand-written per-agent wrappers.

### 4.2 Run tree

```
RunRef { runId, rootRunId, parentRunId?, depth, orgId, agentType, registeredAgentId?,
         actor, status, createdAt }
```

Every task, draft, effect, approval and trace row carries `runId`. A child run's actor is the
delegating actor; a run never changes org or user.

### 4.3 Capability grant (authority never widens)

Effective capability set for a run =
`parent grant ∩ agent catalogue allowlist ∩ user permissions ∩ channel exposure`.

- Computed and snapshotted at run/child creation; stored with the run.
- Child grants can only narrow the parent's. No capability may be added by a child or a prompt.
- External connections start empty; grants are explicit per connection (default deny). User
  permissions are the ceiling, never the default.
- Resource-level `authorize` still runs on every invocation.

### 4.4 Budget envelope

```
BudgetEnvelope { envelopeId, runId, tokenLimit, costLimit?, reserved, spent, parentEnvelopeId? }
```

- Root gets the tenant/agent policy envelope; a child reserves from the parent's remaining.
- Checks hit the nearest envelope and the root. Unused reservation returns on completion.
- Spend increments from the model gateway's actual usage on every call, not step summaries.
- Kill-switch and budget cancellation are checked at step boundaries in the loop.

### 4.5 Trace context

```
TraceContext { traceId, spanId, parentSpanId?, runId, rootRunId, parentRunId? }
```

Spans are recorded around real execution, never emitted after the fact:
`run → step → model call → tool call → approval`. Each span carries: run/agent ids, model/provider,
prompt hash + version, token usage in/out, real start/end latency, finish/stop reason; tool name +
schema version, arguments (redacted/full per tenant retention policy), result/error, capability id,
grant id, approval id, idempotency key. Summary-only view for UI; full trace in the trace store.
OTel export is a layer over the same context, not the source of truth.

### 4.6 Workflow `agent` step (deterministic composition)

New step kind in our workflow language: inputs `agentType`, `input` (prompt/data reference),
optional output mapping; result `{ runId, output, draftIds }`.
Idempotency key `(workflowRunId, stepId)`; one step owns one bounded agent run. The run parks
natively while the child runs or awaits approval; failure/stop is explicit; cancellation
propagates; budget envelope is passed to the child. **The workflow runner never runs the model
loop itself** — it delegates to the agent runtime.

### 4.7 `callAgent` (agent-as-tool) — design now, implement when needed

A capability-shaped tool (name, input schema, returns child output) callable only for target agent
types allowed by the parent's policy. Depth cap (default 1), budget reservation, capability
intersection, shared trace and approval/cancel propagation exactly as above. Not built in the
first slice; the run-tree contracts above are what keep it unblocked.

### 4.8 Workflow-engine limits the `agent` step must respect

Our workflow engine is a good durable backbone (leases + CAS, pinned definition version, per-step
retry with parked delay, stable effect idempotency keys, `parentRunId` on nested `workflow` steps).
It was not built for LLM work; these are the real drawbacks and their handling:

- **No agent/model step.** Adding one touches the grammar/validation (`document.ts`), capability
  manifest, authoring/compile path, runner execution, and projections/tests. Not a one-function
  change — treat it as its own lane.
- **Resumption is sweep-driven.** `workflows-resume` runs every minute and is **dry-run by
  default** until an operator enables it. Retries and timed waits park, then advance on a later
  sweep; `maxWaitDays` is 30. An agent completion or approval grant must explicitly wake the
  parent run (call the advance/resume hook) rather than relying on the sweep alone.
- **No long work inline.** The runner advances a run in one tick (bounded `maxSteps` 100,
  `foreach` 100 items / 200 executions per tick, sequential). A multi-minute model loop inside a
  step would hold the tick/lease and retry coarsely. The `agent` step must create/reuse the
  agent task, park the workflow run, and resume on child completion — not run the loop inline.
- **At-least-once effects.** Steps are re-executed after a crash until the checkpoint;
  idempotency keys make `send`-style effects safe. An agent step can cost tokens: its idempotency
  key `(workflowRunId, stepId)` must find-or-create the same child run, reuse recorded usage, and
  never create a second run or double-spend on retry.
- **Authority is only an actor-permissions snapshot today.** `workflow_runs.actor_permissions`
  is a `string[]` of the starting actor's permissions; there is no actor id, agent, grant or
  channel on the run. The run-tree/grant columns above must be added before an `agent` step is
  allowed, and old runs with empty permissions must keep failing closed.
- **Facts/input are JSONB on the run row.** Put references (draft ids, child run id, output
  summary) in facts, not full model transcripts or large payloads; the trace store owns detail.
- **Trace timeline is separate.** Workflow run events do not carry an agent trace. Propagate
  `traceId`/`spanId` into the child task and back so the run has one tree.
- **Fairness is not per-org.** The resume sweep is oldest-deadline first and bounded per tick; a
  tenant with many due runs can consume the tick. Measure and add per-org limits alongside the
  agent-worker fairness work.
- **In-flight runs are pinned to their definition version.** Editing a workflow does not change a
  parked run; that is correct for audit and means approval waits proceed on the version that
  started.

None of these justify replacing the workflow engine; each is a concrete item in the agent-step
lane.

### 4.9 Workstream A in concrete terms — what we build

Workstream A is the shared **who is acting / what may this run do / what may it spend** plumbing.
It is not a new workflow or agent engine; it adds one shared run registry plus budget tables and
helper functions that both runtimes and `invokeCapability` use.

Proposed data model (names illustrative; one implementation, no duplicate parent fields):

```
run_refs
  id                  uuid pk  -- equal to workflow_runs.id for kind='workflow',
                              -- equal to agent_tasks.id for kind='agent'
  org_id              text
  kind                'workflow' | 'agent' | 'external_call'
  root_run_id         uuid            -- the whole request
  parent_run_id       uuid null
  depth               int             -- 0 root, child 1, grandchild 2 (cap enforced)
  agent_type          text null       -- typed catalogue type for agent runs
  registered_agent_id uuid null
  actor_user_id       text null       -- user on whose behalf it runs
  actor_agent_kind    'internal' | 'external' | null
  actor_agent_id      text null       -- internal agent type/id or external connection id
  grant_id            text null
  channel             'internal' | 'mcp' | 'http'
  effective_caps      jsonb           -- snapshot of allowed capability names (ceiling)
  status, created_at

budget_envelopes
  id, org_id, run_id -> run_refs.id, parent_envelope_id null,
  token_limit, token_reserved, token_spent,
  cost_limit_micros null, cost_reserved, cost_spent

budget_ledger
  id, envelope_id, run_id, kind 'reserve' | 'consume' | 'release' | 'adjust',
  tokens, cost_micros, provider, model, ref (span/tool call id), created_at
```

- **Who builds it:** agent + workflows schema owners (one migration), a small shared module for
  run creation/tree walking and budget reserve/consume/release. Capability registry owns the
  actor-context type (4.1); it reads the snapshot.
- **Migration:** existing workflow run ids stay public ids and get a `run_refs` row with
  `kind='workflow'`; existing agent task ids get `kind='agent'`. `workflow_runs.parent_run_id`
  (nested workflow) maps to `parent_run_id`; `actor_permissions` is backfilled/read only for old
  runs; old runs without a snapshot continue to fail closed. `workflow_runs.actor_permissions`
  stays for compatibility but the snapshot in `run_refs` is the richer truth for new runs.
- **Creation path:** the handler that starts a workflow or creates an agent task calls one
  `createRunRef(...)` that validates org, parent (same org), depth, computes authority from parent
  ∩ user permissions ∩ child catalogue ∩ channel, snapshots it, and creates the root or child
  budget envelope. Agent worker and workflow runner never invent their own context.
- **Budget path:** before a model call, reserve an estimate atomically from the run envelope
  (`UPDATE ... WHERE available >= amount`, never go negative); after the gateway returns usage,
  consume actual and release the difference. A child's reserve comes from the parent's available
  amount; on completion/cancel/error unused reservation returns. The existing org-period total
  budget remains the root policy limit; the envelope makes concurrent runs stop racing.
- **Authority path:** `invokeCapability` receives `{orgId, runId, actor}` from the run; checks the
  snapshot as the ceiling and still re-checks current user permission/grant revocation so losing
  access takes effect on the next step. Child grants never add a capability. External
  connections start with an empty grant; their MCP call creates an `external_call` run with
  channel `mcp` so audit, budget and trace are attributed to connection + user.
- **Tests (must exist before the first agent step):** child grant is a subset, never a superset;
  child cannot reserve beyond parent remaining; two concurrent runs cannot overspend; a retry
  finds the same run and does not double-charge; revocation/kill switch stops the next step;
  cross-org parent/run ids are refused; old runs with empty authority fail closed.

Example: user U starts a "translate landing page" workflow → `R0` workflow run `{actor U,
channel internal, root R0}` with a root envelope. Step `agent(site_builder)` creates agent run
`R1 {parent R0, root R0, depth 1, agent kind internal site_builder}` and reserves 60k tokens from
R0. R1's tool `generateLayoutDraft` is a capability invocation under R1's run id. If R1 calls
`callAgent(localization)`, R2 is `{parent R1, root R0, depth 2}` with the intersection grant and
a sub-reservation. Approvals/drafts/traces point at run ids, so one tree answers "who did what,
under whose authority, with what spend". An external MCP connection C acting for user V produces
an `external_call` run with `{channel mcp, actor agent external C, grant C}` and its own budget
charge — it never gets the internal agent's grant.

Reuse map — what already exists and must be extended, not rebuilt:

| Need | Existing pieces to reuse | Genuinely new |
|---|---|---|
| Tenant scope + authorization | `org_id` on every table; `@noname/auth` permissions; `invokeCapability` actor resolution, org membership, extension gate, resource `authorize`; `public-actor` | channel/agent/grant fields in `CapabilityContext` |
| Actor / delegation record | `agent_tasks.createdActorType/createdActorId/createdOnBehalfOf` and approved/rejected actor columns; `agent_token_grants` (agentId, subjectUserId, permissions, expiresAt); `workflow_runs.actorPermissions` | one shared run snapshot (ceiling) + live revocation check; external connection identity/grant (workstream B) |
| Parent/child + run identity | `workflow_runs.id`, `parent_run_id`, `parent_step_id`, nested-workflow depth guard; `agent_tasks.id` | root_run_id, depth and cross-type parent links for agent child runs (`run_refs` or shared columns + resolver) |
| Durability / retry / idempotency | `workflow_runs` lease token + expiry, CAS save, `attempt`, `next_step_at`, retry/catch; `capability_idempotency` store; agent task status/heartbeat | agent-step find-or-create child run by `(workflowRunId, stepId)`; explicit wake hook |
| Budget policy | `agent/spend.ts` policies/decision helpers, monthly org and agent-type totals, `agent_tasks.tokens`, per-run ceiling checks | envelopes, atomic reservations, ledger, parent-child roll-up, cost limit; gateway usage as the source |
| Approvals | `agent_approvals` per (task, tool) + existing review UI | nothing new — workflow waits/resumes on the same row |
| Tools / effects / audit | capability registry, `invokeCapability`, idempotency + evidence audit, `agent_drafts` | exposure/effect metadata, filtered `tools/list`, default-deny external grants |
| Trace context | OpenTelemetry tracer, BullMQ `traceparent`/`tracestate` propagation, worker span extraction, task/org attributes | org-scoped trace store + real per-step/model/tool spans, workflow↔agent propagation |
| Fairness / rate | existing BullMQ worker config, platform schedule job entry, metrics scaffolding | shared per-org limiter, per-org claim caps, SLO load test |

Rule: do not add a second permission or approval model. Workstream A enriches the snapshots and
rows that already exist; where a new table is proposed above it is only for the parts that have
no home today (cross-run tree, budget ledger). If a shared-column + view approach proves lighter
than `run_refs`, it satisfies the same contract.

## 5. Primitives we build ourselves

1. **Model gateway** — on the existing `ai-generation` `LLMProvider.generate(req)` port, one
   credential/model/metering path for planner and generation; official OpenAI/Anthropic SDKs;
   retry/backoff on 429/5xx, usage normalisation, stop-reason normalisation.
2. **Native agent loop** in the agent worker, behind the existing `AgentExecutor` interface:
   provider call → validate tool calls → `invokeCapability` with run/actor context → append tool
   results → repeat until final answer, step/term limit, budget stop, cancellation or approval
   park. Emits trace spans and usage per iteration.
3. **Capability-derived tool adapter** — renders a capability definition as the model's tool
   schema; replaces `createTool` usage.
4. **Trace writer** — append-only org-scoped store + span context propagation through worker and
   child runs (traceparent already flows through BullMQ).
5. **Golden eval harness** — deterministic runs for CI (mocked model/tools via recorded fixtures),
   live runs nightly/on change; outcome assertions (draft validates via applier, right tool
   chosen, forbidden tool refused, approval required, budget respected, injection refused,
   cross-tenant denied). Uses real approval/rejection outcomes as labels.

Borrow patterns only where they improve these — e.g. LangGraph-style explicit interrupt/resume
values, OpenAI Agents SDK guardrails/tracing shape, PydanticAI-style typed dependencies and
validated structured output, middleware hooks for budget/kill/approval. No code copied without a
permissive licence and notices; never from AGPL/BSL/enterprise source.

## 6. Unified delivery plan — one workstream per concern

Companion evaluation: [WORKFLOW-ENGINE-COMPARISON.md](./WORKFLOW-ENGINE-COMPARISON.md) (where our
workflow engine stands vs Temporal/Inngest/Conductor, and the scale evidence). This section is
the single delivery map combining that evaluation with the agent-runtime work. Each workstream is
built once, owned by its domain, and reused by both runtimes.

| # | Workstream (owner) | Deliverable | Used by | When / gate |
|---|---|---|---|---|
| A | Run tree, authority, budget (agent + workflows schema, migrations) | `RunRef` root/parent/depth; actor `{user, agent, grant, channel}`; grant snapshot; `BudgetEnvelope` with reservation/roll-up; link between workflow runs and agent runs. Extend the existing `parent_run_id` concept — one shared run-tree contract, no second parallel parent system | agent runs, workflow `agent` step, `callAgent`, external MCP | Stage 1; blocks every child-run step |
| B | Capability catalogue + invocation (capabilities + verticals) | capability definitions with effect/exposure/approval; actor context; `invokeCapability`; external default-deny grant + filtered `tools/list`; capability-derived tool adapter | agent tools, workflow `task` step, MCP/HTTP | Stage 1 for first-slice domains; external gate before any new MCP exposure |
| C | Model gateway + native loop (agent domain) | one gateway on the existing `LLMProvider` port; loop with step/tool trace, budgets, cancellation, approval park | agent executor; called by workflow `agent` step | Stage 3, behind `AgentExecutor` after A+B |
| D | Workflow execution additions (workflows domain) | `agent` step: delegate to agent task, find-or-create child by `(workflowRunId, stepId)`, park and resume; approval handled via the existing agent approval record (no new approval store); explicit wake/resume hook on agent completion or approval; trace context pass. `task` step (direct capability call) only when a concrete flow needs it | workflows + agent | `agent` step Stage 2; explicit wake is part of this lane; generic `task` deferred unless needed |
| E | Trace store + evals (platform) | one trace model `run → step → model → tool → approval` with real timing/usage, org-scoped, retention; workflow events reference trace ids; golden eval harness (CI + live) and metrics | both runtimes | trace schema + eval baseline Stage 1; parity gate Stage 3 |
| F | Tenant fairness, quota and scale (platform policy + each scheduler) | one tenant quota/policy source; per-org concurrency cap; shared Redis limiter for agent workers and workflow resume sweeps; budget reservation; backlog/wake/latency metrics; SLO definitions + multi-tenant load test; explicit wake for latency | both runtimes | policy + metrics Stage 1; fairness/limits before any multi-tenant scale claim; partitioning or delayed timers only if measurements demand |

### E in concrete terms — trace store + golden eval harness

- **Trace store (new, org-scoped, append-only):** tables for runs, steps, model attempts and tool
  calls, linked to `run_refs`/approvals/drafts. Each span records real start/end latency, model
  and provider, prompt hash/version, tokens (input/output/cache/reasoning where reported, unknown
  flagged), finish/stop reason, tool name/version, arguments (redacted or full per retention
  policy), result/error, capability id, grant id, approval id, idempotency key. Workflow events
  and task outputs carry trace/span ids and summaries only; OTel export is a layer, not the
  source of truth. It serves both agent runs and workflow steps. **Storage tiers:** high-volume
  raw spans and per-case eval results go to ClickHouse through the existing analytics substrate
  as new dedicated tables (not the fixed 90-day `analytics_events` table); transactional run/eval
  state and references stay in Postgres; Prometheus holds operational metrics; CI artifacts hold
  logs/JUnit. ClickHouse is never the source of truth for approvals/idempotency/running state.
  These storage tiers match the published architectures of Langfuse v3 (Postgres metadata,
  ClickHouse tracing data, Redis queue/cache, S3/blob for large objects; async ingest worker) and
  self-hosted LangSmith (RDS PostgreSQL metadata, ElastiCache Redis queues/cache, ClickHouse
  analytics and trace storage, S3 objects). Langfuse's 2026 observations-first shift stores every
  LLM call/tool/agent step as one wide, mostly immutable ClickHouse observation table — design
  the span schema that way (org_id + trace/run ids + timestamps in the sort key), offload large
  prompts/results to the existing object store with references in the trace row. Sources:
  Langfuse v3 upgrade guide, Langfuse "Simplifying Langfuse for Scale" (2026-03-10),
  LangChain docs "Self-hosted LangSmith on AWS".
- **Golden eval harness (new):** versioned task corpus per typed agent and workflow chain, with
  outcome assertions (draft validates via the applier, correct tool chosen, forbidden tool not
  offered/refused, write requires approval, budget respected, injection refused, cross-tenant
  denied), deterministic recorded-fixture runs in CI, live-model runs nightly/on prompt/tool/model
  change. Metrics: task success rate, tool-selection accuracy, invalid-tool rate, unauthorized-
  attempt rate, approval acceptance rate, cost per run, p50/p95 latency, retries. Human
  approvals/rejections are labels; prompt/tool/model changes gate on results.

**Agent evals are standalone.** They are not part of the release `eval` domain and are not
recorded in Evidence. Their per-case results live in their own analytics store (dedicated
ClickHouse tables) plus metrics and CI artifacts; no shared eval kernel, report surface or
Evidence integration is needed. Revisit only if a real shared need emerges.

### F in concrete terms — tenant fairness, quota and scale

- **One tenant policy source:** per org (and optional per agent/connection): max concurrent
  runs, runs/min, token/cost budget, allowed models/providers; enterprise overrides. Credentials
  resolve per tenant with env fallback only where policy allows.
- **Shared limiter:** a distributed Redis limiter used by both the agent worker and the workflow
  resume scheduler, keyed by org/agent/provider with atomic token buckets; fail-closed or
  conservative on Redis outage. Per-org concurrency slots prevent one tenant from filling the
  worker or sweep. Budget reservation (workstream A) is the spend limit; the limiter is the rate
  limit. An MCP call is subject to the same org quota for the external connection's channel.
- **Metrics + SLOs + load test:** queue depth and oldest-due age, sweep duration, per-org claimed
  shares, wake/advance latency p95, lease reclaims, 429/backoff counts, spend by run. Define SLOs
  (peak runs/sec, concurrent parked runs, wake p95, per-tenant burst, retention) and run one
  multi-tenant load suite (synthetic orgs, one heavy) before any scale claim. Scale path is gated
  by measurements: wake hook → tuning/workers → fairness/limiter → partition/shard or delayed
  timers only if needed → engine swap last (not planned).
- **External callers share the enforcement:** MCP/HTTP capability calls create an `external_call`
  run with channel `mcp`/`http`, connection grant and actor, are rate-limited/budgeted under the
  same tenant policy and recorded in the same trace store. They receive capability results,
  typed errors, and `429`/retry guidance; they do not get quota internals, other tenants' data,
  or trace/eval access. A scoped usage read API for connections is not in this plan (add only if
  a product need appears).

**What is exposed to external apps vs internal:** external apps see only the capability
surface their connection is granted and the capability exposure allows — MCP `tools/list`
(filtered), MCP `tools/call`, HTTP capability endpoints — with normal result/error responses,
idempotency, approval-parked outcomes and rate-limit responses. The trace store, golden eval
harness/results, tenant quota policies, scheduler internals, internal agent catalogues and
approval data are internal to Noname. External agents' invocations appear in our internal trace
store (channel/connection/user tagged), and their effects/drafts go through the same
capability/approval/audit path.

### Deduplication rules — build each thing once

- **Run state:** only `workflow_runs`, agent tasks and the run tree. No Mastra durable/checkpoint
  state, no second run store. The shared `RunRef` fields/migration are workstream A.
- **Approval:** one `agent_approvals` record and the existing review UI; a workflow approval waits
  and resumes on it — no separate workflow approval model.
- **Trace:** one org-scoped trace store and span context; the workflow timeline references trace
  ids — no second telemetry schema.
- **Tools:** one capability definition and `invokeCapability` path; agent tools, workflow `task`
  step and MCP are adapters over it — no step-specific tool implementations.
- **Fairness/quota:** one tenant policy/limit source; each scheduler enforces it through the shared
  Redis limiter/claims — not separate quota systems per queue.
- **Wake:** one explicit resume hook, called by the agent completion/approval handler, advances the
  parent workflow — not a second polling mechanism.
- **Load test:** one multi-tenant scenario suite drives both agent tasks and workflows and reports
  both.

### Deferred workflow features — build only on a concrete flow

- `fork`/`join` or parallel foreach (current `foreach` is bounded sequential and only allows
  send/resolve/transform/wait). **Critical read:** not needed for the agentic slice. Agent
  parallelism happens inside one agent run (parallel tool calls) or via the agent worker queue;
  bulk work is better queued as separate bounded tasks under the shared limiter than forked
  inside one workflow tick. Add a bounded parallel iteration only when a real flow needs
  batch latency and can pay for join/partial-failure/budget/ordering semantics.
- Additional schedule/cron/webhook triggers beyond event + explicit start. **Critical read:**
  the separate `schedules` service today is platform maintenance jobs (resume/retention/reclaim),
  not tenant workflow cron. Workflow events arrive via `/api/workflows/events` / the event
  worker; I found no automatic wiring from the internal domain event bus to workflow start or
  delivery — verify before promising event-triggered automations. Event-triggered business flows
  (order paid, form submitted, etc.) likely need that wiring earlier than cron/webhook triggers;
  cron (e.g. daily digest) and inbound webhook can wait for a concrete flow. All are glue around
  `startRun`/`deliverEvent`, not a new engine.
- Wait limits beyond 30 days. **Critical read:** the 30-day cap is a validation limit, not a
  storage/engine barrier — `nextStepAt` is a timestamp and the due sweep handles any future
  date. Raise it deliberately (with tests and parked-run backlog metrics) when a real flow needs
  a longer reminder such as a 60-day trial or renewal. No external engine needed.
- Generic `task` step if no flow directly invokes a capability.
- Polyglot workers and connector libraries (integrations go through capabilities).
- Replacing the workflow engine (Temporal/Inngest/Restate/etc.) — only if measured SLOs still fail
  after explicit wake, fairness and timer/partitioning work.

### Ordered stages

**Stage 0 — prior-art evaluation (short, timeboxed).** The workflow-engine comparison exists
(companion doc). The agent-loop research is **open and required before C/D design**: follow
[STAGE-0-AGENT-LOOP-RESEARCH-BRIEF.md](./STAGE-0-AGENT-LOOP-RESEARCH-BRIEF.md) — three research
lanes (TS-native loops; typed/structured-output/multi-agent patterns; workflow `agent` step /
HITL / wake) write `docs/2026-12-19/research/*.md`, then `AGENT-LOOP-PATTERN-SYNTHESIS.md`
records pattern → adopted/rejected → C/D contract/test. **Research complete 2026-12-19** — R1/R2/R3
notes and [AGENT-LOOP-PATTERN-SYNTHESIS.md](./research/AGENT-LOOP-PATTERN-SYNTHESIS.md) are
written (see the synthesis for adopted pattern IDs C-1…C-11, D-1…D-8 and the named test index).
C/D implementation lanes must consume the synthesis and cite adopted patterns/tests; no design
from zero. No feature-parity chase, no production code in research lanes.

**Stage 1 — foundation.** Workstream A contracts/schema (run tree, grant, budget envelope); B
capability catalogue for the domains the first slice uses; E trace schema + golden eval baseline
against the current Mastra path; F SLO definitions + baseline metrics. External exposure gate:
before any newly registered capability is visible to MCP, default-deny connection grants and
filtered `tools/list` must be implemented and tested (workstream B).

**Stage 2 — first value slice: deterministic two-agent workflow.** `site_builder → localization`
(or `migration → site_builder`) — one governed cross-specialist outcome. Add the workflow `agent`
step and explicit wake hook (D), then the chain: shared budget envelope, authority intersection,
approval propagation using the existing approvals UI, one trace tree (E), golden eval. Mastra may
still be the loop here behind `AgentExecutor`; this slice proves the collaboration value and the
contracts.

**Stage 3 — native loop.** Workstream C: model gateway and native loop for one bounded agent type
behind the same `AgentExecutor`; run the same golden evals against Mastra and native — success,
tool accuracy, cost, latency, violations. Iterate until the acceptance bar passes.

**Stage 4 — remove Mastra completely (no switch/backward path).** Owner decision 2026-12-20: we
are dev-only, so there is no fallback flag or compatibility layer. On passing evals, delete
`@mastra/core` and its dependencies, imports, `createTool` wrappers, the Mastra executor/tools
and Mastra types (`LLMStepResult`, `ToolsInput`); move every tool definition to the
framework-neutral native layer and every model call behind our gateway. `mock-orchestrate` and
tool logic stay as native fixtures/tests.

**Stage 5 — collaboration on demand.** Add `callAgent` (agent-as-tool) when the user should not
have to choose the chain; handoff only if a general/triage chat agent exists; supervisor/open
networks only on a concrete product requirement.

**Scale path (workstream F, gated by measurement).** In order: explicit wake on child
completion/approval → enable the resume schedule, tune sweep batch/concurrency and worker
replicas → per-org fairness plus shared distributed limiter → multi-tenant load test against the
defined SLOs (peak runs/sec, concurrent parked runs, wake p95, per-tenant burst, retention).
Only if measurements still fail: partition/shard runs by org/time, move timers to
`LISTEN/NOTIFY` or delayed jobs, split agent scheduling from workflow scheduling, and only then
consider an external durable-execution substrate. We do **not** claim Temporal/Inngest scale; we
claim measured SLOs.

## 7. Acceptance criteria (first complete slice)

- A user request runs two different typed agents in one workflow; each acts only through
  capability tools; child grant = intersection; one shared budget envelope with child reservation.
- Every run/step/model/tool/approval is visible in one trace tree with real timings and usage.
- A write is a draft/proposal until human approval; the workflow parks and resumes on approval.
- Golden evals pass in CI (deterministic) and on live models; metrics recorded.
- No regression on existing single-agent tasks; `@mastra/core` is still isolated to its adapter
  until Stage 4.
- Multi-tenant checks: tenant B cannot read/modify tenant A's runs/drafts/traces; external grants
  default-deny; revocation and kill-switch take effect on the next step boundary.

## 8. What "done" is not

- Not an Agentic OS port, not a Mastra clone, not a general multi-agent platform.
- Not a claim of multi-tenant scale until the cross-cutting hardening and load tests exist.
- Not "agentic" marketing until traces + golden evals demonstrate behaviour.

## 9. Stage 0 outcome — what changed after research (finalized 2026-12-19)

Stage 0 is complete. The accepted C/D design baseline is
[AGENT-LOOP-PATTERN-SYNTHESIS.md](./research/AGENT-LOOP-PATTERN-SYNTHESIS.md): C-1…C-11 (loop and
gateway) and D-1…D-8 (`agent` step, wake, approval, trace). The research notes are evidence, not
extra scope. Contract changes after this point need a recorded decision, not a silent drift.

### Changed or newly pinned by research

| Area | Before research (plan) | Final decision after research | Where |
|---|---|---|---|
| Loop shape | "provider call → validate → invoke → repeat" | One pure iteration = one model call + its validated tool batch + one continuation decision; re-entry / failed model attempts do not consume a step | C-1 |
| Stop reasons | step/term limit, budget, cancel, approval park | Explicit stop-cause enum separate from provider finish reason (`model_finished`, `max_steps`, `stop_condition`, `budget_exhausted`, `cancelled`, `approval_required`, `failed`, `invalid_output`); zero-output non-terminal finish is terminal; retry steps don't count | C-2 |
| Tool errors | errors returned to model | Model-visible redacted error results for invalid args / unknown or hidden tool / execution error / output validation / approval rejection; authorization, grant or revocation failures abort the run instead of becoming tool results; only offered tools listed | C-3 |
| Tool batch | validate then invoke | Batch checked atomically against remaining step/tool limits; parallel only when safe and bounded; sequential when any call may approve/suspend or for side-effect chains; reserved model args stripped; active set enforced | C-4 |
| Usage | tokens per iteration; budget check at step boundary | Every provider attempt that reached the model is charged (including failed/discarded attempts); suspended-step usage counted once; normalised per-call usage with raw payload; reserve → consume → release | C-5 |
| Output validation | validated output with bounded retry | Deterministic JSON-Schema-stable validation; at most one bounded repair turn with redacted feedback; then explicit `invalid_output`; no LLM judge/validation, no unvalidated success; output retry budget separate from tool retry budget | C-6 |
| Hooks | budget/kill/approval/trace around loop | Explicit hook points (before-run/model, after-model, before/after-tool, after-iteration) with allow/block/replace/retry/approve verdicts, fail closed; enforcement lives in loop, not swallowed callbacks | C-7 |
| Retries | gateway retry/backoff | Single retry owner in the gateway: retry 408/425/429/5xx/network, not 400/401/403/404/409/quota/abort; `Retry-After` < 60 s honoured; capped exponential backoff + jitter; failed attempt discards pending tool calls/approvals; every attempt recorded; no non-idempotent tool side-effect retry | C-8 |
| Tool shape / messages / gateway | capability-derived tools; own provider gateway | Typed context injected and excluded from model schema; canonical transcript (tool_call_id round-trip per provider, preserve signed thinking blocks); own credential/model/usage/stop/retry/accounting policy while official SDKs own transport | C-9…C-11 |
| `agent` step machinery | add `agent` step with find-or-create by `(workflowRunId, stepId)` | Reuse existing `findChildRun`, `decideChildRun`, `settleParentOf` + `claimRun` CAS, `cancelDescendants`, stranded-parent recovery; identity `(orgId, parentRunId, stepId)`; link in facts before return; sync-wait first; wait reason derived from child, not copied | D-1, D-2 |
| Child retry | step retry/catch | No parent retry of a started child: only pre-child dispatch may auto-retry; a failed child is a typed step outcome/catch branch; an explicit retry creates a new child + new reservation; never the nested-workflow "fresh child after failure" rule | D-2, D-6 |
| Approval / HITL | workflow waits on existing agent approval | Decision wakes the parked **child** via `resumeFromApproval` CAS + enqueue; parent advances on child terminal only; decision bound to tool call id + canonical args hash; changed args require new approval; no carry across runs/children; duplicate/late decisions no-op by CAS; timeout default deny/fail, never auto-approve; rejection fed to child | D-3, D-6 |
| Cancel / failure / timeout | propagate cancellation | Cancel cascades to agent children and refuses late approvals; timeout cancels child best-effort and is a typed catchable error; crash/lost wake re-reads child/approval and settles once via CAS; child failure never auto-reruns | D-3, D-6 |
| Wake | explicit resume hook; sweep recovery | Explicit push wake (outbox/event write with terminal state or hook call), parent claimed via `claimRun` advances once; sweep is recovery only, never primary; no `pollIntervalSeconds`; metrics for wake/approval latency and duplicates | D-7 |
| Trace | spans across run/step/model/tool/approval | Same traceId across park/wake; wake carries trace context or terminal event is carrier; step span parent is run span, child root span parent is step span; waiting vs active time visible; facts/events hold refs only | D-5 |

### Confirmed unchanged

- No Agentic OS port, no Mastra runtime, no Mastra durable/workflow/checkpoint/store adoption.
- Same workstreams A–F and stage order: Stage 1 foundation → Stage 2 deterministic two-agent
  workflow value slice → Stage 3 native loop behind `AgentExecutor` with eval parity → Stage 4
  remove Mastra → Stage 5 on-demand `callAgent`/handoff only when needed.
- Capability catalogue + single `invokeCapability` path; external default-deny per-connection
  grants; user permissions ceiling; run tree/authority snapshot/budget envelopes; one trace store;
  existing approvals UI/rows; existing workflow run machinery.
- Reuse not rebuild: no second run store, approval model, trace store, tool path, quota model or
  wake mechanism.
- Deferred: fork/join & parallel foreach, cron/webhook triggers (check domain-event wiring),
  >30-day timers, generic `task` step, polyglot workers, engine swap.
- Rejected: engine state stores/checkpointers, separate approval stores, polling as primary wake,
  handoff/supervisor/open networks, LLM-mapped approvals, unlimited caps.

Research gaps do not change these decisions; they become implementation-time checks (provider
token-detail fields, exact retry defaults, licence confirmations — see synthesis "Open items").

## Resume

- Next action: Stage 0 research is complete (read the synthesis). Start Stage 1 / workstream A:
  convert the contracts in §4 into concrete TypeScript types/ports and migrations for the shared
  run tree, authority snapshot and budget envelopes, with tests for capability intersection,
  budget reservation, and trace context propagation. Workstream B capability catalogue for the
  first-slice domains starts in parallel.
- Working baseline SHA: `9a52a03d` (docs/progress handoff commit at plan time). Working tree at
  plan time: clean except the working analysis note, later moved to `AGENTIC-RUNTIME-EVALUATION-NOTES.md`.
- Evidence history: run `git log --oneline -3` and read the working analysis note.
