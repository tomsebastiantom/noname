# agent-eval

Standalone golden agent-eval harness (AR-E2). Not the release `eval` domain, no Evidence, no
shared report/kernel with release eval. Full contract:
[docs/2026-12-19/AR-E2-AGENT-EVAL-CONTRACT.md](../../../../../docs/2026-12-19/AR-E2-AGENT-EVAL-CONTRACT.md).

## Run it (fixture mode, no network/DB)

```bash
pnpm agent:eval                         # built-in first-slice corpus, exit 0/1
pnpm agent:eval --suite=my-suite.json   # external suite with the same schema
pnpm agent:eval --report=run.json       # also write the JSON run
pnpm agent:eval --mode=live             # native llm gateway live run (needs DATABASE_URL + Vault env; exit 2 otherwise)
pnpm agent:eval --mode=live --case=site-builder.golden \
  --model-provider=<providerId> --model=<modelId> \
  --max-output-tokens=256 --max-steps=6 # bounded live smoke with an explicit (selection-validated) model
pnpm agent:eval --store=clickhouse      # opt-in append to agent_eval_results
```

Tests: `corepack pnpm exec vitest run packages/server/src/domains/agent-eval`.

## Add a case

Edit `corpus/first-slice.ts` (v1.3.0; or add a corpus file exporting `AgentEvalSuite`). A case records
model turns (`fixture.transcript.steps: [{usage, toolCalls: [{tool, args}]}]`), the nested
generation proposals the propose tools' AI pipeline should return (`tenant.generations`;
`generationTokens` and `generationUsage` are supplied together or neither, with
`input + output == generationTokens`), the effect approval labels (`fixture.approvals`; proposals no longer have approval rows),
the per-document view allowlist (`tenant.viewableDocumentIds`; default-deny), and the outcome
expectations. The driver runs the real tools/guards/executor; only the model provider,
storage/queue, secrets and authorization (Keto) edges are fixtures (the Keto port is default-deny
over `viewableDocumentIds`, not production authorization). The first-slice capability seam
(AR-B2) runs on an in-memory `AgentCapabilityRuntime` built in `fixture/capabilities.ts`: fixture
actor/run resolver, run-authority snapshot from the allowed tool list intersected with the
fixture grant permissions (shared `deriveEffectiveCapabilities`), fixture-grant live permission
check, in-memory idempotency, recording audit and tenant-installed extension gate. The
fixture grant therefore needs `storefront:view` for `readDocument` plus `content:draft_write` /
`layout:draft_write` for the inventory/propose capabilities. Recorded tool arguments are validated
against each tool's schema before execution. Both `execution: "recorded"` and
`execution: "native-script"` run the real native executor; the latter replays the deterministic
per-type script instead of a recorded transcript. Only the model provider is replayed, and both
modes enforce `budget`/`actionCeiling`. Bump `suiteVersion` when case content changes; `1.2.0`
was the execution-label vocabulary change (`native-script` replaces the removed framework
label); `1.3.0` is the AR-AA1 proposal-auto/effect-approval recast.

## Files

- `suite.ts` — zod suite schema + JSON parser; `corpus/` — first-slice v1.3.0.
- `fixture/runtime.ts` — in-memory org-scoped tenant, real tool deps, real draft appliers.
- `driver.ts` — `AgentEvalDriver` seam and the fixture driver (recorded / native-script replay).
- `native-driver.ts` / `replay-gateway.ts` / `eval-support.ts` — real native executor mapping,
  deterministic replay/script model gateway and live/fixture metadata helpers.
- `assertions.ts` — named outcome assertions (drafts via applier, tool choice, forbidden tool,
  approval, budget, injection, cross-tenant, live writes).
- `runner.ts` — suite/chain execution and result assembly; `results.ts` + `adapters/clickhouse.ts`
  — wide append-only result row and strict ClickHouse adapter.
- `metrics.ts` — `noname_agent_eval_*` Prometheus counters/histogram with bounded labels;
  registered for `/metrics` via `routes/health.ts` (the CLI's own process is short-lived; CI
  uploads `agent-eval-report.json`).
- `live.ts` — `AgentEvalLiveAdapter` over the `llm` runtime gateway + native executor; available
  only when the caller injects a gateway and a selection resolver (or a structured
  `{ providerId, modelId }`). `composition/agent-eval-live.ts` composes the gateway over Postgres + Vault
  (`DATABASE_URL`, `VAULT_ADDR`/`VAULT_TOKEN`); its selection resolver runs `llm` selection per
  case (model + pinned funding/credential/policy context, honoring `--model-provider`/`--model` when
  both are given). No env key, no env model, no mock fallback. Missing/invalid args or missing
  DB/Vault configuration exits 2 before any case runs; an ineligible credential or model/runtime
  failure during a case is recorded as that case's error and exits 1, never a fixture result.
  The static `model` seam accepts explicit `funding`/`credentialId`/`userId`/`channel`; the
  production CLI path uses the selection resolver.
- `cli.ts` - fixture + bounded-live CLI logic with the live runtime factory injected; entry point is
  `composition/agent-eval-cli.ts` (`pnpm agent:eval`), which loads env and injects
  `composition/agent-eval-live.ts`. `migration.test.ts` pins `0004_agent_eval_results.sql`.
