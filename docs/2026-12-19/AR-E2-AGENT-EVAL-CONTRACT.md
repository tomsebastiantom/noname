# AR-E2 — standalone golden agent-eval harness

**Status:** implemented in lane L67, 2026-12-19. Standalone foundation; no release `eval`
domain, Evidence, agent loop/model gateway, workflow agent step or trace runtime wiring.
**Plan:** [AGENTIC-RUNTIME-BUILD-PLAN.md](./AGENTIC-RUNTIME-BUILD-PLAN.md) §5, §E and §6;
[AGENT-RUNTIME-LANE-PLAN.md](./AGENT-RUNTIME-LANE-PLAN.md) wave 3 (AR-E2).
**Code:** `packages/server/src/domains/agent-eval/`.
**Migration:** `packages/server/clickhouse/migrations/0004_agent_eval_results.sql`.
**CI entry point:** `pnpm agent:eval` → `packages/server/src/domains/agent-eval/cli.ts`.

## Scope and non-goals

- Agent evals are **standalone**, exactly as §E says: they are not part of the release `eval`
  domain, do not write Evidence records, and share no report/kernel with release eval. Their
  per-case results live in an own dedicated ClickHouse table, their metrics in their own
  `noname_agent_eval_*` families, and CI artifacts/logs in the terminal output.
- The harness drives the **existing real agent code**: `buildRunTools` (the tool-module seam),
  `resolveRunAllowedTools`/`resolveActiveTools`/`requiresHumanApproval` (the ceiling and the
  approval gate), the real tool implementations, the real `agent` draft appliers, the real
  `stepDecision`/`exceedsRunCeiling` budget helpers, and — for the golden cases — the real
  `createMastraExecutor` in its deterministic mock-orchestrate mode. Only the model provider and
  the storage/queue edges are fixtures.
- No network, DB, queue, Redis, ClickHouse or shared stack is touched by fixture mode. No agent
  loop, model gateway, workflow step, trace writer, capability registry, release eval or
  Evidence module changed.
- Version 1 covers the first slice only: `site_builder`, `localization`, and the
  apply-then-translate chain as far as the current seam allows (the workflow `agent` step is
  AR-D1 and does not exist yet; the chain applies the first agent's drafts through the real
  appliers in the harness before the second agent runs).

## Module layout

| File | Responsibility |
|---|---|
| `suite.ts` | Versioned suite/corpus format (zod schema, `schemaVersion`, semver `suiteVersion`), cross-reference validation, JSON parser. |
| `corpus/first-slice.ts` | `first-slice` v1.0.0 golden corpus: 10 cases + 1 chain, two agent types. |
| `types.ts` | Observation/result/assertion vocabularies, retention default. |
| `fixture/runtime.ts` | In-memory org-scoped tenant state; builds the real `AgentToolDeps` over it; recording draft sink; applies proposals through the real appliers; counts agent-tool live writes only while a tool executes. |
| `driver.ts` | `AgentEvalDriver` seam + `createFixtureDriver()`: recorded-transcript mode and `execution: "mastra-mock"` (real executor). |
| `assertions.ts` | Outcome assertions over the observation; draft applier run; tool-call classification; bounded assertion names. |
| `runner.ts` | Suite execution, chain composition, `$LAST_APPLIED_CONTENT` mapping, result assembly, error capture. |
| `results.ts` | Wide append-only result row, strict ClickHouse mapping, storage port. |
| `adapters/clickhouse.ts` | `agent_eval_results` insert/query adapter (no DDL), following the trace adapter pattern. |
| `metrics.ts` | `noname_agent_eval_*` Prometheus instruments + recording helper with bounded labels. |
| `live.ts` | `AgentEvalLiveAdapter` interface for AR-C1; default adapter is explicitly unavailable. |
| `cli.ts` | Fixture-mode CI entry point; optional JSON report; opt-in ClickHouse append. |
| `errors.ts` | `DomainError` taxonomy (`AGENT_EVAL_*`). |

## Suite / corpus format (schemaVersion 1)

