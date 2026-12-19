# Workflow-integrated agent step, wake, approval and trace — prior art for workstream D

**Lane:** R3 · **Date read:** 2026-12-19 · **Status:** research note, no implementation.
**Brief:** [STAGE-0-AGENT-LOOP-RESEARCH-BRIEF.md](../STAGE-0-AGENT-LOOP-RESEARCH-BRIEF.md) (questions D1–D8).
**Plan:** [AGENTIC-RUNTIME-BUILD-PLAN.md](../AGENTIC-RUNTIME-BUILD-PLAN.md) §4.2–§4.8, §4.9, workstream D.
**Baseline:** working tree at `9a52a03d`; local code facts cite files in this tree (no local code changed).
**Scope:** only workflow-integrated agent-step concerns — agent-as-step contract, find-or-create child on
retry/crash, approval/deny/timeout/cancel propagation, authority/budget passing, parent↔child trace,
explicit wake and duplicate-wake safety, failure semantics, and what **not** to take. Engine state stores,
checkpointers, pollers, dashboards and trace backends are out of scope and listed as rejects.
**Method:** primary docs and source at the pinned versions below; no AI summaries; no code copied (Windmill
and Inngest server are copyleft/non-OSI respectively, so those two are docs-only references).

## 0. Versions, licences, what was verified

