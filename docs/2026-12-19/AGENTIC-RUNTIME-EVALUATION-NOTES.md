# Noname — unify agentic usage inside Noname, not port to Agentic OS

> Canonical build plan (agreed direction, contracts, stages): [AGENTIC-RUNTIME-BUILD-PLAN.md](./AGENTIC-RUNTIME-BUILD-PLAN.md).
> This file is the working analysis / decision history, moved from scratch into docs on 2026-12-19.

Date: 2026-12-19. Question from owner: drop the Agentic OS port; evaluate how to unify agentic
usage across all Noname domains so agents work efficiently.

## Verdict

Do it inside Noname. The inefficiency is not that the runtime is Node/Mastra instead of a separate
OS package; it is that Noname currently has **two disconnected agent-facing surfaces and two model
call paths**. Unify those two seams; keep Mastra, BullMQ, Drizzle and the workflow runner.

No port. No new runtime product. Agentic OS is a separate effort and is not needed for this.

## What exists today (code-verified)

| Surface | Where | What it can act on | Authority/guard | Used by |
|---|---|---|---|---|
| In-product agent runtime | `packages/server/src/domains/agent` (Mastra executor, BullMQ worker, Postgres tasks/drafts) | 20 Mastra tools in `mastra/tools/registry.ts`: analytics, documents/layout, commerce reads, flags, audiences, templates, i18n, redirects, state machines, integrations | `mastra/scope.ts` (agent view/edit + on-behalf-of), static `AGENT_TOOL_GUARDS`, approvals on the run, budget in `spend.ts` | editor agent, typed catalogue agents, scheduled agent tasks |
| External-agent capability/MCP surface | `domains/capabilities` + `domains/mcp` | **18** capabilities registered: **8 commerce** (`commerce.*`, with typed `tool` descriptors) + **10 forms** (`forms.render`, `forms.submit`, 8 capture helpers) registered at `bootstrap.ts:926`; only commerce ones have typed tool descriptors, forms get the generic object schema | `invokeCapability`: permission, extension gate, resource `authorize`, command idempotency, audit — one store/sink for HTTP and MCP | MCP clients (and HTTP callers of the same registry) |
| Single-shot AI generation | `domains/ai-generation` | forms, workflow documents, layout/content/aggregate types, drafts for audiences/templates/translations/redirects | provider registry in `providers.ts`; bounded validation/retry; spend is per call | AI routes, workflow/form authoring, Mastra draft tools |

Facts that matter:

- The agent domain never imports the capability registry or `invokeCapability` (grep: 0 matches in
  `domains/agent`). Its 20 tools call domain services directly through the large `AgentToolDeps`
  interface wired in `bootstrap.ts`.
- Commerce order reads exist twice: Mastra `readOrders` and a commerce capability with `tool`
  descriptor. They have different schemas, guards and audit behaviour.
- MCP sees the 18 registered capabilities (8 commerce + 10 forms); everything the in-product
  agents reach in documents, analytics, audiences, flags, i18n, etc. is invisible to external
  agents. (Correction 2026-12-19: an earlier draft said "only commerce, 8 tools" — it counted
  only `tool: capabilityToolDescriptor` matches and missed the runtime forms registrations in
  `bootstrap.ts:926`.)
- Model calls have two paths: `ai-generation/providers.ts` (generation) and Mastra's planner
  (`mastra/resolve-planner-model.ts`, Vault keys). Planner tokens are counted in
  `mastra/executor.ts`; single-shot generation is not inside an agent run's budget/approval.
- Workflows have no AI/agent step kind (send, resolve, transform, wait, await, switch, foreach,
  workflow, export, end). AI only authors workflow documents (`workflows/generation-context.ts`).
  There is no overlap to unify there yet.

## What "efficient" should mean (measure these)

1. **Additions cost once.** A new domain operation is declared by its owning domain and appears to
   every agent; today adding one means a Mastra tool wrapper + deps + catalogue/guard lists, and
   separately a capability descriptor if MCP should see it.
2. **No duplicate implementations of the same action.** One contract per action, both catalogues
   derived from it.
3. **One governance check.** Every agent-initiated action (in-product, MCP, scheduled) goes
   through the same authorization/idempotency/approval/audit code.