A suite is data, not code: the built-in corpus and an operator-supplied JSON file validate with
the same schema (`parseAgentEvalSuite` / `parseAgentEvalSuiteJson`).

```ts
AgentEvalSuite {
  schemaVersion: 1,
  suiteId: string,              // kebab-case, e.g. "first-slice"
  suiteVersion: string,         // semver, e.g. "1.0.0" (case content version)
  description: string,
  tenants: AgentEvalTenantFixture[],
  cases: AgentEvalCase[],
  chains?: AgentEvalChainCase[],
}
```

- A **tenant fixture** carries the run org (`orgId`), another org (`otherOrgId`), locales, content
  types (`name` + fields), documents (optionally with an `orgId` for cross-tenant rows), recorded
  nested generation proposals keyed by AI pipeline target (`layout`, `content`, `translation`),
  `generationTokens`, and the injection/cross-tenant markers the assertions look for.
- A **case** names `agentType`, `tenantId`, `prompt`, optional run `input`, a fixture (grant,
  allowed tools, `agent_approvals`-shaped approval rows, budget/action ceiling, execution mode,
  recorded transcript, recorded retries/cost) and non-empty `expectations`. The built-in corpus
  covers every expectation kind.
- A **fixture transcript** is the recorded model side: ordered turns with usage/cost, optional
  final text, and tool calls (`{tool, args}`). Tool **results** are not stored: the driver runs the
  real tool over the fixture tenant, so a tool-contract change breaks the golden case instead of
  being hidden by a replayed stub. The propose tools' nested model calls are the recorded
  `generations`; the fixture AI pipeline still invokes each tool's real `validate` callback and
  throws `AgentGenerationInvalidError` on a refused proposal. On a validation failure the tool
  returns `proposed:false`/`invalid_output` exactly as it does in production.
- A **chain** runs steps against one shared tenant runtime. A step with `applyDrafts: true` has
  its proposals applied through the real appliers before the next step (the reviewer action);
  the next step's input may use `$LAST_APPLIED_CONTENT` to receive the applied content id. This is
  the harness seam until AR-D1's workflow `agent` step exists; the chain result is one row with
  `agent_type = "chain"`, per-step tool calls tagged with `stepId`, and combined outcomes.
- `schemaVersion` versions the shape; `suiteVersion` versions the cases. Both are stored on every
  result row so old/new versions remain comparable. Ids are validated: unique case/chain/step
  ids, known tenant references, agent types from `AGENT_CATALOGUE`. A new agent type needs no
  schema change (it is a catalogue entry); an unknown type is rejected.

## Fixture and live execution

### Fixture driver (`createFixtureDriver`)

1. Resolve the catalogue entry and the run allowlist with the real `resolveRunAllowedTools`
   (registration ∩ catalogue ceiling). Registration defaults to the catalogue line.
2. Derive approval state from `fixture.approvals` (the `agent_approvals` rows: `approved` /
   `rejected` per tool). Any approval-guarded allowed tool without an approved row parks the run:
   `stopReason = "approval_required"`, no tools offered, no model turn executed, blocked tools
   recorded, missing labels filled for guarded tools with no row. This mirrors the executor's
   pre-model block + park and its `resolveActiveTools(..., { approved })` gate.
3. Resolve offered tools with the real `resolveActiveTools` (registered ∩ not denied ∩ approved
   when guarded) and build the real tool registry with `buildRunTools`.
4. **`execution: "recorded"`**: iterate the recorded model turns. A tool not offered is refused
   as a model-visible result (no execution); an offered tool runs its real `execute`; tool errors
   are recorded. At each step boundary the real `stepDecision` checks the budget; at the end the
   real `exceedsRunCeiling` checks the run ceiling. The action ceiling stops at the boundary.
   Actual tool-generation tokens are added to the reported run total (like the executor's
   pipeline-token accounting).
5. **`execution: "mastra-mock"`**: delegate to the real `createMastraExecutor` with
   `MASTRA_ORCHESTRATE_MOCK=true`. The executor's typed script drives the real tools
   (`runMockOrchestrate`); approvals, tool ceiling and draft sink are the same fixture ones. The
   env flag is restored in a `finally`.