| Engine | Version / commit read | Licence (verified) | Read on 2026-12-19 |
|---|---|---|---|
| LangGraph (Python) | `1.3.5` tag (published 2026-12-18, target `452cf7cd7941c826eac700af27374650198dca13`); `main` at `88bcebd3ffcc98d1ddc0ec80ce65283b8f43e99e` | **MIT** ([LICENSE](https://github.com/langchain-ai/langgraph/blob/main/LICENSE)) | Docs (`interrupts`, `fault-tolerance`) + [`types.py` at 1.3.5](https://github.com/langchain-ai/langgraph/blob/1.3.5/libs/langgraph/langgraph/types.py) (`Command`, `interrupt`, `Interrupt`, `Send`) |
| Temporal | Server `v1.33.0` (2026-12-17, target `27a8c6b8ba594e23f2664f08d59dc4c5255c8c5b`); TypeScript SDK `v1.28.0` (2026-12-09, target `6f38a51a0b3cea6eb412bf392644522c1607e49a`) | Server **MIT** ([LICENSE](https://github.com/temporalio/temporal/blob/main/LICENSE)); TS SDK licence not separately fetched | Docs only: message passing, sending/handling, workflow ID/run ID, child workflows, parent close policy, cancellation scopes, retry policies, observability (`last-updated` dates recorded in §2.2) |
| Conductor OSS | `v3.34.12` tag (2026-12-12) | **Apache-2.0** ([LICENSE](https://github.com/conductor-oss/conductor/blob/main/LICENSE)) | Docs source at tag (`docs/…`) + [`TaskType.java`](https://github.com/conductor-oss/conductor/blob/v3.34.12/common/src/main/java/com/netflix/conductor/common/metadata/tasks/TaskType.java), [`TaskDef.java`](https://github.com/conductor-oss/conductor/blob/v3.34.12/common/src/main/java/com/netflix/conductor/common/metadata/tasks/TaskDef.java) |
| Windmill | `v1.917.0` tag (2026-12-19, target `e7fdc4a6f7c4afaa993f59f17353252bf4b647e3`) | **AGPLv3** backend/frontend; **proprietary** enterprise parts; clients/OpenAPI **Apache-2.0** ([LICENSE](https://github.com/windmill-labs/windmill/blob/v1.917.0/LICENSE)) | Docs: approval/suspend, retries, custom timeout, error handling; one backend file read ([`flow_status.rs`](https://github.com/windmill-labs/windmill/blob/v1.917.0/backend/windmill-queue/src/flow_status.rs)). No code reuse. |
| Inngest | JS SDK `inngest@4.28.1` (2026-12-18, target `main`); server repo `main` | Server **SSPL-1.0** + Apache-2.0 future licence ([LICENSE.md](https://github.com/inngest/inngest/blob/main/LICENSE.md)); JS SDK root licence not found (`/license` 404; `packages/inngest/package.json` v4.28.1 read, licence field not observed) | Docs (v4 reference + durable-agents HITL/sub-agent). No code reuse. |

"Read" means the page/file was fetched and read at the listed version; claims not verified in source are called out
in §6. Docs are snapshots of a moving target — pin the version in any later implementation task.

---

## 1. LangGraph — `interrupt()` / `Command(resume=…)`

**Sources:** [Interrupts](https://docs.langchain.com/oss/python/langgraph/interrupts) ·
[Fault tolerance](https://docs.langchain.com/oss/python/langgraph/fault-tolerance) ·
[`types.py` 1.3.5](https://github.com/langchain-ai/langgraph/blob/1.3.5/libs/langgraph/langgraph/types.py) ·
[release 1.3.5](https://github.com/langchain-ai/langgraph/releases/tag/1.3.5).

### Patterns

- **Explicit park/resume value.** `interrupt(value)` raises inside a node; the graph saves state (checkpointer
  required; `thread_id` is the cursor) and returns the payload to the caller. Resuming re-invokes the graph with
  `Command(resume=…)`; the resume value becomes the return of `interrupt()`. The node is **re-executed from its
  start**, not resumed at the line (docs: "Rules of interrupts").
- **Resume payloads are typed and validated.** `interrupt(value, response_schema=…)` (needs `langgraph>=1.2.12`)
  exposes JSON Schema and validates the resume value against Pydantic/TypedDict/dataclass; invalid input leaves
  nothing saved and can be re-answered. A raw JSON-Schema dict is exposed but not validated.
- **Multiple pending interrupts.** Parallel branches that interrupt each carry an `Interrupt.id`; a resume map
  `{interrupt_id: value}` pairs each answer. Within one node, matching is **strictly index/order based** per task;
  do not conditionally skip, loop or reorder `interrupt()` calls in a node. A subgraph interrupt bubbles to the root;
  both subgraph and parent re-run from the start of the node that called them.
- **Approval outside the graph (closest analogue to our agent step).** Docs, "When approval lives outside the graph":
  the resume value is **acknowledgement that the operator returned, not the approval decision**. Submit the governed
  job in one node and checkpoint its identifier before a separate interrupt; on resume, observe the external job's
  status, and if it is still pending call `interrupt()` again instead of submitting a new job; re-check permission
  before the effect; if the request changed, submit a new job rather than rewriting the old one through the resume
  payload.
- **At-least-once re-execution and idempotency.** Retries re-run the whole node; checkpoints are at super-step
  boundaries, so writes from a failed attempt are discarded but external side effects are not. The idempotency key
  must be reproducible from durable state (or persisted in a prior node with `sync` durability) **before** the side
  effect; a key generated in the failing attempt can differ on retry. A missing acknowledgement means the outcome is
  **unknown** — query the provider rather than assuming failure. Non-idempotent effects belong outside retryable nodes.
- **Failure, timeout, compensation.** `RetryPolicy(max_attempts, retry_on)`; after retries are exhausted an
  `error_handler` receives `NodeError(node, error)` and may return `Command(update=…, goto=…)` for compensation/Saga
  routing. `TimeoutPolicy(run_timeout, idle_timeout)` raises a retryable `NodeTimeoutError`; timeouts only apply to
  async nodes. Error handlers run only after retries are exhausted.
- **Approve/reject routing** is ordinary control flow after resume: `Command(goto="proceed" | "cancel")` from the
  node that received the decision. Static `interrupt_before/after` is documented as debugging only, not HITL.

### Edge cases discovered

- Duplicate resume/double-delivery of `Command(resume=…)` is not given a dedup mechanism in the docs; the resume path
  is at-least-once, so the handler must be idempotent.
- Resume payload is not a durable decision record — the external system's state is the truth (see above).
- Ordering hazards: conditional/skipped interrupts, `while True` validation loops (each resume replays all previous
  iterations), dynamic lists — use one interrupt per node + conditional edge.
- Invalid typed resume raises `ValidationError`, saves nothing, and can be retried; untyped or JSON-Schema-dict
  resume values are not validated.
- Non-idempotent work before an interrupt (create record, append history, charge) repeats on every resume.
- A long pause can invalidate the world: docs say re-read price/inventory/policy and re-check permission before the
  approved side effect.

### Adopt / Reject / Defer for Noname D

- **Adopt:** "resume/decision = acknowledgement; durable approval row is the truth" → the `agent` step and agent
  worker read the decision, actor, tool and task from `agent_approvals`, never from a wake payload alone; re-read the
  child run's state on wake and treat a missing terminal write as unknown (find-or-create + settle checks).
  Reproducible idempotency key from durable identity `(workflowRunId, stepId)` (and `approvalId` for decisions),
  persisted before any child/effect. Explicit timeout (run and idle) and post-retry failure/compensation branching.
- **Reject:** node re-execution + checkpointer/thread state model; `interrupt` inside a node; interrupt-order
  matching; graph-as-workflow DSL; Time travel/Studio/LangSmith state store. Our step parks the workflow run and
  delegates the loop to the agent worker; we never re-run a model node on resume.
- **Defer:** typed `response_schema` for approval comments/decisions (our approval row already carries
  decision/reason/actor; add schema only if the review UI needs validated forms); multiple concurrent pending
  approvals on one step (the agent loop owns per-tool approvals; we do not need parallel step-level interrupts).

---

## 2. Temporal — signals, timers, child workflows, workflow IDs, tracing

**Sources:** [Message passing](https://docs.temporal.io/encyclopedia/workflow-message-passing) ·
[Sending signals/queries/updates](https://docs.temporal.io/sending-messages) (last-updated 2026-12-18) ·
[Handling messages](https://docs.temporal.io/handling-messages) (2026-12-01) ·
[Workflow ID and Run ID](https://docs.temporal.io/workflow-execution/workflowid-runid) (2026-10-27) ·
[Child workflows](https://docs.temporal.io/child-workflows) ·
[Parent Close Policy](https://docs.temporal.io/parent-close-policy) (2026-04-30) ·
[TS child workflows](https://docs.temporal.io/develop/typescript/workflows/child-workflows) ·
[TS message passing](https://docs.temporal.io/develop/typescript/workflows/message-passing) (2026-12-17) ·
[TS cancellation scopes](https://docs.temporal.io/develop/typescript/workflows/cancellation-scopes) ·
[Retry policies](https://docs.temporal.io/encyclopedia/retry-policies) ·
[TS observability](https://docs.temporal.io/develop/typescript/platform/observability) ·
[server v1.33.0](https://github.com/temporalio/temporal/releases/tag/v1.33.0) ·
[TS SDK v1.28.0](https://github.com/temporalio/sdk-typescript/releases/tag/v1.28.0).

### Patterns

- **Find-or-create by stable business key.** At most one open Workflow Execution per Workflow ID per Namespace.
  `WorkflowIdConflictPolicy`: `FAIL` (default; "workflow execution already started"), `USE_EXISTING` (returns the open
  run's Run ID), `TERMINATE_EXISTING`. `WorkflowIdReusePolicy` governs closed runs: `ALLOW_DUPLICATE` (default),
  `ALLOW_DUPLICATE_FAILED_ONLY`, `REJECT_DUPLICATE`, `TERMINATE_IF_RUNNING`. Update-With-Start treats
  `(Workflow ID, Update ID)` as an idempotency key: if the Update exists in the latest run it attaches to it;
  otherwise the conflict/reuse policies decide whether to start. Signal-With-Start lazily starts a workflow if none
  is running and delivers the signal atomically; Update-With-Start is explicitly **not atomic** (a workflow may
  start even when the update cannot be delivered).
- **Signal vs Update semantics.** Signals are asynchronous writes (fire-and-forget; handler result/error cannot be
  awaited; sender gets a failure only if the workflow is already closed). Updates are synchronous, tracked writes
  that can validate and return a result; validators are non-blocking and a rejected Update leaves no history trace.
  Queries are read-only and never enter history.
- **Deduplication.**
  - Updates: the server deduplicates by **Update ID** (auto UUID or caller-set), **per Workflow Run**; with
    Continue-As-New the app must dedupe. Update failures (`ApplicationFailure` from handler, or an activity/child
    exhausting retries) fail only the Update; the workflow keeps going.
  - Signals: **the application supplies an idempotency key in the signal payload and dedupes in workflow code**.
  - Both Signals and Updates use request IDs to deduplicate retried client calls automatically.
  - A Signal to a closed workflow fails with `NOT_FOUND` ("workflow execution already completed") — handle the error
    at the sender rather than status-check-then-send (the workflow can close in between); use Signal-With-Start if a
    new run should be created.
- **Closing race.** A Signal that arrives while the workflow is closing is **not dropped**: the service rejects the
  closing Workflow Task completion with `Unhandled Command`, discards its Commands, and redelivers with the Signal in
  a new Workflow Task. Workflows must finish running handlers before completing/Continue-As-New
  (`AllHandlersFinished`; `unfinishedPolicy: ABANDON` opts out).
- **Handler failures.** A non-Application exception in a signal handler causes a Workflow Task failure: the workflow
  gets stuck retrying until code is fixed. An Application Failure in a signal handler fails the whole workflow. A
  failing activity/child that exhausts retries also fails the workflow. Prefer a handler that only records state and
  lets the main workflow act.
- **Timers / waiting.** Handlers and the main workflow can await `workflow.condition`/`sleep` (durable timers);
  blocking handlers yield to the workflow loop, so they must be reentrant or use workflow mutex/semaphore. A long
  approval wait is a condition/timer on a durable run — no compute while waiting, survives restarts.
- **Child workflows.** A child is a separate execution with its own event history and can run on another worker
  pool; `startChild` returns a handle; `executeChild` awaits completion; options not explicitly set are **inherited
  from the parent**; `parentClosePolicy` per child: `ABANDON`, `REQUEST_CANCEL`, `TERMINATE` (default);
  `cancellationType` controls when the parent throws `CanceledFailure`; a child is auto-cancelled when its
  cancellation scope is cancelled. Child failure throws `ChildWorkflowFailure` to the parent (which fails the parent
  if uncaught). Parent and child share no local state; communicate by signals. Continue-As-New does not carry children
  over; a parent should not spawn more than ~1,000 children. Docs' advice: "when in doubt, use an Activity" — child
  workflows are for separate services, partitioning, and one-to-one resources.
- **Retries/timeouts.** Activities retry by default (unlimited attempts, 1 s initial, 2.0 backoff, 100 s max;
  non-retryable error types stop retries; workflow task failures retry until the workflow timeout). Workflows do not
  retry by default and retrying a whole workflow is discouraged. Retries are at-least-once; activities should be
  idempotent.
- **Cancellation.** Cancellation scopes form a tree; cancelling a scope cancels activities/timers/child workflows in
  it; cleanup that must run despite cancellation goes in `nonCancellable`. Parent close (complete/fail/timeout)
  propagates cancel or terminate to children per `parentClosePolicy`.
- **Trace propagation.** Built-in tracing propagates via protobuf message headers from client → workflow →
  successors/children/activities; all executions share one trace ID with proper parent→child span relations, and
  context propagators make this interoperable across SDKs. The TS SDK uses the global OpenTelemetry propagator;
  custom spans come from interceptors (e.g. `interceptors-opentelemetry`).
- **Authority/budget:** none built in. Namespaces/task queues are isolation, not actor grants or token budgets; the
  application owns them. (Confirms workstream A must stay ours.)

### Edge cases discovered

- Signal sent twice (client retry or at-least-once delivery) → the workflow must dedupe by a payload key; Update
  dedup by Update ID is per run, not across Continue-As-New.
- Signal to a workflow that closes between send and delivery → `NOT_FOUND`; signal arriving during close triggers
  `Unhandled Command` redelivery.
- Long/async signal handler throws → workflow stuck in Workflow Task retry; Application Failure → workflow fails.
- Child still running when parent closes: default policy **terminates** the child; request-cancel is cooperative;
  `ABANDON` leaves it running.
- Continue-As-New drops running children; parent should not hold >~1,000 children.
- Open Workflow ID uniqueness holds only within the retention window for reuse checks; closed-run ID reuse is
  policy-dependent (default `ALLOW_DUPLICATE`).
- Update-With-Start not atomic; Signal-With-Start is.
- Workflow execution retry is discouraged; activity retries do not make side effects exactly-once.

### Adopt / Reject / Defer for Noname D

- **Adopt:** stable business key for the child = `(parentRunId, stepId)`, with explicit find-or-create semantics
  (our existing `findChildRun`/`decideChildRun` already is this); **decision ID (`approvalId`) as the dedup key** for
  approval wakes, plus a "signal payload carries app-level idempotency key" rule for any wake event; sender-side
  handling of "already terminal" (approval/wake after the parent moved on must be a no-op, not an error that retries
  forever); close-race handling (a wake arriving while the parent is being advanced is re-checked, not lost); explicit
  cancel propagation/descendant cancellation; child failure → parent failure unless caught; re-read state on wake;
  parent→child trace context propagation on every hop with proper parent span; at-least-once retry with idempotent
  effects; `AllHandlersFinished` analogue = settle/claim CAS before the parent advances (we already have `claimRun`).
- **Reject:** Temporal cluster/event-sourced history/deterministic replay; task queues and worker fleet; web UI,
  visibility store, custom search attributes; Continue-As-New; Signal handlers doing long work inline; Updates as a
  second approval store (we have `agent_approvals`); Update validators as our authorization model; SDK interceptors
  as our runtime; workflow-as-code.
- **Defer:** Update-style synchronous decision API with validator (our approval route already validates and can
  return the decision); `PARENT_CLOSE_POLICY=ABANDON`-equivalent if a workflow ever intentionally finishes while an
  agent child continues (not in first slice — default must be cancel); signal-with-start lazy child creation.

---

## 3. Conductor OSS — HUMAN task, AGENT task, fork/join, timeouts

**Sources (all at `v3.34.12`):** [release](https://github.com/conductor-oss/conductor/releases/tag/v3.34.12) ·
[Human task](https://github.com/conductor-oss/conductor/blob/v3.34.12/docs/documentation/configuration/workflowdef/systemtasks/human-task.md) ·
[HITL](https://github.com/conductor-oss/conductor/blob/v3.34.12/docs/devguide/ai/human-in-the-loop.md) ·
[Failure semantics](https://github.com/conductor-oss/conductor/blob/v3.34.12/docs/devguide/ai/failure-semantics.md) ·
[Best practices](https://github.com/conductor-oss/conductor/blob/v3.34.12/docs/devguide/bestpractices.md) ·
[Production agent architecture](https://github.com/conductor-oss/conductor/blob/v3.34.12/docs/devguide/ai/production-agent-architecture.md) ·
[Conductor Agents](https://github.com/conductor-oss/conductor/blob/v3.34.12/docs/devguide/ai/conductor-agents.md) ·
[Agent configuration](https://github.com/conductor-oss/conductor/blob/v3.34.12/docs/devguide/ai/agent-configuration.md) ·
[Multi-agent architecture](https://github.com/conductor-oss/conductor/blob/v3.34.12/docs/devguide/ai/multi-agent-architecture.md) ·
[A2A integration](https://github.com/conductor-oss/conductor/blob/v3.34.12/docs/devguide/ai/a2a-integration.md) ·
[Agent cancellation cookbook](https://github.com/conductor-oss/conductor/blob/v3.34.12/docs/devguide/ai/cookbook/conductor-agent-cancellation.md) ·
[Fork](https://github.com/conductor-oss/conductor/blob/v3.34.12/docs/documentation/configuration/workflowdef/operators/fork-task.md) ·
[Join](https://github.com/conductor-oss/conductor/blob/v3.34.12/docs/documentation/configuration/workflowdef/operators/join-task.md) ·
[Sub-workflow](https://github.com/conductor-oss/conductor/blob/v3.34.12/docs/documentation/configuration/workflowdef/operators/sub-workflow-task.md) ·
[AI tasks](https://github.com/conductor-oss/conductor/blob/v3.34.12/docs/documentation/configuration/workflowdef/systemtasks/ai-tasks.md) ·
[Start workflow API](https://github.com/conductor-oss/conductor/blob/v3.34.12/docs/documentation/api/startworkflow.md) ·
[`TaskType.java`](https://github.com/conductor-oss/conductor/blob/v3.34.12/common/src/main/java/com/netflix/conductor/common/metadata/tasks/TaskType.java) ·
[`TaskDef.java`](https://github.com/conductor-oss/conductor/blob/v3.34.12/common/src/main/java/com/netflix/conductor/common/metadata/tasks/TaskDef.java) ·
[LICENSE](https://github.com/conductor-oss/conductor/blob/main/LICENSE).

Conductor is the closest reference for **agent-as-step in a workflow** because `AGENT` is a first-class task type
(`TaskType.AGENT`, plus `CANCEL_AGENT`, `GET_AGENT_CARD`, `LIST_MCP_TOOLS`/`CALL_MCP_TOOL` in `TaskType.java`).

### Patterns

- **`HUMAN` task = durable pause.** Workflow stops at a `HUMAN` task, which stays `IN_PROGRESS` until an external
  trigger marks it `COMPLETED`/`FAILED`: `POST /api/tasks` (Task Update API: `taskId`, status, output),
  `POST /api/queue/update/{workflowId}/{taskRefName}/{status}` (or by taskId), or an event-handler `complete_task`
  action. The POST body becomes the task output. No compute is consumed while waiting; it survives restarts/deploys;
  **it does not time out unless a timeout is configured on the task definition**. Completion may carry an audit
  payload (`approvedBy`, `approvedAt`, `comments`).
- **Duplicate human callback is safe by default (doc claim).** First completion moves the task to a terminal state;
  the second call is rejected because the task is already terminal — no duplicate execution, no second workflow
  advance. (Doc-stated; not source-verified.)
- **Approval events can be triggered/observed** in several documented ways: polling workflow status (pattern 1),
  event handler on `conductor:TASK_STATUS_CHANGE` filtered to HUMAN/IN_PROGRESS, an `EVENT` task before the HUMAN
  task as webhook sink, callback output, external systems. Recommended practices: correlation IDs (`workflowId` +
  `taskRefName`), timeouts/escalation, audit trail, idempotent notification handlers.
- **HITL patterns around an agent:** pre-execution review (LLM plans → `HUMAN` → `CALL_MCP_TOOL`), conditional
  post-execution review (`SWITCH` on confidence/amount → `HUMAN`), LLM-as-judge then escalate. Because each step is a
  separate persisted task, **upstream LLM work is not re-run** when a review step fails or waits.
- **`AGENT` task contract (agent-as-step).** Inputs include `agentType` (`"conductor"` = deployed Conductor Agent,
  `"a2a"` = remote A2A agent), `name`, `prompt`, optional `version` (pin), `sessionId`, `runId`, `context`, `media`,
  `model`, `timeoutSeconds`, `idempotencyKey`, `pollIntervalSeconds`; "the runtime creates a restart-stable
  idempotency key if one is not supplied". Output: `executionId`, `agentName`, `state`, `text`, structured `output`.
  State mapping: `RUNNING`/`working` → task `IN_PROGRESS` (polls again after `pollIntervalSeconds`, default 5);
  `WAITING`/`input-required` → task `COMPLETED` with `waiting: true` (and possibly `pendingTool`); `COMPLETED` →
  `COMPLETED`; `FAILED` → `FAILED`; `CANCELED` → `CANCELED`. `maxDurationSeconds` (default 86,400 s) and
  `maxPollFailures` (default 30) fail the task terminally and make a **best-effort cancellation of the child
  execution**; these are separate from normal task timeouts.
- **Resume of a waiting agent.** Because the first `AGENT` task completes (not holds a worker) when the agent needs
  input, the workflow can collect the answer in a `HUMAN` task and then call a second `AGENT` task with
  `executionId` + `prompt` to resume the same run (`name` not required). Workflow cancellation is propagated to an
  in-flight Conductor Agent **on a best-effort basis** (cookbook: terminate parent → agent run stops; verify via
  execution record).
- **Agent configuration: definition vs run settings.** Definition (deploy-time): model, instructions, tools,
  guardrails, sub-agents/strategy, `max_turns` (default 25), `max_tokens`, `context_window_budget`, CLI/code-execution
  allowlists, credentials, prefill tools. Run-time: prompt, `version` pin, `session_id`, `idempotency_key`,
  `timeout`, `context`, `media`, optional `RunSettings` (model/temperature/max_tokens/reasoning). **"Anything that
  widens reach is definition-only"**: tools, guardrails, agents, strategy, CLI allowlists cannot be loosened by a
  caller; run settings may override model/temperature/max_tokens for that execution only and add credentials.
  `idempotency_key` makes a retry return the original run instead of starting a new one. Docs recommend pinning
  `version` for consequential callers, putting secrets in `credentials`, and keeping `max_turns` as the loop bound.
- **At-least-once and idempotency.** Workers are at-least-once: response timeout or worker crash requeues the task;
  a tool may execute twice; network partition can consume LLM tokens twice. Use an idempotency key (recommended
  `workflowId + taskId`, unique per attempt; or a correlation ID), upsert/check-then-act, or external payload
  dedup. `FAILED_WITH_TERMINAL_ERROR` stops retries for permanent errors. Only the failed task retries; completed
  upstream tasks keep outputs. Task timeout vs response timeout: `responseTimeoutSeconds` detects an unresponsive
  worker; `timeoutSeconds` is the overall task SLA; `timeoutPolicy` is `RETRY`, `TIME_OUT_WF` (default) or
  `ALERT_ONLY`; `retryCount` defaults to 3, `retryLogic` `FIXED`/`EXPONENTIAL_BACKOFF`/`LINEAR_BACKOFF`,
  `retryDelaySeconds` default 60, plus `totalTimeoutSeconds`, `concurrentExecLimit`, rate limits (`TaskDef.java`).
  Best-practice table recommends human approval with `responseTimeoutSeconds: 0` (disabled — only for externally
  completed tasks), `timeoutSeconds: 86400`, `timeoutPolicy: ALERT_ONLY`, `retryCount: 0`; failure-semantics page
  shows `TIME_OUT_WF` for "fail the workflow after 24 h" — it is a per-task policy choice, there is no universal
  default.
- **Human never responds.** Task stays `IN_PROGRESS` forever unless a timeout is configured. Escalation is a
  parallel pattern: `FORK` with a `HUMAN` branch and a `WAIT` + notification branch.
- **Fork/join semantics (relevant to parallel agent steps, which we defer).** `FORK_JOIN` runs task lists in
  parallel; `JOIN` with `joinOn` waits for listed refs and returns a `{taskRef: output}` map; a fork not listed in
  `joinOn` is not waited on. Failure: `JOIN` waits for all branches to reach a terminal state; if a branch exhausts
  retries the `JOIN` fails and the workflow fails (or runs `failureWorkflow`); **other branches are not automatically
  cancelled** unless the workflow is terminated; completed branch outputs are preserved; retry from the failed task
  re-executes only the failed branch.
- **Sub-workflow (child) semantics.** Synchronous: the parent `SUB_WORKFLOW` task completes only when the child
  completes; the child carries a parent reference; failure/termination marks the task `FAILED` and it retries if
  configured; an `optional` sub-workflow is not retried on failure, and retrying/rerunning the child after its
  terminal state does not change the parent task. Output includes `subWorkflowId` plus the child outputs.
- **Definition pinning.** Running executions keep an immutable snapshot of the definition taken at start; edits
  apply only to new runs; apply via restart with latest definitions.
- **`AGENT` / A2A durable start.** A2A `message/send` starts the workflow with
  `idempotencyKey = {workflow}:{messageId}` and `RETURN_EXISTING`, so a retried send returns the existing execution
  ("server-side effectively-once"). For a remote A2A agent, the parent observes the handoff state, retry/cancel
  lifecycle and returned artifacts; the remote internals stay remote.
- **Trace/observability.** Conductor's visibility is its own persisted task/audit history and UI (every LLM
  prompt/response, tool call, human approval, retry attempt, timing) — no OTel trace propagation is documented for
  the workflow→agent boundary. For A2A, the boundary (`AGENT` task) is observable; the child's internal steps are
  not.

### Edge cases discovered

- Duplicate Task Update callback: doc says safe (second rejected); late callback after timeout/cancel must also be
  rejected by terminal state.
- Human never responds; no implicit timeout; alert-only vs fail-workflow vs retry is configured per task.
- `AGENT` maps `WAITING` to task `COMPLETED` + `waiting: true`: a naive parent treats the step as done while the
  child run is still parked. Resume requires an explicit follow-up `AGENT` call with `executionId` + prompt.
- `AGENT` cancellation is **best-effort** (not a guarantee); `maxDurationSeconds`/`maxPollFailures` also cancel
  best-effort.
- A prompt `idempotencyKey` is auto-generated if absent — it must be restart-stable, or retries duplicate the child.
- Fork/join partial failure leaves siblings running; retry restarts only failed branches; a `DO_WHILE` retry
  restarts the loop from iteration 1.
- Network partition/worker crash after a side effect → duplicate effect/duplicate tokens.
- Payloads are persisted in the engine DB: recommended <64 KB, hard 1 MB; large payloads go to external storage and
  only references travel.
- Definition snapshot: a parked run cannot pick up a fix; terminate/restart applies new definitions.

### Adopt / Reject / Defer for Noname D

- **Adopt:**
  - `AGENT` task contract mapping: `runId` = our child run/task id; state set `working | input-required | completed |
    failed | canceled` mapped to our statuses; `idempotencyKey` auto generated but **restart-stable** from
    `(workflowRunId, stepId)`; `version` pin for the agent definition; `maxDurationSeconds`/loop bound →
    `max_turns`/timeout.
  - A durable `HUMAN`-style pause whose **duplicate completion is rejected by a state-machine CAS** — we already have
    `agent_approvals` unique `(taskId, tool)` upsert and `resumeFromApproval` CAS (`awaiting_approval` → `pending`),
    plus the parent `claimRun` CAS. Adopt the rule: a second decision/wake is a no-op or a correction (upsert), never
    a second advance.
  - Approval/audit payload on the approval row (decision, reason, actor, time) → task output/step facts by
    reference; approval timeout as an explicit, configured outcome (default deny) rather than infinite wait unless
    the flow deliberately opts into "no timeout".
  - "Upstream not re-run": the child agent run persists its own loop; the parent step only parks/resumes. Never
    re-run a model step because an approval or wake replayed.
  - "Anything that widens reach is definition-only": workflow input/prompt cannot add tools, agents or capabilities;
    run-level inputs may only narrow budget/model caps.
  - Best-effort cancel propagated from parent to child, with observability of cancellation state; failure of child →
    failure of parent step unless caught; definition pinning per run (we already pin documents).
  - Payload discipline: link/refs in parent facts; no transcripts in `workflow_runs.facts`.
- **Reject:**
  - **Polling** in the `AGENT` task (`pollIntervalSeconds` default 5) as the wake mechanism — we want explicit
    push/wake plus a recovery sweep, not a workflow polling its child.
  - `HUMAN` completion through `POST /api/tasks` or a queue-update API as a second approval model — we keep the
    existing `agent_approvals` record and review UI and make the workflow park on the child run.
  - Engine-side execution of LLM/MCP/agent tasks (compiled agent graphs, `LLM_CHAT_COMPLETE`, etc.) and workflow
    definitions generated at runtime from planner output (`SUB_WORKFLOW` inline `${planner.output.workflow_def}`).
  - `FORK_JOIN_DYNAMIC` unbounded fan-out, `DO_WHILE` as our agent loop host, `failureWorkflow` as our compensation
    mechanism (we have retry/catch branches; compensation is a later workflow-level concern).
  - Conductor server/UI/worker fleet as our state store, trace store or dashboard; `Task Update API`; A2A protocol
    for internal agents (Defer for external agents only).
- **Defer:**
  - `WAITING` → step `COMPLETED` + resume-by-`executionId` if a flow needs the parent to do other work or a
    `HUMAN` step while the child is parked (our first slice keeps the parent parked natively on the child run;
    approval is inside the agent run).
  - Parallel agent steps via fork/join, multi-agent strategies, A2A boundary, per-task concurrency/rate limits
    (workstream F), sub-workflow-as-tool.

---

## 4. Windmill — suspend/approval steps, timeouts, retries

**Sources:** [Suspend & Approval / Prompts](https://www.windmill.dev/docs/flows/flow_approval) ·
[Retries](https://www.windmill.dev/docs/flows/retries) ·
[Custom timeout for steps and flows](https://www.windmill.dev/docs/flows/custom_timeout) ·
[Error handling](https://www.windmill.dev/docs/flows/error_handling) ·
[release v1.917.0](https://github.com/windmill-labs/windmill/releases/tag/v1.917.0) ·
[LICENSE](https://github.com/windmill-labs/windmill/blob/v1.917.0/LICENSE) ·
[`flow_status.rs`](https://github.com/windmill-labs/windmill/blob/v1.917.0/backend/windmill-queue/src/flow_status.rs).

Windmill is **AGPLv3 + proprietary enterprise** code: read as a behaviour reference only. No code may be copied.

### Patterns

- **Approval is a step with `Suspend until approval/resume`.** A normal script step with suspend enabled pauses the
  flow until approved through the resume endpoints or the approval page. Suspended flows consume no worker
  (docs: "the flow will remain suspended"; run state is persisted in the job status row; `flow_status.rs` reads/writes
  `v2_job_status.flow_status` under the row lock, with parallel modules tracked in `flow_jobs`).
- **Three URLs from `wmill.getResumeUrls()`**, with different authority: `approvalPage` (human page; enforces
  sign-in, required groups, self-approval disabled; shows the request and the closed state after a decision),
  `resume` and `cancel` (API capability URLs — **possession of the URL is the authorization**). The docs explicitly
  warn: send `approvalPage` to people; capability URLs are for programmatic use; when permissions are set, return
  only `approvalPage` from the step because the step result is visible to anyone who can view the run.
- **Multiple approvals / quorum.** `required_events` sets how many approval events are needed; the flow stays
  suspended until the **exact** number is received; with fewer it stays suspended indefinitely unless a timeout is
  configured. Events can be cancels or a preset number of approvals.
- **Flow-level pre-approvals.** `flowLevel: true` resume URLs create an approval stored at flow level and matched
  when the worker checks resumes at any subsequent suspend step (request approval early, satisfy a later gate).
- **Timeout / continue-on-disapproval.** The approval step can have a custom timeout that fails the flow if no
  approval arrives. "Continue on disapproval/timeout" instead passes an error object to the next step with `name`
  `SuspendedDisapproved` or `SuspendedTimedOut` (so a `branchone` can handle both); a deny reason is available as
  `resume.error.reason` (and sent in the cancel URL body). Denial can be given with an optional reason; the audit log
  records it in the Enterprise edition.
- **Deny/approve payload.** The approval can carry an arbitrary schema form (Cloud/Enterprise) whose values are
  `resume["arg"]`/`resume` in the next step; the decision payload becomes the resume value.
- **Flow timeout is authoritative.** A flow timeout is counted from run start and **includes sleeps and approval
  waits**; when reached it cancels running steps, runs the error handler if any, and ends the run as cancelled by
  `timeout` **even if the error handler returns `recover: true`**; a pending approval is abandoned **even with
  continue-on-disapproval set** (up to ~10 s after the deadline). A step timeout counts only the script's own run
  time; a flow running as a subflow gets its own timeout (a timeout on the calling step replaces it) and a subflow
  timeout fails the calling step.
- **Retries and error handler.** Steps can retry with a delay and max attempts; an error handler step runs on error
  and receives the errored step's result (with `error`); early stop/break predicates can halt a flow.
- **Approval page as UI state.** The approval page shows "Approved"/"Rejected" after a decision and, opened after the
  run moved on, shows it closed; the page keeps the step's skin and who requested it.

### Edge cases discovered

- A capability URL is a bearer token: forwarding/leaking it approves/denies without identity checks; self-approval is
  only prevented when the permissioned page is used.
- Fewer than `required_events` approvals → indefinite suspension (no implicit timeout); what happens to extra or
  duplicate approvals is **not specified** in the docs (unverified).
- Flow timeout overrides continue-on-disapproval and abandons a pending approval; a step timeout does not.
- A denial delivered through the continue path is an ordinary error-shaped value (`SuspendedDisapproved`) that
  downstream steps must distinguish from an approval.
- Approval links opened after the run has moved on must show a closed/terminal state, not act again.
- Subflow timeout semantics differ from an ordinary step timeout.
- Error handler "recover" cannot override a flow timeout.

### Adopt / Reject / Defer for Noname D

- **Adopt:** approval timeout is a first-class, explicit outcome with a distinguishable reason (`denied` vs
  `timed_out`), and a configured option to continue via a catch/denial branch; pending approval must not hold a
  worker/tick; flow/step cancellation must abandon a pending approval and cancel the child; deny reason carried on
  the approval row and surfaced to the agent loop and parent step; audit who/when/why; permissioned review UI
  (our `canReviewAgentTask` path) rather than capability URLs; "exact number of approvals" only as explicit policy.
- **Reject:** Windmill runtime/engine/flow status store/worker/UI (AGPL); capability-URL approvals (possession is
  not authority; our approval decisions are permissioned and audited on `agent_approvals`); approval forms, Slack/
  Teams helpers, approver home, enterprise audit-log behaviour; script-step authoring model; copying any AGPL or
  `ee` source.
- **Defer:** multi-approver quorum (`required_events > 1`); flow-level pre-approvals; approval-page skins/forms;
  Slack/Teams notification helpers (we have the existing review UI and notifications through our own domain).

---

## 5. Inngest — `step.invoke`, `waitForEvent`/`waitForSignal`, flow control, idempotency

**Sources:** [step.invoke](https://www.inngest.com/docs/reference/typescript/v4/functions/step-invoke) ·
[step.waitForEvent](https://www.inngest.com/docs/reference/typescript/v4/functions/step-wait-for-event) ·
[step.waitForSignal](https://www.inngest.com/docs/reference/typescript/v4/functions/step-wait-for-signal) ·
[step.run](https://www.inngest.com/docs/reference/typescript/v4/functions/step-run) ·
[cancelOn](https://www.inngest.com/docs/reference/typescript/v4/functions/cancel-on) ·
[handling failures](https://www.inngest.com/docs/reference/typescript/v4/functions/handling-failures) ·
[concurrency](https://www.inngest.com/docs/reference/typescript/v4/functions/concurrency) ·
[rate limit](https://www.inngest.com/docs/reference/typescript/v4/functions/rate-limit) ·
[debounce](https://www.inngest.com/docs/reference/typescript/v4/functions/debounce) ·
[singleton](https://www.inngest.com/docs/reference/typescript/v4/functions/singleton) ·
[run priority](https://www.inngest.com/docs/reference/typescript/v4/functions/run-priority) ·
[extended traces](https://www.inngest.com/docs/reference/typescript/v4/extended-traces) ·
[send events](https://www.inngest.com/docs/reference/typescript/v4/events/send) ·
[HITL](https://www.inngest.com/docs/durable-execution/durable-agents/human-in-the-loop) ·
[sub-agent delegation](https://www.inngest.com/docs/durable-execution/durable-agents/sub-agent-delegation) ·
[release 4.28.1](https://github.com/inngest/inngest-js/releases/tag/inngest%404.28.1) ·
[package.json](https://github.com/inngest/inngest-js/blob/main/packages/inngest/package.json) ·
[server LICENSE](https://github.com/inngest/inngest/blob/main/LICENSE.md).

Inngest server is **SSPL**; the SDK licence could not be confirmed from the repo root. Reference only; no reuse.

### Patterns

- **`step.invoke(id, { function, data, timeout })` = synchronous child run.** Invoked function executes as a **brand
  new run** with its own retries and configuration; Inngest fulfils the step when an `inngest/function.finished` event
  arrives. Default timeout **1 year**. If the invoked function fails after its retries, is not found, is rate-limited
  or is debounced away, or the timeout is reached, the step throws a **`NonRetriableError`** "to combat compounding
  retries" (chains of invokes would otherwise multiply attempts: `retryCount^n`). **The invoked function keeps running
  if the step times out.** Return values are JSON-serialised.
- **Sync vs async delegation.** Sync (`step.invoke`): parent blocks, result is the tool output; child failures
  propagate to the parent and can be caught so the parent model can adapt. Async (`step.sendEvent`): parent continues
  immediately; result delivered by callback/webhook or a result event handled by a separate function. Recursion is
  prevented by giving sub-agents a **restricted tool set without delegation tools** plus a hard iteration cap; task
  descriptions must be self-contained.
- **Approval via event/signal wait.** `step.waitForEvent(id, { event, match|if, timeout })` suspends (no compute)
  and resumes on a matching event; timeout yields `null`; multiple pending approvals correlate by their own IDs
  (`match: "data.invoiceId"` / `if: "async.data.approvalId == event.data.approvalId"`). `step.waitForSignal(id,
  { signal, timeout })` waits for a unique signal; **by default duplicate signals fail the function**, and a
  replace mode makes the newest signal replace another run's signal (the replaced run does not resume and times out
  instead); timeout yields `undefined`. Events sent with `inngest.send({ id })` deduplicate triggers: **only the
  first event with a given `id` triggers runs**.
- **HITL recipe.** Draft → `step.run("request-approval")` → `step.waitForEvent("wait-for-approval", { match:
  "data.approvalId", timeout })` → handle approved / rejected / timed out (null). Approval response events carry
  `approvalId`, `approved`, `respondedBy`, `reason`. Chained gates are separate durable waits. Timeout strategies:
  auto-reject, auto-approve, escalate (notify + wait again), retry notification. For tool loops, a unique
  `approvalId = {taskId}-{iteration}-{tool}`; a rejected/timeout tool result is fed back to the model as a tool
  message and the loop continues.
- **Cancellation and failures.** `step.run` has its own retry counter per step (retry config applies per step, not
  per function); `onFailure` is a separate function fed by `inngest/function.failed` after final failure;
  `cancelOn` cancels a run on a matching event **between steps** (an in-flight `step.run` finishes first).
- **Flow control (workstream F boundary; only the agent-step-relevant bits).** `concurrency` limits concurrent
  **steps**, not runs (sleeping/waiting/paused runs do not count), with `key` + `scope` (`fn` default, `env`,
  `account`); `rateLimit` skips excess runs; `debounce` delays/reschedules and uses the last event; `singleton`
  `skip` or `cancel` an existing run; `priority` expression. A child invoked function has its own configuration,
  distinct from the invoker's. For D: a child skipped by rate limit/debounce (or otherwise not run) makes the invoke
  step fail non-retriably — the parent must treat that as a terminal child outcome, not retry the invoke.
- **Traces.** `extendedTracesMiddleware` / `@inngest/otel` export OpenTelemetry spans from functions (step timing,
  model calls, instrumented libs); it attaches to the process's single OTel provider and can extend an existing one;
  AI metadata extraction is separate. The Inngest Traces backend is a dashboard (not to be taken).
- **Idempotency.** Step IDs memoise state across retries and across function versions; duplicate event `id`s trigger
  once; `step.invoke` step ID is used to track invocation state across versions.

### Edge cases discovered

- `step.invoke` timeout leaves the child running (orphan/late completion) and throws `NonRetriableError` to the
  parent; default timeout is one year.
- Child retries happen inside the child run; parent invoke failure is non-retriable by default to avoid compounding
  retries. Rate-limited/debounced/not-found children fail the step non-retriably.
- Duplicate signal → fails the function by default; `replace` silently supersedes another run's pending signal.
- `waitForEvent` timeout returns `null`, which is indistinguishable from a matched event with no data unless the
  handler checks; a losing `waitForEvent` in a parallel race is not cancelled and keeps the run active until its
  timeout.
- `cancelOn` only cancels between steps; a running step completes.
- Event `id` dedup applies to triggers; it is not a general decision store.
- Step ID collisions/memoisation can return an older result when definitions change.
- Concurrency counts active steps, not parked/waiting runs.

### Adopt / Reject / Defer for Noname D

- **Adopt:** stable child idempotency from `(workflowRunId, stepId)` and a decision key from `approvalId`; **do not
  retry (and never duplicate) a started agent child from the parent step** — the child owns its internal retries, and
  a failed child is a terminal step outcome (catchable), matching `NonRetriableError` to avoid `retryCount^n` spend;
  distinguish invoke failure classes (not found / quota-skipped / timeout / child failed) as typed parent-step
  failures; a timeout is explicit and distinguishable, and the child's late completion cannot advance the parent
  twice; approval correlation by stable ID with timeout → explicit timeout outcome; duplicate signal/decision is
  rejected or a no-op; rejection/timeout is a normal outcome with a reason surfaced to the model; sub-agent guard =
  profile/allowlist ∩ parent grant plus hard depth/iteration caps (replaces "restricted tool set"); quota-skipped
  child = terminal step failure; single OTel-compatible trace propagation across async wake.
- **Reject:** Inngest server/SDK/runtime, step-memoisation store, event bus, flow-control schedulers (concurrency/
  rate-limit/debounce/singleton/priority), dashboard and Extended Traces backend; one-year default timeout;
  `waitForEvent`/`waitForSignal` as our approval store (we have `agent_approvals`); replace-style signal semantics
  (dropping an earlier run's pending decision); `onFailure` as a separate function; CEL expressions.
- **Defer:** async fire-and-forget delegation (event + callback) — first slice's `agent` step is sync-wait (parent
  parks); auto-approve/escalate helper policies; debounce/singleton around approvals or sub-agent starts; CEL-style
  match expressions (our declarative conditions cover it).

---

## 6. What D should implement (derived contract)

Mapping to the existing engine (all paths are repo-relative; line numbers from the `9a52a03d` tree):

- Existing `workflow` step machinery to **reuse, not duplicate**: link lookup/creation in facts and
  `findChildRun(orgId, parentRunId, parentStepId)` (`ports.ts:323–328`; `service.ts:593–646`); exactly-once
  child→parent settle with `claimRun` CAS and link validation (`settleParentOf`, `service.ts:656–679`); descendant
  cancellation (`cancelDescendants`, `service.ts:688–706`); `advanceAndView(..., { resume: { reason: "child" } })`
  (`service.ts:716–761`); recovery sweep for stranded parents; `backlog.parkedOnChild`; `claimDueRuns` per-tenant
  cap; tests `subworkflow-park.test.ts` and `cancel-race.test.ts`.
- Existing agent approval machinery to **park on, not duplicate**: `agent_tasks.status = awaiting_approval`
  (`schema.ts:27–29`), one decision per `(taskId, tool)` with upsert replacing a correction
  (`schema.ts:169–195`; `adapters/postgres.ts:219–243`), `parkForApproval` (`postgres.ts:190–200`),
  `resumeFromApproval` CAS only from `awaiting_approval` → `pending` returning the row only when the transition
  happened (`postgres.ts:202–217`), approval route validates actor/permission, records the decision, resumes only
  when no guarded tool is still blocked, and re-enqueues only on the CAS win (`http/routes/tasks.ts:325–379`);
  rejection path (`tasks.ts:381+`); worker preserves the parked status (`worker.ts:340–343`).

### D1 — Agent-as-step contract

- New step kind `agent` in `document.ts` (inputs: `agentType`, `input` prompt/data ref, optional output mapping and
  timeout; result `{ runId, output, draftIds }`). The workflow runner **never** calls the model gateway; it
  delegates to the agent runtime.
- Step execution: validate agent type/agent is allowed → find-or-create child by `(parentRunId, stepId)` → reserve
  budget from the parent envelope → create/link child run + agent task (tree fields, grant snapshot, trace context) →
  persist link in parent facts → park parent (`waiting`, link `{ kind: "agent", childRunId, deadlineAt?, ... }`,
  deadline only for step timeout; no polling interval) → return. On child terminal: push wake (below) advances the
  parent once with the mapped result. `facts` hold references (`childRunId`, output summary, `draftIds`), never
  transcripts.
- Sync vs async: first slice is **sync-wait** for the parent (native park, no holding a tick/worker). Fire-and-forget
  delegation and parallel agent steps are deferred (`fork/join` deferred in the plan).
- The parent's visible wait reason (`running` vs `awaiting_approval` vs `cancelling`) is derived from the child run;
  do not store a second copy.
- Do **not** mirror the nested-workflow rule that a retried `workflow` step starts a fresh child after that child
  failed (`subworkflow-park.test.ts`, "keeps a retried call starting a fresh child after the child failed") — for
  `agent` that would re-spend tokens. Retries before a child exists reuse/re-drive the same child; retries after a
  terminal child require an explicit opt-in attempt and a fresh budget reservation.

### D2 — Find-or-create on retry/crash

- Identity: `(orgId, parentRunId, stepId)` → one child; stable `idempotencyKey` derived from it (Temporal Workflow
  ID / Conductor `idempotencyKey` / Inngest step ID analogy). Link persisted in parent facts **before** returning
  from the step; `findChildRun` on retry returns the existing child; a `pending` child from a crash before its first
  tick is claimed and driven (same guard as `runSubWorkflow`, `service.ts:600–618`); a non-terminal child re-parks
  the parent; a terminal child is handled by settle/resume.
- Crash after the child's terminal write and before the parent write: the push is replayed and the recovery sweep
  settles the parent; `claimRun` (`status='waiting'`) is the exactly-once CAS; link validation (`childRunId` match)
  prevents settling on a foreign child.
- Budget reservation is keyed to the child run and only created once; usage is read from the child run/gateway
  ledger, never re-applied by a retry; a second create attempt must find the reservation by child/step key or be
  impossible because child creation and reservation are in one transaction/one creation path.
- Missing acknowledgement = unknown: after a wake or a timeout, re-read the child and (if needed) the approval row
  before deciding; never infer "not created" / "not finished" from a lost event.

### D3 — Approval / deny / timeout / cancel

- Truth remains `agent_approvals` (one row per `(taskId, tool)`, later decision = correction) and the existing
  review UI/routes. No workflow approval table.
- **Wakes:** an approval decision wakes the parked **agent child** (existing `resumeFromApproval` CAS + enqueue; only
  the CAS winner enqueues), which continues the loop to a terminal state; the **parent** advances on child terminal
  only, so the step has one completion contract. If the product later wants the parent to act at decision time
  (e.g. a `HUMAN` step between propose and apply), that is an explicit approval/`await` step, not a dual-wake of
  `agent`.
- Duplicate/late decision: duplicate `PUT /tasks/:id/tool-approvals` upserts the same row; `resumeFromApproval`
  returns null when the task is no longer `awaiting_approval` → no second enqueue; a late approval after completion
  or cancellation cannot revive the task (CAS predicate) and produces no parent advance. A wake replay for an
  already-settled parent is a no-op under `claimRun`.
- Rejection: recorded as `decision: rejected` with reason; the child resumes and the existing loop feeds the
  rejection/blocked-tool outcome back (or fails with that reason); the parent receives the child's terminal outcome
  and reason. Cancel: parent cancel → `cancelDescendants` must include agent children and call the agent cancel path
  (kill/cancel checked at the next step boundary; in-flight model call may complete); an approval-parked child is
  cancelled and its later approval is refused by CAS. Step/flow timeout: default **deny/fail** the child at the
  deadline (explicit, distinguishable `agent_approval_timeout`/`agent_timeout`); if a continue-on-denial branch is
  configured, the parent catch/branch receives `{ outcome: "denied" | "timed_out", reason }` (Windmill pattern).
  Never auto-approve unless a flow explicitly configures it.
- Decision validation before waking: task id belongs to the linked child run, tool is guarded, actor is permitted
  (`canReviewAgentTask`), decision is one of `approved | rejected`; the wake carries `(parentRunId, stepId,
  childRunId, approvalId, decision)` but the handler re-reads the row.

### D4 — Authority and budget passing

- Child created through the single pre-step creation path (workstream A): grant = parent grant ∩ agent catalogue ∩
  user permissions ∩ channel exposure, snapshotted on the run; actor is the delegating actor; org/user never change
  across the tree; depth cap enforced (agent step depth 1; `callAgent` depth/default 1).
- **Narrow-only rule** (Conductor: "anything that widens reach is definition-only"): workflow input, prompt or
  parent cannot add capabilities/tools/sub-agents; run-level parameters may only reduce limits (timeout, budget
  reservation, model/token cap within policy). Revocation/kill-switch re-checked at each tool call and step boundary.
- Budget: reserve before creating the child from the parent envelope's available amount (`UPDATE … WHERE available
  >= amount`); child envelope's `parentEnvelopeId`; consume from the gateway's actual usage per call; release unused
  reservation on completion/failure/cancel exactly once; a reused child never re-reserves; a failed reservation
  fails the step before any child exists. A child cannot reserve beyond parent remaining (workstream A tests).
- Agent-definition limits (`max_turns`, per-run timeout, cost/token cap) are enforced inside the child; the step
  timeout is the parent-side bound. Both are recorded on the run/trace.

### D5 — Trace propagation

- One `TraceContext { traceId, spanId, parentSpanId, runId, rootRunId, parentRunId }`. The workflow step owns a span
  whose parent is the run span; the child's root span's parent is the step span (Temporal parent→child spans;
  Inngest OTel; Conductor visible boundary for remote A2A). Keep the same `traceId` across park and wake; the wake
  event/outbox payload carries the trace context (or the child terminal event is the carrier) so the resumed parent
  step continues the same trace.
- Spans around real execution: `run → step → model call → tool call → approval`. Approval decision span links to
  `approvalId` and the tool call span; spans carry waiting vs active time so permission/approval latency is visible.
- Workflow facts/events store only `traceId`/`spanId` references; the trace store owns detail; OTel export is a layer
  (not a second schema). Remote/external agents: boundary span at the step; child internals stay with that
  service, linked by its trace context if it returns one.

### D6 — Failure semantics

| Child outcome | Parent step / run |
|---|---|
| `completed` | Step completes; apply output mapping; facts `{ runId, output, draftIds }`; parent continues. |
| `failed` (after child's own retries) | Step fails with typed error (`agent_failed`, child `runId`, reason/finish reason); parent fails unless a catch branch handles it; **no automatic re-run of the child**; explicit retry starts a new attempt (new child + new reservation). |
| `cancelled` | Mirror nested `workflow` rule: cancelled child → parent cancelled (`settleParentOf`); record `child_cancelled`; a parent-initiated cancel keeps the parent cancelled. |
| step/flow timeout | Mark step timed out; cancel child best-effort (record whether cancellation was confirmed); step fails `agent_timeout` (catchable); late child terminal cannot advance the parent. |
| approval rejected | Child outcome (`rejected` / blocked tool) determines parent; reason preserved. |
| approval timed out | Default deny/fail with `agent_approval_timeout` (catchable); optional configured continue-on-denial outcome. |
| budget exhausted / kill switch | Child stops at a step boundary with `budget_exhausted`/`killed`; parent step fails with that typed reason; no new child on retry until budget/kill state allows. |
| crash in child worker | Agent worker lease/retry owns it; parent remains parked; no duplicate child. |
| crash between child terminal + parent wake | Recovery sweep settles parent once; duplicate wake is a no-op. |
| lost wake / unknown ack | Re-read child; if terminal, settle; if non-terminal, keep parked; never create a second child or assume failure. |
| parent cancelled while child runs/waits | Cascade cancel to child + descendants; late approval/wake is refused; parent stays cancelled (`cancelRun` CAS). |

Per-step retries: only dispatch/pre-child failures (claim/creation) may retry automatically; a started child is not
re-dispatched. The agent child owns model/tool retries and budget-aware stop.

### D7 — Wake mechanism

- **Explicit push, not polling.** Child terminal transition calls the workflow service's explicit resume hook
  (settle/advance), which claims the parked parent with `claimRun` (`status='waiting'`) and advances it once. If the
  child terminal write and the wake can be separated, write an outbox/wake intent in the same transaction or use the
  existing event queue, and make the consumer idempotent; the workflow recovery sweep remains the safety net for a
  lost wake (existing stranded-parent sweep + `findChildRun`/link), never the primary mechanism. No `pollIntervalSeconds`
  in the agent step.
- **Approval wake targets the child** (`resumeFromApproval` CAS + enqueue, existing route). Duplicate wake safety:
  parent settle is guarded by the `claimRun` CAS; wake handlers validate `childRunId` against the link; approval wake
  is guarded by the approval row `(taskId, tool, decision)` and the resume CAS; optional wake idempotency key
  `agent:{childRunId}:{terminalStatus}` / `approval:{approvalId}:{decision}` if an outbox dedup key is needed.
- **Observability:** metrics for child-terminal→parent-advance latency (p50/p95), wake duplicates suppressed,
  approval-decision→child-resume latency, parked-on-agent backlog, approval age. The existing `backlog` view should
  count agent-parked parents separately from deadline-due runs and child-workflow-parked runs.

### D8 — What NOT to take (deduplication guardrails)

- **State stores/checkpointers:** LangGraph checkpointer/thread state, Temporal event history/visibility,
  Conductor `v2_job_status`/task store, Windmill flow status, Inngest step memoisation/event bus. Only
  `workflow_runs`, agent tasks and workload tables own state; `workflow_runs.facts` hold references only.
- **Approval models:** Conductor Task Update API, Windmill approval pages/URLs/forms/quorum tables, Inngest
  `waitForEvent`/`waitForSignal` state, LangGraph interrupt state. One `agent_approvals` row + existing review UI.
- **Wake/pollers:** Conductor `pollIntervalSeconds`, polling patterns, workflow-status polling, sweep-as-primary.
  One explicit resume hook; sweep is a recovery net.
- **Trace stores/dashboards:** LangSmith, Temporal Web UI, Conductor UI/audit, Windmill runs UI, Inngest Traces.
  One org-scoped trace store; workflow events reference trace IDs.
- **Queues/flow control:** Inngest concurrency/rate-limit/debounce/singleton/priority, Temporal task queues,
  Conductor task domains/polling workers, Windmill workers. Workstream F's shared limiter/policy stays the only
  quota mechanism.
- **Agent execution inside the workflow engine:** compiled agent graphs (Conductor), `step.run` loops that call
  models (Inngest), graph nodes with model calls (LangGraph), script steps doing approval waits (Windmill). The
  workflow runner never runs the loop; it delegates to the agent runtime.
- **Runtime-generated workflows:** planner-produced inline definitions (Conductor `SUB_WORKFLOW` dynamic), open-ended
  networks; out of scope per plan.

### Compact adopt/reject table

| Pattern | Best source | D decision | Where in D |
|---|---|---|---|
| Resume/decision is acknowledgement; durable record is truth | LangGraph | Adopt | D3 wake handler re-reads `agent_approvals` + child; D2 re-read on unknown |
| Stable key `(parentRunId, stepId)` find-or-create; `USE_EXISTING` | Temporal, Conductor, Inngest | Adopt | D2 `findChildRun`/`decideChildRun`; `idempotencyKey` auto but stable |
| Dedup decision/wake by ID (`approvalId`); app-level key for signals | Temporal, Inngest | Adopt | D3/D7 approval route CAS + `claimRun`; wake key optional |
| Duplicate completion rejected by state-machine CAS | Conductor, local code | Adopt | `resumeFromApproval` CAS; parent settle CAS |
| At-least-once + durable idempotency key before side effect | LangGraph, Conductor, Temporal | Adopt | D2 reserve-before-create; usage only from gateway |
| No parent retry of a started child; child owns retries | Inngest, Temporal | Adopt | D6 step retry only pre-child; explicit attempt opt-in |
| Child failure → parent step failure/catch; timeout distinct | Conductor, Inngest, Temporal | Adopt | D6 typed errors + catch branch |
| Cancel propagates parent → child/descendants; late wake refused | Temporal, Conductor | Adopt | D3/D6 `cancelDescendants` extended; CAS refuse |
| Human approval is a durable pause, no compute while waiting | Conductor, Windmill, Inngest | Adopt | parent `waiting` on child; child task parks |
| Approval timeout is explicit policy (deny default, optional continue) | Windmill, Inngest | Adopt | D3 step/approval timeout, catchable outcome |
| Narrow-only run overrides; settings that widen are definition-only | Conductor | Adopt | D4 grant/limit rules |
| Parent→child trace via context carrier, one trace ID | Temporal, Inngest | Adopt | D5 step span → child root; wake carrier |
| Sweep/polling as primary wake | Conductor AGENT, workflow status | **Reject** | D7 explicit push + sweep recovery only |
| Engine-owned approval API/URLs | Conductor, Windmill | **Reject** | keep `agent_approvals` + review UI |
| Engine checkpointers/state stores/dashboards/trace UIs | all | **Reject** | plan dedup rules; §D8 |
| WAITING→COMPLETED+resume-by-executionId handoff | Conductor | **Defer** | only if a flow needs parent work during approval |
| Fork/join parallel agent steps | Conductor | **Defer** | plan defers fork/join; worker queue instead |
| Quorum approvals / pre-approvals | Windmill | **Defer** | extend approval policy if product needs |
| Async fire-and-forget delegation + callback | Inngest | **Defer** | first slice sync-wait; `callAgent` later |

---

## 7. Named tests to write in Noname

Grouped by file; names are behaviour sentences in the style of `subworkflow-park.test.ts`. Each should be runnable
against the durable store (and the memory store where the existing suite does).

**`agent-step-park.test.ts` (mirror `subworkflow-park.test.ts`)**

1. `parks the parent on the agent child with an explicit link and no deadline to poll`
2. `starts exactly one agent child for (parentRunId, stepId) across a retried dispatch`
3. `reuses the existing child after a crash before its first tick and claims it`
4. `does not create a second child when a retried step finds a terminal child; the retry fails with the child's reason`
5. `starts a fresh child only when the step retry is explicitly opted in, with a new attempt key and new reservation`
6. `continues the parent exactly once when the agent child completes`
7. `fails the parent with the child's reason when the agent child fails`
8. `cancels the parent when the agent child is cancelled, and cancels the agent child when the parent is`
9. `cancels agent descendants through a two-level parent→agent→agent chain`
10. `advances the parent once when an agent completion wake and a deadline sweep race`
11. `recovers a crash between the child's terminal write and the parent advance, advancing once`
12. `refuses a manual resume while the agent child is not terminal, and never starts a second child`
13. `settles the parent on a manual resume when the agent child is already terminal`
14. `fails a parent whose saved agent link points at another run's child`
15. `fails a parent whose agent child link is unreadable, without starting a second child`
16. `times out a parked agent step at its deadline, cancels the child best-effort, and fails the step as agent_timeout`
17. `a late child terminal after a step timeout cannot advance the parent`
18. `counts a parent parked on an agent child in the backlog without calling it due`
19. `does not apply the sub-workflow "fresh child after failure" rule to the agent step`

**`agent-step-approval.test.ts`**

20. `an approved decision resumes the parked agent child; the parent advances only when the child completes`
21. `a duplicate approval request upserts the same decision and produces one child resume, one enqueue, one advance`
22. `a late approval after the child completed or was cancelled does not revive the task or advance the parent`
23. `a rejected decision resumes the child with rejection semantics and the parent receives the terminal reason`
24. `approval timeout defaults to deny and wakes the parent with agent_approval_timeout (catchable)`
25. `continue-on-denial, when configured, forwards { outcome, reason } to the catch branch instead of failing the run`
26. `cancelling a parent whose child awaits approval cancels the child; a later approval is refused`
27. `a decision naming a tool not guarded for the linked child is refused and wakes nothing`
28. `a decision from an actor without review permission is refused and wakes nothing`
29. `the parent's derived wait reason distinguishes running from awaiting_approval without a second state row`

**`agent-step-budget-authority.test.ts`**

30. `reserves budget from the parent envelope before creating the child and releases unused reservation once on completion`
31. `releases reservation once on child failure, cancellation and timeout (no double release)`
32. `does not reserve again when a retried dispatch reuses the existing child`
33. `refuses to create the child when the parent envelope cannot cover the reservation (no orphan child)`
34. `rejects a workflow input/prompt that tries to add tools, agents or capabilities beyond the parent grant`
35. `child grant = parent ∩ agent catalogue ∩ user permissions ∩ channel; cannot widen; revocation stops the next tool call`
36. `kill switch between steps stops a running child without settling the parent early`
37. `refuses a cross-org parent/child link before creating the child; old runs without authority fail closed`

**`agent-step-trace.test.ts`**

38. `the child root span's parent is the workflow step span and shares one trace id across park and wake`
39. `the terminal wake continues the same trace; the resumed parent step does not start a new trace`
40. `approval decision span links approvalId to the tool call span and records decision latency`
41. `workflow facts and events contain trace references only, never transcripts or spans`
42. `a remote/external agent exposes only a boundary span at the step and keeps its internals out of our trace store`

**`agent-step-wake.test.ts`**

43. `the agent completion handler calls the explicit resume hook; no polling occurs while parked`
44. `calling the resume hook twice advances the parent once`
45. `a wake with a mismatched childRunId or stepId is ignored and cannot settle the parent`
46. `a lost wake is recovered by the stranded-parent sweep (sweep is the net, not the primary path)`
47. `wake latency is recorded from child-terminal timestamp to parent-advance timestamp`

**`agent-step-contract.test.ts` (architecture/contract)**

48. `the workflow runner never imports or invokes the model gateway for an agent step`
49. `a definition with an agent step is rejected if the agent type is unknown or the step lacks input`
50. `result mapping produces { runId, output, draftIds } and facts stay under the reference payload budget`
51. `published definitions pin the agent step shape; editing the workflow does not change a parked run's step`
52. `existing nested-workflow, wait/await and retry/catch tests are unchanged (no regression in shared park/settle code)`

---

## 8. Gaps and unverified claims

- **LangGraph:** duplicate-resume/double-`Command` behaviour is not specified in the docs; subgraph details come
  from the interrupts page, not from a source trace; LangGraph.js (`@langchain/langgraph`) version/parity was not
  checked (R1 owns JS loops); `response_schema` requires `>=1.2.12`; LangGraph tracing is LangSmith-oriented and was
  not researched as a trace-store design (deliberately out of scope).
- **Temporal:** TS SDK `v1.28.0` licence and docs code samples were not fetched; server licence verified.
  Signal-dedup guidance is doc-stated ("implement in Workflow code"); Update-With-Start non-atomic and
  `NOT_FOUND`/`Unhandled Command` edges are from the 2026-12-18 page. Retry-policy page gives default activity retry
  settings; per-SDK defaults were not independently checked.
- **Conductor:** several behaviours are doc claims, not source-verified: duplicate Task Update rejection, the exact
  `AGENT` polling/state-machine implementation, fork/join partial-failure behaviour, best-effort cancellation, and
  `maxDurationSeconds`/`maxPollFailures` semantics. `TaskDef.java`/`TaskType.java` verified the defaults/fields
  cited. The best-practices page and failure-semantics page give different example policies for human-approval
  timeout (`ALERT_ONLY` vs `TIME_OUT_WF`); treated as a configuration choice. The `AGENT` `WAITING`→`COMPLETED`
  mapping means a workflow author must not treat `COMPLETED` as "run finished"; a naive parent could. A2A protocol
  details were read only for the idempotent-start/status-mapping points.
- **Windmill:** docs-only for approval/resume behaviour; duplicate/extra approval-event handling and resume endpoint
  idempotency are **not** specified in the docs and were not verified in source (the resume handlers were not read;
  `flow_status.rs` was read only to confirm flow status lives in `v2_job_status` under the row lock). Licence is
  mixed AGPL/enterprise; nothing was copied. Enterprise-only features (forms, audit log, Slack/Teams helpers,
  approver home) are not available in the AGPL path.
- **Inngest:** server licence verified (SSPL-1.0 + Apache-2.0 future); JS SDK licence was not located (`/license`
  404, `package.json` v4.28.1 licence field not observed) — treat SDK as reference-only. `waitForSignal` duplicate
  handling is documented but the exact option name was not captured; `waitForEvent` duplicate-response behaviour and
  whether a decision event can resolve two waiting runs are not documented; `step.invoke` timeout is from the
  reference page (1 year default). Inngest AgentKit/AI-specific features were deliberately not covered (out of lane).
- **Local code:** read `service.ts`, `ports.ts`, `runner.ts`, `memory-store/store` via grep, `subworkflow-park.test.ts`
  names, `schema.ts` (approvals + task statuses), `adapters/postgres.ts` (park/resume/record), `http/routes/tasks.ts`
  (approval route), `worker.ts` (park guard). No local tests were run for this note; no production code changed. Line
  numbers are from the `9a52a03d` working tree and may shift.
- **Not covered by this lane:** native loop/tool semantics (R1/R2), event-triggering/triggers, fairness/flow-control
  enforcement (workstream F), Camunda/Restate, and actual scale/latency measurements.