4. **One metering path.** Every model call is attributed to org + run and counted against the
   same budget, including generation inside a tool step.
5. **Context stays small.** Agents get a filtered allowance of actions, not the whole catalogue.
6. Baseline before changing anything: tool-call counts/latency/tokens per task, number of
   hand-written wrappers per domain, share of calls through shared invoke, approval wait time.

## Target shape inside Noname

1. **One action catalogue, owned by domains.** Extend the existing `CapabilityDefinition`
   (`domains/capabilities/registry.ts`): name, input schema, output, kind, permission, extension,
   resource authorize, idempotency. Add risk/approval metadata and an effect class (read /
   propose / apply). Declare it next to each domain service. Do not invent a second DSL: reuse
   `capabilityDescriptor` / `capabilityToolDescriptor` already used by commerce.
2. **Derive both surfaces from it.** MCP `tools/list` already derives from definitions; generate
   the Mastra tool set from the same definitions (or a thin adapter) instead of hand-written
   wrappers. Keep agent-specific allowlists as filters over the catalogue, not separate lists.
3. **One invocation path.** In-product tools call `invokeCapability` with an agent actor
   (on-behalf-of user, task id, run scope). Same permission/authorization, idempotency, audit,
   rate limit, approval gate. Commands that are proposals (drafts) are capabilities too; apply/
   reject stays a human/UI path.
4. **One run envelope.** Existing `agent_tasks` row stays the run for model-mediated work. Carry
   `taskId`/`runId` down through capability invocation and AI generation so all token spend and
   all effects are attributable and budgeted. MCP calls from outside agents get a session/actor
   scope and the same per-org budget/rate limit, even though the external agent owns its loop.
5. **One model gateway.** Planner and `ai-generation` use the same model resolution, provider
   credentials policy and usage metering. Keep Mastra as the agent loop; keep workflow runner
   deterministic. A workflow "agent/generate" step is optional later and would call this same run
   envelope — do not merge the workflow engine into the agent runtime.

## Safety prerequisite (must not be skipped)

Today Mastra tools run with per-document agent scopes (`agentCanViewDocument`,
`mastra/scope.ts`) and per-agent tool allowlists; capabilities authorize a user/actor with
permission checks. Before routing agent tools through `invokeCapability`, add an explicit agent
actor context: on-behalf-of user, granted capabilities subset, resource scope/runContext. If an
agent loses its narrow document scope when it crosses the capability seam, unification becomes a
privilege escalation. Also keep the five `human_approval` tools gated; today their gate is the
static `AGENT_TOOL_GUARDS`, which is exactly the sort of metadata that should move into the
capability definition.

## Suggested order

0. Inventory the 20 Mastra tools against the 18 registered capabilities (8 commerce + 10 forms); mark overlaps
   (`readOrders`, `readDeliveries`, maybe analytics/order-dataset reads), risk class, and owning
   domain.
1. Choose 2–3 domains that have agent tools but no capability definitions (documents/layout is
   the obvious first: readDocument, listFolderDocuments, generateLayoutDraft, patchLayoutDraft).
   Express those operations as capability definitions; derive Mastra tools; route them through
   `invokeCapability` with the agent actor context. Prove parity (same scope checks, same
   approvals, same outputs) before removing wrappers.
2. Route all AI generation calls through the run envelope + same model gateway as Mastra;
   verify budget covers generation invoked from tool steps.
3. Derive allowlists/guards from catalogue metadata; delete the hand-maintained duplicates.
   Then widen MCP exposure per domain only where the permission/risk metadata allows it.
4. Later: optional workflow agent/generate step; agent-triggered workflows as capabilities.

## What not to do

- Do not extract the agent domain into a separate package/runtime product, and do not port
  Agentic OS Task/Run/Lease/Effect constructs: Noname already has task lifecycle, approvals,
  heartbeat/reclaim, budgets, kill switches, drafts and a workflow runner. Unify their use, do
  not re-implement them.
- Do not expose every domain method as a capability. Only operations agents should perform;
  internal service methods stay internal. Context bloat is an efficiency loss.
- Do not claim efficiency from design alone: there is no benchmark today. Measure the five
  points above before/after.

## Evidence anchors