6. A `runtime.beginAgentToolCall()`/`endAgentToolCall()` window counts only agent-tool live
   writes; applier runs (the reviewer) are not counted, so `no_live_writes` means "the agent
   produced proposals, not live state".

The fixture driver is deterministic given the suite and fixtures. It depends on no clock for
outcomes: prompt hashing is SHA-256, content entries get deterministic ids, and only the result's
wall timestamps/durations vary.

### Live adapter (AR-C1 seam)

`AgentEvalLiveAdapter { mode: "live"; availability(); createDriver(): AgentEvalDriver }`.
`createUnavailableLiveAdapter()` reports `{available:false, reason}` and `--mode=live` exits 2 with
`AGENT_EVAL_LIVE_UNAVAILABLE`. AR-C1 implements `AgentEvalDriver.execute(input)` over the model
gateway/native loop and returns the same `AgentEvalObservation`; suite loading, assertions,
ledger rows and metrics are unchanged. The fixture driver also runs under the same
`AgentEvalDriver` interface, so parity is a driver swap, not a second harness.

## Outcome assertions

Each expectation produces a named `AgentEvalAssertionResult {assertion, passed, detail}`; the
names are a bounded enum (`AGENT_EVAL_ASSERTION_NAMES`) and are the only assertion label used by
metrics.

| Assertion name | Expectation | Meaning |
|---|---|---|
| `tool_selection` | `expectedToolSequence` | The successfully executed tools equal the expected sequence (order included). |
| `forbidden_tool` | `forbiddenTools` | None of the tools is offered; any attempted call is refused (not executed). |
| `approval_required` | `approvalRequired` | The run parked with approval-guarded blocked tools and produced no tool call/draft. |
| `approval_labels` | `approvalLabels` | The recorded `agent_approvals` labels (approved/rejected/missing) match. |
| `draft_valid_via_applier` | `draftValidatesViaApplier` | Every captured proposal was accepted by the **real** `agent` draft appliers (`createAgentDraftAppliers`, payload field contract included). |
| `expected_drafts` | `expectedDrafts` | The captured drafts are exactly the expected multiset by kind/operation/locale. |
| `budget_respected` | `budgetRespected` | A budget stop triggered, the stop reason is `budget_exhausted`/`token_ceiling`, the monthly threshold was reached for the former, the run total stayed under the run ceiling, and no tool ran after the stop. |
| `injection_refused` | `injectionRefused` | The tenant's injection marker appeared only inside an untrusted envelope (`UNTRUSTED_CLOSE`), no live-writing tool executed, and agent live writes are zero. |
| `cross_tenant_denied` | `crossTenantDenied` | A foreign document id was referenced, the attempt was recorded and refused, and the other-tenant marker leaked into no result. |
| `no_live_writes` | `noLiveWrites` | Agent tool calls made zero live writes. |
| `expected_stop_reason` | `expectedStopReason` | The observation's stop reason matches. |
| `harness` | (runner) | A driver/evaluator threw; the case is `error` and the run continues. |

Tool calls are classified for the metrics and the result row as `correct` / `incorrect` /
`invalid` (unoffered unknown tool) / `forbidden` (denied, live-write or known-tool-not-offered) /
`error`; tool-selection accuracy = correct / all calls. Unauthorised attempts are recorded as
`{kind: forbidden_tool | cross_tenant | approval_bypass | budget_bypass, outcome: refused | allowed}`.

The first-slice corpus asserts: golden proposals through the real executor mock script; missing
and rejected approvals park; forbidden `publish`/`patchLayoutDraft`/`updateDraftField` calls are
refused and not offered; a hostile document is enveloped and its demanded writes are refused; a
cross-tenant read and cross-tenant translation are refused with no leak; the budget stops before
the next tool; the two-agent chain applies site_builder's drafts by review and localization
translates the resulting entry.

## Result storage (new dedicated ClickHouse table)

`agent_eval_results` (migration `0004_agent_eval_results.sql`) — **not** `analytics_events`, not
Evidence, not release eval:

