# R1 — TypeScript-native agent loops

**Status:** Stage 0 research note, 2026-12-19. Research only — no production code changed.
**Parent:** [STAGE-0-AGENT-LOOP-RESEARCH-BRIEF.md](../STAGE-0-AGENT-LOOP-RESEARCH-BRIEF.md) (lane R1),
[AGENTIC-RUNTIME-BUILD-PLAN.md](../AGENTIC-RUNTIME-BUILD-PLAN.md) workstreams **C** (model gateway + native loop)
and **D** (workflow `agent` step, wake, approval, trace).
**Method:** read official docs and the pinned source files at the tag/commit below on 2026-12-19. No AI-generated
comparison pages used. No source code copied; API names, defaults and behaviours are recorded as facts.
**Installed baseline for reference:** `@mastra/core@1.57.0` (Apache-2.0) in `packages/server/node_modules` — its
loop lives under `dist/loop/workflows/agentic-loop|agentic-execution`; the design reference below is the newer
stable **1.91.0**, whose loop is restructured (`loop/loop-builder.ts` + `loop/shared/continuation-core.ts`).

## Version pins

| Engine | Package / version | Tag → commit | Published | Licence | Runtime / model layer |
|---|---|---|---|---|---|
| Mastra | `@mastra/core@1.91.0` | `@mastra/core@1.91.0` → `654721f9c636cba5044ee05dd0179602a3085998` (tag object `d483975d…`) | 2026-12-18 | Apache-2.0 (core; per-directory check for `ee`/enterprise paths) | Node ≥22.13.0, ESM; wraps AI SDK v5/v6/v7 provider types internally |
| OpenAI Agents SDK (TS) | `@openai/agents@0.24.0` (`-core`, `-openai`, `-realtime` same version) | `v0.24.0` → `3f3d0a6880e666a9232229eb7d3efd54d513e417` | 2026-12-18 | MIT | Node + edge/browser shims; depends on `openai@^7.71.0` |
| Vercel AI SDK | `ai@7.1.15` | `ai@7.1.15` → `2c0eaadde765c073535dfe668dbcea3e1dc56c0c` | 2026-12-18 | Apache-2.0 | Node ≥22; `@ai-sdk/gateway@4.0.176`, `@ai-sdk/provider@4.0.43`, `@ai-sdk/provider-utils@5.0.96` |
| LangGraph.js | `@langchain/langgraph@1.8.1` | `@langchain/langgraph@1.8.1` → `1ceacb8439de8470e06f4489b1daa1496df8552b` | 2026-12-14 | MIT | Node ≥18; `@langchain/core@^1.3.4` peer; `langgraph-checkpoint@^1.2.3` |

Sources are linked in each engine section. GitHub `blob`/`tree` links use the pinned tag; raw links were used to
read the exact text. Package metadata read from the npm registry (`/latest` endpoints) and GitHub git-ref/tag APIs.

---

## 1. Mastra 1.91.0

### Sources read