- `packages/server/src/domains/agent/mastra/tools/registry.ts:125-231` — 20 hand-registered tools.
- `packages/server/src/domains/capabilities/registry.ts:15-60` — `CapabilityDefinition` shape.
- `packages/server/src/domains/capabilities/invoke.ts` — one invocation path (permission, extension,
  authorize, idempotency, audit).
- `packages/server/src/domains/mcp/http/routes.ts:39-41` — MCP `tools/list`/`tools/call` derive from
  the capability registry.
- `packages/verticals/src/commerce/capabilities.ts:371-471` — 8 typed `tool` descriptors,
  seeded at `bootstrap.ts:895`; `bootstrap.ts:926` then registers 10 forms capabilities
  (`packages/server/src/domains/forms/capabilities.ts` + `capture-capabilities.ts`).
- `packages/server/src/domains/agent/mastra/resolve-planner-model.ts` + `executor.ts:123-136,
  291-350` — Mastra model path and token counting.
- `packages/server/src/domains/ai-generation/providers.ts`, `service.ts:236,347,454` — separate
  generation path.
- `packages/server/src/domains/workflows/document.ts:340-409` — step kinds; no AI/agent step.

## External-agent authorization (owner question, 2026-12-19)

Owner: external agents will need different permissions; an external agent should only be allowed
things as an internal agent, carrying the user's authorization.

Refinement (strengthened by owner 2026-12-19): same **policy engine and resource checks**, not
the same grant. The user's permissions are the **ceiling, not the default**. An external
connection starts with **zero scopes and can call nothing**. The user (or an admin under org
policy) must explicitly grant the connection a named subset of capabilities; nothing is inherited
just because the user has it. Effective authority = user permissions ∩ explicit connection grant
∩ capability exposure/resource policy. External is always strictly ≤ what the user allowed for
this connection; never "everything the user has" unless the user explicitly picked that (which
the product should not offer as a single default option).

Today's code: MCP and HTTP share `invokeCapability`. It resolves the actor from the verified
token subject (edge-signed `x-user-id` fallback), requires org membership, and allows an anonymous
public actor only for `publicAccess: "publishable-key"` capabilities. `CapabilityContext` carries
only `orgId`, `actorId`, `requestId`, `idempotencyKey`, `clientAddress` — no separate agent/client
identity, no grant/scopes, no channel. `tools/list` returns every registered capability
unfiltered; permission is enforced only at `tools/call`. So an external MCP client holding a
user's token currently acts as that user on every capability the user's role allows.

To open more domains to external agents:

1. `CapabilityContext` gains an actor record: user (or public), agent `{kind: internal|external,
   id}`, grant id + scopes, channel (`internal|mcp|http`). Audit rows record all of them.
2. Capability metadata gains `exposure` (internal / external / public) and `effect` (read / propose
   / apply) + approval requirement.
3. Effective permission = user's permissions ∩ connection's scopes ∩ capability exposure/risk
   policy. Connection starts empty (deny everything). `tools/list` is filtered per connection to
   granted + exposed capabilities. No "inherit all user permissions" grant option; the grant is a
   named capability/scope list, not a copy of the user's role.
4. MCP connection is a distinct client identity with an explicit per-user grant (OAuth-style
   consent or Noname-issued connection token); revocation is immediate; no shared org-wide token.
5. Approval stays human: an external autonomous agent cannot approve its own apply; parked
   approvals use the same human-review route as internal agents. Idempotency/audit store stays one.

## Is Mastra the right loop engine? (owner question, 2026-12-19)

Not "perfect"; it is a reasonable default **for the loop only**. Keep it, behind the existing
`AgentExecutor` interface; do not let it own Noname's tool contracts, run state or policy.

Fit: TS-native, runs in the same worker, Zod tool schemas, provider router, tool-calling loop and
`onStepFinish` used for mid-run budget checks; current agents are short, bounded, human-reviewed
proposal runs. Durable task state is already Noname's (BullMQ + Postgres tasks + heartbeat +
approvals + budgets), so Mastra's weaker durable-execution story is not load-bearing today.
`composite-executor.ts` already routes through `AgentExecutor`.

Where it is not ideal: the model/tool loop is its own, so mid-run parking/resume and deterministic
replay are not ours; we already cast its step shape (`executor.ts:307`); `^1.57.0` API churn is a
maintenance risk; `createTool` from `@mastra/core` is imported in 12 non-test files, so the tool
layer currently lives in Mastra's shape. Unifying on domain capabilities (schemas + metadata
domain-owned, a thin Mastra adapter) removes that lock-in and makes replacing the loop a
single-adapter change.