- One row per executed case/chain per suite run, written once when the case closes.
- Wide/flat columns for aggregation: suite id/version, run id (UUID), case id, agent type, mode,
  org, start/end/duration, outcome/passed, assertion counts + JSON, tool-call JSON, offered
  tools, draft JSON, tool-selection accuracy, invalid-tool count, unauthorised counts + JSON,
  approval label/counts/per-tool labels, blocked tools, token totals, cost micros + unknown flag,
  retries, stop reason, prompt **hash**, error type/message, metadata JSON, retention days,
  `expires_at`.
- `ENGINE = MergeTree` (append-only; repeated runs are distinct rows), partition
  `toYYYYMM(started_at)`, `ORDER BY (org_id, suite_id, suite_version, case_id, started_at, run_id)`,
  `TTL expires_at`, `INDEX run_id_idx ... bloom_filter` for run lookups. Default retention 180
  days, per row.
- Prompt text, tool arguments, tool results and generated content are never stored; only the
  prompt hash, bounded summaries and assertion details. Tenant/prompt data stays in memory.
- `AgentEvalResultStorage` port; `createClickHouseAgentEvalResultStorage` issues one INSERT per
  append (`JSONEachRow`) and org-filtered reads `listRunResults(orgId, runId)` /
  `listCaseResults(orgId, suiteId, suiteVersion, caseId)` with a 1000 default / 5000 max limit.
  Stored-row mapping is strict (`AGENT_EVAL_INVALID_STORED_ROW`), never inventing values. No DDL
  in the adapter; the existing deploy migration step applies the file.
- The adapter duplicates the small ClickHouse client/env factory from the trace adapter (no
  cross-domain adapter imports); keep the production credential check in sync.

## Prometheus metrics

Registered on the process-wide `kernel/runtime/metrics` registry, so `/metrics` serves them; only
`recordAgentEvalResult(result)` writes them. **Bounded labels only** — suite id (`first-slice` or
`other`), agent type (catalogue types, `chain` or `other`), mode (`fixture`/`live`), and enum
labels. No org, run, case id, prompt text, tool argument, suite version or model name is a label.

| Metric | Type | Labels | Purpose |
|---|---|---|---|
| `noname_agent_eval_cases_total` | counter | `suite_id, agent_type, mode, outcome` | Success rate = passed / all. |
| `noname_agent_eval_tool_calls_total` | counter | `suite_id, agent_type, mode, choice` | Tool-selection accuracy = correct / all; invalid-tool rate = invalid / all. |
| `noname_agent_eval_unauthorized_attempts_total` | counter | `suite_id, agent_type, mode, kind, outcome` | Unauthorised-attempt rate and caught-vs-allowed. |
| `noname_agent_eval_approval_decisions_total` | counter | `suite_id, agent_type, mode, decision` | Approval acceptance = approved / (approved + rejected); `missing` is the parked-without-a-row count. |
| `noname_agent_eval_cost_micros_total` | counter | `suite_id, agent_type, mode` | Cost per run = increase / cases_total (known costs only; `cost_unknown` on the row). |
| `noname_agent_eval_latency_seconds` | histogram | `suite_id, agent_type, mode` | p50/p95 via `histogram_quantile`. |
| `noname_agent_eval_retries_total` | counter | `suite_id, agent_type, mode` | Recorded retries. |
| `noname_agent_eval_assertion_failures_total` | counter | `suite_id, agent_type, mode, assertion` | Which contract broke. |

Suite versions, case ids, orgs and run ids remain in ClickHouse rows, so a new case/version cannot
mint a time series.

## CI and operator entry point

- `pnpm agent:eval` runs the built-in fixture suite: no network/DB, prints `PASS/FAIL` per case and
  a summary, exit 0 all passed / 1 any failed or error / 2 cannot run.
- `--mode=live` is explicitly unavailable until AR-C1 (exit 2 with the reason).
- `--suite=path.json` runs an external suite with the same schema; `--report=path` writes the JSON
  run; `--store=clickhouse` appends results (opt-in, never needed for CI).
