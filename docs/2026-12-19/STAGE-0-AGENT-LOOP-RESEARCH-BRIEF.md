# Stage 0 — agent-loop prior-art research brief

**Status:** complete (research), 2026-12-19. R1-R3 notes + synthesis written; no implementation.
**Parent plan:** [AGENTIC-RUNTIME-BUILD-PLAN.md](./AGENTIC-RUNTIME-BUILD-PLAN.md#6-unified-delivery-plan--one-workstream-per-concern)
(Stage 0). Feeds workstream **C** (model gateway + native loop) and **D** (workflow `agent` step,
wake/resume, approval, trace propagation).
**Timebox:** one focused pass per lane. Stop when C/D questions are answered; no feature-parity chase.

## Why this exists

We are about to implement our own loop and the workflow `agent` step. The OSS landscape has good,
battle-tested handling of tool loops, structured output, guardrails, interrupts and tracing. We
want those lessons in our design and — more importantly — turned into acceptance tests, without
adopting another runtime (we already own workflow runs, tasks, approvals, budgets).

**Current status:** only the workflow-engine comparison
([WORKFLOW-ENGINE-COMPARISON.md](./WORKFLOW-ENGINE-COMPARISON.md)) and the local Mastra source
audit exist. The agent-loop research below is **not done yet**. C and D implementation lanes must
not start their design from zero: they consume the synthesis doc and cite which pattern/test they
use.

## Engines to cover

- **Lane R1 — TypeScript-native loops:** Mastra (latest stable, not only 1.57.0), OpenAI Agents SDK
  (TypeScript), Vercel AI SDK, LangGraph.js.
- **Lane R2 — typed agents / structured output / multi-agent patterns:** Microsoft Agent Framework,
  PydanticAI, AutoGen/AG2, CrewAI, LlamaIndex Workflows, Google ADK. Only patterns relevant to our
  scope; open networks/debate are out of scope.
- **Lane R3 — workflow-integrated agent step / HITL / wake:** LangGraph `interrupt`/resume,
  Temporal signals + timers, Conductor human tasks / fork-join, Windmill approval steps, Inngest
  flow control. Focus on D only: agent step semantics, wake/resume, approval association, trace
  and budget propagation.

For each engine: record the exact version/commit read, licence, date, and primary links (official
docs and source files). Verify claims in source where the docs are vague. Do not rely on AI
summaries or comparison blog posts. Never copy code into our repo; extract behaviours and cite the
source file/line.

## Questions C must answer (native loop + model gateway)

1. Loop contract: how does one iteration work — model call, tool-call extraction, executing
   possibly multiple calls (parallel?) in one turn, appending tool results, next iteration.
2. Tool errors and refusals: what happens on invalid arguments, unknown tool, tool throws, tool
   returns error — feed back to model, stop, retry? What does our trace record?
3. Stop conditions: max steps/turns, explicit stop, finish reasons, cancellation; how is a
   stopped/budget-exhausted run represented.
4. Usage accounting: where token in/out come from, aggregation across steps, provider differences;
   how to charge the budget envelope per model call.
5. Structured output: validated final output, retry policy when validation fails, distinction
   between model output and deterministic schema validation.
6. Message handling: system prompt, history/tool-result serialisation, truncation/limits;
   provider message-role differences (OpenAI vs Anthropic), tool call id mapping.
7. Guardrails / hooks: where pre/post model and pre/post tool hooks sit in the loop — the points
   our budget, kill-switch, approval and trace code plug into.
8. Retries/backoff for 429/5xx and how retries avoid double-charging / duplicate tool effects.
9. Tool definition shape: JSON schema/Zod validation, description/version, execute context;
   what we should fix in our capability-derived tool adapter.
10. Provider gateway: credential/model resolution, provider-specific request/response mapping,
    fallbacks; what is worth owning vs delegating to official provider SDKs.

## Questions D must answer (workflow `agent` step + wake + approval + trace)

1. Agent-as-step contract: input/output, how a step starts a child run, parks, and wakes parent;
   sync vs async, completion signal vs polling.
2. Idempotency on retry/crash: how a child is found-or-created for `(workflowRunId, stepId)`,
   how usage/effects are not repeated.
3. Human approval / interrupt: how a specialist's approval request parks the parent workflow, how
   resume carries the decision, how rejection/timeout/cancel propagate.
4. Authority and budget passing: how child inherits/narrows grants and reserves budget; where
   enforcement lives.
5. Trace propagation: parent/child spans across an agent step, async continued trace, links to
   approval and tool-call spans.
6. Failure semantics: child failure/timeout/cancel — what the parent step does, retry policy,
   catch branch.
7. Wake mechanism: explicit signal/queue from child completion/approval vs sweep; latency and
   duplicate-wake safety (outbox / event).
8. What NOT to take: state stores, checkpointers, pollers, dashboards that duplicate our
   `workflow_runs` / agent tasks / trace store.

## Deliverables

Per-lane note: `docs/2026-12-19/research/<lane>.md`

```
Engine: name, version/commit, licence, runtime
Sources: primary links + files read
Patterns: what it does (with enough detail to implement our own; source references)
Edge cases discovered
Adopt / Reject / Defer for our C/D — reason
Tests to write in Noname (named cases)
```

Synthesis: `docs/2026-12-19/research/AGENT-LOOP-PATTERN-SYNTHESIS.md`

- One table: pattern → source engine(s) → adopted/rejected → exact place in C/D contract or test.
- A list of acceptance tests for the native loop and agent step (including the edge cases).
- Explicit list of things we will **not** build (engine state stores, networks, etc.).

## Definition of done

- All three notes + synthesis exist, with source links and version pins.
- C/D design/implementation lanes consume the synthesis: their task or PR cites which patterns and
  tests were used; any deviation is recorded.
- No production code changed by research lanes.

## Lane write scopes (disjoint)

- R1: `docs/2026-12-19/research/ts-agent-loops.md`
- R2: `docs/2026-12-19/research/agent-patterns-typed-multi.md`
- R3: `docs/2026-12-19/research/workflow-agent-step-patterns.md`
- Synthesis (after R1-R3): `docs/2026-12-19/research/AGENT-LOOP-PATTERN-SYNTHESIS.md`