Reconsider only on a concrete failure: runs that must resume mid-reasoning over long waits, exact
replay/audit of model decisions, throughput the worker can't serve, or a provider capability
Mastra does not expose. Otherwise switching now would not fix the actual inefficiency — the two
tool surfaces and two model paths.

## Multi-tenant scaling (owner question, 2026-12-19)

Mastra is a stateless-per-run loop: `new Agent` is built inside each execute call, tools and
scopes are per run, state lives in Postgres (tasks/drafts/budgets) and Redis (BullMQ). It scales
horizontally with worker replicas as far as the model providers allow. Multi-tenant isolation,
fairness and quotas are Noname's seams, not Mastra's, and those seams have concrete gaps today:

- **Global FIFO queue, no per-org fairness.** One BullMQ agent queue; worker concurrency is
  `AGENT_WORKER_CONCURRENCY` (default 4) per process. One tenant submitting long runs can occupy
  every slot and starve others. No per-org concurrency gate found.
- **Per-process rate limiter.** `agent/rate-limit.ts` is an in-memory fixed window; the file says
  a shared limiter is only needed once there is more than one replica. Per-agent `runsPerMinute`
  therefore does not hold across replicas.
- **Budgets are monthly token totals checked at step boundaries** (worker start + `onStepFinish`),
  not reservations: concurrent runs can race past a ceiling, and one generation step can overshoot
  before the next check. Kill-switch checks happen at enqueue and run start; not per step in the
  loop as far as this read shows.
- **Provider capacity is the real ceiling.** Adding workers does not add provider TPM/RPM. Per-org
  Vault keys exist (`resolvePlannerModel`) with env fallback; shared env keys mean tenants share
  provider quota and compete. No distributed per-tenant provider rate limiting/backoff strategy
  was found in the agent path.

To claim multi-tenant scale, fix these independent of Mastra:

1. Per-org concurrency cap + fair scheduling (round-robin / grouped queues / per-org token bucket)
   so one tenant cannot exhaust workers.
2. Distributed (Redis) rate limiter for per-org, per-agent and per-provider quotas; fail-closed
   or conservative on Redis outage.
3. Reservation-based budget (or atomic Postgres counter) so concurrent runs cannot overspend;
   mid-step kill check.
4. Autoscale workers on queue depth/latency; per-tenant provider key policy and backoff on 429.
5. Load test with multiple orgs concurrently; measure p95 latency, fairness and provider 429s.
   There is no benchmark today — "will scale" is not yet evidenced.

## Engine alternatives and the observability/eval gap (owner question, 2026-12-19)

Owner concern: multi-agent orchestration has advanced since the first evaluation — is there a better
open-source engine, and are logs/tool calls/evaluation actually handled correctly? The agentic part
is Noname's selling point, so this is make-or-break.

### Other engines

- **Mastra** — adequate single-agent tool loop; keep behind `AgentExecutor`.
- **LangGraph.js** — the one credible alternative if durable, resumable graph/multi-agent workflows
  with checkpoints and human interrupts become core. Heavier: brings its own state/checkpoint
  model that overlaps Noname's tasks/approvals/budgets. LangSmith is a hosted commercial
  observability product; using it is optional but a lock-in consideration.
- **OpenAI Agents SDK (TS)** — lightweight agents/handoffs/guardrails/tracing; best if
  OpenAI-centric, less compelling for provider-neutral multi-tenant.
- **Vercel AI SDK** — model I/O/streaming/tool abstraction, not a durable tenant orchestrator.
- **CrewAI / AutoGen / AG2 / Microsoft Agent Framework / Agno / PydanticAI / Google ADK** —
  Python-first or vendor-shaped; poor fit for this TS server and our existing infra.
- **Temporal / Inngest** — durable execution/workflow substrates, not agent reasoning. Relevant
  only if long-running cross-service runs become a requirement.

