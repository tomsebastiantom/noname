# R2 — Typed agents, structured output, and multi-agent patterns

**Lane:** R2 of Stage 0 ([brief](../STAGE-0-AGENT-LOOP-RESEARCH-BRIEF.md)), feeding build-plan workstreams
**C** (native loop + model gateway) and **D** (workflow `agent` step). **Status:** research note, 2026-12-19;
no implementation. **Timebox:** one pass; no feature-parity chase.
**Method:** primary sources only — official docs and pinned repository files at the versions below. Line/file
references are to the docs/source read. No code copied into Noname. Where only the docs were read, the note says
so; unread or contradictory items are collected in [Gaps](#gaps--unverified-claims).

**Out of scope, flagged so we do not build them:** open-ended agent networks, group chat/debate/consensus,
supervisor/manager hierarchies, and autonomous handoff meshes. They appear below only to record why they are
rejected; the plan's deterministic workflow `agent` step and `callAgent` are the supported composition paths.

## 0. Version ledger

All metadata read on 2026-12-19 from GitHub/PyPI release endpoints and the pinned tags.

| Engine | Version / ref read | Released | Licence | Runtime | Status |
|---|---|---|---|---|---|
| Microsoft Agent Framework | tag `python-1.29.0`; PR #10823 merged `e48a96ed` | 2026-12-18 | MIT | Python (also .NET, Go) | Active |
| PydanticAI | tag `v2.83.0`, commit `673c8b24bda051be5b0c27bf9dbbdcfb6d20b6c7` | 2026-12-19 | MIT | Python | Active |
| AutoGen (microsoft/autogen) | repo `main` (no version audited) | archived; last push 2026-11-12 | CC-BY-4.0 per GitHub API | Python/.NET legacy | **Archived** |
| AG2 | tag `v1.4.4`, commit `958b34a92bead1d361d16d9c45ff41b5db75ad82` | 2026-12-18 | Apache-2.0 | Python | Active |
| CrewAI | tag `1.15.54` | 2026-12-19 | MIT | Python | Active |
| LlamaIndex Workflows | PyPI `llama-index-workflows` 2.26.1; repo `run-llama/llama-agents` (`run-llama/workflows` redirects there) | 2026-10-21 | MIT | Python ≥3.10 | Active |
| Google ADK | tag `v2.17.1` (`release/v2.17.1`) | 2026-12-17 | Apache-2.0 | Python (also TS, Go, Java, Kotlin) | Active |

Notes on the pins:

- **AutoGen is archived.** Its docs and repo are superseded; Microsoft's Agent Framework docs now carry a
  "Migrate from Autogen" guide (<https://learn.microsoft.com/en-us/agent-framework/migration-guide/from-autogen/index>).
  AutoGen source was not audited beyond repository metadata. The live successor of the original codebase is AG2
  (`ag2ai/ag2`, Apache-2.0), whose docs explicitly state the classic `autogen` API
  (`ConversableAgent`, `initiate_chat`, `GroupChat`) has been removed and that `ag2` 1.x is a new async,
  protocol-driven API. Do not cite AutoGen-era API names as if they exist in current AG2.
- **LlamaIndex Workflows** is now documented under "LlamaAgents > Agent Workflows"; the standalone
  `run-llama/workflows` repository redirects to `run-llama/llama-agents`. The package remains
  `llama-index-workflows` (import `workflows`).
- Release commits for Microsoft Agent Framework, CrewAI and ADK were not resolved from their tags; citations use
  the tag + page/doc path. This is a pin-of-record gap, not a claim about HEAD.

## 1. Microsoft Agent Framework (`python-1.29.0`)

**Sources read:** middleware, agent-hooks, structured-outputs, tools, handoff, background-agents and
orchestrations docs; release notes for `python-1.29.0`; PR #10823 (budgets); ADR 0029 (structured output);
ADR 0029/PR header lists ADR 0062 (loop budgets, not read directly).

### Patterns worth taking

1. **Three explicit interception layers** ([middleware](https://learn.microsoft.com/en-us/agent-framework/concepts/agents/middleware/)):
   agent middleware (whole run), function middleware (each tool call), chat middleware (each model call).
   Contexts are `AgentContext`, `FunctionInvocationContext`, `ChatContext`; each carries a `metadata` bag and an
   optional result. Chain semantics: `call_next()` with no context argument, so middleware mutates the shared
   context. Ordering: agent-level wraps run-level; for `[A1, A2]` and `[R1, R2]` the order is
   `A1 → A2 → R1 → R2 → agent → R2 → R1 → A2 → A1`. Chat middleware runs for **every model call**, including
   calls that send tool results back — that is the natural metering/budget point.
2. **Runtime tool values not shown to the model.** `AgentContext.function_invocation_kwargs` and
   `FunctionInvocationContext.kwargs` carry per-run values forwarded to tool invocation; the docs show a
   middleware injecting `tenant`/`request_source` defaults for tools without exposing them in the tool schema.
   This is the Microsoft analogue of typed dependency injection (weaker typing than PydanticAI's `RunContext`).
3. **Middleware termination is explicit, with a caveat.** Setting `context.result` and raising
   `MiddlewareTermination` skips the remaining chain and normal execution. Function middleware can also stop the
   function-calling loop via `FunctionInvocationContext.Terminate`, but the docs warn the chat history can be
   left with tool-call content and no matching result — unusable for further runs. Rule for Noname: any early
   stop that skips a tool result must write a synthetic tool result first (AG2 does this too; see §3).
4. **Agent Hooks = fail-closed control plane, separate from middleware.** ([agent-hooks](https://learn.microsoft.com/en-us/agent-framework/agents/agent-hooks))
   Experimental in Python, built on the external `AGENT-HOOKS-0.1` contract (`agent-hooks-sdk`, lazy import).
   Interception points: `agent_startup`, `input`, `pre_model_call`, `post_model_call`, `pre_tool_call`,
   `post_tool_call`, `output`, `agent_shutdown`. Verdicts: allow, warn, deny, **escalate** (deny pending an
   approval resolver), **transform** (rewrite target and continue). Guarantees stated: fail closed (invalid
   context/verdict or interceptor failure blocks; enforcement failure halts), transform write-back (inability to
   apply fails closed), buffered streaming (no update reaches the caller until model response and final output
   pass interception), verdict-gated persistence, complete bundle installation. A run/model-level deny raises
   `InterceptionBlocked`; at the tool seam a policy deny prevents the tool or discards its result and returns a
   control error **without the denied payload** to the model, letting the loop continue.
   - `MiddlewareFailure` is the abort signal function middleware raises when it cannot safely continue; ordinary
     middleware exceptions are converted into a tool-error result and the loop continues.
   - Argument transforms after an approval-bound call require a **second approval**: if `pre_tool_call` changes
     args the original grant executes nothing and a replacement request is issued. Transform at
     `post_model_call` if the first approval should already cover the effective args.
   - Cancellation for concurrent tool calls is cooperative; an already-running sync tool may finish its side
     effects, though its result is discarded.
5. **Loop budgets and loop signals** ([PR #10823](https://github.com/microsoft/agent-framework/pull/10823), released in 1.29.0):
   `AgentLoopMiddleware(predicate, max_iterations=..., next_message=..., budget=AgentBudget(...))`. `AgentBudget`
   supports `max_tokens`, `max_cost`, `max_duration`; cost from a caller-supplied `costs_per_million` map or a
   `cost_for_usage` callback; `current_tokens`/`current_cost` can seed carried-over spend. Exit reasons:
   `token_budget_exceeded`, `cost_budget_exceeded`, `time_budget_exceeded`; a `loop_budget` snapshot (current,
   run totals, elapsed) is added to `result.additional_properties`; optional `inject_status_message=True`
   appends a user message telling the model its remaining budget. Key limits stated by the author: token/cost
   limits are checked **after a finalized outer pass**, so one pass with several model/tool calls can overshoot;
   only streaming can stop a pass mid-flight on the time limit; the budget meters only the outer agent's own
   usage — **child agents and judges are not included**; opt-in and experimental.
6. **Structured output is schema-guided, no built-in validation retry.** Python: pass a Pydantic model (or JSON
   schema dict) as `options={"response_format": ...}` per run or `default_options`; parsed value is
   `response.value` (model instance or parsed JSON), with streaming finalization via
   `stream.get_final_response()`. The docs' "Failed to parse response" branch simply prints `response.text`; no
   automatic re-ask on validation failure is documented. ADR 0029 (`docs/decisions/0029-structured-output.md`,
   status: proposed) records the design, including raw-text fallback and the lack of guaranteed typed parsing.
   **Noname must own the validation-retry loop.**
7. **Agent-as-tool vs handoff** ([tools](https://learn.microsoft.com/en-us/agent-framework/agents/tools/),
   [handoff](https://learn.microsoft.com/en-us/agent-framework/workflows/orchestrations/handoff)):
   `agent.as_tool(name=..., description=..., arg_name=..., arg_description=...)` wraps an agent as a function tool;
   the caller keeps ownership and control returns to it.
   Handoff is a different contract: a mesh orchestration where the receiver takes **full ownership** of the task
   and full conversation context; no central authority; only local-tool agents; a transferred conversation can
   chain without a human in the loop. **Autonomous mode** (default: 50 turns per agent, custom `turnLimit`,
   `setTurnLimit`, `WithTerminationCondition`) continues the same agent until it hands off, terminates, or hits
   the turn cap. Approval-required tools pause the handoff workflow and emit a `RequestInfoEvent`
   (`ToolApprovalRequestContent`); the host answers with `SendResponseAsync`. Checkpoints require stable agent
   IDs. For Noname this is a **defer/reject** pattern until a triage chat agent exists; the handoff-vs-tool
   distinction is a useful definition to write into our own docs.
8. **Background agents** ([background-agents](https://learn.microsoft.com/en-us/agent-framework/agents/background-agents)):
   experimental in-process parent→child delegation; model-facing tools start/wait/get/continue/clear tasks;
   `wait_timeout_seconds` returns without cancelling on timeout; **no cancellation tool**; child approval requests
   are **not proxied** back through the parent; task handles are lost after process restart/session restore;
   results return to the parent as text; host `release_session(cancel_running=True, timeout=30)` cancels and
   releases. Do not copy this lifecycle; the explicit limits are what we must avoid.

### Edge cases

- A stop that skips a tool result corrupts model history (middleware `Terminate` warning).
- Approval-bound arguments changed after approval silently invalidate the grant; re-approval required.
- Budget check granularity: pass-level → overshoot within a pass; child spend invisible to the outer budget.
- Function middlewares' ordinary exceptions become tool errors; only `MiddlewareFailure` aborts. Catching it
  turns fail-closed into fail-open (docs warning).
- Handoff autonomous mode defaults to 50 turns per agent; without `WithTerminationCondition` the loop is only
  bounded by that cap.
- Background agent results/approvals/cancellation do not survive a restart and do not traverse the parent.
- Streaming + hooks buffers all output; fail-closed output checks trade token-by-token latency for safety.

### Adopt / Reject / Defer

- **Adopt:** named interception points and the allow/deny/escalate/transform verdict model for Noname policy
  hooks (budget, kill-switch, approval, redaction); fail-closed on hook failure; deny at tool seam returns a
  payload-free error to the model; `MiddlewareFailure`-style hard abort for authority/revocation failures;
  buffered output only when streaming is added; re-approval on transformed args.
- **Adopt (shape):** explicit enumerable loop exit reasons + budget snapshot on the run record; model-visible
  status is optional and off by default.
- **Reject:** pass-level budget checks as our enforcement point (Noname reserves per model call in §4.4);
  child spend excluded from parent; handoff mesh and autonomous handoff loops; background-agent session handles
  and approval non-propagation; engine-side checkpoints/HITL store (R3/plan own these).
- **Defer:** `Agent Hooks` external contract adoption (experimental, external SDK); per-agent status-message
  injection; streaming buffered guardrails.

## 2. PydanticAI (`v2.83.0`, commit `673c8b24`)

**Sources read:** dependencies, agent (usage limits, cancellation, timeouts), output, retries, harness
guardrails, capabilities overview/custom, handle-deferred-tool-calls, multi-agent guide; release notes; PyPI
`pydantic-ai-harness`. The docs describe a "Harness" layer as a separate package (`pydantic_ai_harness`) in the
same MIT repository; "Core" capabilities ship in `pydantic-ai`.

### Patterns worth taking

1. **Typed dependencies hidden from the model** ([dependencies](https://pydantic.dev/docs/ai/core-concepts/dependencies/)):
   `Agent(..., deps_type=MyDeps)` produces `Agent[MyDeps, Output]`; `RunContext[MyDeps]` is injected into tools,
   instructions and output validators; `agent.run(..., deps=deps)` supplies the value. Wrong dependency typing
   is a type error. `validation_context=lambda ctx: ctx.deps.increment` lets Pydantic validators read deps.
   Template strings in instructions/descriptions can reference dep fields. The same `RunContext` exposes
   `usage`, `usage_limits`, `retry`, `max_retries`, and cancel helpers — exactly the execution context a Noname
   capability tool needs. Dependencies are overridable in tests.
2. **Three structured-output modes + explicit validators** ([output](https://pydantic.dev/docs/ai/core-concepts/output/)):
   text (`str`), tool output (the default output tool is named `final_result`; `ToolOutput` lets you name it,
   add descriptions and set `max_retries`), and native output (provider JSON-schema mode; not every model, some
   models cannot combine it with function tools). Pydantic model validation is followed by optional
   `@agent.output_validator` functions (sync/async, receive `RunContext`), which raise `ModelRetry` to send
   feedback back to the model. A tool can also submit output via `submit_output()`; rejected submissions consume
   an output retry and surface the validation errors without the submitted values. Incomplete/truncated tool
   JSON raises `IncompleteToolCall` immediately; an empty cut-off response raises `OutputTokenLimitExceeded`.
3. **Bounded retries with separate tool and output budgets** ([retries](https://pydantic.dev/docs/ai/core-concepts/retries/)):
   `Agent(retries=...)`, per-run `agent.run(..., retries=...)`, `agent.override()`, or `ToolOutput(max_retries=N)`.
   A bare int sets both budgets; a dict (`{'tools': 5, 'output': 1}`) leaves unnamed keys at the **default of
   1**. A text-path retry or a `ModelRetry` from a model-request hook draws on the output budget.
   Retry feedback is stored model-agnostically as a `RetryFeedbackPart` with `RetryInfo(cause, attempt,
   max_retries)`; each provider renders it as a sendable part. `RetryInfo` records the attempt on the run's
   output-retry budget and the limit checked; `ctx.retry` is the attempt the next validation sees. A
   `validation_error` cause sends a user turn that opens by saying the application's validation is speaking, then
   the errors wrapped in `<pyai:validation_errors>`.
4. **Retry ownership and multiplication** ([retries § transport/provider/durable](https://pydantic.dev/docs/ai/core-concepts/retries/)):
   transport retries are installed by the caller on the HTTP client (tenacity via `httpx2`; Bedrock via boto3);
   provider SDK retries are per-provider defaults; durable execution adds whole-request retries. The docs give
   the worst case as `N × F × M × K` wire requests per logical call (logical requests × fallback/retry attempts ×
   SDK attempts × transport attempts), and recommend choosing **one retry owner**. `UsageLimits`' request count
   sees committed model responses only — not SDK/transport retries — though reported tokens/cost still count
   toward token/cost limits. `ModelAPIError.retry_after` is exposed for backoff. On Temporal the retry owner
   example disables SDK retries (`max_retries: 0`) and lets the workflow's activity retry policy own retries.
5. **Usage limits** ([agent § usage limits](https://pydantic.dev/docs/ai/core-concepts/agent/)):
   `UsageLimits` bounds requests, tool calls, tokens (including a per-request input limit) and cost; the default
   `request_limit` is **50** when no limits are passed. Exceeding raises `UsageLimitExceeded` with a message
   naming the limit and the observed count. `tool_calls_limit` is checked **before** executing tool calls: if a
   batch of parallel tool calls would exceed it, **none** are executed. The limit check reserves the request
   (and tool calls) while other runs sharing `RunUsage` (e.g. parallel delegates, MCP sampling) are in flight,
   so they cannot jointly cross the limit. `RunUsage.cost` is `None` when cost cannot be determined; docs say
   treat it as zero when adding to a cost limit. Tools/capabilities can read `ctx.usage_limits` and `ctx.usage`
   to disclose or adapt. A sample capability (`WrapUpNearRequestLimit`) enqueues a wrap-up instruction when
   few requests remain.
6. **Hooks as composable capabilities** ([capabilities](https://pydantic.dev/docs/ai/capabilities/overview/),
   [custom](https://pydantic.dev/docs/ai/capabilities/custom/), [hooks](https://pydantic.dev/docs/ai/core-concepts/hooks/)):
   `AbstractCapability` bundles tools, instructions, model settings and lifecycle hooks; built-ins include
   model-request hooks (`before_model_request`, `after_model_request`, `wrap_model_request`,
   `on_model_request_error`), tool-execution hooks (`before_tool_execute`, `after_tool_execute`,
   `wrap_tool_execute`), history processors and capability events (`ctx.emit`, typed `CapabilityEvent`).
   `SkipToolExecution` from a hook skips a tool (a guardrail block uses this); `ModelRetry` from a hook draws on
   the output budget; hooks can submit output; `ctx.enqueue` injects instructions. Model-request attempts can be
   retried via `RetryOnModelErrors` / `RetryModelRequest` without a fallback model.
7. **Guardrails (harness, separate package)** ([guardrails](https://pydantic.dev/docs/ai/harness/guardrails/)):
   `InputGuardrail`, `OutputGuardrail`, `ToolGuardrail` (args and results), `GuardrailResult` with actions
   **allow, block, replace, retry, approve**; also `ToolResultGuardrail` and streaming guards. Imported from
   `pydantic_ai_harness`. Outcome matrix: input `block` skips the model call and returns a refusal (spends no
   tokens); output `block` raises `OutputBlocked` (the model already produced, so caller must decide); `replace`
   rewrites/redacts; `retry` sends the output back to the model; `approve` on tool args raises `ApprovalRequired`;
   a guard that raises propagates as a hard failure. Tool guards stack in list order (args first-to-last, results
   last-to-first). Spans named `pydantic_ai.guardrail.*` carry direction, action, guard name. Sync guards run in
   a worker thread.
8. **Approval / deferred tool calls** ([handle-deferred](https://pydantic.dev/docs/ai/capabilities/handle-deferred-tool-calls/)):
   a call raising `ApprovalRequired` (from a guard `approve` or `requires_approval=True`) is held back; the run
   ends with `DeferredToolRequests` output; the caller resumes with `DeferredToolResults`
   (`approvals={tool_call_id: True | ToolDenied(...)}`, plus answers/results). `HandleDeferredToolCalls` can
   resolve approvals/answers in place, or hand a resume token to a person and wait in process or suspended
   durably (Temporal, DBOS, AWS Lambda durable functions, Hatchet) with `timeout=`. `Deny Unanswered` (harness)
   denies approval/question calls nobody answered at the end of an unattended run, in parent and child agents.
   `SubAgents(forward_deferred_calls=True)` is **off by default** and makes a delegate's approval surface on the
   parent via `delegated_requests()`; it is unsupported with `task_control` and durable execution.
   **Note:** the guardrail and deferred-tool-call capabilities are documented as Core capabilities, though the
   guardrail classes are imported from `pydantic_ai_harness` (same repo). Treat the harness import path as
   version-sensitive.
9. **Cancellation, deadlines and delegation** ([agent § cancellation](https://pydantic.dev/docs/ai/core-concepts/agent/)):
   two distinct signals: application stop gestures use a `CancellationToken` or `ctx.cancel()` and surface as a
   catchable `RunCancelled`; an asyncio-environment cancellation (`Task.cancel`, `asyncio.timeout`, TaskGroup,
   server shutdown, durable workflow cancel) stays a `CancelledError` and can be inspected with
   `RunCancelled.from_cancellation(exc)`. Cancellation is **terminal**: hooks can clean up but cannot recover.
   Cooperative caveat: async tools get `CancelledError`; sync tools run in a worker thread, cannot be stopped,
   their result is discarded, but any side effects are **not** rolled back. Run-scoped: a tool calling a
   sub-agent that cancels itself surfaces to the parent as a **failed tool return** the parent model can react
   to; to cancel the parent too, the delegate must catch `RunCancelled` and call `ctx.cancel()` on the parent
   context. A sub-agent inherits the parent's deadline and may shorten but not extend it; passing the deadline
   raises `RunTimedOut`.
10. **Delegation** ([multi-agent guide](https://pydantic.dev/docs/ai/guides/multi-agent-applications/)):
    delegation is an ordinary tool that runs another agent (`await sub_agent.run(...)`). The delegate's messages
    are not in the parent's history; pass `usage=ctx.usage` and `usage_limits=ctx.usage_limits` to share budget
    and limits, and capture delegate messages/cost from the delegate's result when you need attribution. The
    harness `SubAgents` adds `max_calls` per delegate, `TaskControl` (background tasks, steering, cancel,
    resume, `max_running_tasks`), `SubAgentWorker`/`RemoteSubAgent`, `forward_deferred_calls` and per-delegate
    workers; a delegation over `max_calls` is refused (fixed under Temporal in v2.83.0).

### Edge cases

- Output/tool retry budgets default to 1; a bare `retries=N` changes both; per-tool `max_retries` can win —
  the precedence table matters for tests.
- `tool_calls_limit` is atomic over a parallel batch; partial batches never run.
- Cost can be unknown (`RunUsage.cost is None`); limits must define the unknown-cost policy.
- Usage limits do not see transport/SDK retries below the loop, yet reported tokens/cost still count.
- Retry chains multiply; durable engines retry on top unless configured otherwise.
- Output blocked after the model spent tokens must still be charged and must not persist; input blocked spends
  nothing.
- Sync tool side effects survive cancellation; only the result is discarded.
- Sub-agent cancellation is isolated by default; deadline is inherited.
- Output validators that swallow `ToolRetryError` hide validation failure from the model.
- Guardrail/approval features are split between `pydantic-ai` and `pydantic-ai-harness`; pin both together.

### Adopt / Reject / Defer

- **Adopt:** `deps_type`-style typed `RunContext` injected into capability handlers/validators/instructions, never
  shown in tool schemas; output validation with `ModelRetry`-style feedback; separate tool and output retry
  budgets (default 1) with per-run override and recorded `(cause, attempt, max)`; `UsageLimits`-style
  request/tool-call/token/cost limits with atomic parallel-batch check, reservation against shared usage, and
  an explicit `UsageLimitExceeded`; cost-unknown policy; one retry owner; cancellation token + terminal
  semantics + deadline inheritance + run-scoped isolation; approval via explicit deferred-tool results and
  `ToolDenied`; guardrail verdict taxonomy and block/retry/approve distinctions.
- **Reject / do not copy:** durable-engine integration and Temporal/DBOS/Hatchet retry ownership (our engine owns
  it); harness `SubAgents`/`TaskControl` (our run tree + workflow steps own it); native-vs-tool output mode
  machinery as a Noname abstraction (the gateway may choose a mode; Noname's contract stays "validated output");
  `math.inf`-like unbounded retry is not offered here but reject where seen (AG2).
- **Defer:** `HandleDeferredToolCalls` durable waiting (R3 owns wake); `forward_deferred_calls` auto-forwarding
  (Noname must propagate approvals explicitly from day one — do not rely on a default-off flag); guardrail
  harness adoption (we implement the small hook set needed for budget/kill/approval/redaction in C/D).

## 3. AutoGen / AG2 (`ag2` `v1.4.4`, commit `958b34a`)

**Sources read:** AG2 docs index and source docs at `v1.4.4` — `website/docs/user-guide/structured_output.mdx`,
`depends.mdx`, `middleware.mdx`, `subagents.mdx`, `tasks.mdx`, `context/human_in_the_loop.mdx`,
`tools/approval_required.mdx`; docs pages for dependencies/injection and network overview/termination were
indexed. AutoGen itself: repository metadata only (archived); see §0.

### Patterns worth taking

1. **FastAPI-style dependency injection into tools** (`depends.mdx`): `Inject("name")` resolves static objects
   from `Agent(..., dependencies={...})`; `Depends(callable)` executes a callable at invocation time, supports
   sync/async and `yield` teardown; a dependency may be declared even when its return value is unused, as a
   gatekeeper (e.g. `verify_permissions`) that raises before the tool runs. Dependencies are cached per tool call
   (same callable runs once per execution step); overrides exist for tests. Depends/Inject parameters are
   excluded from the JSON schema and from structured-output validators' schema.
2. **Structured output with explicit retries** (`structured_output.mdx`): `Agent(..., response_schema=...)`
   accepts primitives, dataclasses, Pydantic models, unions, `ResponseSchema(type, name, description)`, a
   `@response_schema` validator callable, or `PromptedSchema` for models without native JSON-schema support
   (schema injected into the system prompt, still validated). Validation is via `await reply.content()`;
   `@response_schema` validators are sync or async, take injected DI parameters, and can normalize/enrich after
   JSON parse. **Validation retries:** `await reply.content(retries=N)`; `retries=0` is the **default** (raise on
   first failure); `retries=3` allows 3 re-asks after the initial attempt (4 attempts total); `retries=math.inf`
   re-asks indefinitely (reject); each retry sends the validation error back to the model in the same
   conversation. Primitive schemas are embedded as `{"data": value}` by default (`embed=True`); structured
   objects are not embedded; multiple non-injected params form a synthetic object with `Field` constraints.
3. **Middleware with four hooks** (`middleware.mdx`): `on_turn` (whole turn), `on_llm_call` (each model call,
   receives the event history that will be sent), `on_tool_execution` (each tool), `on_human_input` (each HITL
   request). Enter order is registration order, unwind reverse; call-level middleware is appended after
   agent-level; `scope()` factories bracket setup/teardown wider than a turn. Built-ins named in the docs:
   `LoggingMiddleware`, `RetryMiddleware(max_retries=2)`, `TokenLimiter(max_tokens=4000)` (history/token
   limiting, not a spend cap), `approval_required`, `MetricsMiddleware` (Prometheus counters/histograms for
   turns, LLM calls, tools, human input, tokens), `TelemetryMiddleware` (OTel spans for turns, LLM calls, tool
   executions, HITL).
4. **Human-in-the-loop and approvals** (`human_in_the_loop.mdx`, `approval_required.mdx`):
   - Tools call `ctx.input(prompt, timeout=...)`; an agent-level `hitl_hook` (constructor or decorator) answers.
     Hooks support DI and variables.
   - Failure semantics are deliberately different from tool errors: **ordinary tool exceptions** become a failed
     tool call and the turn continues; **human-input failures end the turn**. No hook → `HumanInputNotProvidedError`;
     hook raised → `HumanInputFailedError` (cause preserved); timeout → `HumanInputTimeoutError`. All are
     `HumanInputError`; the gated tool does not run in any of the three cases, including timeout.
   - `timeout=` bounds the whole exchange (asking + waiting). Default is no timeout; docs note the old default
     `30` never fired because the hook ran inline — a warning about timeouts that do not actually bind.
   - The conversation stays usable: if a human-input failure escapes between a tool call and its result, the
     turn closes the call with a stand-in result before raising, so a reused stream works next turn; other tools
     in the same batch are stopped; a running sync tool cannot be stopped and its side effect may still happen.
   - `approval_required()` is per-tool middleware: **y/yes/1/always** approves, anything else denies (denial
     message returned to the agent); `allow_always=True` by default, keyed by the tool's implementation (not its
     name), stored in reserved `ag:` conversation variables, surviving restart only as long as those variables
     do, stripped from sync protocols, and explicitly **not** carried across sub-task delegation in either
     direction (a sub-task asks again; its "always" does not reach the parent). Unanswered or timed-out approval
     ends the turn with an exception; a late answer after the deadline does not release it.
5. **Subagents = agent-as-tool, with an explicit no-recursion caveat** (`subagents.mdx`):
   `Agent.as_tool(description, name=None, stream=None, middleware=None)` exposes `task_{agent.name}` with
   `objective` (required) and `context` (optional); `subagent_tool()` gives lower-level access. Each call runs
   on a fresh stream with independent history; the worker agent is reused; the calling LLM asks for several
   calls in one response and the framework runs them concurrently. `TaskConfig`/`run_subtask`/`run_subtasks`
   were removed in 1.4.0. **There is no built-in recursion guard** — a worker can delegate only through tools you
   give it, so keep delegate tools off workers. Concurrency is capped with a shared tool middleware (docs warn
   middleware is deep-copied on registration, so use a function/closure holding a semaphore, not an object).
   Background delegation (`background_agent_tool`) returns a task id and delivers results/failures to the parent
   inbox. Delegation emits the task lifecycle (`TaskStarted` → terminal, with parent tool-call ID) and forwards
   source `UsageEvent` records with delegation provenance; `TaskCompleted.usage` is a cumulative snapshot and
   **accounting reads source usage records rather than summing snapshots**. `event.origin` handles expire when
   the invocation ends.
6. **Task lifecycle** (`tasks.mdx`): `TaskStarted`, optional `TaskProgress`, and exactly one terminal:
   `TaskCompleted`, `TaskFailed`, `TaskExpired`, `TaskCancelled`; terminal states are immutable. Opt in per
   invocation via `capability` and/or `ttl_seconds`; `ttl_seconds` sets `expires_at` and is owned by an
   **external observer** — it does not set a local execution timeout. Task title is the agent name (or
   delegation objective), never the prompt, because task events may be mirrored to a network hub. Cancelling a
   run waits for tools/descendants to settle, then emits `TaskCancelled`; setup errors emit start/failure;
   cleanup errors (including usage-recording storage failure) produce a failure terminal and propagate.
   `Agent.resume()` replays from a recorded trajectory.
7. **Networks** (indexed only; out of scope): `ag2.network` channels with a WAL, adapters, `EV_CHANNEL_CLOSED`
   termination routes, `WorkflowAdapter` for migrating from GroupChat/handoffs. This is exactly the
   open-network/orchestration layer Noname rejects.

### Edge cases

- Approval state is scoped to tool implementation + conversation; it does not cross delegation; changing tools
  with the same name does not inherit an approval.
- HITL failure ends the turn, unlike a tool error; callers must catch `HumanInputError` to keep a turn alive.
- `timeout` must actually bind; the docs record a past bug where it did not.
- Approval timeout/late answer: gated tool must never run; late answer after deadline does not release.
- Batch siblings are stopped on HITL failure; sync tool side effects may survive.
- Math-infinity retry is allowed by the API — reject it in Noname policy.
- No recursion guard for subagents; no approval forwarding across subtasks.
- `TaskCompleted.usage` cumulative snapshot vs source usage records.
- Task events can be mirrored: never put prompts/secrets in task titles.

### Adopt / Reject / Defer

- **Adopt:** DI (`Inject` static, `Depends` per-call with teardown, gatekeeper side-execution, per-call caching,
  hidden from schema) as the design goal for capability context injection; hidden injected params in output
  validators; explicit retry count on output validation (`N` re-asks after initial, finite only, default 1 or
  configurable — not 0 unless a bounded retry is impossible); validation feedback in the same conversation;
  hook points `on_turn`/`on_llm_call`/`on_tool_execution`/`on_human_input` with reverse unwind; HITL failure
  semantics and conversation repair; approval identity/scope/timeout/late-answer rules; task terminal taxonomy;
  task title/privacy rule; source-usage-record accounting; explicit no-recursion + depth cap.
- **Reject:** `math.inf` retries; approval "always" carry across runs/parent-child; network/GroupChat/WAL/
  WorkflowAdapter; `TaskConfig`-style dynamic workers; using paused-turn errors as tool errors.
- **Defer:** `Agent.resume()` trajectory replay (we own run state); background agent tool; Prometheus/OTel
  middleware implementations (adopt shape only); skills/status bars.

## 4. CrewAI (`1.15.54`)

**Sources read:** docs for agents, tasks, tools, processes, flows, human-feedback-in-flows, event-listener,
human-input-on-execution; site search index for guardrail/execution-control pointers. Implementation was not
audited in source; docs-level statements are marked below.

### Patterns worth taking

1. **Task guardrails with bounded retries** ([tasks § guardrails](https://docs.crewai.com/en/concepts/tasks)):
   three kinds — function-based deterministic guards `(TaskOutput) -> (bool, Any)`; LLM-based guardrails (a
   string description becomes an `LLMGuardrail` using the agent's LLM); and `DecisionGuardrail` (asks a
   decision service a yes/no question, accepts if probability ≥ threshold). `guardrails` runs sequentially,
   each guard receiving the previous guard's output; `guardrail` is ignored when `guardrails` is set.
   `guardrail_max_retries` defaults to **3**. On `(False, error)`: the error goes back to the agent, the agent
   attempts a fix, and the loop repeats until a guard passes or retries are exhausted. `DecisionGuardrail` is
   **fail-closed** on a missing answer, wrong question or invalid probability; a decider exception is **not**
   treated as a rejection — it propagates and ends the task, so a service outage does not make the agent redo
   correct work. Good separation of deterministic validation from subjective LLM judgment.
2. **Structured output fields on tasks:** `output_pydantic` (Pydantic model), `output_json`, `output_file`,
   `markdown`; docs state `output_pydantic` validates the task output against the model. A task `TaskOutput`
   carries raw output plus structured fields. Implementation details of conversion/validation retry were not
   read in source.
3. **Execution control on agents** ([agents § execution control](https://docs.crewai.com/en/concepts/agents)):
   `max_iter` ("maximum attempts before giving best answer"), `max_execution_time` (seconds), `max_rpm` (rate
   limiting for API calls), `max_retry_limit` (retries on error), `respect_context_window`, `cache`;
   `allow_delegation` defaults to **false**; `step_callback` runs after each agent step; `human_input=True` on
   a task prompts the user before the final answer. Docs-level only; the exact representation of `max_iter`
   exhaustion (returns a "best answer" vs an error) was not verified in source — a reason to define our own
   explicit stop reason instead.
4. **Processes:** `sequential` (tasks in order; `context=[...]` passes outputs) and `hierarchical`
   (`manager_llm` or `manager_agent` plans, delegates and validates; tasks are not pre-assigned). Hierarchical
   is a supervisor pattern; reject for Noname (see §9) but it is the clearest precedent for why an unconstrained
   manager increases authority and cost.
5. **Tools:** `BaseTool` with Pydantic `args_schema`; typed Pydantic tool outputs are serialized to JSON for the
   agent while direct Python calls receive the object; async tools supported; tool caching. No runtime
   dependency-injection container was found in the tools docs (tools are plain classes/functions); capability
   context must come from our adapter, not from CrewAI's model.
6. **Flows — deterministic workflow substrate + human feedback** ([flows](https://docs.crewai.com/en/concepts/flows),
   [human feedback in flows](https://docs.crewai.com/en/learn/human-feedback-in-flows)):
   Pydantic typed state; `@start`, `@listen`, `@router` (return type or `emit` declares branches); agents can
   be used inside flows. `@human_feedback(message, emit=[...], llm=..., default_outcome=...)` (requires CrewAI
   ≥1.8.0) pauses the flow, and **an LLM maps the human's free-form feedback to one of the declared outcomes**
   which routes the flow; `HumanFeedbackResult` exposes feedback + original output; history is kept.
   Async/non-blocking providers return a persisted pause: `HumanFeedbackPending`,
   `PendingFeedbackContext` (flow id, class, method, output, message, callback info), auto-persisted state;
   `from_pending(flow_id).resume(feedback)` (sync or async) resumes. Events include `FlowPausedEvent`,
   `MethodExecutionPausedEvent`, `FlowInputRequestedEvent`/`FlowInputReceivedEvent`,
   `HumanFeedbackRequestedEvent`/`HumanFeedbackReceivedEvent`.
   **Use for D3:** persist pending context and resume by id; **do not** let an LLM interpret an authorization
   decision (use explicit approve/reject).
7. **Event bus** ([event-listener](https://docs.crewai.com/en/concepts/event-listener)): `BaseEventListener` +
   `setup_listeners(crewai_event_bus)` registers handlers for typed events across crew/agent/task/tool/flow/HITL/
   guardrail/MCP lifecycles; listeners are activated by import. This is an observability bus (passive), not an
   enforcement hook; docs list rich events (tool input validation errors, guardrail started/completed/failed,
   flow pause/resume).

### Edge cases

- A deterministic guard and an LLM guard are different trust levels; mixing them in one `guardrails` chain means
  a subjective pass can satisfy a chain unless ordering is deliberate.
- `guardrails` overrides `guardrail` (easy silent misconfiguration).
- A decider exception propagates (no retry) while a failed verdict retries; missing/invalid answers fail closed.
- `guardrail_max_retries` default 3; don't confuse with deprecated `max_retries`.
- `max_iter` docs say "best answer" — possibly a successful-looking result after an exhausted loop; not verified.
- `max_rpm` is rate limiting, not spend budgeting; `respect_context_window` is context management, not usage limits.
- Flow human feedback with `emit` maps free-form input to outcomes via an LLM; `default_outcome` handles
  unparsable/ambiguous feedback; approvals must not depend on this mapping.
- Event listeners are observability only; they cannot veto a tool call.
- Event bus listener registration by import side effect is easy to miss in tests/lambdas.

### Adopt / Reject / Defer

- **Adopt:** separate deterministic guardrails from LLM/decision guards (and never let an LLM guard authorize a
  write); chained guards where output of each feeds the next; bounded `guardrail_max_retries`-style defaults;
  error feedback to the agent; fail-closed on missing/invalid decision answers; decider/service exceptions
  propagate instead of re-running correct work; explicit written policy for `task` validation failure.
- **Adopt for D3:** pause context fields (flow/run id, step, output shown, message, available outcomes),
  persisted automatically before returning pending; resume by id with decision; pause/resume events;
  explicit decision enum instead of LLM-mapped outcomes.
- **Reject:** supervisor/hierarchical process and delegation-by-default for Noname; `max_iter` "best answer"
  semantics; `@human_feedback` outcome interpretation for approvals; event bus as control hook.
- **Defer:** flows/flow state/persistence (we own workflow runs); decision-model adapters.

## 5. LlamaIndex Workflows (`llama-index-workflows 2.26.1`)

**Sources read:** Workflows docs — introduction, managing state, retry steps/error handling, human in the loop,
branches and loops; Agent docs — multi-agent patterns, structured output, human in the loop, tools; PyPI page.
Repo: `run-llama/llama-agents` (Workflows docs under "LlamaAgents"); `llama_index` core MIT.

### Patterns worth taking

1. **Event-graph contract with pre-run validation** ([introduction](https://developers.llamaindex.ai/python/llamaagents/workflows/)):
   steps are `@step` methods whose input/output event types are Pydantic objects; the framework infers edges,
   validates before running that start/stop exist, produced events have consumers and consumed events have
   producers, and there are no accidental dead ends; `skip_graph_checks=["reachability"]` is explicit for dynamic
   steps. Events are exact-routed by default; a parent-typed step does not receive child events unless
   `accept_event_subclasses=True`. `StopEvent` ends the run; `StartEvent` carries run kwargs. `Workflow(timeout=...)`.
   This "typed edges, validated composition" idea is a useful contrast to our existing workflow grammar; do not
   adopt the whole engine.
2. **Typed state, separate resources, atomic state edits** ([managing state](https://developers.llamaindex.ai/python/llamaagents/workflows/managing_state/)):
   untyped `ctx.store` by default; typed `Context[StateModel]` with a Pydantic model whose fields have defaults;
   `async with ctx.store.edit_state() as state:` holds a lock so concurrent steps cannot race a read-modify-write
   (keep LLM/network calls outside the block); state must be serializable (it is snapshotted for durability);
   heavyweight clients/indexes/models belong in `Resource(...)`, not state. `run(ctx=ctx)` resumes a still-running
   context and does **not** send a new `StartEvent`; after completion, reusing the context starts a new run with
   the stored state.
3. **Per-step retry policy with composable conditions, waits, stops** ([error handling](https://developers.llamaindex.ai/python/llamaagents/workflows/retry_steps/)):
   `@step(retry_policy=retry_policy(retry=..., wait=..., stop=...))`; with no arguments it retries all exceptions
   up to **3 attempts** with a **5-second fixed delay**. Conditions combine with `|`/`&` (exception type/message),
   waits with `+` (`wait_fixed`, `wait_random`, `wait_exponential_jitter`), stops with `|`/`&`
   (`stop_after_attempt`, `stop_before_delay`); custom policies implement `next(elapsed, attempts, error, seed)`
   returning seconds or `None`; `seed` exists for deterministic jitter under durable replay. Retries **re-run the
   whole step body**; docs explicitly warn to keep pre-failure side effects idempotent or move them after the
   retryable work. `ctx.retry_info()` exposes `retry_number` (0 on first run), `last_exception`, `last_failed_at`.
   Exhausted retries fail the workflow unless a `@catch_error` handler handles `StepFailedEvent` (can return
   `StopEvent`, reroute, or re-raise). `@catch_error(for_steps=[...], max_recoveries=N)` — default
   `max_recoveries=1` — bounds re-entry into the handler; a bare `@catch_error` is the single wildcard.
4. **HITL as ordinary events + snapshot/restore** ([human in the loop](https://developers.llamaindex.ai/python/llamaagents/workflows/human_in_the_loop/)):
   simplest pattern: a step returns `InputRequiredEvent`; a step consumes `HumanResponseEvent`; the caller reads
   the stream and calls `handler.send_event(HumanResponseEvent(...))`. For cross-process pauses, snapshot
   `handler.ctx.to_dict()`, store it, `await handler.cancel_run()`, then later restore
   `Context.from_dict(workflow, ctx_dict)`, `workflow.run(ctx=restored_ctx)`, send the response, continue.
   `ctx.wait_for_event(HumanResponseEvent, waiter_event=InputRequiredEvent(...), waiter_id=..., requirements={...})`
   waits inside a step; `waiter_id` ensures only one waiter event per id; `requirements` routes responses to the
   right waiter. **Replay caveat:** `wait_for_event` replays all code preceding it whenever the step is
   re-entered; code before it must be safe to repeat; the two-step event pattern is recommended over it.
5. **Structured output** ([structured output](https://developers.llamaindex.ai/python/framework/understanding/agent/structured_output/)):
   `output_cls` (Pydantic model) on `FunctionAgent`/`ReActAgent` and `AgentWorkflow`; response exposes
   `structured_response` and `get_pydantic_model(...)`; streaming emits `AgentStreamStructuredOutput`.
   `structured_output_fn` takes the chat history and returns a dict; the docs' example makes **a second LLM call**
   with a structured LLM to format the output. This is quality post-processing, not deterministic validation;
   no validation-retry policy is documented on these pages. Reject as a validation mechanism; keep optional
   post-processing separate from schema validation.
6. **Tool shape / agent-as-tool / orchestration choices** ([tools](https://developers.llamaindex.ai/python/framework/module_guides/deploying/agents/tools/),
   [multi-agent patterns](https://developers.llamaindex.ai/python/framework/understanding/agent/multi_agent/)):
   `FunctionTool` infers schema from the function, `Annotated` supplies arg descriptions, docstring is the
   description; `return_direct=True` ends the agent loop and returns the tool output directly; a tool may wrap
   another agent (`QueryEngineTool` / agents-as-tools). Multi-agent options are laid out as:
   (1) `AgentWorkflow` with `can_handoff_to` — built-in "linear swarm", current agent hands off; (2) orchestrator
   agent whose tools call sub-agents (`FunctionAgent` tools receiving injected `Context` and mutating state);
   (3) custom planner (prompt emits a plan; code executes). Pattern (2) is the direct analogue of our
   `callAgent`; pattern (1) is handoff — reject for now; (3) is planner-driven open composition — reject.
   HITL in agent tools uses `ctx.wait_for_event` with `waiter_id`/`requirements` and `InputRequiredEvent`/
   `HumanResponseEvent` (see [agent HITL](https://developers.llamaindex.ai/python/framework/understanding/agent/human_in_the_loop/)).

### Edge cases

- Step retries repeat the whole body: state writes/external calls before the failure happen again unless
  idempotent; `ctx.retry_info()` is the only per-attempt hook.
- `wait_for_event` replays pre-wait code; put side effects after the wait or use two steps.
- On cross-process resume, snapshot then `cancel_run()` the old handler, or two handlers wait for one answer.
- Reusing a context after completion starts a new run with old state; while running it resumes.
- `max_recoveries` default 1: a catch handler that reroutes back can loop until capped (set higher only for
  bounded loops).
- Exact event routing: adding an event subclass won't reach a parent-typed step unless opted in.
- LLM-based `structured_output_fn` adds cost/latency and is not deterministic validation.
- No per-run token/cost cap or built-in max-iteration limit was documented on the Workflows pages read;
  `timeout` is the documented bound and loops are ordinary events (see gaps).

### Adopt / Reject / Defer

- **Adopt:** separate serializable run state from non-serializable resources; atomic state edit for concurrent
  read-modify-write; retry policy that is explicit about which errors retry, wait strategy and stop condition;
  `retry_info`-style attempt context; pre-run graph validation concept for our workflow step wiring (if we add
  one); the two-step HITL event pattern and `waiter_id`/`requirements` matching; snapshot→cancel→restore for
  cross-process pause; explicit warning that retries repeat step bodies (enforce idempotency).
- **Reject:** adopting Workflows/AgentWorkflow as a runtime; handoff/swarm; LLM formatting as validation;
  `structured_output_fn`; durable checkpointing in engine (our runs own it); catch handlers as the primary
  failure policy (our workflow has its own retry/catch; use it).
- **Defer:** `wait_for_event`-style single-step waits (prefer our explicit park/step boundary); parallel
  event fan-out/batches; sub-workflow graph validation.

## 6. Google ADK (`v2.17.1`)

**Sources read:** `adk.dev` docs — runtime config, cancel runs, loop agents, LlmAgent, function tools, callback
types, plugins, routing; docs index. Some pages concatenate Python/TS/Java/Go/Kotlin; I relied on the Python
sections where available and noted where a feature is TS-only.

### Patterns worth taking

1. **Typed context injection into tools, hidden from the model** ([function tools](https://adk.dev/tools-custom/function-tools/)):
   declare a parameter annotated `ToolContext` (name arbitrary; detected by type). ADK injects it and keeps it
   out of the LLM schema. `ToolContext` exposes `state` (session-scoped dict), `actions` (e.g.
   `transfer_to_agent`, `escalate`), artifact methods; TS tools also see `abortSignal`. Function schemas come
   from the function/type annotations and docstring. This is the closest simple analogue to a capability
   `handler(input, ctx)` with the ctx parameter stripped from the advertised schema.
2. **Structured output + typed state hand-off** ([LlmAgent](https://adk.dev/agents/llm-agents/)):
   `output_schema` accepts a Pydantic model, lists of primitives, `dict`, or a `google.genai.types.Schema`. In
   Python, `output_schema` **and** tools can coexist: tools stay available while working and the schema applies
   only to the final response. If the model supports both in one request they pass through; otherwise ADK adds a
   `set_model_response` function tool and instructs the model to call it. `output_key="key"` saves the final
   response to session state: parsed result when `output_schema` is set (BaseModel → dict, list[BaseModel] →
   list[dict]), otherwise raw text. The schema does not apply to user messages sent directly to the agent.
   Validation-retry behaviour for `output_schema` is not described in the docs read (gap).
3. **Loop termination by two independent signals** ([loop agents](https://adk.dev/agents/workflow-agents/loop-agents/)):
   `LoopAgent(sub_agents=[...], max_iterations=N)` repeats sub-agents; a sub-agent signals completion by emitting
   an event with `actions.escalate=True` — from a custom agent via `EventActions(escalate=True)`, from a callback
   via `callback_context.actions.escalate = True`, from a tool via `tool_context.actions.escalate = True`, or
   with the built-in `exit_loop` tool. **In Python, `max_iterations` defaults to `None`** — the loop then only
   stops on escalation; the docs warn you must implement termination. Sequential and Parallel template agents
   exist; a `RoutedAgent` (experimental, TS docs) selects exactly one agent per invocation and re-runs the router
   with error context if the selected agent fails before yielding any event; once events have been yielded the
   error propagates, and a failed key cannot be re-selected.
4. **Run-level hard cap** ([run config](https://adk.dev/runtime/runconfig/)):
   `RunConfig(max_llm_calls=...)` caps total LLM calls per run; **default 500**; 0 or negative means unlimited
   (not recommended); passing `sys.maxsize` errors. Also `custom_metadata` for tracing, `get_session_config`
   (`num_recent_events`, `after_timestamp`), `context_window_compression`, per-invocation
   `model_input_context` (not persisted), streaming modes and `tool_thread_pool_config` (live). No token/cost
   budget was documented in `RunConfig`.
5. **Callbacks and Plugins as policy/observation layers** ([callbacks](https://adk.dev/callbacks/types-of-callbacks/),
   [plugins](https://adk.dev/plugins/)):
   - Agent callbacks: `before_agent_callback`, `after_agent_callback` on every `BaseAgent`; `LlmAgent` adds
     `before_model_callback`, `after_model_callback`, `on_model_error_callback`, `before_tool_callback`,
     `after_tool_callback`, `on_tool_error_callback`. Parameter names are positional contract: `callback_context`,
     `llm_request`, `llm_response`, `tool`, `args`, `tool_context`, `tool_response`, `error`.
   - A callback returning a value short-circuits: returning an `LlmResponse` from `before_model_callback` skips
     the model; returning a dict from `before_tool_callback` is used as the tool result; returning a dict from
     `on_tool_error_callback` suppresses the exception and provides a fallback (then `after_tool_callback` runs);
     returning `None` propagates the exception.
   - Lists of callbacks run in order; before/after callbacks stop at the first **truthy** result, error callbacks
     stop at the first non-`None` value.
   - Plugins are configured on the Runner/App and apply across agents: `on_user_message`, `before_run` (return
     `Content` to halt the run), `after_run` (teardown), `on_run_error` (observe only; return ignored; Python),
     `on_event`, `before_agent`/`after_agent`, `before_model`/`after_model`/`on_model_error`,
     `before_tool`/`after_tool`/`on_tool_error`, `close` (once per plugin, default 5s bound). Plugin callbacks run
     **before** agent-level callbacks; a non-`None` plugin return skips the agent-level callback. Error callbacks
     in Python also fire when an Agent raises.
   - This is a richer hook set than Noname needs; the ordering and short-circuit rules are the useful part.
6. **Cancellation** ([cancel runs](https://adk.dev/runtime/cancel/), documented for **TypeScript** v1.0.0;
   not found for Python in this pass): pass an `AbortSignal` to `runner.runAsync`; abort propagates through
   Runner, LlmAgent (between steps/before-after callbacks/streaming), LoopAgent (between iterations and
   sub-agent executions), ParallelAgent merge, Gemini SDK in-flight HTTP, AgentTool's sub-runner, MCP
   `callTool`; `InvocationContext` sets `endInvocation = true`. On abort the event generator **completes without
   throwing**; already-committed events remain persisted; unyielded in-progress events are discarded;
   `toolContext.abortSignal` lets long tools stop between chunks. Compare with PydanticAI's explicit
   `RunCancelled` and AG2's `TaskCancelled`.

### Edge cases

- `LoopAgent` with no `max_iterations` in Python only stops on escalation — a mandatory cap is the caller's job.
- Escalation is a context `actions` flag, not a return value; a tool/callback can set it as a side effect.
- `output_schema` + tools may transparently add a `set_model_response` tool on models without combined support;
  tests must assert final output, not a provider-specific mechanism.
- `output_key` stores parsed dicts, not model objects; downstream steps must know the shape.
- `before_model_callback` returning a response skips the model — a policy block can therefore avoid spend, but
  must be visible in trace and not masquerade as a normal completion.
- Error-callback return contract differs from before/after (non-`None` vs truthy; empty dict suppresses).
- Plugin short-circuit skips agent-level callbacks; plugin ordering is a security-relevant contract.
- Cancellation is TS-documented only; Python semantics are unverified here.
- `max_llm_calls` counts calls, not tokens/in-flight work; 0 disables the cap.

### Adopt / Reject / Defer

- **Adopt:** `ToolContext`-style typed injection excluded from schema; separate `before/after/on_error` hooks for
  model and tool calls with well-defined short-circuit and error-return semantics; plugin-level hooks run before
  agent-level; fail-visible policy blocks; hard cap on model calls; mandatory loop cap plus a separate
  self-termination signal (escalate/exit); `set_model_response`-style fallback when a provider can't combine
  native schema with tools (model-gateway concern).
- **Reject:** `output_key`-style implicit state side effects across agents (we use explicit step outputs and
  references); `transfer_to_agent` auto-routing and `RoutedAgent` failover for Noname (workflow composition and
  `callAgent` only); plugin/response short-circuit as normal flow.
- **Defer:** parallel/sequential template agents; session/artifact/memory services; Python cancellation
  details (needs source verification).

## 7. Cross-engine synthesis: what Noname C/D should take

### 7.1 Typed dependencies injected into tools

| Engine | Mechanism | Schema exclusion | Notes |
|---|---|---|---|
| PydanticAI | `deps_type` + `RunContext[Deps]` in tools/instructions/validators; `deps=` at run | Yes, injected | Full typing; test overrides; access to usage/limits/retry/cancel |
| AG2 | `Inject(name)` static, `Depends(callable)` per invocation (sync/async/yield), cached per tool call | Yes | Gatekeeper side-execution; teardown; DI in validators |
| ADK | Parameter annotated `ToolContext` | Yes | State, actions, artifacts; name arbitrary |
| LlamaIndex | `Context` injected into step/tool functions; `Resource(...)` for clients | Yes (Context is framework-injected) | State store separate from resources |
| MS Agent Framework | `function_invocation_kwargs`/`kwargs` forwarded by middleware | Not in schema | Dynamic, weakly typed |
| CrewAI | Pydantic `args_schema` for inputs | n/a | No runtime dependency container found |

**Noname decision:** build one typed `CapabilityContext` (actor, run tree, grant, budget/envelope handle, trace
context, approval/idempotency accessors, cancellation token/abort signal) passed as the second handler argument
(`handler(input, ctx)`), never stuffed into the tool schema. The capability-derived adapter must drop the ctx
parameter when deriving JSON schema (PydanticAI/AG2/ADK all hide it). Derive validation from the domain parser /
schema; never accept client-supplied ctx fields. Add a test seam to substitute fake ctx/deps. Prefer explicit
typing over a dynamic kwargs bag; borrow AG2's gatekeeper `Depends` idea as an internal composition mechanism if
useful, not as a public tool API.

### 7.2 Validated structured output with bounded retry

- **Deterministic validation** is the domain parser/output schema; **LLM judges** (CrewAI `LLMGuardrail`/
  `DecisionGuardrail`, LlamaIndex `structured_output_fn` with a second LLM call, PydanticAI `TrajectoryJudge`/
  advisor patterns, MS Agent Framework none) are quality signals, never authorization or transport validation.
- **Bounded retry:** PydanticAI default **1** output retry (separate from tool retry default 1) is the strongest
  precedent; CrewAI `guardrail_max_retries` default **3**; AG2 default **0** (opt-in, `N` re-asks, `inf`
  allowed — reject `inf`); MS AF and ADK output docs show no built-in validation retry; LlamaIndex no policy
  documented. Adopt: `outputRetries` default 1, finite, configurable per agent/run, **separate** from tool
  retries and transport retries; record every attempt `(cause, attempt, max, errors)` in trace; charge each
  attempt; count against step/model caps; on exhaustion fail with explicit `output_invalid` (never return
  unvalidated "best" text — contrast CrewAI `max_iter` wording).
- **Feedback hygiene:** PydanticAI's `RetryFeedbackPart` keeps a model-agnostic reason/attempt record and renders
  guidance per provider; `submit_output` validation errors omit submitted values; AG2 sends validation errors in
  the same conversation; CrewAI feeds `(False, error)` back to the agent. Adopt: send concise validation errors
  to the model keyed to the failed schema path, redacted per retention policy; never include secrets or raw
  policy details; tell the model the feedback is application validation, not the user.
- **Modes:** text vs tool output (`final_result`/`set_model_response`) vs native provider JSON schema. Noname's
  contract must be mode-independent: `output` is validated; if native mode is unavailable or incompatible with
  tools, the gateway/adapter may fall back to a dedicated output tool. Do not expose the mode in run output.
- **Streaming:** if added later, follow MS AF's buffered-output rule for output guardrails (no chunk released
  before the verdict) and PydanticAI's output-block behavior; first slice can stay non-streaming.

### 7.3 Guardrails / middleware hooks

Adopt a small, explicit hook set covering exactly the points where budget, kill-switch, approval, authority and
trace plug in:

- **Run/turn edge:** `run_start`, `run_end` (or `on_turn`), `before_input`/`input`, `output` — MS AF hooks,
  AG2 `on_turn`, ADK before/after agent + plugin `before_run`/`after_run`/`on_run_error`, PydanticAI
  capabilities. Use for trace root span, kill-switch, input policy, budget initialisation, final redaction.
- **Model call:** `before_model`, `after_model`, `on_model_error` (PydanticAI `before/after/wrap_model_request` +
  `on_model_request_error`; MS AF chat middleware; AG2 `on_llm_call`; ADK before/after/on_model_error;
  LlamaIndex step wrappers). Use for reservation before the call, usage settle after, model/step/token caps,
  kill-switch, trace model span, retry-owner errors. Note in MS AF chat middleware runs inside the tool loop, so
  it fires on every model call.
- **Tool call:** `before_tool`, `after_tool`, `on_tool_error` (PydanticAI tool execute hooks; MS AF function
  middleware + hooks `pre_tool_call`/`post_tool_call`; AG2 `on_tool_execution`; ADK before/after/on_tool_error).
  Use for authority/revocation check, approval gate, idempotency key, trace tool span, arg/result redaction.
- **Human-input/approval:** AG2 `on_human_input`, ADK callbacks/plugin `on_user_message`/tool confirmation;
  a distinct hook because approval failures must not degrade to tool errors.
- **Verdict/outcome model:** allow / block / replace / retry / approve (PydanticAI), allow / deny / escalate /
  transform (MS AF). Adopt the union with explicit semantics: a **hook failure or invalid verdict fails
  closed** (MS AF); a **policy deny at the tool seam** returns a payload-free error to the model so the loop can
  continue (MS AF Agent Hooks); an **authority/revocation/integrity failure aborts the run** (MS AF
  `MiddlewareFailure`); a block at output raises (PydanticAI `OutputBlocked`), at input spends nothing.
- **Ordering:** outermost-to-innermost (run → model → tool), reverse unwind; plugin/global hooks before
  agent-local; document it and test it (MS AF, AG2, ADK all specify order). Do not let a later hook silently
  overwrite an earlier deny.
- **Do not** build a CrewAI-style passive event bus as control plane; event listeners are observability
  (CrewAI, AG2 observers, PydanticAI capability events). Trace can subscribe; policy must be a verdict-returning
  hook.

### 7.4 Stop conditions, usage limits and cancellation

- **Representation:** define a terminal enum for a run/step: `completed` (validated final output), `failed`
  (error, with error code), `cancelled`, `expired`/`timed_out`, `approval_required`/`parked`, `budget_exhausted`
  with sub-reason (`max_steps`/`max_model_calls`, `token_budget`, `cost_budget`, `time_budget`),
  `output_invalid`, `tool_calls_exceeded`. Precedents: MS AF exit reasons
  `token_budget_exceeded`/`cost_budget_exceeded`/`time_budget_exceeded` + snapshot; ADK escalation + call cap;
  PydanticAI `UsageLimitExceeded`/`RunTimedOut`/`RunCancelled`; AG2 COMPLETED/FAILED/EXPIRED/CANCELLED (expiry
  external, not local timeout); LlamaIndex retry exhaustion + `@catch_error`; CrewAI `max_iter`/`max_execution_time`.
- **Mandatory caps:** never default a cap to unlimited. Reject ADK `LoopAgent(max_iterations=None)` and
  `max_llm_calls<=0`, AG2 `math.inf`, and any "max_iter returns best answer". Noname: per-run `maxSteps`
  (model calls + tool calls counted separately), token/cost/time budgets, tool-call limit, per-call timeout.
- **Enforcement points:** check kill-switch/authority at every step boundary before model and tool calls (plan
  §4.4/§4.5); reserve an estimate before each model call, consume actual after; check budget before tool batch
  (PydanticAI's atomic batch check); time limit checked before each call and honoured by provider timeout/abort.
- **Overshoot:** MS AF pass-level check allows overshoot within a pass; our per-call reservation bounds overshoot
  to the reserved estimate. Tests must assert the exact bound.
- **Child spend:** MS AF explicitly excludes child agents; PydanticAI requires sharing `RunUsage` explicitly
  (`usage=ctx.usage`, `usage_limits=ctx.usage_limits`); AG2 forwards source usage records with provenance and
  warns against summing snapshots. Noname: child spends against its own envelope reserved from the parent's
  available amount; the parent and root totals include child spend; a child cannot reserve past the parent.
- **Limit accounting across retries:** PydanticAI's request count sees committed model responses, not SDK/HTTP
  retries; tokens/cost still count when reported. Noname: budget ledger consumes actual usage from **every**
  provider call attempt that reached a model and reported usage; transport failures that never reached the model
  may have zero usage but still count toward attempt/time limits; record both.
- **Cancellation:** cooperative; checked at boundaries; abort in-flight model call where the SDK supports it;
  committed effects/events are not rolled back; discard in-flight results; mark terminal `cancelled` only after
  tools/descendants settle (AG2), or emit a graceful stop without throwing (ADK) — pick explicit result state,
  not silence. Parent cancellation propagates to child; child cancellation/tool failure surfaces to the parent as
  a failed tool result by default (PydanticAI) unless the delegate opts into parent cancel; parent can choose
  policy. Deadlines: child inherits parent deadline, may shorten not extend (PydanticAI); approval/expiry are
  separate from execution timeout (AG2). Sync tool caveat: side effects may still complete (PydanticAI, AG2,
  MS AF).
- **Approval timeout vs execution timeout:** keep distinct: an approval wait is not a run timeout; unanswered
  approval must not become an approval; late decisions after expiry are rejected idempotently (AG2).
- **Retries:** one retry owner at the model gateway for 429/5xx/transport with backoff/jitter and `retry_after`;
  disable SDK retries or transport retries so they don't multiply (PydanticAI `N×F×M×K`); retries record attempts
  and charge usage; never auto-retry a tool with side effects without an idempotency key; loop-level retries are
  only for validation/tool-feedback (bounded), not transport; retry exhaustion maps to an explicit terminal.
- **Replay safety:** step retries re-run the whole body (LlamaIndex); `wait_for_event` replays pre-wait code;
  approval/HITL failures must leave a usable transcript (AG2 stand-in result). Noname: side effects behind
  idempotency keys; park/resume at step boundaries; never replay model/tool calls after a checkpoint without
  reuse of recorded usage; synthetic tool results for abandoned batches.

### 7.5 Agent-as-tool (`callAgent`) vs handoff; termination and recursion

- **callAgent contract (adopt; Stage 5):** capability-shaped tool whose arguments are only `objective` (required)
  and `context` (optional) — AG2's shape; the child run is fresh (no parent history), finds-or-creates per
  `(parentRunId, toolCallId)`/`(workflowRunId, stepId)`, has its own run id and grant = parent ∩ child catalogue
  ∩ user permissions ∩ channel, reserves budget from the parent envelope, shares trace, and returns only its
  validated output + runId. It must not return child messages wholesale (PydanticAI: delegate messages are not
  in parent history). Keep child state on the child RunRef; parent facts hold references (plan §4.8).
- **Depth/recursion:** AG2 has **no** built-in recursion guard; PydanticAI `SubAgents.max_calls` caps calls per
  delegate; ADK `RoutedAgent` has failover but not depth; MS AF handoff has per-agent turn limits. Noname:
  `depth` cap (default 1 for callAgent; workflow `agent` step depth bounded by workflow nesting), and an explicit
  rule that child catalogue does not include `callAgent` unless policy allows a deeper chain. Test attempts to
  exceed depth and to self-delegate.
- **Approval propagation:** MS AF background agents do not proxy child approvals; AG2 "always" does not cross
  sub-tasks and a sub-task asks again; PydanticAI `forward_deferred_calls` is off by default. Noname must make
  propagation **explicit and on by default for writes**: a child write capability with `approval: "human"` parks
  the child, surfaces one approval on the parent run, resumes the child on decision, and propagates
  rejection/timeout/cancel. Approval is bound to child run + tool call id + capability + args (see §7.6).
- **Handoff (reject/defer):** handoff transfers ownership and full context to the receiver and needs a routing
  agent/triage chat; Noname's product is deterministic workflows plus governed `callAgent` when the user should
  not pick the chain (build plan Stage 5: "handoff only if a general/triage chat agent exists"). MS AF, ADK
  (`transfer_to_agent`/routing), LlamaIndex (`can_handoff_to`), AG2 network adapters, CrewAI hierarchical
  manager all add autonomous routing/loops; none is needed for the first slice. Reject supervisor/manager and
  open networks/debate outright.

### 7.6 Approval / deferred calls and the workflow agent step (D)

- **Pending state is durable data**, not an in-memory future: CrewAI `PendingFeedbackContext` + `from_pending`
  resume; LlamaIndex `ctx.to_dict()` snapshot then `cancel_run()`, restore `Context.from_dict` and send the
  response; AG2 approval/hook state in conversation variables and reserved keys; PydanticAI `DeferredToolRequests`
  + resume token with `HandleDeferredToolCalls` waiting in process or durably; MS AF `RequestInfoEvent` with
  `ToolApprovalRequestContent`. Noname: the child run parks with an `agent_approvals` row (existing model) and
  the parent `workflow_runs` parks with a reference; resume by ids, never by in-memory waiter. The approval row
  stores run/step/toolCallId/capabilityId/args hash/idempotency key/expiry/decision/reason/deciding user.
- **Wake:** explicit signal from the completion/approval handler (plan §4.8 and D7), not polling; duplicate
  completion/decision must be idempotent (find-or-create child; CAS on approval decision; one resume per
  `(workflowRunId, stepId)`). AG2's task lifecycle and event provenance and CrewAI's pause/resume events show
  the event grammar; R3 owns the transport/wake design.
- **Decision values:** explicit approve/deny (plus optional comment) with a bound actor and timestamp —
  **not** an LLM interpretation of free-form feedback (CrewAI's `emit` mapping) for authorization. LLM mapping
  may be used only for non-authorization routing/feedback categories, clearly separated.
- **Unanswered / timeout / late:** AG2: gated tool never runs; timeout ends the turn with an error; late answer
  does not release; no hook / hook failure / timeout are distinct errors. PydanticAI: `ToolDenied` and default
  deny-unanswered for unattended runs. Noname: `approval_timeout` and `approval_unavailable` are explicit
  outcomes; the child cannot resume without a decision; late/duplicate decisions are idempotent and never
  execute the tool.
- **Scope and identity:** approval is for one tool implementation + effective arguments + call id in one run;
  a different tool with the same name is not covered; an argument transform after approval invalidates it
  (MS AF); "always" semantics, if ever added, scoped to a conversation/run only, never inherited by children.
- **Conversation/transcript integrity:** on approval failure/timeout, close the pending tool call with a
  stand-in result so the run can be resumed/inspected without an invalid history (AG2); batch siblings must not
  run after a stop (AG2, MS AF); trace records the stand-in.
- **Rejection propagation:** return the denial as a tool result to the child model (it may choose another
  route) or fail the step per policy; never silently continue as if approved. Cancellation of the parent cancels
  parked/active children; child timeout fails the step per its retry policy; parent retry finds the same child
  and reuses recorded usage.

### 7.7 Trace, usage attribution and task/event shape

- **Real spans around execution** (not reconstructed): `run → step → model call → tool call → approval` (plan
  §4.5). Precedents: PydanticAI spans with guardrail attributes (`direction`, `action`, `guard`), retry info,
  capabilities/toolsets used on the agent run span; MS AF telemetry with MCP server identity on tool/prompt
  spans; AG2 `TelemetryMiddleware` spans + `MetricsMiddleware` counters/histograms incl. token usage; ADK
  session events + `custom_metadata`; CrewAI event bus (tool validation errors, guardrail started/completed/
  failed, flow paused); LlamaIndex stream events.
- **Usage from source records:** AG2's rule is the cleanest — `TaskCompleted.usage` is a cumulative snapshot for
  inspection; **accounting reads source usage records**. Noname ledger consumes actual usage per model call with
  provider/model/ref, keeping snapshots as derived views. Cost: provider-reported if available; otherwise
  caller-supplied rate table (`AgentBudget`-style) and/or cost callback; record `cost_unknown` rather than
  silently zero. Never let cumulative snapshots be summed (double count).
- **Attribution:** child usage carries runId/rootRunId/parentRunId and delegation provenance (AG2); approval id
  and tool call id on the tool/approval spans; traceparent propagated through queue and child runs. Task titles
  and event summaries carry agent/type, not prompt text (AG2 privacy rule); full prompts only in trace per
  retention/redaction policy.
- **Provenance/event lifecycle:** task events carry stable ids; delegation events carry parent tool-call id;
  handles for replying to an event's author expire when the invocation ends (AG2 `event.origin`) — do not build
  cross-run resume on ephemeral handles.

## 8. C/D question coverage

| Question | Answer available from this lane | Evidence |
|---|---|---|
| C1 loop contract | Partial: batch tool calls in one turn, atomic limit check before batch, append results, repeat; model-call metering point is chat middleware/hook. Full iteration shape in R1. | PydanticAI `tool_calls_limit`; MS AF chat middleware; ADK loop |
| C2 tool errors and refusals | Full: invalid args/unknown tool/throw → tool error result, loop continues; authority/policy abort; HITL failure ends turn; approval denial is a tool result; trace distinguishes. | MS AF middleware/Agent Hooks; ADK callbacks; AG2 HITL; PydanticAI retries |
| C3 stop conditions | Full: enumerable stop reasons; mandatory caps; max model calls/steps/tool calls/tokens/cost/time; terminal representation; no "best answer" on exhaustion. | MS AF budgets; PydanticAI `UsageLimits`; ADK `RunConfig`/LoopAgent; AG2 tasks; LlamaIndex retries; CrewAI execution control |
| C4 usage accounting | Substantial: per-call usage, cost source/unknown policy, reservations, child roll-up, retries/attempts; provider-specific usage fields left to gateway/R1. | PydanticAI `RunUsage`/reservation; MS AF `AgentBudget`; AG2 source records; plan §4.4 |
| C5 structured output | Full: deterministic schema validation, separate bounded output retry (default 1), feedback hygiene, mode fallback, explicit failure, LLM judges never authoritative. | PydanticAI output/retries; AG2 `content(retries=)`; CrewAI guardrails; MS AF/ADK/LlamaIndex gaps |
| C6 message handling | Partial: validation feedback as a distinct part/cause; application-validation framing; transcript repair after abandoned tool calls; provider role/serialisation left to R1. | PydanticAI `RetryFeedbackPart`; AG2 stand-in result; R1 |
| C7 guardrails/hooks | Full: hook set, ordering, verdicts, fail-closed, tool-seam vs abort, blocked output/stream, approval seam. | PydanticAI capabilities/guardrails; MS AF hooks/middleware; AG2 middleware; ADK callbacks/plugins |
| C8 retries/backoff | Full: single retry owner, multiplicative retry warning, `retry_after`, retries counted/charged, idempotent tool effects, validation retries separate. | PydanticAI retries; LlamaIndex retry policy; MS AF; AG2 `RetryMiddleware` |
| C9 tool definition shape | Partial: typed inputs + hidden injected context; output schema; capability-derived schema; exact JSON Schema/Zod details belong to B/C. | PydanticAI tools; AG2 DI; ADK ToolContext; CrewAI args_schema; LlamaIndex FunctionTool |
| C10 provider gateway | Partial: output mode varies by provider (native vs tool vs prompted/fallback `set_model_response`); retry ownership belongs at gateway; no provider-specific request mapping audited here. | PydanticAI output modes/retries; ADK `set_model_response`; AG2 `PromptedSchema` |
| D1 agent-as-step | Partial: park/resume patterns and lifecycle; concrete step contract stays plan §4.6. | AG2 tasks; CrewAI flows; LlamaIndex snapshot; MS AF RequestInfoEvent; PydanticAI deferred |
| D2 idempotency | Full: find-or-create, replay safety, duplicate wake/decision, source usage reuse. | LlamaIndex retries/wait replay; MS AF background restart; AG2 task ids; PydanticAI sub-agent limits |
| D3 approval | Full: pending context, explicit decision, timeout/late/duplicate, scope/args, transcript, propagation. | AG2 HITL/approval; PydanticAI deferred; CrewAI flows; LlamaIndex HITL; MS AF |
| D4 authority/budget passing | Full: intersection, reservation, depth/recursion, approval-forwarding defaults, child spend roll-up. | PydanticAI delegation/SubAgents; MS AF budgets/background; AG2 subagents; plan §4.3/§4.4 |
| D5 trace | Partial: span points, verdict/retry attributes, provenance and task event shape; R3/E own trace store and propagation. | PydanticAI spans; MS AF telemetry; AG2 telemetry/metrics; ADK events; CrewAI event bus |
| D6 failure semantics | Full: distinct failure/cancel/timeout/expiry/limit/approval outcomes; child failure surfaces to parent; catch/fallback; retry boundary. | PydanticAI exceptions; MS AF `MiddlewareFailure`; ADK; AG2 tasks; LlamaIndex `@catch_error` |
| D7 wake | Partial: pause/resume events and explicit wake shapes; transport/sweep/latency belongs to R3/D. | CrewAI resume; LlamaIndex `send_event`; MS AF `RequestInfoEvent`; AG2 task events |
| D8 what not to take | Full: networks, group chat/debate, supervisor/handoff, engine state/checkpointers, durable engines, in-process background task handles, event bus as control, LLM approval interpreters. | §§1, 2, 3, 4, 5, 9 |

## 9. Adopt / Reject / Defer summary for Noname C/D

### Adopt

| # | Pattern | Primary sources | Where it lands |
|---|---|---|---|
| A1 | Typed execution context injected into tools/validators, excluded from schema | PydanticAI `RunContext`; AG2 DI; ADK `ToolContext`; LlamaIndex `Context` | C9 tool adapter; B capability context; tests T01/T02 |
| A2 | Deterministic output validation + separate bounded retry budget (default 1, finite); retry feedback with cause/attempt/max; final failure explicit | PydanticAI output/retries; AG2 `content(retries=)`; CrewAI guardrails | C5; T03/T04/T05 |
| A3 | One retry owner for transport; retries counted/charged; retry attempts recorded; side effects idempotent | PydanticAI retries; LlamaIndex retry policy; MS AF | C8; T24/T27 |
| A4 | Explicit hook set (run/model/tool/approval) with ordering, verdicts allow/block/replace/retry/approve, fail-closed, tool-seam deny vs hard abort | PydanticAI capabilities/guardrails; MS AF middleware/hooks; AG2 middleware; ADK callbacks/plugins | C7; T06–T09/T23 |
| A5 | Mandatory caps and enumerable stop reasons; per-call reserve/settle; child spend included; unknown cost flagged | MS AF `AgentBudget`; PydanticAI `UsageLimits`; ADK `RunConfig`; AG2 tasks | C3/C4; T10–T13/T25 |
| A6 | Cancellation token/abort semantics: cooperative, committed effects persist, in-flight discarded; parent→child propagation; child failure isolated by default; deadline inheritance | PydanticAI cancellation; ADK `AbortSignal`; AG2 tasks; MS AF | C3/D6; T14–T16 |
| A7 | Approval as explicit deferred decision: bound to run/step/tool call/implementation/args; unanswered ≠ approved; timeout/late/duplicate rules; transcript repair; no cross-child carry | AG2 HITL/approval; PydanticAI deferred; CrewAI flows; LlamaIndex HITL | D3; T17–T19/T22 |
| A8 | Agent-as-tool with only `objective`/`context`, fresh child run, find-or-create, depth cap, no recursion guard, grant intersection, budget reserve, approval/cancel propagation | AG2 subagents; MS AF `as_tool`; PydanticAI delegation/`SubAgents`; LlamaIndex orchestrator; ADK `AgentTool` | D1/D2/D4; T20–T22 |
| A9 | Run/task lifecycle with terminal states; source usage records with provenance; prompt-free titles; bounded catch/retry at step boundaries | AG2 tasks; LlamaIndex retry/catch; PydanticAI exceptions | D1/D5/D6; T20/T25/T28 |
| A10 | Serializable run state separated from resources; atomic state edits; replay-safety for retried steps and pre-wait code | LlamaIndex managing state/retry/wait | D1/D2; A contracts; T27 |
| A11 | Fail-closed guard on invalid/missing decisions; service exceptions propagate rather than re-run correct work | CrewAI `DecisionGuardrail`; AG2 HITL; MS AF hooks | C7/D3; T07/T17 |

### Reject (and why)

| # | Pattern | Why |
|---|---|---|
| R1 | Open networks, group chat/debate/consensus, magentic/supervisor/hierarchical manager, AgentWorkflow swarm, workflow adapter from GroupChat | Explicit out of scope; nondeterministic authority/cost; our composition is workflow steps + `callAgent` (AG2 network, MS AF Group Chat/Magentic, CrewAI hierarchical, LlamaIndex AgentWorkflow) |
| R2 | Handoff / transfer-to-agent routing for the first slices | No triage chat product; receiver takes ownership/context and can loop autonomously (MS AF handoff; ADK routing/transfer; LlamaIndex `can_handoff_to`); revisit only on concrete product requirement |
| R3 | LLM guardrails / LLM-mapped human feedback as authorization | Subjective/approximate; approval and authority must be deterministic and auditable (CrewAI LLMGuardrail/`@human_feedback` emit; LlamaIndex LLM `structured_output_fn`) |
| R4 | `math.inf` / unlimited default caps, `max_iter` "best answer", LoopAgent default `None` | Unbounded spend/loops or silent unvalidated success; adopt finite defaults and explicit stop reasons (AG2, CrewAI docs wording, ADK) |
| R5 | Engine-owned durable/checkpoint/session stores | `workflow_runs`, agent tasks and run refs are the only run-state owners (plan §6 dedup): PydanticAI Temporal/DBOS/Hatchet, LlamaIndex durable, MS AF checkpoints, CrewAI flow persistence, AG2 WAL/knowledge store, ADK sessions/artifacts |
| R6 | In-process background-agent task handles / non-proxied child approvals / no cancel | Lost on restart and breaks one-approval-tree guarantees (MS AF background agents; AG2 background tool; PydanticAI `TaskControl`) |
| R7 | Event bus as control plane | Passive; cannot veto; impossible to test as a gate (CrewAI listeners, AG2 observers) |
| R8 | `structured_output_fn` second-LLM re-parse, provider-mode leakage into contracts | Extra cost/nondeterminism; validate deterministically and keep mode internal (LlamaIndex, PydanticAI modes) |
| R9 | AutoGen as a dependency or pattern source | Archived; AG2 1.x removed the classic API; use Agent Framework/AG2 current docs as noted |
| R10 | Approval "always" carried across runs or parent/child | Cross-scope authorization leak (AG2 explicitly forbids; MS AF second-approval on transformed args) |

### Defer

| # | Pattern | Trigger to revisit |
|---|---|---|
| D1 | Streaming with buffered output guardrails | When UI streaming is in scope for agent runs (MS AF buffered hooks, PydanticAI guardrails) |
| D2 | Native provider JSON-schema structured output vs output-tool fallback selection | When model gateway supports multiple providers (C10); adapter `set_model_response`-style fallback |
| D3 | Handoff/triage routing, parallel agent steps | Only on a concrete product requirement (plan Stage 5/6) |
| D4 | Durable-execution adapter (Temporal/DBOS) | Only if workflow engine SLOs fail after wake/fairness work (plan §6) |
| D5 | `HandleDeferredToolCalls`-style in-run durable wait | If an approval must be answered inside a single agent run rather than by the workflow (currently parent parks) |
| D6 | Event-bus/telemetry middleware adoption (Prometheus/OTel) | Trace store design (E); adopt span shapes/attributes, not code |
| D7 | `wait_for_event` single-step waits | If a capability needs to suspend inside a handler; prefer park at step boundary |
| D8 | Agent Hooks external spec/SDK | If multiple policy engines need one contract; currently a small internal hook set suffices |

## 10. Named test cases for Noname

Names are proposed case IDs; each should exist as an automated test (unit/integration; live-model twins where
noted) before the corresponding C/D slice is called done.

**Typed dependencies and tool shape**

- `R2-T01_tool_schema_excludes_injected_context` — capability-derived tool JSON schema never exposes
  `CapabilityContext`/deps parameters; the handler receives them; a context-typed field in the tool input is
  rejected at registration.
- `R2-T02_context_type_mismatch_fails_fast` — registering a handler with the wrong context/deps type fails at
  registration/type-check, not at first model call (PydanticAI `RunContext` typing precedent).

**Structured output and validation retry**

- `R2-T03_output_valid_invalid_valid_retries_bounded` — model returns invalid then valid output; default output
  retry budget 1 → 2 attempts total, then `completed`; both attempts charged; trace shows attempt/max/cause.
- `R2-T04_output_invalid_exhausted_is_explicit_failure` — persistent invalid output ends with `output_invalid`,
  never returns unvalidated text as success; `draftIds`/outputs not persisted.
- `R2-T05_output_and_tool_retry_budgets_are_independent` — one tool `ModelRetry`-style validation failure does not
  consume output retries, and vice versa; per-run override respected; per-output-tool limit precedence documented
  and tested.
- `R2-T06_retry_feedback_redacted_and_attributed` — validation feedback sent to the model contains field
  errors, not secret values; retry part in transcript carries cause/attempt/max and is provider-renderable.

**Guardrails / hooks**

- `R2-T07_guardrail_exception_or_invalid_verdict_fails_closed` — guard/hook raises or returns malformed verdict →
  run aborts before the guarded action; no silent allow; trace records `fail_closed`.
- `R2-T08_input_block_spends_no_model_tokens` — input guard blocks before model call; zero usage; explicit
  refusal result; no tool execution.
- `R2-T09_output_block_raises_and_persists_nothing` — model output blocked → `output_blocked`, output not
  persisted/returned; tokens charged; trace records guard id/direction/action.
- `R2-T10_tool_guard_approve_change_requires_reapproval` — approval-bound tool args transformed after approval →
  original grant executes nothing; second approval required; changed args never run under old approval.
- `R2-T11_policy_deny_at_tool_seam_vs_authority_abort` — a policy deny returns a payload-free tool error to the
  model and the loop continues; a grant/revocation/integrity failure aborts the run (`fail_closed`), not a tool
  error; both traced distinctly.
- `R2-T12_hook_order_and_short_circuit` — run→model→tool ordering, reverse unwind, plugin/global before
  agent-local; first non-null/deny wins; later allow cannot override an earlier deny.

**Limits, budgets, stop reasons**

- `R2-T13_tool_calls_limit_is_batch_atomic` — model requests 3 parallel tool calls with remaining tool-call
  allowance 1 → no tool executes; explicit limit stop; no partial effects; trace shows the batch.
- `R2-T14_budget_stop_reasons_and_snapshot` — token/cost/time/max-step limits each produce the exact stop reason
  and a budget snapshot consistent with the ledger; overshoot ≤ the per-call reserved estimate.
- `R2-T15_parallel_children_cannot_overspend_parent` — two children reserved from the same parent remaining
  cannot jointly exceed it; one is refused deterministically; no negative available balance.
- `R2-T16_child_spend_rolls_up_and_reservation_returns` — parent/root totals include child usage; unused child
  reservation returns on completion, cancel, error and approval timeout; retry reuses recorded usage.
- `R2-T17_unknown_cost_is_flagged` — provider usage without determinable cost is recorded as unknown and never
  silently treated as zero spend in audit; cost-limit policy explicit.

**Cancellation, deadlines, timeout**

- `R2-T18_cancel_graceful_committed_effects_survive` — cancel during model call and between tool calls: no new
  step starts; in-flight result discarded; committed idempotent effect remains; terminal is `cancelled`; sync
  tool caveat covered with an async tool and documented for sync.
- `R2-T19_cancel_parent_propagates_child_child_isolated` — parent cancel cancels active/parked child; child
  self-cancel/tool failure surfaces to parent as a failed tool result unless policy opts into parent cancel.
- `R2-T20_deadline_inherited_not_extendable` — child inherits parent deadline; child requesting a longer one is
  clamped; expiry is `timed_out`, distinct from `cancelled` and from `approval_timeout`.
- `R2-T21_stop_reasons_partition` — completed / failed / cancelled / timed_out / budget_exhausted(*) /
  approval_required / output_invalid / tool_calls_exceeded are mutually exclusive and each maps to a run status.

**Approval and agent step (D)**

- `R2-T22_unanswered_or_timed_out_approval_never_executes` — no decision, decision-hook failure, or timeout →
  write tool never runs; run ends with `approval_unavailable`/`approval_timeout`; not recorded as tool error
  that invites the model to find another route; transcript remains usable (stand-in result).
- `R2-T23_late_and_duplicate_decisions_are_idempotent` — approval decided after timeout is rejected; duplicate
  decision/resume produces one effect, one wake, one audit event.
- `R2-T24_approval_identity_scope_and_args` — approval bound to capability + implementation + args + run/step/tool
  call; same-named different tool not covered; changed args require new approval; approval does not carry to
  child; child write asks (or propagates) explicitly.
- `R2-T25_child_approval_parks_parent_and_resumes` — delegate's write tool requires human approval; parent
  workflow parks (not polling); decision resumes child and parent; rejection/timeout/cancel propagate with
  explicit outcomes; one approval appears in the trace tree.
- `R2-T26_agent_step_find_or_create_no_double_spend` — crash after child creation before parent checkpoint; step
  retry finds the same child by `(workflowRunId, stepId)`, reuses recorded usage, creates no second run/effect;
  duplicate completion wake advances parent once.
- `R2-T27_step_replay_is_effect_safe` — retried step/tool with an idempotency key re-executes without duplicate
  side effect; a failed HITL batch closes unexecuted siblings; no partial batch results enter the transcript.
- `R2-T28_call_agent_depth_and_no_recursion` — default cap 1; callAgent at the cap is refused before child
  creation; self-delegation is impossible through the catalogue; depth/grant/trace recorded.
- `R2-T29_call_agent_grant_intersection` — child grant is a subset of parent ∩ child catalogue ∩ user
  permissions ∩ channel; a capability outside the child grant fails closed; revocation during run stops the
  next tool call.

**Retries, idempotency, failure**

- `R2-T30_single_retry_owner_no_double_charge` — 429/5xx retried only at the gateway/transport with backoff and
  `retry_after`; loop does not re-issue the same model request on transport failure; attempts recorded; usage
  charged for attempts that reached the model; tool side effects not duplicated.
- `R2-T31_tool_error_vs_tool_failure_transcript` — invalid args/unknown tool/tool throw → structured tool error
  to the model (bounded); schema/validation failures before execution; no effect recorded; trace distinguishes
  validation, execution error and policy deny.
- `R2-T32_task_title_and_trace_redaction` — run/task/event summaries contain agent/step ids, never prompt text
  or secrets; full prompts only per retention policy in trace; approval arguments redacted consistently.
- `R2-T33_handoff_and_network_absent` — capability/tool catalogue exposes no handoff/transfer/debate/group-chat
  primitive; workflow grammar has no supervisor/network step; any attempt to register one fails validation.

## 11. Out of scope — do not build from this research

- Open-ended networks / `ag2.network` WAL channels and adapters; AutoGen-style GroupChat; MS AF Group Chat,
  Magentic, handoff mesh; CrewAI hierarchical manager; LlamaIndex AgentWorkflow swarm.
- Debate/consensus/self-improvement loops; supervisor agents choosing arbitrary task graphs.
- New state stores, checkpointers, pollers, dashboards, memory/KAG platforms, event buses, knowledge stores.
- Engine-owned durable execution (Temporal/DBOS/Hatchet/Restate), in-process background task handles, session or
  artifact services, provider-native conversation stores.
- LLM judges as approval/authorization gates; LLM formatting of output as a substitute for schema validation.
- AutoGen as a dependency; classic `autogen` API; any archived/AGPL/BSL/enterprise source (none used here; all
  reference engines are MIT/Apache-2.0; AutoGen was archived and is not adopted).

## 12. Gaps and unverified claims

- **AutoGen source not audited.** Only repository metadata (archived, licence) and AG2's statement that the
  classic API is removed were read. Any claim about AutoGen 0.4 internals would be from memory and is excluded.
- **Release commits missing** for Microsoft Agent Framework (`python-1.29.0`), CrewAI (`1.15.54`) and ADK
  (`v2.17.1`); all citations are to the tag and page/doc path.
- **Microsoft Agent Framework:** ADR 0062 (loop budgets) was not read; budget semantics come from the merged PR
  description, release notes and ADR 0029. `Agent Hooks` is experimental and depends on an external
  `agent-hooks-sdk`; contract details beyond the docs page were not read.
- **PydanticAI:** the guardrail/deferred-tool approval APIs are documented under the harness package path
  (`pydantic_ai_harness`) while the capabilities table labels some as Core; the exact package split and version
  coupling was not source-audited. `pydantic-ai-harness` was read on PyPI only for existence/licence context
  (same repo); its own version/licence page was not fully inspected. Guardrail `StreamGuardrail` and
  `ToolResultGuardrail` details were read only as signature snippets.
- **AG2:** no built-in run-level token/cost budget was found in the pages read; `TokenLimiter` is described as
  history/token limiting. Absence of evidence, not proof of absence. `Agent.resume()` was indexed but not read
  in depth. Metrics/telemetry pages were indexed only. Network termination details were not read (out of scope).
- **CrewAI:** docs-level only for `max_iter` ("best answer") and `output_pydantic` validation; source behaviour on
  exhaustion/validation retry was not verified. Flow human-feedback implementation details (LLM outcome mapping,
  provider error handling) come from docs. Event listener dispatch/error semantics were not read in depth.
- **LlamaIndex Workflows:** no built-in per-run token/cost/iteration cap for `AgentWorkflow` was found on the
  pages read; only `Workflow(timeout=...)`, step retry policies and `@catch_error` were documented. Absence is
  not proof; `max_iterations`-like options may exist in source. Durable workflows/DBOS pages were not read
  (out of scope).
- **Google ADK:** cancellation is documented for TypeScript v1.0.0; Python cancellation semantics were not
  found/verified. `output_schema` validation-failure/retry behaviour is not documented on the pages read.
  `confirmation` (tool confirmations) and custom-agent delegation pages were not read; approval assertions for
  ADK are limited to callbacks/plugins/tool-approval references in indexed docs. Plugin error-path details
  beyond the quoted `on_tool_error`/`on_run_error` rules were not exhaustively read.
- **`pydantic-ai` and `pydantic-ai-harness` version lockstep** for guardrails/deferred calls was not verified
  beyond "same repo".
- **C6 / provider message-role mapping** (OpenAI vs Anthropic tool-call ids, system prompt placement, retry
  feedback rendering) is largely R1's lane; this note only records the retry-feedback shape and transcript
  repair constraints.
- **Dates:** docs pages may have been updated after the version tags; the tag is the pin, page content was read
  on 2026-12-19. Where docs list a "last updated" date (e.g. MS AF tools 2026-10-22, background agents
  2026-08-31, orchestrations 2026-08-25), those are docs dates, not release dates.

## 13. Sources

### Microsoft Agent Framework

- Release `python-1.29.0`: <https://github.com/microsoft/agent-framework/releases/tag/python-1.29.0>
- Budget PR #10823: <https://github.com/microsoft/agent-framework/pull/10823>; ADR 0062 (referenced, unread):
  <https://github.com/microsoft/agent-framework/blob/python-1.29.0/docs/decisions/0062-python-agent-loop-budgets.md>
- Middleware: <https://learn.microsoft.com/en-us/agent-framework/concepts/agents/middleware/>
- Agent Hooks: <https://learn.microsoft.com/en-us/agent-framework/agents/agent-hooks>
- Structured outputs: <https://learn.microsoft.com/en-us/agent-framework/agents/structured-outputs>;
  ADR 0029: <https://github.com/microsoft/agent-framework/blob/python-1.29.0/docs/decisions/0029-structured-output.md>
- Tools (agent-as-tool): <https://learn.microsoft.com/en-us/agent-framework/agents/tools/>
- Handoff orchestration: <https://learn.microsoft.com/en-us/agent-framework/workflows/orchestrations/handoff>
- Orchestrations index: <https://learn.microsoft.com/en-us/agent-framework/workflows/orchestrations/>
- Background agents: <https://learn.microsoft.com/en-us/agent-framework/agents/background-agents>

### PydanticAI

- Release `v2.83.0`: <https://github.com/pydantic/pydantic-ai/releases/tag/v2.83.0>
- Dependencies: <https://pydantic.dev/docs/ai/core-concepts/dependencies/>
- Agents (limits, cancellation, timeouts): <https://pydantic.dev/docs/ai/core-concepts/agent/>
- Output: <https://pydantic.dev/docs/ai/core-concepts/output/>
- Retries: <https://pydantic.dev/docs/ai/core-concepts/retries/>
- Guardrails: <https://pydantic.dev/docs/ai/harness/guardrails/>
- Capabilities overview: <https://pydantic.dev/docs/ai/capabilities/overview/>; custom:
  <https://pydantic.dev/docs/ai/capabilities/custom/>
- Handle deferred tool calls: <https://pydantic.dev/docs/ai/capabilities/handle-deferred-tool-calls/>
- Multi-agent applications: <https://pydantic.dev/docs/ai/guides/multi-agent-applications/>
- Harness package: <https://pypi.org/project/pydantic-ai-harness/>

### AutoGen / AG2

- AutoGen repository (archived): <https://github.com/microsoft/autogen>; metadata:
  <https://api.github.com/repos/microsoft/autogen>
- Agent Framework migration guide from AutoGen: <https://learn.microsoft.com/en-us/agent-framework/migration-guide/from-autogen/index>
- AG2 release `v1.4.4`: <https://github.com/ag2ai/ag2/releases/tag/v1.4.4>
- AG2 docs index: <https://docs.ag2.ai/llms.txt>
- Source docs at `v1.4.4`:
  - `website/docs/user-guide/structured_output.mdx`
  - `website/docs/user-guide/depends.mdx`
  - `website/docs/user-guide/middleware.mdx`
  - `website/docs/user-guide/subagents.mdx`
  - `website/docs/user-guide/tasks.mdx`
  - `website/docs/user-guide/context/human_in_the_loop.mdx`
  - `website/docs/user-guide/tools/approval_required.mdx`
- Network overview/termination (indexed, out of scope): <https://docs.ag2.ai/docs/user-guide/network/overview/>,
  <https://docs.ag2.ai/docs/user-guide/network/termination/>

### CrewAI

- Release `1.15.54`: <https://github.com/crewAIInc/crewAI/releases/tag/1.15.54>
- Tasks (guardrails, structured output): <https://docs.crewai.com/en/concepts/tasks>
- Agents (execution control, delegation): <https://docs.crewai.com/en/concepts/agents>
- Tools: <https://docs.crewai.com/en/concepts/tools>
- Processes: <https://docs.crewai.com/en/concepts/processes>
- Flows: <https://docs.crewai.com/en/concepts/flows>; human feedback:
  <https://docs.crewai.com/en/learn/human-feedback-in-flows>
- Event listeners: <https://docs.crewai.com/en/concepts/event-listener>
- Human input: <https://docs.crewai.com/en/learn/human-input-on-execution>
- Site search endpoint used for discovery: <https://docs.crewai.com/.well-known/search?q=guardrails>

### LlamaIndex Workflows / LlamaIndex agents

- Package `llama-index-workflows 2.26.1`: <https://pypi.org/project/llama-index-workflows/>
- Workflows introduction: <https://developers.llamaindex.ai/python/llamaagents/workflows/>
- Managing state: <https://developers.llamaindex.ai/python/llamaagents/workflows/managing_state/>
- Error handling/retry: <https://developers.llamaindex.ai/python/llamaagents/workflows/retry_steps/>
- HITL: <https://developers.llamaindex.ai/python/llamaagents/workflows/human_in_the_loop/>
- Branches and loops: <https://developers.llamaindex.ai/python/llamaagents/workflows/branches_and_loops/>
- Multi-agent patterns: <https://developers.llamaindex.ai/python/framework/understanding/agent/multi_agent/>
- Structured output: <https://developers.llamaindex.ai/python/framework/understanding/agent/structured_output/>
- Agent HITL: <https://developers.llamaindex.ai/python/framework/understanding/agent/human_in_the_loop/>
- Tools: <https://developers.llamaindex.ai/python/framework/module_guides/deploying/agents/tools/>
- Workflows repo: <https://github.com/run-llama/llama-agents> (`run-llama/workflows` redirects here)

### Google ADK

- Release `v2.17.1`: <https://github.com/google/adk-python/releases/tag/v2.17.1>
- Runtime config: <https://adk.dev/runtime/runconfig/>
- Cancel runs: <https://adk.dev/runtime/cancel/>
- Loop agents: <https://adk.dev/agents/workflow-agents/loop-agents/>
- LlmAgent (output_schema/output_key): <https://adk.dev/agents/llm-agents/>
- Function tools / ToolContext: <https://adk.dev/tools-custom/function-tools/>
- Callbacks: <https://adk.dev/callbacks/types-of-callbacks/>
- Plugins: <https://adk.dev/plugins/>
- Agent routing: <https://adk.dev/agents/routing/>
- Docs index: <https://adk.dev/llms.txt>

### Noname internal references

- [Stage 0 brief](../STAGE-0-AGENT-LOOP-RESEARCH-BRIEF.md)
- [Agentic runtime build plan](../AGENTIC-RUNTIME-BUILD-PLAN.md) (workstreams C/D, contracts §4)
- Baseline commit at plan time: `9a52a03d`.
