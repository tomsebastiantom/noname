# W-AR-C1 — model gateway and native agent loop

**Date:** 2026-12-20 (run started 2026-12-19)
**Row:** AR-C1 (workstream C, native loop + model gateway) + L73 follow-up
**Merged revision:** `e846a751` (`l72-merged`; lane `lane/L72` tip `4146cc95`, code `aabb84e7`; base `0bddecfa`); L73 follow-up merged `0e0207dd` (`l73-merged`)
**Status:** **BUILT (walk owed — live provider/shared infrastructure)** — both final delta reviews PASS; coordinator gates below.

## Delivered

- New `domains/agent/native/`: pure loop + gateway + usage/transcript/tools/trace/executor/selection. Pinned
  `ai@7.1.15`, `@ai-sdk/openai@4.0.141`, `@ai-sdk/anthropic@4.0.125` (Apache-2.0) in package.json/lockfile.
  AI SDK used only for the single-step `generateText` call (`maxRetries:0`, tools without execute, one step);
  no SDK agent loop/tool execution/state.
- ModelGateway: own credential/model resolution (Vault + env fallback, provider mismatch fails closed), model
  allowlist, usage normalisation (missing vs zero; unknown flags; cost unknown), finish/stop normalisation,
  retry single owner (408/425/429/5xx/network only; Retry-After < 60 s; backoff/jitter; per-attempt timeout vs
  deadline; attempts recorded; pre-inference 4xx/429/connect failures `reachedModel:false` and release holds,
  5xx/timeout/unknown reached failures charge reserved estimate flagged unknown), fallback targets.
- Native loop behind `AgentExecutor` for first-slice agent types (`site_builder`, `localization`; untyped when
  whole allowlist within five first-slice capabilities), selectable via env (`AGENT_NATIVE_LOOP`, default on,
  `AGENT_NATIVE_LOOP_AGENT_TYPES`, `AGENT_NATIVE_LOOP_UNTYPED`); Mastra retained fallback for other types/tools;
  rollback env off. C-1…C-11 implemented: one pure iteration/model call + validated tool batch; explicit stop
  causes; redacted model-visible tool errors vs authority aborts; atomic/parallel-read-safe batches; approval-
  aware pre-park with grant-narrowed offered tools; reserve → consume/release per provider attempt with
  execution-unique keys + stale-hold release; structured output validation + one bounded repair/`invalid_output`;
  fail-closed hooks with bounded after-iteration retry; canonical transcript + tool_call_id and signed-thinking
  round-trip; transcript char bound/marker; denied tool filter; trace spans (run/step/model_attempt/tool_call)
  with real timings/usage/refs via E1 TraceStore, closure on repair/abort/throw paths.
- Capability execution only through `invokeCapabilityForRun` with stored actor/run; framework-neutral shared
  tool-deps/guards/prompts moved out of Mastra adapter; capability generation tokens count toward run total and
  production run-ceiling budget now wired to both native/Mastra executors via composition/bootstrap.
- L73 follow-up: workflow agent children (no registeredAgentId) now get a valid AgentRunContext from taskId +
  catalogue agentType; agentSlug fallback; audit/collab identity helper; forged reserved input keys (registered
  agent id, slug, label, agentType, allowedTools, maxSteps, actionCeiling, onBehalfOf) stripped at composition
  and worker for unregistered rows, trusted marker/policy reapplied; real capability-seam tests for workflow
  children added. No fake registration row.
- Native worker/task outcomes carry stopCause/blocked reasons; diagnostics executor label fixed (`native`/`mastra`/
  `legacy`); hook/custom stop_condition fails typed; failure outcomes preserved; task domain events flush after
  CAS (D1 fix); platform/encoding guards green.

## Review

- Spec/DDD: first FAIL (budget consume overage hold leak + budget_exhausted, D1 trace double child context);
  delta FAIL (run-ceiling inert in production, encoding/BOM, retry allowlist, reachedModel always true, approval
  pre-park before grant narrowing); final delta PASS after fixes `20f0aa48`/`aabb84e7` + `4146cc95`.
- Standards: first FAIL (after-iteration retry unbounded, reservation key collision on resume, network errors not
  retried; P2/P3 span leaks, truncation, stop mapping, budget undercount, layering, etc.) → fix `20f0aa48`;
  delta FAIL (encoding/BOM, run-ceiling wiring, retry allowlist, reachedModel, approval pre-park, lower) → final
  PASS `aabb84e7`/`4146cc95`.
- L73 spec + standards PASS (after security follow-up `0fc07a5b`: forged reserved input stripping; final delta check PASS).
- Deferred/non-blocking: approval spans (agent_approvals exposes no approvalId+toolCallId), A1 envelope
  planner-only for capability generation tokens (run ceiling includes them; follow-up to reserve), provider cost
  unknown so cost envelope limits not enforced, org-level vs per-agent run-ceiling observation, live model mode
  not wired (awaiting C2), live provider/shared infrastructure walks. `D1` pre-existing workflow-child context gap
  fixed by L73.

## Coordinator evidence

| Check | Result |
|---|---|
| Lane focused / affected | native+composition+worker capabilities: 24 files/197 tests; affected 151 files pass; platform/encoding guards pass |
| `pnpm -r typecheck` on merged main | exit 0 |
| `pnpm agent:eval` | first-slice@1.1.0 passed=13 failed=0 error=0 |
| Full `pnpm test` after C1 before L73 | **1012 files passed | 24 skipped; 6915 tests passed | 108 skipped; exit 0** |
| Full `pnpm test` after L73 final | pending; see below |
| Shared Postgres/ClickHouse/live provider walk | owed — Debian host unreachable; no live provider call made |

Coordinator on final merged main `0e0207dd`: full `pnpm test` **1012 files passed | 24 skipped
(1036); 6920 tests passed | 108 skipped (7028); exit 0**; `pnpm -r typecheck` exit 0;
`pnpm agent:eval` **passed=13 failed=0 error=0**; embedded Postgres 17 walk (`run-b1.mjs`) migration
exit 0 + **44/44** run-tree/handler-wiring tests. No live provider call; shared Postgres/ClickHouse
walk still owed (Debian host unreachable).

## Not proved / environment limit

- No live provider model call was made; fixtures/fake gateway cover loop/contract. C2 parity vs Mastra awaits
  live/model gateway setup; `AGENT_NATIVE_LOOP` defaults on for the first-slice agent types, Mastra for others.
- Shared Postgres/ClickHouse unreachable; DB-gated integration tests skipped on shared infra; embedded PG
  run-tree/handler walk covers D1 authority 44/44 on prior merge (recheck if needed).
- Approval spans await a guarded toolCallId/approvalId bridge; provider cost pricing unknown; cost envelope limits
  not enforced; run-ceiling uses org policy (per-type agent runCeiling follow-up), planner token envelope only
  (pipeline tokens counted at completion/run ceiling, not reserved in A1). C2 parity/removal of Mastra not done.