No engine supplies Noname's actual differentiators: tenant-scoped capability authority,
default-deny external grants, human approvals, budgets, idempotency/audit, CMS/commerce domain
actions. Switching loops would not fix those and would risk duplicating what exists. Decide on a
swap only if the eval suite shows loop-level failures (context management, handoff, resumable
state, crash-consistency). If so, benchmark LangGraph.js behind the same `AgentExecutor` and run
the same golden evals.

### Current trace/eval state — NOT correct enough to claim

- `mastra/format-steps.ts`: `AgentStepRecord.startedAt` is set to `new Date()` after the run and
  `durationMs` is always `0`; planner steps always `ok`; tool args/results are summarized with
  `summarizeValue(..., 160)` only. No real latency, no token usage per step, no full result.
- `mastra/executor.ts:51-63` `recordStepSpans`: spans are created after the fact, with that `0`
  duration, no parent/child link to a run span, no prompt/completion, no model/provider, no usage
  or error detail. Traces are thin and the timing is misleading.
- Persisted: task-level `model`, `tokens`, status/error, step summaries in task output; approvals
  in `agent_approvals`; drafts in `agent_drafts`; capability calls have idempotency + evidence audit.
  Good audit atoms, but not a complete agent trace.
- `domains/eval` + `packages/eval` is a **release/application gate** (HTTP/browser assertions,
  sweeps, clean-pass cache, evidence decision), **not LLM/agent quality evaluation**. No golden
  tasks, no task-success metric, tool-selection accuracy, forbidden-tool rate, approval-accuracy
  or model-regression gate for the agent exists. `mock-orchestrate` tests wiring, not quality.

### What to build (the proof layer)

1. Append-only, org-scoped trace tables: run id, step id, parent id, model/provider, prompt hash,
   token in/out, latency, finish reason; tool call: name/version, full args or redacted args,
   result/error, capability id, grant id, approval id, idempotency key. Postgres first; OTel spans
   wrapping real execution and linked to run span (task already has traceparent propagation).
2. Agent eval harness: golden tasks per typed agent, outcome assertions (validates via applier,
   right tool selected, forbidden tool not offered/refused, approval required, budget respected,
   injection refusal), deterministic mock for CI, live-model nightly. Metrics: task success rate,
   tool selection accuracy, invalid-tool rate, unauthorized-attempt rate, human approval
   acceptance rate, cost/run, p50/p95 latency, retries.
3. Use real approvals/rejections as labels; gate prompt/tool/model changes on the eval suite.
4. Security/multi-tenant evals: cross-tenant isolation, grant scopes, revocation, kill switch.

If we cannot show a third party exactly what an agent did and prove it succeeds on a fixed task
set, the governance story is unproven. That is the gap to close before marketing "agentic".

### Follow-up: pasted 2026 comparison (AI overview) — useful pointer, verify before acting

- The overview is an AI-generated summary of mixed sources with a sponsored Inngest placement;
  treat the comparison table as a pointer, not evidence.
- It supports keeping Mastra as the TS choice and LangGraph.js as the only credible alternative
  for graph/checkpoint-heavy work. No switch triggered.
- More useful finding, checked locally: installed `@mastra/core@1.57.0` already exports
  `./agent/durable` (`createDurableAgent`, `DurableAgent`, resumable streams,
  `toolRequiresApproval`), `./evals` (`run`, `scoreTraces`, `collect-tool-mocks`),
  `./observability` (context, types, exporter hooks) and workflow suspend/resume types.
  Noname uses only plain `Agent.generate` from `@mastra/core/agent`; none of the durable/evals/
  observability modules are used.
  **Correction after owner question (2026-12-19): do NOT adopt Mastra Workflows / durable agents /
  checkpoint layer.** Noname already has its own durable workflow engine (`domains/workflows`:
  runs, waits, await events, retries/catch, foreach, nested workflows, resume sweeps) and agent
  task runtime (`domains/agent`: Postgres tasks, approvals, budgets, kill switches, BullMQ).
  Bringing Mastra's suspend/resume/checkpoints/run registry in would create a second durable
  orchestration system to keep in sync with ours. Mastra stays only the inner LLM tool loop
  (or is swapped later behind `AgentExecutor`). Evaluation/observability utilities may be
  adopted only if they are storage-independent (OTel/evals of traces); verify license/edition.
  Domain correctness golden tasks, capability governance and tenant fairness still stay ours.
