# AR-C1 — native model gateway and agent loop

**Status:** implemented in lane L72 (AR-C1), 2026-12-20, including the dual-review fix round.
**AR-C2 addendum (lane L75, 2026-12-20):** complete. Every agent tool is now a framework-neutral
definition (capability-derived first-slice tools still execute through `invokeCapabilityForRun`),
the native loop is the only `orchestrate` executor for every catalogue agent type and untyped
runs, the selection env switch/type lists and the framework fallback were removed, and
`@mastra/core`/its wrapper folder were deleted. The interim scope/fallback paragraphs below
describe C1; where they differ from this addendum, the addendum wins.
Model configuration is read only from `AGENT_PLANNER_MODEL`; the removed aliases are ignored.
The capability tool has one outcome policy (`executeCapabilityTool`): policy denials are
model-visible refusals, authority failures abort the run, and the native loop builds capability
tools once from the B2 catalogue (converted definitions omit capability ids there).
**Plan:** [AGENT-RUNTIME-LANE-PLAN.md](./AGENT-RUNTIME-LANE-PLAN.md) wave 5,
[AGENTIC-RUNTIME-BUILD-PLAN.md](./AGENTIC-RUNTIME-BUILD-PLAN.md) §5/§6,
[AGENT-LOOP-PATTERN-SYNTHESIS.md](./research/AGENT-LOOP-PATTERN-SYNTHESIS.md) C-1…C-11.
**Code:** `packages/server/src/domains/agent/native/`, `composition/agent-executors.ts`,
`domains/agent/{tool-deps,tool-guards,executor-deps,orchestrate-output,orchestrate-prompt}.ts`.

## Scope and provider versions

Native loop behind the existing `AgentExecutor` for `site_builder`, `localization` and untyped/legacy
runs whose whole allowlist is the five first-slice tools. All other agent types/tools stay on Mastra.
Selection is a production env/config switch (`AGENT_NATIVE_LOOP`, `AGENT_NATIVE_LOOP_AGENT_TYPES`,
`AGENT_NATIVE_LOOP_UNTYPED`); `AGENT_NATIVE_LOOP=off` restores Mastra and skips native config parsing.

Single-step model calls use Vercel AI SDK (`ai@7.1.15`, `@ai-sdk/openai@4.0.141`,
`@ai-sdk/anthropic@4.0.125`, Apache-2.0) with `generateText`: `maxRetries: 0`, tools with no
`execute`, one step. The SDK never executes a tool or owns loop state.

## Loop contract

- One iteration = one accepted model call + its validated tool batch. Provider retries (inside the
  gateway) and hook re-entries do not consume a step; the total hook re-entry budget is bounded
  across the run (`reentryRetries`, fail-closed when exhausted).
- Stop causes: `model_finished`, `max_steps`, `stop_condition`, `budget_exhausted`, `cancelled`,
  `approval_required`, `failed`, `invalid_output`. A non-terminal/zero-output provider finish is
  terminal (no spin). Caller abort is `cancelled`; timeout/deadline is `failed` with `timeout`.
- Tool batches are atomic against the remaining tool allowance (a batch over it runs nothing).
  Approval-gated or side-effecting calls make the batch sequential; pure reads run parallel with a
  cap. Records and transcript results are written in original tool-call order.
- Reserved control args (`resumeData`, background keys) are stripped before validation; typed
  dependency keys (`context`, `deps`, `actor`, `run`, …) are rejected. Only offered tools are listed
  in unknown-tool errors.
- Tool errors are fixed/redacted model-visible results: invalid JSON/args, unknown/hidden tool,
  execution failure, output schema failure, approval rejection. Policy denial is a payload-free
  denied result and the loop continues. Authority/revocation failures abort the run (`failed`).
- Hooks: `beforeRun`, `beforeModel`, `afterModel`, `beforeTool`, `afterTool`, `afterIteration`;
  verdicts allow/block/replace/retry/approve. Thrown or malformed verdicts fail closed. Replacement
  messages/parts are structurally validated; `approve` never grants a missing human approval. Block
  results stop `stop_condition` with error type `hook_blocked`, which the executor maps to
  `AGENT_BLOCKED` (failed), not a completed run.
- Structured output: deterministic JSON parse + Zod validation; at most one repair turn (separate
  from tool retries); then `invalid_output`, or an explicit `usedFallback` output when configured.
- Canonical transcript: system/user/assistant/tool with tool_call ids, results/errors and
  providerOptions passthrough (signed thinking preserved). Truncation drops oldest turn groups with
  a marker; if the newest group is over the budget its payloads are replaced with explicit
  `__transcript_truncated` markers; if the bound still cannot be met the run fails closed
  (`transcript_overflow`) without calling the model.

## Model gateway

The gateway owns credential/model resolution, allowlist, usage normalisation, retry policy, fallback
targets and per-attempt accounting. Retry only 408/425/429, any 5xx and network/per-attempt timeout;
never 400/401/403/404/409, quota, auth or caller abort. Retry-After under 60 s is honoured; a longer
value is not retried on that target (the gateway moves to a configured fallback target, else fails).
Attempts are capped explicitly; each attempt has its own timeout distinct from the total deadline.
A failed attempt never executes tool calls.

Usage is normalised per attempt from AI SDK/provider shapes: missing details are `null` +
`unknown`, reported zero is known zero, cost is unknown unless supplied. Usage attached to a transport
error is preserved. `reachedModel` distinguishes attempts that reached the transport from
never-reached attempts: pre-send/pre-inference failures (connect/DNS failure, 4xx/429) are
`reachedModel: false` and release their hold; timeout/5xx/unknown failures with no usage are
reached-unknown and charge the reserved estimate (flagged unknown). A successful response with
unknown usage is also charged the estimate.

