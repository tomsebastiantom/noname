# agent-eval

Standalone golden agent-eval harness (AR-E2). Not the release `eval` domain, no Evidence, no
shared report/kernel with release eval. Full contract:
[docs/2026-12-19/AR-E2-AGENT-EVAL-CONTRACT.md](../../../../../docs/2026-12-19/AR-E2-AGENT-EVAL-CONTRACT.md).

## Run it (fixture mode, no network/DB)

```bash
pnpm agent:eval                         # built-in first-slice corpus, exit 0/1
pnpm agent:eval --suite=my-suite.json   # external suite with the same schema
pnpm agent:eval --report=run.json       # also write the JSON run
pnpm agent:eval --mode=live             # exits 2 until AR-C1 supplies the gateway adapter
pnpm agent:eval --store=clickhouse      # opt-in append to agent_eval_results
```

Tests: `corepack pnpm exec vitest run packages/server/src/domains/agent-eval`.

## Add a case

Edit `corpus/first-slice.ts` (or add a corpus file exporting `AgentEvalSuite`). A case records
model turns (`fixture.transcript.steps: [{usage, toolCalls: [{tool, args}]}]`), the nested
generation proposals the propose tools' AI pipeline should return (`tenant.generations`), the
approval rows (`fixture.approvals`, `agent_approvals` labels), and the outcome expectations. The
driver runs the real tools/guards/executor; only the model and storage/queue edges are fixtures.
`execution: "mastra-mock"` goes through the real `createMastraExecutor` deterministic mock
script instead of a recorded transcript. Bump `suiteVersion` when case content changes.

## Files

- `suite.ts` — zod suite schema + JSON parser; `corpus/` — first-slice v1.0.0.
- `fixture/runtime.ts` — in-memory org-scoped tenant, real tool deps, real draft appliers.
- `driver.ts` — `AgentEvalDriver` seam and fixture driver (recorded / mastra-mock).
- `assertions.ts` — named outcome assertions (drafts via applier, tool choice, forbidden tool,
  approval, budget, injection, cross-tenant, live writes).
- `runner.ts` — suite/chain execution and result assembly; `results.ts` + `adapters/clickhouse.ts`
  — wide append-only result row and strict ClickHouse adapter.
- `metrics.ts` — `noname_agent_eval_*` Prometheus counters/histogram with bounded labels.
- `live.ts` — `AgentEvalLiveAdapter` seam for AR-C1 (unavailable by default).
- `cli.ts` — CI entry point; `migration.test.ts` pins `0004_agent_eval_results.sql`.