- Claims to verify against primary docs before relying on them: "native Inngest & Temporal
  runners", provider counts, whether durable agents/evals are in the open-source edition vs an
  `ee`/enterprise package, and exact Postgres checkpoint support.

### Owner proposal: bring the loop in-house (2026-12-19) — staged, yes

"Build what Mastra provides into our workflow engine, then build the rest ourselves."

Verdict: good destination if staged and scoped. What Mastra actually provides for us is only:
provider/model calling, a tool-calling loop, token usage and step callbacks. We already own the
durable workflow engine, agent tasks, queue, approvals, budgets, tool contracts (after capability
unification) and domain tools. Bringing the loop in-house removes the third engine and lets
trace/budget/approval/cancel be enforced natively instead of via Mastra step callbacks. It is not
a big-bang rewrite; the loop is the smallest part of the stack.

Scope guardrails — build only the needed subset:

- **Do build:** model gateway using the existing `ai-generation` `LLMProvider.generate(req)`
  port (one credential/model/metering path for planner + generation); a native single-agent
  tool-calling loop in the agent worker (provider call -> validate/execute tool calls through
  `invokeCapability` with agent actor context -> append results -> repeat until final answer,
  step limit, budget stop, cancellation or approval park); step/tool trace written on every
  iteration; provider retry/backoff on 429/5xx, parallel tool-call handling, usage accounting and
  finish/stop reason normalization. Use official provider SDKs (OpenAI, Anthropic), not raw HTTP.
- **Do not build:** a second durable execution/run-state store (use existing agent tasks +
  workflow engine), memory/RAG platform, Studio/dashboard, Mastra's evals UI, MCP server. Use
  OTel directly for spans; keep our own golden eval harness minimal.
- **Do not put the loop inside the workflow runner.** Keep the workflow engine deterministic.
  Add one `agent` step that delegates to the agent domain (single bounded task, returns output/
  draft, idempotent by workflow run + step id); the run parks natively while the task runs or
  awaits approval. Agent-triggered workflows stay a capability (start/wait).

Order: (1) capability unification + capability-owned tools; (2) real trace store + golden eval
baseline while Mastra still runs; (3) native loop on one bounded agent (e.g. analyst read-only or
site-builder draft) behind the same `AgentExecutor`, executing the same golden evals against both
implementations (task success, tool accuracy, cost, latency); (4) switch default on parity, keep
Mastra behind a flag briefly, then delete `@mastra/core` imports; (5) workflow `agent` step and
tenant fairness / rate-limit / budget reservation work. If parity fails or effort exceeds a
timebox, Mastra stays as the leaf loop — no harm done because the interface and evals remain
useful either way.

## Audit of `packages/server/src/domains/agent/mastra` (2026-12-19)

Owner: evaluate all code inside Mastra — what in that implementation makes sense for us; since
we already own the surrounding runtime, unify around what we write rather than adding more.

Counts (non-test files): **32 files, 4,928 lines**. 17 files import `@mastra/*`; 15 do not.
Only **two runtime imports** exist:

- `Agent` — only `executor.ts:1`; constructs an agent and calls `agent.generate(...)`.
- `createTool` — 12 tool files, each wrapping our own schema/execute logic.

Everything else from Mastra is type-only (`LLMStepResult`, `ToolsInput`,
`OpenAICompatibleConfig`). Of the 4,928 lines: **3,182 lines / 21 files are tool logic** (schemas,
proposals, drafts, reads, scope, per-agent modules) — ours. The other 11 files (1,746 lines):
`mock-orchestrate.ts` 586 (our deterministic test script), `executor.ts` 401, `scope.ts` 169,
`context.ts` 128, `artifacts.ts` 96, `resolve-planner-model.ts` 85, `format-steps.ts` 73,
`guards.ts` 64, `orchestrate-output.ts` 59, `orchestrate-prompt.ts` 46, `types.ts` 39 — also ours
except the `Agent.generate` call shape and Mastra model-id format.

Conclusion: there is no body of Mastra implementation we should port into our workflow engine.
Mastra supplies two primitives: `Agent.generate` tool loop and `createTool` wrapper. Owning the
loop = writing those two primitives on our own contracts. Unification lever: one `ToolDefinition`
(name/description/input/output schema/execute with actor context) derived from domain
capabilities; one `ModelProvider` gateway on the existing `ai-generation` LLMProvider port; one
native loop + trace record. Replace the 12 `createTool` imports with the adapter, move model
resolution to our provider gateway, then delete `Agent` import on parity. Do not add more
Mastra modules; nothing in this folder justifies it.