## Budget accounting (A1)

- Each provider attempt reserves at most the envelope's remaining tokens (clamped), consumes known
  actual usage (or a known input+output sum), releases unused; a reached attempt whose usage is
  unknown is charged the reserved estimate and flagged unknown. A never-reached attempt releases.
- `consume` returns a typed result: `BUDGET_EXCEEDED` (also normalised at the composition ledger)
  releases the hold best-effort and stops `budget_exhausted`; other settlement failures release and
  fail with `budget_settlement_failed`.
- Reservation idempotency keys are execution-unique (`model:{runId}:{executionId}:{seq}`) so a
  reclaimed run never reuses a settled key. Before reserving, `releaseRunHolds` releases held
  reservations left by a crashed execution of the same run, but only holds older than the stale
  threshold (default 10 minutes) so a concurrent duplicate execution's fresh hold is not stolen;
  the worker's single-flight claim prevents normal overlap. Reservation `ref` carries the
  execution id.
- **Envelope scope:** the A1 envelope covers gateway (planner) attempts only. Tool-side capability
  generation tokens are added to the run's reported tokens and checked against the tenant run
  ceiling at completion (`token_ceiling` / `budget_exhausted`), but are not retro-reserved on the
  parent envelope. Routing capability generation through the ledger is a named follow-up.
- **Production wiring:** `createAgentExecutorsForServer` receives the tenant budget policy
  (`createAgentBudgetExecutorDeps`/`agentExecutorBudget` from `tenant_settings.agentBudget`,
  `resolveBudgetPolicy`) and passes it to both the Mastra and native executors, so the native
  run-ceiling check is live in production rather than an inert dependency.

## Executor / worker mapping

| Loop stop cause | Executor behaviour | Worker outcome |
|---|---|---|
| `model_finished` | returns completed output with `stopCause` | `completed` |
| `max_steps` | returns `stoppedReason: max_steps` | `max_steps` (completed row) |
| `stop_condition` (tool-call limit) | returns `stoppedReason: action_ceiling` | `action_ceiling` |
| `stop_condition` (hook/custom) | throws `AGENT_BLOCKED` (hook_blocked) or `AGENT_STOPPED` | failed, `stoppedReason: stop_condition` |
| `budget_exhausted` (attempt or run ceiling overage) | throws typed budget error / returns token_ceiling | failed or completed `budget_exhausted`, `stoppedReason` carried |
| `cancelled` | throws `AGENT_CANCELLED` / `AGENT_KILLED` | failed `cancelled` / `killed` |
| `approval_required` | parks (existing CAS) and throws approval validation | `awaiting_approval` (not failed) |
| `failed` | throws `AGENT_RUN_FAILED` | failed, `stoppedReason: failed`/cause |
| `invalid_output` | throws `AGENT_INVALID_OUTPUT` | failed, `stoppedReason: invalid_output` |

The worker puts the native stop cause into `__agentOutcome.stoppedReason`, includes it in failure
diagnostics, and labels the executor (`native`/`mastra`/`legacy`) from the same selection predicate.
Model attribution prefers the last successful provider attempt, so a fallback model is reported.

## Approvals, grant and authority

Approval truth remains `agent_approvals` (`approvedTools`/`rejectedTools`), read by the executor.
The stored capability snapshot is resolved before the approval gate, so a never-granted guarded
tool is not offered and cannot park the run; a missing snapshot fails closed. Pre-flight
parking/rejection and CAS behaviour match Mastra/D1; no auto-approve, no new approval model, no
model-authored consent. Authority that was held and is later revoked/removed aborts the run through
the loop's pre-model/tool grant re-check and the capability seam's live revocation.

## Trace (E1)

Run → step → model_attempt → tool_call spans under one trace. Model attempt spans carry provider,
model, prompt hash, usage and finish/error; tool spans carry tool/capability, args/result, and
grant/idempotency refs when available. All start/end operations are wrapped so tracing cannot replace
a run result. A workflow child uses the D1-carried `__workflowTrace` directly as its run context
(validated `runId === taskId`), never deriving a second child from it. Approval spans remain deferred
because `agent_approvals` exposes no approvalId+toolCallId pair.

## Layering

The tool dependency/scope vocabulary (`tool-deps.ts`), guard predicates (`tool-guards.ts`), executor
lifecycle deps (`executor-deps.ts`) and orchestrate output/prompt helpers are framework-neutral and
consumed by both Mastra and the native loop. The Mastra capability adapter lives in
`mastra/capability-tool.ts`; the B2 run-local catalogue imports no Mastra code.

## Open items

- Approval spans (no approvalId exposed); per-approval args binding remains the existing tool-level
  limitation.
- Capability (tool-side) generation tokens are not reserved/charged on the A1 envelope (planner-only
  envelope documented above); the run ceiling includes them.
- Workflow agent children have no `registeredAgentId` (pre-existing D1 defect; coordinator follow-up),
  so their run context/tool scope remains the documented gap.
- AR-C2 implemented the native live eval adapter (ModelGateway + real executor/tool driver);
  parity/baseline is now the golden corpus expectations against the native run (fixture 13/13),
  with bounded live smoke recording model, tokens, latency and divergences (cost is unknown
  because the C1 gateway/AI SDK do not price tokens).