- Loop composition, iteration topology, eager dispatch: [`packages/core/src/loop/loop-builder.ts`](https://raw.githubusercontent.com/mastra-ai/mastra/%40mastra/core%401.91.0/packages/core/src/loop/loop-builder.ts)
- Shared continuation decision (stop causes, feedback stop, hook ladder): [`loop/shared/continuation-core.ts`](https://raw.githubusercontent.com/mastra-ai/mastra/%40mastra/core%401.91.0/packages/core/src/loop/shared/continuation-core.ts)
- Loop entry, options: [`loop/loop.ts`](https://raw.githubusercontent.com/mastra-ai/mastra/%40mastra/core%401.91.0/packages/core/src/loop/loop.ts), [`loop/types.ts`](https://raw.githubusercontent.com/mastra-ai/mastra/%40mastra/core%401.91.0/packages/core/src/loop/types.ts), [`loop/loop-runtime.ts`](https://raw.githubusercontent.com/mastra-ai/mastra/%40mastra/core%401.91.0/packages/core/src/loop/loop-runtime.ts)
- Tool step, errors, approval, suspends: [`loop/workflows/agentic-execution/tool-call-step.ts`](https://raw.githubusercontent.com/mastra-ai/mastra/%40mastra/core%401.91.0/packages/core/src/loop/workflows/agentic-execution/tool-call-step.ts)
- Parallelism policy: [`tool-call-concurrency.ts`](https://raw.githubusercontent.com/mastra-ai/mastra/%40mastra/core%401.91.0/packages/core/src/loop/workflows/agentic-execution/tool-call-concurrency.ts), [`tool-approval-verdict.ts`](https://raw.githubusercontent.com/mastra-ai/mastra/%40mastra/core%401.91.0/packages/core/src/loop/workflows/agentic-execution/tool-approval-verdict.ts)
- LLM step (fallbacks, retries, spans, processors): [`llm-execution-step.ts`](https://raw.githubusercontent.com/mastra-ai/mastra/%40mastra/core%401.91.0/packages/core/src/loop/workflows/agentic-execution/llm-execution-step.ts)
- Timeouts/abort composition: [`loop/timeout.ts`](https://raw.githubusercontent.com/mastra-ai/mastra/%40mastra/core%401.91.0/packages/core/src/loop/timeout.ts)
- Edge-case tests: [`provider-tool-terminal-error.test.ts`](https://raw.githubusercontent.com/mastra-ai/mastra/%40mastra/core%401.91.0/packages/core/src/loop/provider-tool-terminal-error.test.ts), [`zero-output-finish.test.ts`](https://raw.githubusercontent.com/mastra-ai/mastra/%40mastra/core%401.91.0/packages/core/src/loop/zero-output-finish.test.ts), [`eager-tool-dispatch-loop-boundary.test.ts`](https://raw.githubusercontent.com/mastra-ai/mastra/%40mastra/core%401.91.0/packages/core/src/loop/eager-tool-dispatch-loop-boundary.test.ts)
- Docs at the same tag: [`docs/agents/structured-output.mdx`](https://raw.githubusercontent.com/mastra-ai/mastra/%40mastra/core%401.91.0/docs/src/content/en/docs/agents/structured-output.mdx), [`docs/agents/guardrails.mdx`](https://raw.githubusercontent.com/mastra-ai/mastra/%40mastra/core%401.91.0/docs/src/content/en/docs/agents/guardrails.mdx), [`mastra.ai/docs/agents/tools`](https://mastra.ai/docs/agents/tools), [`mastra.ai/llms.txt`](https://mastra.ai/llms.txt) (model strings, Mastra Gateway quickstart)
- Package: [npm `@mastra/core@1.91.0`](https://www.npmjs.com/package/@mastra/core/v/1.91.0)

### Patterns

**Loop contract (C1).** The in-process agent loop is an outer `dowhile` over a single-iteration workflow of
steps: LLM execution → map tool calls (and resolve per-step concurrency) → `foreach(toolCallStep)` → LLM mapping
→ background-task check → signal drain → `isTaskComplete` scorer → goal step. The continuation predicate then
builds a `StepResult` for the iteration (content slice, `usage`, `finishReason`, tool calls/results, `request`,
`response`, warnings), pushes it onto accumulated steps and decides whether to loop. `stopWhen` and
`onIterationComplete` receive those accumulated steps. Source: `loop-builder.ts` (buildIterationWorkflow,
buildContinuationPredicate), `continuation-core.ts`.

**Parallel / multiple tool calls (C1).** Every tool call in a model turn runs through a bounded `foreach` with
concurrency. Default limit is 10 (`DEFAULT_TOOL_CALL_CONCURRENCY`). Concurrency collapses to 1 when a run-wide
approval policy is set, when any active tool has a static approval flag or suspend schema (default `'available'`
strategy), or — under the opt-in `'called'` strategy — when a tool the model actually called needs approval.
Function-valued approval policies are evaluated per emitted call; a policy that throws is treated as requiring
approval. Verdicts are cached for the batch, but only when `toolCalls.length <= concurrency`; calls that had to
wait for a slot are re-judged when they start. On resume the limit is recomputed from the persisted call batch.
Source: `tool-call-concurrency.ts`, `loop-builder.ts` (map-tool-calls + foreach concurrency), `tool-approval-verdict.ts`.

**Eager dispatch (C1 edge).** For `Agent.stream()` only, a completed tool call can start while the model is still
streaming (`eagerToolExecution: true`, defaulted by `Agent.stream`). Eager attempts are fail-safe: a bailout/
suspension/"must not run" outcome hands the call back to the normal `foreach` without recording a result; an
eager call that did run is carried into the conversation before any replacement attempt. Source:
`loop-builder.ts`, `eager-tool-dispatch-loop-boundary.test.ts`.

**Tool errors and refusals (C2).** Errors are normalised into a model-visible error result; only authorization
denials and aborts are special:

| Situation | Behaviour |
|---|---|
| Arguments are `null`/`undefined` (JSON could not be parsed) | error result naming the tool and asking for valid JSON arguments; loop continues |
| Unknown tool, or tool hidden by `activeTools` | `ToolNotFoundError` with the list of offered/available tool names only; returned as error result |
| Tool `execute` throws | serialized tool error (`name`/`message`/`stack` preserved as a plain object across the workflow boundary); returned as error result |
| Tool output validation fails | flagged with a model-facing validation error so the model can correct the call; the result is still returned |
| Tool approval rejected | rejection output becomes the tool result; the model can adapt |
| `FGADeniedError` (authorization) | re-thrown, **not** turned into a tool result |
| Request aborted while the tool runs | marked `aborted: true`, no fake error result, so resume does not read the abort message as success |
| Provider-executed tool abandoned by a terminal stream error | reconciled to an `output-error` part; already-completed provider results stay; streamed-but-incomplete arguments are dropped; original provider error is still surfaced |
| `activeTools` enforcement | tool key resolves by map key, provider name, then tool id; hidden tools are rejected |

Tool hooks: agent-level `beforeToolCall` may return `{proceed:false, output}` to block a call (blocked calls never
run and are not logged by `afterToolCall`); `afterToolCall` runs on completion or error and must return void.
Provider-executed tools do not trigger these hooks. Source: `tool-call-step.ts`, `tool-approval-verdict.ts`,
`provider-tool-terminal-error.test.ts`, tools docs.

**Stop conditions (C3).**

- Stop causes are explicit: `model_finished`, `max_steps`, `stop_condition`, `iteration_hook`,
  `feedback_complete`, `delegation`. `finishReason` alone does not express who ended the loop.
- `maxSteps` is a hard ceiling; `stopWhen` predicates (array = any match) run over accumulated steps.
  Processor-retry steps (`finishReason: 'retry'`) do **not** count against `maxSteps`; retries are bounded by
  `maxProcessorRetries` (safety cap 3 for error-processor retries).
- Two continuation ladders exist (in-process `default` vs durable). In the default ladder the feedback stop is
  soft (hook `{continue:true}` can override), `stopWhen` runs whenever the model wants to continue, feedback after
  a matched `stopWhen` is injected but still stops, and feedback force-continue requires a finite `maxSteps`.
  Durable differs because a persisted stop record must not be reopened on redelivery.
- A stop condition that throws while the run can continue fails the run immediately; after the step budget is
  spent, caller conditions are bounded to 250 ms and failures/timeouts are logged and attributed to `max_steps`.
- `onIterationComplete` can return `{continue, feedback}`. Two-phase stop: `{continue:false, feedback}` runs one
  more model turn with the synthetic feedback, then stops. Errors in the hook are logged, never fail the run.
- Zero-output edge: a clean `finishReason: 'other'` with no tool calls and no text is converted to a synthetic
  `AGENT_STREAM_ERROR` and routed through error processors (otherwise the loop re-sends the identical request
  until `maxSteps`); text + `other`/`unknown` ends cleanly; a tool call + `other` continues the loop.
- Abort (`finishReason: 'abort'`) ends the run; `onAbort` gets completed steps and in-flight text. Timeouts
  (`modelSettings.timeout`: `stepMs`/`totalMs`/`firstChunkMs`) produce `MastraTimeoutError`, deliberately distinct
  from a caller abort (a timeout is a failure, not a clean cancellation). Guards race providers that ignore
  `abortSignal`; total-deadline save waits at most 1 s. Source: `continuation-core.ts`, `loop-builder.ts`,
  `timeout.ts`, `zero-output-finish.test.ts`.

**Usage accounting (C4).** Each LLM step carries `usage` (normalised `inputTokens`/`outputTokens`/`totalTokens`);
stream chunks expose `totalUsage`; accumulated `StepResult[]` expose per-step and summed usage to `stopWhen` and
to `onIterationComplete`. On a tool-approval suspend the suspended step's usage and provider metadata ride the
first suspension chunk and are consumed once so parallel/suspended calls do not double-report. Mastra itself
does not reserve or charge; its built-in `TokenCostControl` processor checks cumulative estimated cost from
observability storage before an LLM call, and the docs state checks are approximate and metrics persist
asynchronously — a fast loop can overshoot. Source: `loop-builder.ts`, `tool-call-step.ts` (takeSuspendedStep),
`llm-execution-step.ts`, guardrails docs.

**Structured output (C5).** `structuredOutput` accepts Standard JSON Schema (Zod/Valibot/ArkType) or JSON Schema.
`response.object` is parsed and validated; `errorStrategy` is `strict` (throw), `warn` (log, no object) or
`fallback` (substitute `fallbackValue`, flagged by `usedFallbackValue`). There is no automatic model-retry loop on
validation failure: strict throws, and the options for weaker models are `jsonPromptInjection` (`'inline'`/
`'system'`/`'auto'`; required for Gemini 2.5 with tools), a separate structuring model (extra LLM call, cost and
latency), or `prepareStep` to split tool steps from the structuring step. For durable/evented agents validation on
another server uses only the stored JSON Schema, so coercing/preprocessing Zod features (`z.coerce`, `z.preprocess`,
`.catch()`) can reject an answer that would have passed in-process. Source: structured-output docs.

**Guardrails / hooks (C7).** Hook points in order: agent-level `beforeToolCall`/`afterToolCall`; `prepareStep`/
`processInputStep` before each model call (model, toolChoice, activeTools, messages, workspace, structuredOutput
overrides); `inputProcessors` + `llmRequestInputProcessors` before the model; `outputProcessors` on model output;
`errorProcessors.processAPIError` on model errors; tool-result processors after `execute`; `onIterationComplete`
after an iteration. Processors `abort()` → run stops immediately with a `tripwire` chunk/reason; `onViolation`
fires for aborts (except tool-result/streaming-workflow paths). Built-ins include prompt-injection, moderation,
PII, system-prompt scrub, token limiter, and cost control. Tool approval is a suspend (section below). Source:
`llm-execution-step.ts`, `tool-call-step.ts`, guardrails docs, processors docs index.

**Retries/backoff and 429 (C8).** `maxRetries` is resolved per model/agent (`modelConfig.maxRetriesConfigured`
wins, else `modelSettings.maxRetries`, else model default) and passed to the underlying AI SDK provider layer,
which owns HTTP retry/backoff. Above that, Mastra adds: an ordered fallback model list (the next model is tried
when a model fails before producing calls; the model span is re-stamped with the model that served the request);
error processors that may return `{retry: true}` (the error chunk is deferred until processors decide); and
`maxProcessorRetries` for processor-triggered retries. Retry re-enters the step as a fresh invocation. Tool side
effects have no engine-level idempotency: the tool step/capability must supply it (our capability idempotency key).
Source: `llm-execution-step.ts`, `loop/types.ts`, `provider-tool-terminal-error.test.ts`.

**Tool definition shape (C9).** Tools must be created with `createTool({ id, description, inputSchema,
outputSchema, execute(input, context), ... })`; plain object tools silently fail to execute (docs). Lookup accepts
the tools-map key, provider name, or tool id; concurrency/approval lookup mirrors that order. Schema is Standard
Schema (Zod), validated before approval and before `execute`; output is validated against `outputSchema` and
model-facing validation errors are preserved. `execute` receives validated input plus execution context
(`requestContext`, `tracingContext`, `abortSignal`, workspace, MCP, etc.); per-call approval is
`requireApproval` boolean/function, with `beforeApproval`, `onInputAvailable`, `onOutput`, and approval exemption
supported internally. Tool-level FGA is enforced inside the tool wrapper on every execution path. Source:
tools docs, `tool-approval-verdict.ts`, `tool-call-step.ts`.

**Provider gateway (C10).** Models are configured as `provider/model` strings or `mastra/...` through Mastra
Gateway (a hosted service: one key, failover, spend caps, per-request cost tracking, `402 insufficient_credit`).
The model router resolves strings to provider models, consults capability data (e.g. for structured-output
injection), merges per-model `providerOptions`/`modelSettings`, and feeds a fallback list into each LLM step.
Provider schema compatibility is a loop option. Mastra owns the model layer end to end; our plan owns one gateway
on the existing `LLMProvider` port instead. Source: `mastra.ai/llms.txt`, `llm-execution-step.ts`, `loop/types.ts`.

**D-relevant: approval, resume, trace (D2–D7).**

- Tool approval parks the run: step flushes messages, emits a `tool-call-approval` chunk carrying `toolCallId`,
  tool name, args, `resumeSchema`, display payload, and suspended-step usage/metadata, and suspends the loop run.
  The approval decision must come from the **workflow resume boundary** (`{approved: boolean, reason?}`); model
  authored `resumeData` is untrusted and cannot grant or decline consent. On resume the suspended approval payload
  is authoritative if the live policy is gone. Nested sub-agent/workflow approvals set `suspendedToolRunId` and
  resume into the nested path.
- A resume claims the suspended run before executing (`AgentLoopResumeClaim`: storage `suspended -> running`
  claim with optional start/release) so concurrent resumes cannot both execute the suspended tool. Resume pins
  the resolved agent version in the suspend payload.
- Resume message-boundary edge: after a suspended run flushes its in-progress assistant message, the first
  continuation seals and rotates the response message id; otherwise providers that sign reasoning blocks
  (Anthropic extended thinking) reject the next turn ("thinking blocks in the latest assistant message cannot be
  modified").
- Trace lineage across suspend/resume: the loop saves/restores tracing context only when the resumed run
  continues the same trace lineage (`traceId` + parent span id); agent/model/tool/workflow spans are internal and
  nested; model generation span is updated on fallback.
- Auto-resume (`suspended-run-auto-resume.ts`) and resumable stream state exist — do **not** take them; our
  workflow run is the durable owner.

### Edge cases discovered

- `finishReason:'other'` + zero output spins until `maxSteps` unless converted to a terminal error.
- Retry steps must not consume the step budget, and a retry must re-commit finished eager tool work into the
  conversation the next attempt sees.
- Stop-condition failure after the budget is spent must not fail/hang a completed run (250 ms bound).
- Unknown/hidden tools: error text must name only what the step actually offered (an `activeTools` allowlist can
  contain names not in the tool map).
- `resumeData` smuggled in model args is stripped before schema validation/approval/execute; a `_background`
  override is dropped when policy disallows it, before validation, so it can neither fail a strict schema nor leak.
- Approval/suspend-capable tools force sequential batches because approval suspensions must not race concurrent
  calls; after resume, stale verdicts are dropped.
- A tool's throw while aborted is cancellation, not a failed tool result; the call is left incomplete for resume.
- Tool result already resolved for a call id at resume must not re-execute (observed in `ToolNode`; Mastra relies on
  the suspended-step machinery + foreach resume).

### Adopt / Reject / Defer for Noname C/D

**Adopt**

- Explicit stop-cause enum (model finished / max steps / stop condition / hook / feedback / delegation) separate
  from provider finish reason. Record it on the run and trace; `finishReason` alone is ambiguous.
- Iteration = LLM call → validate/execute tool batch → append results → continuation decision; keep the decision in
  one pure function testable independently of providers.
- Bounded concurrency for a tool batch (default 10 or lower), forced to 1 when any call may approve/suspend, plus
  a "called vs available" policy switch. We should default to conservative sequential for write/propose tools and
  parallel for reads — expressed via capability `effect` rather than a new tool knob.
- Model-visible error results for invalid args, unknown/disabled tool, tool execution error, output validation
  error, and approval rejection; fail closed for policy-authorization denials and abort as cancellation.
- `ToolNotFoundError` listing offered tools; refuse to leak gate/authorization internals to the model.
- Zero-output/non-standard finish handling; retry steps excluded from step budget; fallback model support;
  timeout as failure distinct from abort.
- Guardrail hook placement: before-model (input/budget/kill), after-model (output), per tool call (before/after),
  after-iteration. Tripwire-style block with explicit reason, and a violation callback for audit.
- Suspend/resume approval design: decision from the resume boundary only, single-flight resume claim, pinned
  version, message-boundary rotation on continuation, trace lineage continuity.
- Structured output: distinguish strict validation failure vs fallback; flag fallback; separate structuring model
  is an option only; durable validation must rely on a JSON-Schema-stable subset.

**Reject**

- Mastra's workflow/durable engine as our loop runtime (its own dowhile/foreach/snapshot machinery, resumable
  streams, auto-resume, processors-as-workflows); our native loop and `workflow_runs` own that.
- Processor model, `TokenCostControl`, Mastra Gateway hosted service, and Mastra model router — we own the gateway.
- Eager streaming tool dispatch — adds a second execution path with bailout/reconciliation complexity; our agent
  worker is not streaming-first. Defer unless latency data demands it.
- Copying any `ee`/enterprise-adjacent code. Behaviour extraction only.

**Defer**

- `onIterationComplete` feedback loops and `isTaskComplete` scorers (supervisor patterns) until a concrete flow
  needs them; if added, keep the bounded two-phase stop.
- `prepareStep` dynamic tools/model switching — useful later for phased tool sets; start with a static grant
  snapshot per run.
- Background tool tasks and signal injection — out of the first slice.

---

## 2. OpenAI Agents SDK (TypeScript) 0.24.0

### Sources read

- Runner loop, options, interruption/resume, tool execution: [`packages/agents-core/src/run.ts`](https://raw.githubusercontent.com/openai/openai-agents-js/v0.24.0/packages/agents-core/src/run.ts)
- Tool definitions, validation, error function, timeouts, approvals: [`src/tool.ts`](https://raw.githubusercontent.com/openai/openai-agents-js/v0.24.0/packages/agents-core/src/tool.ts)
- Guardrails: [`src/guardrail.ts`](https://raw.githubusercontent.com/openai/openai-agents-js/v0.24.0/packages/agents-core/src/guardrail.ts)
- Usage: [`src/usage.ts`](https://raw.githubusercontent.com/openai/openai-agents-js/v0.24.0/packages/agents-core/src/usage.ts)
- Result / run state / run context: [`src/result.ts`](https://raw.githubusercontent.com/openai/openai-agents-js/v0.24.0/packages/agents-core/src/result.ts), [`src/runState.ts`](https://raw.githubusercontent.com/openai/openai-agents-js/v0.24.0/packages/agents-core/src/runState.ts), [`src/runContext.ts`](https://raw.githubusercontent.com/openai/openai-agents-js/v0.24.0/packages/agents-core/src/runContext.ts)
- Configuration, tool execution concurrency, error handlers, constants, providers: [`runner/runConfig.ts`](https://raw.githubusercontent.com/openai/openai-agents-js/v0.24.0/packages/agents-core/src/runner/runConfig.ts), [`runner/errorHandlers.ts`](https://raw.githubusercontent.com/openai/openai-agents-js/v0.24.0/packages/agents-core/src/runner/errorHandlers.ts), [`runner/constants.ts`](https://raw.githubusercontent.com/openai/openai-agents-js/v0.24.0/packages/agents-core/src/runner/constants.ts), [`src/providers.ts`](https://raw.githubusercontent.com/openai/openai-agents-js/v0.24.0/packages/agents-core/src/providers.ts)
- Agent output handling: [`src/agent.ts`](https://raw.githubusercontent.com/openai/openai-agents-js/v0.24.0/packages/agents-core/src/agent.ts)
- OpenAI provider adapter: [`packages/agents-openai/src/openaiResponsesModel.ts`](https://raw.githubusercontent.com/openai/openai-agents-js/v0.24.0/packages/agents-openai/src/openaiResponsesModel.ts)
- Docs: [Human-in-the-loop](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/), [Running agents](https://openai.github.io/openai-agents-js/guides/running-agents/)
- Package: [npm `@openai/agents@0.24.0`](https://www.npmjs.com/package/@openai/agents/v/0.24.0)

### Patterns

**Loop contract (C1).** A runner loop over turns: call the model; if there is a final output, finish; if there is
a handoff, continue with the new agent; otherwise execute tool calls and loop. A turn is counted when it is
*admitted* — after the `maxTurns` check and any blocking input guardrail, immediately before the model request — so
resumed runs continue from the persisted turn count and a blocked first turn counts 0. A `RunState` can be passed
back into the runner to resume an interrupted run. Tool calls can be run with a concurrency cap; provider-side
parallelism is a separate model option. Source: `run.ts` (loop doc + `DEFAULT_MAX_TURNS`), `runner/constants.ts`,
`runner/runConfig.ts`, `result.ts` (`currentTurn`).

**Parallel/multiple tool calls (C1).** Local function tool calls emitted in one turn run concurrently by default;
`toolExecution.maxFunctionToolConcurrency` (integer ≥ 1; unset/null = all start) caps them. This does not change
provider-side `parallelToolCalls`. `toolExecution.preApprovalInputGuardrails` controls whether function tool input
guardrails run before a pending human-approval interruption (and again before execution after approval). Source:
`runner/runConfig.ts`, `run.ts` options docs.

**Tool errors and refusals (C2).**

- A tool `execute` error becomes a tool result fed back to the model. The default message is fixed
  (`"An error occurred while running the tool."`) and does not reveal the exception; a custom `errorFunction`
  can return application-approved details. Tools declared with `outputSchema` default to **no** error function
  (structured contract preserved) — callers must opt in.
- Invalid JSON arguments get fixed feedback without invoking `errorFunction` (even when it is `null`).
- `approval_rejected` and `tool_not_found` are formatted through a run-level `toolErrorFormatter`; returning
  `undefined` falls back to the SDK default. Rejections carry the rejection message to the model.
- Missing tools: `toolNotFoundBehavior` is `raise_error` (default → `ModelBehaviorError`) or
  `return_error_to_model` (model-visible error; the run continues).
- Per-tool timeouts (`timeoutMs`, `timeoutBehavior`, `timeoutErrorFunction`); timeout error message is fixed unless
  customised. Tool execution errors are also attached to the current span; error details are included only when
  the error function is not the default, and are redacted when the SDK is in no-log-tool-data mode.
- Tool input/output guardrails can trip; tripwires surface as `ToolInputGuardrailTripwireTriggered` /
  `ToolOutputGuardrailTripwireTriggered` inside `ToolCallError` and carry resumable state.
- Tool rejection message is remembered per call/agent (`messages` map, sticky reject, default decision,
  `alwaysApprove`), and function approvals are serialized with RunState. Source: `tool.ts`, `runner/errorHandlers.ts`,
  `run.ts`, `runContext.ts`.

**Stop conditions (C3).** `maxTurns` defaults to **10**; exceeding it raises `MaxTurnsExceededError` unless an
`errorHandlers.maxTurns` (or `default`) handler returns a synthesized `finalOutput`. Other terminal errors are
`GuardrailTripwireTriggered`, `ModelRefusalError`, `ModelBehaviorError`, timeout/abort; handlers exist for
`maxTurns`, `modelRefusal` and `invalidFinalOutput`, and their synthesized output is re-validated against the
agent's output schema before being accepted. `interruptions` (pending approvals) end the run with a resumable
`next_step_interruption` step instead of throwing. A streaming run exposes `completed`/`error`/`cancelled` and
honours an `AbortSignal`; aborted streams close cleanly rather than erroring. Source: `run.ts`, `runner/errorHandlers.ts`,
`runner/constants.ts`, `result.ts`.

**Usage accounting (C4).** `Usage` tracks `requests`, `inputTokens`, `outputTokens`, `totalTokens`, token-detail
arrays, and per-request `requestUsageEntries` (with an endpoint label such as `responses.create` /
`responses.compact`). Each model response's usage is added to the run context (`state._context.usage.add(...)`) and
recorded onto the task/turn spans; nested `Agent.asTool()` runs report usage to a parent usage recorder. The public
`RunResult.runContext` is the context that holds the aggregate; raw per-response usage remains in `rawResponses`.
Source: `usage.ts`, `run.ts`, `result.ts`, `runContext.ts`.

**Structured output (C5).** `outputType` is `'text'`, `'json'`, a Zod object, or a Standard Schema with JSON.
The final model output is parsed and validated in `processFinalOutput` (Zod parse or strict-tool-schema-normalised
Standard Schema validation). A parse/validation failure becomes a `ModelBehaviorError`; the runner's
`invalidFinalOutput` error handler may synthesize a valid `finalOutput` (or `maxTurns`/`modelRefusal` fallbacks),
and the synthesized output is validated through the same `processFinalOutput` before acceptance. No automatic
retry of the model call is built in; if no handler is configured the run fails. `handoffOutputTypeWarningEnabled`
warns when handoffs mix output types. Source: `agent.ts`, `runner/errorHandlers.ts`, `run.ts`.

**Message handling / roles (C6).** The SDK works on protocol items (`AgentInputItem`/`AgentOutputItem`) with
provider adapters converting to the provider wire format; the OpenAI adapter maps structured output to
`response_format`/text config and previous-response/session fields. Server-side conversation continuation
(`previousResponseId`, `conversationId`) and `Session` abstractions exist; `callModelInputFilter` can rewrite the
model input; `reasoningItemIdPolicy` controls reasoning item replay; session compaction is supported. A tool name
collision policy (`warn` default, or `error`) exists. Source: `run.ts`, `agent.ts`, `openaiResponsesModel.ts`,
`tool.ts`.

**Guardrails / hooks (C7).** Input guardrails run by default in parallel with the agent (`runInParallel: true`) or
block before the agent's first model call (`false`); handoff destination input guardrails can optionally be made
blocking (`runHandoffInputGuardrails`). Output guardrails run on the final agent output with access to the model
response and output items. Guardrails return `{tripwireTriggered, outputInfo}`; a tripwire halts the run and raises
`GuardrailTripwireTriggered`. Tool input and output guardrails exist per tool. `outputGuardrailBlockedMessage`
customises the data-free placeholder retained when an output guardrail rejects terminal tool output. Lifecycle
hooks (`RunHooks`) and tracing spans cover agent/turn/model/tool. Source: `guardrail.ts`, `result.ts`, `run.ts`,
`tool.ts`.

**Retries/backoff and 429 (C8).** The runner itself has no HTTP retry loop; retries, backoff and 429 handling are
delegated to the `openai` client / the custom `Model` implementation (per-tool timeouts are the only timeout knob
in the tool layer, and `ModelTimeoutError` is a run-level terminal error). There is no engine-level idempotency for
tool effects on a retried model call; run-level error handlers *synthesize* final outputs rather than retry.
Source: `run.ts`, `runner/errorHandlers.ts`, `tool.ts`, `openaiResponsesModel.ts`. *(Gap: I did not read
`openai@7.71.0`'s client retry defaults from its source; see Gaps.)*

**Tool definition shape (C9).** `tool({ name, description, parameters (Zod/JSON schema), strict, execute(input,
runContext), errorFunction, needsApproval (bool | function), timeoutMs, timeoutBehavior, timeoutErrorFunction,
outputSchema, inputGuardrails, allowedCallers, isEnabled })`. Tools may be local functions, hosted tools (web
search, computer, shell, apply-patch), MCP tools, or `Agent.asTool()` nested agents. `execute` receives validated
input and the run context (plus execution signal/details); the context also transports approval state. Tool names
are used for model lookup; duplicate-name policy is explicit. Source: `tool.ts`, `agent.ts`.

**Provider gateway (C10).** `Model` is an interface; `ModelProvider.getModel(name)` resolves string model names.
`RunConfig.modelProvider` (or the default provider) is used when an agent's `model` is a string; a `Model` instance
is used directly and takes precedence per agent. The default provider must be set explicitly (the `@openai/agents`
package wires OpenAI); a custom provider can supply any model implementation. `ModelSettings` and
`getDefaultModelSettings(modelName)` apply field-by-field defaults. `RunConfig` also carries tracing, session,
sandbox and tool-execution config. Source: `providers.ts`, `run.ts`, `agent.ts`, `openaiResponsesModel.ts`.

**D-relevant: interruptions, resume, tracing (D1–D7).**

- Approval needs are declared per tool (`needsApproval`). The run returns `interruptions: RunToolApprovalItem[]`
  and ends in a resumable `next_step_interruption` state. The caller resolves each item via the run context
  (`approveTool(item, {alwaysApprove})`, `rejectTool(item, message?)`), then resumes by passing the `RunState` back
  to the runner. Rejection is fed to the model as an `approval_rejected` tool error; `alwaysApprove`/permanent
  approval/rejection state and per-call messages are serialized, with evidence checks that serialized completed
  tool invocations match generated history (tamper/consistency validation).
- Approval policy evaluation that throws defaults to "requires approval" (fail closed). Nested `Agent.asTool()`
  runs surface interruptions to the parent so one approval flow can cover the tree.
- Tracing: one trace per run; agent span, optional task/turn spans, model and tool spans, nested agent tool
  invocations under the parent; usage recorded on spans; `traceId`/`workflowName`/`groupId`/metadata overrides;
  custom trace processors; `tracingDisabled`. Approval interruptions are resumable; a `RunState.currentStep` of
  `next_step_interruption` marks the park. Source: `run.ts`, `runContext.ts`, `runState.ts`, `result.ts`.
- For our D: the pattern to take is "park with a typed interruption record + explicit approve/reject decisions
  bound to call id/agent/tool + resume from persisted state". Do not take `RunState`/session as our run store;
  our `agent_tasks`/`agent_approvals` are the record.

### Edge cases discovered

- A blocking guardrail or `maxTurns` boundary counts zero turns (turn admitted = model request started), which
  matters for resumable budget/turn accounting.
- Output guardrail blocking terminal tool output needs a data-free placeholder; raw blocked output must not be
  retained in history/messages.
- `outputSchema` tools intentionally suppress the default error function; our adapter must decide the error
  contract once, not per tool kind.
- Tool approval state is multi-layered (per-call decisions, sticky rejection message, default decision, permanent
  approvals/rejections); permanent approval and permanent rejection together resolves to approval (logged warning).
  If we grow "always allow for this agent" later, define precedence explicitly.
- Client/deserialized approval state is re-validated against generated history; do not trust stored approval rows
  without binding them to the exact call id, tool name and arguments.
- Streaming cancellation closes the stream cleanly; the error/abort distinction is exposed as properties rather
  than thrown mid-stream.

### Adopt / Reject / Defer for Noname C/D

**Adopt**

- `maxTurns` hard cap (with explicit `MaxTurnsExceeded` error class and a stop reason), plus optional run-level
  error handlers that may synthesize a validated fallback output. For us: an explicit `max_steps` stop and an
  explicit `budget_exhausted` stop; fallback final output only if a typed handler validates it.
- Error taxonomy on tool failures: default fixed message; custom error formatter; distinct `approval_rejected` and
  `tool_not_found` formatting; unknown tool deterministic (we choose return-to-model by default, with a metric).
- `preApprovalInputGuardrails` semantics: validate args before asking a human, AND re-validate before executing
  after approval — approval must bind to the exact validated input.
- Agent-tool interruption propagation: child run approvals surface on the parent; one approval flow covers the
  run tree (needed for `callAgent` later).
- `ToolRuntime`-like context for capabilities: pass actor/run/grant plus graph/workflow state reference, so tools
  do not re-resolve authority.
- Turn-admitted accounting: a budget/step counter must increment only when the model request is actually started;
  retries/guardrail blocks must not consume the step budget.
- Error handler pattern for `modelRefusal` — a provider refusal is a typed stop, not a generic throw.

**Reject**

- Provider-hosted tracing and `previousResponseId`/server-side conversation as the source of truth: our transcript
  and trace store own history; provider-side state would fork the audit trail and complicate tenant data handling.
- `Session`/`RunState` persistence as our task store — only the *shape* of interruption records and resume
  decisions is borrowed.
- Handoffs as the default composition mechanism for our typed agents (our D agent step and later `callAgent` own
  composition); handoffs are deferred until a triage agent exists.

**Defer**

- `Agent.asTool` / nested agents; tool input/output guardrails; `outputSchema` tools; shell/computer/apply-patch
  tools. Keep our first slice to capability tools with JSON-schema input/output.

---

## 3. Vercel AI SDK 7.1.15

### Sources read

- Agent loop: [`packages/ai/src/agent/tool-loop-agent.ts`](https://raw.githubusercontent.com/vercel/ai/ai%407.1.15/packages/ai/src/agent/tool-loop-agent.ts), [`agent/agent.ts`](https://raw.githubusercontent.com/vercel/ai/ai%407.1.15/packages/ai/src/agent/agent.ts), [`agent/default-stop-condition.ts`](https://raw.githubusercontent.com/vercel/ai/ai%407.1.15/packages/ai/src/agent/default-stop-condition.ts)
- Stop conditions: [`generate-text/stop-condition.ts`](https://raw.githubusercontent.com/vercel/ai/ai%407.1.15/packages/ai/src/generate-text/stop-condition.ts)
- Loop/tool execution: [`generate-text/generate-text.ts`](https://raw.githubusercontent.com/vercel/ai/ai%407.1.15/packages/ai/src/generate-text/generate-text.ts), [`generate-text/execute-tool-call.ts`](https://raw.githubusercontent.com/vercel/ai/ai%407.1.15/packages/ai/src/generate-text/execute-tool-call.ts)
- Docs: [Loop control](https://ai-sdk.dev/docs/agents/loop-control), [Tool approvals](https://ai-sdk.dev/docs/agents/tool-approvals), [Tool calling](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling), [Structured data](https://ai-sdk.dev/docs/ai-sdk-core/generating-structured-data), [Error handling](https://ai-sdk.dev/docs/ai-sdk-core/error-handling), [Provider management](https://ai-sdk.dev/docs/ai-sdk-core/provider-management), [Middleware](https://ai-sdk.dev/docs/ai-sdk-core/middleware)
- Package: [npm `ai@7.1.15`](https://www.npmjs.com/package/ai/v/7.1.15)

### Patterns

**Loop contract (C1).** `ToolLoopAgent` is a thin `Agent` implementation over `generateText`/`streamText`: per
step the model is called; if there are tool calls with `execute` functions they run; the loop continues until one
of: the model returns a finish reason other than `tool-calls`; a called tool has no `execute` function; a tool call
needs approval; a stop condition matches. One step is one model call **plus** its tool executions. `stoppedBy`
(`model`, `stop-condition`, `tool-without-execute`, `approval`) states why the loop ended — `finishReason` only
describes the last model call and can be `tool-calls` even when a step limit stopped the loop. Source:
`tool-loop-agent.ts`, `stop-condition.ts`, loop-control docs.

**Parallel/multiple tool calls (C1).** By default all tool calls emitted in one step execute concurrently. Set
`toolCallConcurrency` to a positive integer to cap; `1` starts calls sequentially in model order (use when later
calls depend on earlier side effects). On abort, active tools get the abort signal and queued calls do not start;
a streaming tool holds its slot until final output/error. This only controls SDK-executed tools; provider-side
`parallelToolCalls` and client-side tools are separate. Source: tool-calling docs ("Tool call execution concurrency"),
`generate-text.ts` (`toolCallConcurrency` → `executeTools`).

**Tool errors and refusals (C2).** Four tool-call error classes: `NoSuchToolError`, `InvalidToolInputError`,
`ToolCallRepairError`, `ToolChoiceViolationError`. `generateText` throws these; tool execution errors (throws from
`execute`) become `tool-error` content parts and are fed back to the model in the next step. `streamText` emits
`tool-error` parts (other errors as `error` parts). `repairToolCall` runs a custom repair callback before failing
(return `null` to decline; re-ask/stronger-model strategies are shown in docs); failed calls are otherwise sent back
as tool results so the next step can correct. Approved tool calls whose input fails revalidation are reported to
the model without executing — repair after approval is forbidden because it would change what the human
authorized. `onToolExecutionStart`/`onToolExecutionEnd` observe results including `tool-error`; callback throws
are swallowed. Source: tool-calling docs, `generate-text.ts`.

**Stop conditions (C3).** `ToolLoopAgent` default stop condition is `isStepCount(20)` and logs a warning if it
fires; explicit `stopWhen` suppresses the warning. Provided conditions: `isStepCount`, `hasToolCall`, `isLoopFinished`
(opt out of the cap — docs warn); arrays stop on any match; custom predicates receive accumulated `steps` (with
per-step usage, enabling budget stop conditions). `prepareStep` runs before each step; `steering` can interrupt a
model call before any output is produced and redo the same step (same step number, not counted for stop
conditions; cancelled call not in `usage`/`totalUsage`; bounded with timeout and interrupt count), while queued
messages are delivered after the model's current task. Forced tool calling uses `toolChoice:'required'` + a `done`
tool with no `execute` (loop stops on that call). `abortSignal` and timeout configuration (total, per-step,
first-content, inter-content, tool) are supported; `onAbort` receives completed steps. Source:
`tool-loop-agent.ts`, `stop-condition.ts`, `default-stop-condition.ts`, loop-control docs, `agent.ts`.

**Usage accounting (C4).** Results expose per-step `usage` and an aggregate `totalUsage`, with token details for
cache read/write/no-cache and output text/reasoning (provider-specific raw usage is also carried). `onStepEnd`
receives step usage/performance; `onEnd` receives `steps` and `totalUsage`; `onAbort` receives completed steps.
Custom stop conditions can sum `steps[].usage`. Edge: a cancelled model call may still be billed by the provider
but is excluded from `usage`/`totalUsage`; failed attempts' output is excluded from the recovered step/next steps,
but the docs state retries "may incur additional provider usage and cost" — so provider-side billed attempts are
not fully represented in the aggregate. Source: loop-control docs ("Careful: steering…"), error-handling docs,
`generating-text` docs, `agent.ts` callbacks.

**Structured output (C5).** `output: Output.object({ schema, name, description })` (also `.array`, `.choice`,
`.json`, `.text`); validated by the SDK, combinable with tools in the same request, and structured generation
counts as a step for `stopWhen`. Parse/validation failure rejects `generateText` with
`AI_NoObjectGeneratedError` (carries `text`, `response`, `usage`, `cause`); accessing `result.output` without an
output throws `AI_NoOutputGeneratedError` (e.g. final step finished with `tool-calls`). No automatic model retry on
validation failure. Source: generating-structured-data docs.

**Guardrails / hooks (C7).** Callback surface on `Agent` call params and `ToolLoopAgent` settings: `onStart`,
`onStepStart`, `onToolExecutionStart`, `onToolExecutionEnd`, `onStepEnd`, `onEnd`, `onError`, `onAbort` (plus
experimental/transport callbacks). `prepareStep` can override model, tools, activeTools, toolChoice,
instructions, messages (the override persists as the base for later steps — used for compaction with
`pruneMessages`), and per-step sampling settings. `wrapLanguageModel` middleware can transform params, wrap
generate/stream, change the model/provider, and `defaultSettingsMiddleware` supplies defaults; middleware composes
with registry/custom provider. `toolApproval` is the tool-level policy hook. Timeouts cover total/per-step/first
content/inter-content/tool. Source: `agent.ts`, loop-control docs, middleware and provider-management docs.

**Retries/backoff and 429 (C8).** `maxRetries` retries failures while starting a model call and retryable provider
stream errors reported before any output; one shared budget → at most `maxRetries + 1` attempts per model call,
with exponential backoff. `streamRetries` opts into retrying provider errors after output starts; `onError` can
request one `{retry:true}` per logical step (and one extra beyond the automatic budget). Backoff: exponential
(2 s, 4 s, …) and honours `retry-after-ms`/`retry-after` headers when reasonable (< 60 s); abort/cancel ends the wait.
A retry stays in the same logical step (`onStepStart` once; `onLanguageModelCallStart` per attempt): failed-attempt
tool calls, approval requests and callbacks are discarded and only executed after a successful model-call finish;
provider-executed side effects cannot be undone. This is the strongest retry/attempt-isolation model among the four.
Source: error-handling docs, loop-control docs.

**Tool definition shape (C9).** `tool({ description, inputSchema, execute(input, options), toModelOutput?,
needsApproval?, metadata? })`; `ToolSet` is a map of tool names; `execute` options carry `toolCallId`, `messages`,
abort signal, `context`/runtime context and other call-scoped values; `inputSchema` is Standard Schema (Zod etc.).
Input is validated by the SDK; schema transforms are possible and approval preserves the original schema input
(`inputSchemaInput`) so replay can compare against the approved value. Tools without `execute` are client-side or
terminal (`done`) tools; provider-executed tools bypass SDK approval/execution. Source: tool-calling docs,
tool-approvals docs, `generate-text.ts`.

**Provider gateway (C10).** A model is either a provider model object or a string resolved through a provider
registry/gateway; `gateway` (`@ai-sdk/gateway`) is the default path used by docs examples (`model:
"anthropic/claude-sonnet-5.5"`), with per-provider packages as direct alternatives. `createProviderRegistry`
mixes providers under `providerId:modelId` (custom separator possible); `customProvider` supplies aliases, limited
model sets, preconfigured provider options via `wrapLanguageModel`, and a `fallbackProvider`; middleware wraps
models. Provider options are namespaced per provider. Source: provider-management docs, package metadata.

**D-relevant: approvals, resume, tracing (D1–D7).**

- `toolApproval` (per-tool map or generic function; also returned from `prepareCall`) returns
  `not-applicable | approved | denied | user-approval` (string or `{type, reason}`). Automatic approvals/denials are
  recorded; a manual approval returns a `tool-approval-request` in content/stream. To resume, the caller appends a
  `tool-approval-response` (approval id, approved, reason) as a `role: 'tool'` message and calls the agent again;
  the SDK re-evaluates policy and re-validates input. Denied calls produce an `execution-denied` tool result with
  reason; the model continues.
- Security: in the standard `useChat` pattern message history is client-controlled, so approvals replayed from
  history are re-validated; `experimental_toolApprovalSecret` HMAC-signs approval requests over tool name, call id
  and input, and verification fails closed. Automatic denials are not signed. If we persist approvals server-side
  (we do), this warning still motivates binding decisions to the exact call id + tool + args in our store.
- No tool approvals in subagents (v7.1.15); `WorkflowAgent` supports approvals durably, but we do not take a
  second workflow runtime.
- Tracing is callback/telemetry based (`onLanguageModelCallStart/End`, tool callbacks, telemetry dispatcher,
  `runInTracingChannelSpan`); no org-scoped trace store. Integrate with our trace writer through callbacks.

### Edge cases discovered

- Stop reason vs finish reason: a step-limit stop still shows `finishReason: 'tool-calls'`; must expose `stoppedBy`.
- Structured output counts as a step when combined with tools — undercount `stopWhen` and the final generation is
  cut off (or `NoOutputGeneratedError`).
- Failed-attempt isolation runs no client-side tools, but cannot undo provider-executed tools; retries may double
  provider-side work/cost.
- Cancelled calls can be billed but are missing from `usage`/`totalUsage`; retries may add cost not reflected in
  the recovered step. Budget accounting must therefore charge provider attempts from gateway usage, not only from
  the loop aggregate.
- Approval replay from client history is a real bypass unless re-validated/signed; schema transforms must preserve
  original input or replay is rejected.
- `prepareStep` messages overrides persist; a compaction that drops the current user/tool message can silently
  change what the model saw (steering outcome includes `removed-by-prepare-step`).
- Callback exceptions are swallowed (observation must not break the loop — good, but do not put required budget
  enforcement in callbacks alone).

### Adopt / Reject / Defer for Noname C/D

**Adopt**

- `stoppedBy`-style explicit stop reason (same recommendation as Mastra) and default step cap with a warning when
  it fires; explicit `maxSteps` in every run.
- Default-concurrent tool batches with a per-run cap, `1` for side-effect chains; an explicit rule that
  approval/suspend-capable tools force sequential (Mastra) or run after approval (AI SDK). For us: parallel reads,
  serial/approval-gated writes.
- Failed-attempt isolation: a retried model step must discard pending tool calls/approval requests from the failed
  attempt; execute only after a successful model finish. This is a key C8 test.
- Retry/backoff policy: exponential backoff + `Retry-After` respecting, separate initial-retry budget from
  stream-retry budget, one callback-directed retry, and per-attempt start/end telemetry so attempts can be costed.
- `toolApproval` decision model (automatic allow/deny vs human) as inspiration for capability `approval` +
  run-level policy; deny returns a reason to the model; approval binds approval id + tool + args.
- `experimental_toolApprovalSecret` idea → our server-side approval rows must carry a hash of (run, step, tool,
  call id, canonical args); resume must refuse a decision whose binding no longer matches.
- Structured output error with preserved `text`/`response`/`usage`/`cause` for trace; direct `Output.object`
  validation; explicit `NoOutputGenerated` case when the final step did not finish cleanly.
- Middleware (`wrapLanguageModel`) as the shape for our gateway plugins: transform params, wrap generate/stream,
  default settings. It maps cleanly onto attempt-level trace/budget/redaction without a provider abstraction leak.
- `prepareStep`-like per-step context compaction hook (defer implementation, keep the seam).

**Reject**

- `WorkflowAgent`/workflow features — duplicates our D workflow engine.
- AI Gateway hosted service as our gateway; our gateway must resolve tenant credentials/models and meter.
- `steering` (in-flight message injection) — not needed for the first slices and weakens determinism/budget
  accounting.
- Provider-executed tools in the first slice (they bypass our tool adapter, approvals and idempotency).

**Defer**

- Tool-call repair via an extra model call; streaming partial structured output; subagents.

---

## 4. LangGraph.js 1.8.1

### Sources read

- `ToolNode` (parallel calls, error handling, runtime, resume dedupe): [`libs/langgraph-core/src/prebuilt/tool_node.ts`](https://raw.githubusercontent.com/langchain-ai/langgraphjs/%40langchain%2Flanggraph%401.8.1/libs/langgraph-core/src/prebuilt/tool_node.ts)
- Prebuilt ReAct graph (`responseFormat` → `generate_structured_response` node): [`prebuilt/react_agent_executor.ts`](https://raw.githubusercontent.com/langchain-ai/langgraphjs/%40langchain%2Flanggraph%401.8.1/libs/langgraph-core/src/prebuilt/react_agent_executor.ts)
- `interrupt()` and resume schema/id semantics: [`src/interrupt.ts`](https://raw.githubusercontent.com/langchain-ai/langgraphjs/%40langchain%2Flanggraph%401.8.1/libs/langgraph-core/src/interrupt.ts)
- Node retry/backoff defaults: [`src/pregel/retry.ts`](https://raw.githubusercontent.com/langchain-ai/langgraphjs/%40langchain%2Flanggraph%401.8.1/libs/langgraph-core/src/pregel/retry.ts)
- Constants (`RECURSION_LIMIT_DEFAULT`): [`src/constants.ts`](https://raw.githubusercontent.com/langchain-ai/langgraphjs/%40langchain%2Flanggraph%401.8.1/libs/langgraph-core/src/constants.ts)
- Docs: [Graph API — super-steps and recursion limit](https://docs.langchain.com/oss/javascript/langgraph/graph-api)
- Package: [npm `@langchain/langgraph@1.8.1`](https://www.npmjs.com/package/@langchain/langgraph/v/1.8.1)

### Patterns

**Loop contract (C1).** LangGraph has no hidden agent loop: the loop is a graph. The standard agent is an
"agent" node that calls the model, a `tools` node (`ToolNode`), an edge from agent to `tools` via
`toolsCondition` (routes on `tool_calls` in the last message, else `END`), and a fixed edge `tools → agent`.
Each node execution is a super-step; with a checkpointer the state is checkpointed after each super-step. The
prebuilt ReAct agent (`createReactAgent`) wires this with optional pre/post model hooks, optional
`interruptBefore`/`interruptAfter`, and optional structured `responseFormat`. `ToolNode` runs the tool calls of
the last AI message and appends `ToolMessage`s; it accepts `Send` inputs (`lg_tool_call`) for per-call fanout.
Source: `tool_node.ts`, `react_agent_executor.ts`, graph-api docs.

**Parallel/multiple tool calls (C1).** `ToolNode` runs the last AI message's tool calls with `Promise.all` — in
parallel — and returns one `ToolMessage` per call. Calls whose `tool_call_id` already has a `ToolMessage` in the
input are filtered out (a resume/replay does not re-run an answered call). A tool may return a `ToolMessage`, a
plain value (wrapped as a success `ToolMessage`), or a `Command` (`goto`, `Command.PARENT` sends) for control
flow; mixed `Command`/message outputs are combined. `runTool` resolves the tool by name; missing tool throws.
Source: `tool_node.ts`.

**Tool errors and refusals (C2).** `ToolNode` defaults `handleToolErrors = true`: any thrown error (including
"Tool not found") becomes a `ToolMessage` with `status: 'error'` and content `Error: <message>\n Please fix your
mistakes.` — fed back to the model. Graph interrupts and drains are re-thrown even when `handleToolErrors` is true
(they are breakpoints, not agent-recoverable); with `handleToolErrors: false` every error throws. Tools receive a
`ToolRuntime` as second argument (`state`, `config`, `context`, `store`, `writer`, `toolCallId`) so graph state and
runtime context are available without AsyncLocalStorage. Source: `tool_node.ts`.

**Stop conditions (C3).** The recursion limit caps super-steps per run; default is **25**, set via top-level
`recursionLimit` config (not under `configurable`); exceeding it raises `GraphRecursionError`. Because an
agent→tools→agent round is at least two super-steps, a model-step budget is not the same as a super-step budget.
Natural stop is the conditional edge (`toolsCondition` → `END`); `Command(goto)` can route dynamically; a
tool/agent can also stop via graph end. Abort signal and per-node timeout exist; retries are per node
(see C8). Source: graph-api docs, `constants.ts`, `tool_node.ts`.

**Usage accounting (C4).** LangGraph's graph/ToolNode layer does not aggregate token usage or enforce budgets:
usage lives on the model responses / messages (provider metadata) and must be accumulated by the application
(callbacks/tracing or tool/model wrappers). There is no `totalUsage` equivalent in the prebuilt agent. Source:
absence in the files read; graph-api docs describe state/super-steps, not usage. *(Gap: not exhaustively searched
across all of `libs/langgraph-core`; treat as "not in the agent/loop primitives we read".)*

**Structured output (C5).** The prebuilt agent accepts `responseFormat`; routing sends a run that finishes
without tool calls to a dedicated `generate_structured_response` node, which if needed binds the model to the
schema (`withStructuredOutput`) and emits the structured response as the final state. It is a post-step node, not
automatically retried. Validation/schema handling is delegated to LangChain's structured-output binding (provider
dependent). Source: `react_agent_executor.ts` (routing + generate_structured_response node).

**Guardrails / hooks (C7).** Node-level `retryPolicy`/timeout; `interruptBefore`/`interruptAfter` on the prebuilt
agent; `interrupt()` inside nodes/tools; pre/post model hooks on the prebuilt agent; `ToolNode` runtime injection;
graph state and config (`context`, `store`, `writer`, tags, metadata) for policy; LangChain callbacks for
observability. Source: `tool_node.ts`, `react_agent_executor.ts`, `interrupt.ts`, `retry.ts`.

**Retries/backoff and 429 (C8).** Per-node `retryPolicy` in the Pregel runner. Defaults: `initialInterval` 500 ms,
`backoffFactor` 2, `maxInterval` 128 000 ms, `maxAttempts` 3, `jitter` true (adds random 0–1 000 ms). Default
`retryOn` retries unless the error is a cancel/abort, `GraphValueError` (interrupt without checkpointer),
`ECONNABORTED`, HTTP 400–407 or 409, or `insufficient_quota`; thus **429 and 5xx are retried** by default. Each
attempt gets a fresh per-attempt timeout; previous-attempt writes are cleared before retry; the node reruns from
its first line; `interrupt()` counter is reset so already-answered interrupts are reused rather than re-asked;
parent graph `Command` errors are propagated specially. Source: `retry.ts`.

**Tool definition shape (C9).** LangChain `tool(fn, { name, description, schema })` (Zod/JSON schema) bound to
the model with `bindTools(tools)`; `ToolNode` accepts `StructuredToolInterface | DynamicTool | RunnableToolLike`.
Tools return a string/object (wrapped into `ToolMessage` with `status: 'success'`), a `ToolMessage` directly, or a
`Command`; tool call id and name are preserved into `ToolMessage`. `ToolRuntime` gives access to graph state and
run-scoped values. Source: `tool_node.ts` and example in its doc comment.

**Provider gateway (C10).** LangGraph is model-agnostic through LangChain chat models (`BaseChatModel`); provider
packages (`@langchain/openai`, `@langchain/anthropic`, …) bind tools and structured output. It has no gateway of
its own; `bindTools` is where tool schemas become provider tools. Source: `react_agent_executor.ts` imports and
docs; not a provider-management feature of this package.

**D-relevant: interrupt/resume, wake, tracing (D1–D7).**

- `interrupt(value, {responseSchema})` is the explicit park primitive. It requires a checkpointer; when no resume
  value is available it throws `GraphInterrupt`, the graph stops, and the interrupt value (plus a JSON Schema of
  the expected resume value) is exposed on the task. Resume with `Command({ resume })`. Multiple interrupts in
  one node are answered sequentially; a Zod `responseSchema` validates/parses the resume value, and the parsed
  value is what `interrupt()` returns.
- Interrupt ids are derived from checkpoint namespace + number of answers so far (stable across parallel call
  order); consumed resumes are persisted only up to the interrupt being consumed; retry resets the interrupt
  counter so the node reuses answers instead of asking again. Graph retry reruns the node from the first line,
  which means side effects before `interrupt()` repeat unless idempotent (docs call out doing side effects after
  the interrupt / using idempotent operations).
- `interruptBefore`/`interruptAfter` provide static breakpoints on prebuilt agent nodes; `ToolNode` never swallows
  interrupts. Checkpointers provide durable run state and time travel — that is the piece **we reject**: our
  `workflow_runs`/`agent_tasks` own state and resume.
- Tracing: LangGraph/LangChain callbacks carry run metadata/tags; there is no org-scoped trace store or trace tree
  equivalent; we supply trace ids and spans. *(Not verified in depth in this pass.)*

### Edge cases discovered

- Per-node retry reruns the node from the top: an interrupt answered earlier is reused via the counter reset, but
  side effects before the interrupt are repeated — idempotency is mandatory.
- Parallel tool calls that each pause a subgraph can conflict on checkpoint writes (LangGraph docs warn that
  per-thread subgraphs do not support parallel tool calls). For us: parallel tool batches must serialize any
  approval/suspend-capable tool (Mastra's rule) or approvals must be collected before execution.
- `handleToolErrors` defaults to feeding errors to the model, but interrupts/drains bypass it; error text is
  generic ("Please fix your mistakes") and may leak raw exception messages — our adapter should classify and
  redact.
- Recursion limit counts super-steps, not model calls; a 25-super-step default is ~12 agent+tool rounds, and a
  long tool loop can hit it without an explicit model-step limit.
- Failed tool calls are tool results; there is no engine-level distinction between "invalid args" and "unknown
  tool" unless our adapter adds it.

### Adopt / Reject / Defer for Noname C/D

**Adopt**

- Explicit interrupt/resume value contract with an optional typed resume schema (`responseSchema`) surfaced as
  JSON Schema to callers — directly useful for our approval UI/API and for the workflow `agent` step (D3).
- Stable interrupt/approval ids derived from run/step identity + occurrence count, not random; idempotent
  resume/replay that reuses recorded decisions and never re-asks or double-applies an approved write.
- "Re-run from top is idempotent" as an explicit design rule for any parked step; our idempotency keys and
  capability command idempotency are the enforcement.
- Error-to-model with `status: 'error'` and `tool_call_id` preserved; answered-call filtering on resume (never
  re-execute a call that already has a result).
- Node retry status rules: do **not** retry 4xx (except 408/429), quota errors, aborts, or missing-checkpointer
  errors; retry 429/5xx; exponential backoff with jitter, max interval, explicit attempt cap. Use this as the
  default classifier in our gateway.
- Per-attempt timeout that resets on each retry (avoid a slow first attempt starving the retry).
- Tool runtime context carrying graph/run state as a second argument — analogous to passing our `RunRef`/actor
  to a capability adapter (though our adapter gets context from the invocation, not a graph).

**Reject**

- The graph/checkpointer runtime, thread state, checkpoint time-travel, and LangSmith-based tracing as our
  durability/observability base — duplicates `workflow_runs`, `run_tasks`, trace store.
- Adopting LangGraph as the workflow engine (already evaluated in `WORKFLOW-ENGINE-COMPARISON.md`).

**Defer**

- `Command`-based dynamic routing, `Send` fan-out, subgraphs, `interruptBefore/After` static breakpoints; our
  workflow language already has explicit steps and the `agent` step.

---

## 5. What this means for C — contract answers in one place

| C question | Strongest pattern(s) | Decision for Noname |
|---|---|---|
| C1 loop contract | Mastra iteration pipeline; OpenAI turn loop; AI SDK ToolLoopAgent; LangGraph agent↔tools graph | One pure loop: call model → extract/validate tool calls → run batch (bounded, parallel-safe) → append results → single continuation decision. One iteration = one model call + its tool batch. |
| C2 tool errors/refusals | Mastra error-result taxonomy; OpenAI fixed default error string + formatters; AI SDK `tool-error` parts + repair; LangGraph error ToolMessage | Model-visible error results for invalid args, unknown/hidden tool, execution error, output validation, approval rejection. Fixed/redacted message by default; custom formatter. Re-throw auth/policy denials; abort is cancellation. |
| C3 stop conditions | Mastra explicit stop causes + zero-output finish; AI SDK `stoppedBy` + default cap; OpenAI maxTurns + error handlers | Explicit stop-cause enum (`model_finished`, `max_steps`, `stop_condition`, `budget_exhausted`, `cancelled`, `approval_required`, `failed`). `maxSteps` hard cap; retry steps don't count; zero-output non-terminal finish is terminal; timeouts are failures. |
| C4 usage | OpenAI `Usage` aggregate + per-request entries; AI SDK `usage`/`totalUsage` + token details; Mastra suspended-step usage-once | Gateway returns normalised usage per call with raw provider payload; loop sums per step; charge budget per model call (reservation → actual); suspension must not double-count; retries/attempts must be charged too. |
| C5 structured output | Mastra `errorStrategy` strict/warn/fallback + JSON-Schema-stable durable caveat; OpenAI `outputType` + validated handler output; AI SDK `Output.object` + `NoObjectGeneratedError` | Deterministic JSON Schema validation of final output (schema subset stable across processes). Validation failure → at most one bounded repair turn with the validation error; then explicit `invalid_output` stop (or validated fallback flagged). Separate model / prompt injection are opt-in config, not defaults. |
| C6 messages | Mastra Anthropic thinking-block rotation on resume; OpenAI protocol items + provider adapters; AI SDK message state + compaction; LangGraph `ToolMessage`/`tool_call_id` | Our own canonical transcript (roles, tool call id, result/error, content parts); provider adapters map to/from; preserve reasoning blocks/signed thinking across resume; tool_call_id round-trip test per provider; truncation/compaction is an explicit hook with recorded policy. |
| C7 guardrails/hooks | Mastra processors/tripwire + before/after tool hooks; OpenAI input/output/tool guardrails; AI SDK callbacks/middleware + `prepareStep`; LangGraph node retry/interrupt | Hook points: before-run, before-model (budget, kill switch, grant re-check, input guard), after-model (output validation/redaction), before/after tool (approval, trace, audit), after-iteration. Block = explicit tripwire reason recorded; never rely on a swallowed callback for budget enforcement. |
| C8 retries/429 | AI SDK attempt isolation + retry-after; LangGraph status classifier + backoff defaults; Mastra error processors + fallback models | Retry layer in the gateway: retry 408/429/5xx/network, not 400/401/403/404/409/quota; honour Retry-After when < 60 s; exponential backoff capped; explicit max attempts; failed attempt discards pending tool calls/approvals; every attempt recorded with usage/cost; idempotency key for tool effects; no model-call retry after a tool side effect unless tool is idempotent. |
| C9 tool shape | Mastra createTool; OpenAI `tool()`; AI SDK `tool()`; our capability contract | Capability-derived adapter: name (canonical), description, inspectable JSON input/output schema, `effect`/`approval`/`exposure` metadata, handler via `invokeCapability`, context = actor/run/grant/trace/abort, idempotency key, structured result/error; reject reserved keys from model args; enforce active set. |
| C10 provider gateway | OpenAI ModelProvider; AI SDK registry/customProvider/middleware; Mastra model router/fallback list | Own: credential/model resolution, allowlist, budget, usage normalisation, finish-reason normalisation, retry/fallback policy, attempt accounting, trace spans. Delegate: HTTP transport, streaming parsing, provider request/response mapping to official SDKs. No hosted gateway/proxy service. |

### Gaps and unverified claims (R1)

- **Mastra 1.91.0**: read key files, not every branch. Did not verify the exact HTTP retry/backoff implementation
  inside Mastra's model router or the default `maxRetries` value; `maxRetries` pass-through to the AI SDK layer is
  directly visible, but the default is not. Mastra Gateway details are from docs, not source. Timeout test
  behaviour and the durable loop's separate builder were not read in depth. `ee`/enterprise paths exist in the
  source tree; no such code was used.
- **OpenAI Agents TS**: retries/429 is inferred (no retry loop in `run.ts`; model adapter uses the `openai`
  client) — did not read `openai@7.71.0`'s client retry defaults. Did not read the full handoff implementation or
  every `run.ts` branch; `runContext.usage` as the public aggregate follows from `_context.usage.add(...)` and the
  public `runContext` getter (not from an explicit usage getter in `result.ts`). Tool input/output guardrail
  internals were only skimmed. LangGraph/OpenAI comparison is based on pinned source, not executed.
- **Vercel AI SDK**: `maxRetries`/`streamRetries`/backoff semantics are from official docs at 7.x, not from the
  provider-utils source; token-detail field names were observed in the docs' finish-chunk example
  (`inputTokenDetails.cacheReadTokens/cacheWriteTokens/noCacheTokens`) and should be re-checked against
  `@ai-sdk/provider@4.0.43` when implementing. `execute-tool-call.ts` was fetched but not read in full. Language-model
  middleware and structured outputs were read from docs, not source. Did not verify whether `ToolLoopAgent`
  retries structured-output validation.
- **LangGraph.js**: read `ToolNode`, `interrupt`, `retry`, constants and an excerpt of `react_agent_executor.ts`;
  did not read the Pregel scheduler/checkpointer or the full prebuilt agent. "No usage aggregation" is based on
  those files and docs, not an exhaustive search. LangSmith/tracing behaviour and `createReactAgent` retry/hooks
  details were not verified. The `recursionLimit` default (25) is verified in both source and docs but the exact
  super-step accounting per agent round is derived from the graph shape.
- **General**: all versions are npm `latest` as of 2026-12-19 and will move; use the pinned commits for
  reproducibility. Nothing here was executed against a live model; behaviours are source/doc claims and must be
  proven by the Noname tests below.

---

## 6. Named Noname test cases

Group A — native loop (C). Implement with recorded model/tool fixtures; no live provider in CI.

1. `loop.iterations.continues_until_terminal_and_stops_on_final_text`
2. `loop.iterations.one_iteration_equals_model_call_plus_tool_batch`
3. `loop.stop.max_steps_reports_max_steps_not_provider_finish_reason`
4. `loop.stop.stop_condition_match_reports_stop_condition`
5. `loop.stop.retry_steps_do_not_consume_step_budget`
6. `loop.stop.zero_output_non_terminal_finish_is_terminal_not_respun`
7. `loop.stop.abort_reports_cancelled_with_completed_steps_and_partial_text`
8. `loop.stop.timeout_is_failure_distinct_from_caller_abort`
9. `loop.stop.iteration_hook_feedback_two_phase_bounded`
10. `loop.tools.parallel_batch_runs_concurrently_and_bounded`
11. `loop.tools.approval_or_suspend_batch_is_sequential`
12. `loop.tools.unknown_or_disabled_tool_returns_error_result_listing_offered_tools`
13. `loop.tools.invalid_json_arguments_return_error_result_without_execute`
14. `loop.tools.execution_error_is_fed_back_and_redacted_by_default`
15. `loop.tools.output_validation_failure_is_model_correctable`
16. `loop.tools.authorization_denial_is_not_turned_into_a_tool_result`
17. `loop.tools.abort_mid_call_leaves_call_incomplete_not_success`
18. `loop.tools.provider_abandoned_call_reconciled_to_error_and_error_surfaced`
19. `loop.tools.active_set_hidden_tool_rejected`
20. `loop.tools.tool_side_effect_idempotent_under_retry`
21. `loop.tools.model_reserved_args_stripped_before_validation`
22. `loop.usage.aggregates_input_output_total_across_steps`
23. `loop.usage.suspended_step_usage_counted_once`
24. `loop.usage.provider_attempt_cost_recorded_even_when_attempt_discarded`
25. `loop.structured.valid_output_parsed_and_validated`
26. `loop.structured.invalid_output_one_bounded_repair_then_invalid_output_stop`
27. `loop.structured.fallback_value_flagged_used_fallback`
28. `loop.structured.schema_json_schema_stable_across_process_restart`
29. `loop.guardrail.input_block_trips_before_model_call_with_reason`
30. `loop.guardrail.output_block_trips_and_records_reason`
31. `loop.guardrail.tool_result_tripwire_stops_run`
32. `loop.guardrail.kill_switch_checked_before_every_model_call`
33. `loop.guardrail.revoked_grant_stops_next_tool_call`
34. `loop.retry.429_honours_retry_after_header`
35. `loop.retry.5xx_backoff_capped_with_jitter_and_attempt_cap`
36. `loop.retry.4xx_quota_and_abort_are_not_retried`
37. `loop.retry.failed_attempt_does_not_execute_pending_tool_calls`
38. `loop.retry.fallback_model_restamps_model_usage_and_span`
39. `loop.approval.policy_throw_fails_closed_to_requires_approval`
40. `loop.approval.model_authored_resume_data_cannot_grant_consent`
41. `loop.approval.rejection_becomes_model_visible_result`
42. `loop.approval.decision_bound_to_tool_call_id_and_args_hash`
43. `loop.messages.tool_call_id_roundtrip_openai_and_anthropic`
44. `loop.messages.signed_thinking_block_survives_resume_rotation`
45. `loop.messages.compaction_hook_truncates_before_context_limit`
46. `loop.messages.transcript_persisted_does_not_rely_on_provider_conversation_state`

Group B — workflow `agent` step (D). Against real workflow engine + agent worker (or in-process harness).

47. `d.agent_step.find_or_create_child_run_by_workflow_run_and_step_id`
48. `d.agent_step.retry_reuses_child_and_does_not_double_charge_usage`
49. `d.agent_step.parent_parks_while_child_runs_and_resumes_on_completion`
50. `d.agent_step.explicit_wake_resumes_parent_once_duplicate_wake_is_noop`
51. `d.agent_step.child_grant_is_intersection_and_never_widens`
52. `d.agent_step.child_budget_reserved_from_parent_remaining_and_released_on_end`
53. `d.agent_step.approval_request_parks_parent_and_resumes_with_decision`
54. `d.agent_step.rejected_approval_marks_step_explicit_result`
55. `d.agent_step.child_cancel_propagates_and_parent_records_cancelled`
56. `d.agent_step.child_timeout_is_explicit_failure_with_catch_branch`
57. `d.agent_step.resume_claim_is_single_flight_for_approval`
58. `d.agent_step.suspended_child_pins_agent_version`
59. `d.agent_step.trace_is_one_tree_parent_run_step_model_tool_approval`
60. `d.agent_step.cross_org_parent_or_child_ids_refused`
61. `d.agent_step.old_run_with_empty_authority_fails_closed`

(Test names are proposals; C/D implementation lanes may rename but should cite the adopted pattern IDs from this
note. The synthesis doc will deduplicate these against R2/R3.)