## Using Mastra's GitHub source as reference (owner question, 2026-12-19)

Clarification (owner follow-up 2026-12-19): the owner does not want to preserve Mastra 1.57.0
behaviour or chase version parity. Target our own requirements and the latest upstream patterns
from Mastra/other engines; implement the correct new behaviour and cover it with our tests. The
reference version/commit is recorded in the design notes for reproducibility only. "Parity" in
this note means "our acceptance tests/golden evals pass", not bug-for-bug equality with 1.57.0.
Dependencies still stay exact-pinned in the lockfile for reproducible builds and deliberate
upgrades; "latest reference for design" is not "unpinned installs at runtime".

Clarification (owner question): the "match our installed version" rule applies only to the Mastra
parity baseline — what our runtime actually executes today. For design inspiration from Mastra's
latest stable and from the other engines, read their current releases and record the exact
version/commit; then deliberately choose which newer patterns to adopt in our native loop and
cover them with tests. Do not blindly port the latest behaviour into the parity baseline.

Yes. Read the upstream source at the tag matching our installed version (`@mastra/core@1.57.0`
→ repo `github.com/mastra-ai/mastra`, tag v1.57.0 if present) to learn the edge cases of the tool
loop, then implement our own contracts. Installed package metadata: license `Apache-2.0`,
repository `https://github.com/mastra-ai/mastra`. Apache-2.0 permits use, modification and
distribution (including commercially) with copyright/license notices retained and changes
noted; it is not copyleft. Check per-directory licence for any `ee`/enterprise-marked export
before reusing those files.

Study list: the agent tool loop (parallel/multiple tool calls, tool error results, max steps /
stop conditions, finish reason normalisation, usage aggregation, message history handling),
`createTool` input validation and schema conversion, provider adapters' tool-call id mapping and
stop reasons (OpenAI/Anthropic), and how step callbacks expose data. Treat source as a map of
edge cases to encode in our own tests first, then write our
`ToolDefinition` / `ModelProvider` / `AgentLoop`; no wholesale copy, no Mastra-internal types in
our domain. Our `mock-orchestrate` + planned golden evals give the parity check.

## Prior-art study beyond Mastra (owner question, 2026-12-19)

Yes — study several open-source engines for *patterns*, then implement the small subset we need
on our own contracts. Do not paste code from multiple frameworks together; extract behaviours and
edge cases, put them in our tests, implement natively. Copy code only from permissive licences
(Apache-2.0/MIT) with notices preserved; never copy AGPL/BSL/enterprise-marked source.

| Engine (licence) | Pattern worth borrowing | Do not take |
|---|---|---|
| LangGraph.js / LangGraph (MIT) | checkpoint per super-step, `interrupt()` + explicit resume value, state inspection/time-travel, node-level retry | whole graph runtime / checkpointer; our workflow runs + tasks already own durability |
| OpenAI Agents SDK (MIT) | tiny run loop, `handoff` as tool-like control transfer, input/output guardrails as validation hooks, run state, nested trace spans, max turns | OpenAI-hosted traces, OpenAI-specific responses API as the only path |
| CrewAI (MIT) | role/goal/task decomposition, sequential vs hierarchical process, delegation | whole crew runtime/prompt-heavy orchestration (Python) |
| AutoGen / AG2 (MIT) | agent-as-tool, group-chat speaker selection, explicit termination conditions, event-driven message exchange | whole actor/conversation runtime |
| Microsoft Agent Framework (MIT) | typed agents + workflows, middleware/interceptors for policy, checkpointing design | full SDK / .NET-Python runtime |
| PydanticAI (MIT) | typed deps injected into tools, validated structured output with bounded retry, usage limits | Python specifics |
| Vercel AI SDK (Apache-2.0) | provider/model abstraction, tool-call/result message parts, `stopWhen`/max steps, streaming semantics | UI/chat framework, or its workflow features |
| LlamaIndex Workflows (MIT) | typed events between steps, retries, step-level serialisation | replacing our workflow language |
| Temporal (MIT) | deterministic replay, activity idempotency, workflow/activity ids (we already use versions of this) | durable runtime itself |
| Mastra (Apache-2.0 core) | tool loop, step callbacks exposing usage/tool results, `createTool` validation | workflows/durable/memory/evals modules |