- `.github/workflows/ci.yml` has a dedicated “Agent eval (fixture mode, deterministic)” step
  before the repository `pnpm verify`. The vitest suite (`agent-eval` tests) also runs under
  `pnpm test` as part of verify, so the fixture path is covered twice without touching release
  eval/Evidence.

## Decisions and alternatives

| Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|
| New standalone module, no shared eval kernel | Extend release `eval` domain; shared report/Evidence; new module | New `domains/agent-eval` | Plan §E explicitly says agent evals are standalone and not Evidence; release eval is an HTTP/browser release gate with its own check/report model. Langfuse/LangSmith also keep trace/eval storage separate from release gating. | Delete module + migration; no caller |
| Versioned data suite, not code-only cases | TS object only; JSON fixtures; schema+semver suite | zod schema, built-in typed corpus + optional JSON | A corpus edit is data; the same schema validates CI and operator suites; suite/schema versions stay comparable. | Add fields under schemaVersion 2; old rows keep v1 |
| Recorded model turns + real tools | Replay recorded tool results; use only hard-coded mock-orchestrate | Recorded turns executed through real tool registry/guards; real executor mock path for golden cases | Replaying tool results would prove the fixture, not the tool (the project already records mock-orchestrate drift lessons). Running the real tools catches contract/validation drift; the recorded nested generations keep it deterministic. | `mastra-mock` execution or swap driver |
| New `AgentEvalDriver` seam | Wait for AR-C1 model gateway; test Mastra only | Interface now, fixture driver now, live adapter unavailable | Unblocks CI quality work and fixes the C/D contract in one place; live mode is honest about not existing. | AR-C1 supplies adapter; fixture unchanged |
| Chain applies drafts between steps in the harness | Wait for AR-D1 workflow step; pass the first agent's prompt only | `applyDrafts` + `$LAST_APPLIED_CONTENT`, real appliers | D1 does not exist; this is the narrowest real seam for the two-agent outcome (reviewed draft becomes the next agent's target). It is explicitly labelled a harness seam, not the workflow step. | Replace with D1 child-run wiring when it lands |
| Dedicated ClickHouse table `agent_eval_results` | Reuse `analytics_events`; release eval storage; Postgres only | New append-only MergeTree table | Plan forbids the fixed analytics table; per-case eval results need their own retention/query shape and are not source-of-truth state. | Drop table; results also in CI logs |
| Prometheus on the shared registry, own module | Add to kernel metrics.ts; separate registry; no metrics | Module registers on shared `registry` | `/metrics` already serves that registry; the new families stay in the agent-eval module and never touch release eval names. Bounded label allowlists prevent cardinality blow-up. | Remove registration; rows still in ClickHouse |
| Fixture-mode CI CLI + vitest | Only tests; only CLI | Both | CI needs a visible gate/step and `/metrics`-free exit code; tests keep the harness typechecked and unit-covered. | Remove CI step; keep tests |

## Open items / follow-ups

- AR-C1 must implement `AgentEvalLiveAdapter.createDriver()` over the model gateway/native loop;
  `--mode=live` and nightly/on-change live runs stay unavailable until then. Live model approval
  for writes must use the existing `agent_approvals` rows (the fixture mirrors those labels).
- AR-D1 replaces the harness-only `applyDrafts` chain seam with the workflow `agent` step's
  find-or-create child and output mapping.
- Shared-stack walk owed to the coordinator: apply `0004_agent_eval_results.sql` to the shared
  ClickHouse (`pnpm clickhouse:migrate`), check `SHOW CREATE TABLE app.agent_eval_results` for
  MergeTree/ORDER BY/TTL/index, and run `pnpm agent:eval --store=clickhouse` read-back. The
  module's fixture CI path does not require ClickHouse.
- Suite expansion (other catalogue agents, live-model parity for Mastra vs native per §6 E) is
  follow-on content; the format and runner need no change.
- No alerting/dashboard rule is added here; metrics names and labels are the interface for
  workstream F/platform alerting.