Multi-agent (owner follow-up): do we need the network too? Product-level answer: multiple
specialists already exist (analyst, site_builder, audience, localization, migration, ops) but only
as separate runs. Multi-agent composition is needed for requests that span specialists without
the user chaining them manually — but not all topologies are needed, and not first.

Build in this order when the trigger exists (users routinely need cross-specialist outcomes or a
single workspace request must route itself):

1. Deterministic multi-agent workflows — existing workflow engine + new `agent` step; sequence
   typed agents (e.g. import -> site_builder -> localization -> redirects). No model chooses the
   topology. First, lowest risk, covers known pipelines.
2. Delegation as a tool (agent-as-tool / subagent call) — a parent agent calls a named specialist
   for one bounded task and gets its result back. Child sees only its catalogue tools/draft kinds;
   effective authority = parent's grant ∩ child's catalogue ∩ user permissions; budget is
   reserved/split from parent; child run recorded with parent id, nested trace, cancellation and
   approval parking propagate. Depth/step/cost caps. This is the most useful "smart" form.
3. Handoff — only if there is a general/triage chat agent that should transfer control to a
   specialist rather than continue. Not needed for typed runs the user picks directly.
4. Supervisor planner selecting specialists — general workspace assistant routing; build after
   native single loop + traces + capabilities + eval are solid.

Do NOT build open-ended agent networks, group chat, debate/consensus: no concrete product need,
high token cost/latency, non-deterministic, hard to audit/approve.

Owner correction (2026-12-19): the value is not siloed agents but the user getting a cross-specialist
outcome through one request — governed collaboration. So the first slice is a **real two-agent
deterministic workflow**, not a lone agent demo. Freeze these contracts now so nothing blocks:

- `RunRef`: runId, rootRunId, parentRunId, depth, orgId, agentType, actor {userId, agentId,
  channel, grantId}, status. Every task/draft/effect/trace row carries run id.
- `BudgetEnvelope`: tokens/cost limits per run with reserved/spent roll-up; child reserves from
  parent remaining, unused returns; checks hit the nearest envelope and the root.
- `CapabilityGrant`: effective set computed at child creation = parent grant ∩ child catalogue ∩
  user permissions ∩ channel exposure; stored snapshot; never widened; approval/cancel propagates.
- `TraceContext`: traceId + parent span id + root/parent run id; model, tool, approval spans link
  into one tree across agents.
- Workflow `agent` step: idempotency key `(workflowRunId, stepId)` (attempt-safe), input, agentType,
  result {runId, output, draftIds}; parks while child runs / awaits approval; errors and budget
  refunds are explicit.
- `callAgent` tool contract (designed now, implemented later): allowed target types, depth cap,
  input schema, returns child output; this is the agent-as-tool form.

First slice: capability unification for the domains used + real trace/eval + `agent` workflow step
+ one deterministic chain of two existing typed agents (e.g. site_builder draft → localization
translation, or migration → site_builder) under one root run with shared budget, authority
intersection, approval propagation and one trace tree. Mastra may remain the loop for this slice
behind `AgentExecutor`; swap the native loop on eval parity. Then agent-as-tool when the user
should not have to pick the chain; supervisor/handoff only later; networks/debate never unless a
concrete need appears.

Design patterns to combine on our side (one place each): loop + max steps + usage accounting;
tool definition with schema validation and actor/authority context (our capability contract is
the thing no engine gives us); guardrails as input/output validation hooks; typed dependencies
for tools (agent org/run/capability client); validated final output with bounded retry; approval
as explicit park + resume value; middleware/interceptor points for budget/kill-switch/trace;
trace spans modelled run → step → model call → tool call.

Process: short prior-art spike (~1-2 days), one page per chosen engine with source links/version
and adopted/rejected patterns; turn the adopted behaviours into our own tests/spec; implement the
native loop; run the same golden evals against Mastra and native. Scope stays: single-agent tool
loop, approvals, trace; multi-agent handoff/group-chat only when a concrete use case needs it.

