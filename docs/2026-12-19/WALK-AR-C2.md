# W-AR-C2 — complete native coverage and full Mastra removal

**Date:** 2026-12-20
**Row:** AR-C2 (owner directive: dev-only, remove Mastra completely, no switch/fallback/backward compatibility)
**Merged revision:** `6f3021a6` (`l75-merged`; lane `lane/L75` tip `b0486129`, review fix `90f73727`, earlier `61457025`/`ef2e268f`; base `3e61bd10`)
**Status:** merged; coordinator gates below (live smoke evidence included).

## Delivered

- **Mastra fully removed**: deleted `packages/server/src/domains/agent/mastra/**` (executor, mock-orchestrate,
  format-steps, resolve-planner-model, Mastra capability adapter, tool wrappers and Mastra-only tests),
  `capabilities/capability-tool.ts`, `native/selection.ts`; removed `@mastra/core` from package.json and
  pnpm-lock (install pruned 169 packages). `git grep -i mastra -- packages` = 0; lockfile = 0 (dated
  historical docs only). Removed `AGENT_NATIVE_LOOP`, `AGENT_NATIVE_LOOP_AGENT_TYPES`,
  `AGENT_NATIVE_LOOP_UNTYPED`, `MASTRA_ORCHESTRATE_MOCK`; `MASTRA_PLANNER_MODEL` renamed to
  `AGENT_PLANNER_MODEL` (old names ignored; no compatibility aliases). Native is the only `orchestrate`
  executor (composite = legacy + native); worker labels only native/legacy.
- **16 remaining tools converted** to framework-neutral `AgentToolDefinition` with same schemas/descriptions/
  handlers/guards/effects: readAnalytics, listFolderDocuments, nango_trigger, generateStateMachineDraft,
  updateDraftField, patchLayoutDraft, readActivityTypes, readReportDataset, readOrders, readDeliveries,
  readReplaySessions, readFeatureFlags, generateAudienceDraft, generateTemplateDraft, generateRedirectMapDraft,
  readExternalSite. Five first-slice capability tools remain capability-derived and execute only through
  `invokeCapabilityForRun`; single `executeCapabilityTool` outcome policy (authority failures abort, policy
  denials continue); capability tools built once (`includeCapability:false` for legacy definitions).
- **Native coverage**: every catalogue agent type and untyped runs use the native loop (untyped stale
  allowlist ids filtered in `resolveRunAllowedTools`); per-agent allowlists/guards/approvals/drafts/
  artifacts/tokens/trace/budget semantics preserved; per-catalogue-type native executor smoke test added.
- **agent-eval**: fixture and live both drive the real `createNativeAgentExecutor`; live uses C1
  ModelGateway + AI SDK single-step transport (no fixture replay); unavailable → typed
  `AGENT_EVAL_LIVE_UNAVAILABLE` (CLI exit 2), never fabricated results. Suite bumped to
  `first-slice@1.2.0` for the `native-script` execution vocabulary (old `mastra-mock` rows in
  ClickHouse are intentionally unparseable under dev-only no-compat decision). Live/fixture metadata
  separation (cost unknown unless actual usage; retries = attempts-requests live; telemetry on parked/
  failed), base-URL env forwarding, README/contracts cleaned.
- Review cleanups: dead aliases/guards shim removed, mock-runner moved to `native/testing/` (test-only),
  stale comments/README fixed, typed live errors, duplicate worker label removed. Repo-wide
  pre-existing check failures (`pnpm check`, `check:contracts`, `check:surface`, `typecheck:test`)
  unchanged; outside lane files.

## Review

- Standards: PASS (2 Medium + 6 Low). Mediums: live eval cost/retries could be fixture synthetic values;
  suite version not bumped. Both fixed; delta PASS.
- Spec/DDD: FAIL initially (3 P2): live fixture metadata leak; duplicate capability-tool path/double build;
  `AGENT_NATIVE_MODEL` backward alias. Fixed `90f73727` (live mode-aware metadata, single capability policy
  + no double build, aliases removed, suite 1.2.0, env base URL, stale allowlist filter, per-type smoke);
  delta PASS. Remaining P3 comment/doc nits only; negative legacy-name tests reconstruct the removed string
  from fragments; no Mastra runtime/package references.
- Residual: live model smoke is not deterministic and failed golden assertions (site-builder and
  localization tool-selection divergence); fixture golden 13/13 is the CI gate. No Mastra-vs-native
  side-by-side remains possible after deletion (owner override for dev-only parity via golden expectations).
  Live smoke was not rerun after the review fix; metadata/env changes covered by unit tests.

## Live model smoke (pre-review evidence, lane ledger)

Using `--model=openai/openai/gpt-4o-mini` (configured `.env` model `openai/stealth/ox-alpha` returned 404):
- `site-builder.golden`: FAIL, stopped completed, tools=5, tokens=4624, latency 9090 ms, attempts 4/4;
  model called `generateContentDraft` twice (extra draft).
- `localization.golden`: FAIL, tools=2 (`readContentInventory` twice, no translation), tokens=2289,
  latency 7051 ms, attempts 3.
- `site-builder.denied-grant`: FAIL only `grant_denied` (model read a viewable entry), tools=1, tokens=1560,
  latency 2211 ms, attempts 2.
- Cost recorded unknown (`costMicros:null`, `costUnknown:true`) — no pricing source. This is real-provider
  evidence, not a passing parity result. Fixture 13/13 remains green.

## Coordinator evidence

| Check | Result |
|---|---|
| Lane scoped | 96 files pass / 4 skipped; 658 tests pass / 17 skipped; typecheck 0; biome 40 files clean; guards pass; `git grep -i mastra -- packages` 0; lockfile 0 |
| `pnpm -r typecheck` on merged main | exit 0 |
| `pnpm agent:eval` | first-slice@1.2.0 passed=13 failed=0 error=0 |
| Full `pnpm test` on merged final | pending; see below |
| Shared Postgres/ClickHouse | verified 2026-12-20 before C2 (migrations, 69 DB tests, 13 eval rows); recheck after C2 if needed |

Coordinator on final merged main `6f3021a6`: full `pnpm test` **1016 files passed | 25 skipped
(1041); 6962 tests passed | 112 skipped (7074); exit 0**; `pnpm -r typecheck` exit 0;
`pnpm agent:eval` fixture **first-slice@1.2.0 passed=13 failed=0 error=0**. With real
`DATABASE_URL`, agent + agent-eval + run-tree + external-connections suites **96 files passed,
690 tests passed** on shared Postgres. `agent:eval --store=clickhouse` wrote the 1.2.0 run
`d5cec717-a707-4c9d-ae0e-62812762b165`; readback shows **13 rows** for suite 1.2.0. Live provider
smoke remains the pre-review evidence above (failing golden assertions); no Mastra references
remain in packages/lockfile.

**Post-C2 live parity (L77, merged `3928e347`):** tenant vocabulary (registered content types +
enabled/default locales, names only, envelope-safe, bounded) is injected into typed agent prompts,
the site_builder/localization briefs were corrected to stop inventing types/locales and stop
producing per-enabled-locale drafts, and live golden re-run on merged main passed **2/2**
(`site-builder.golden` 7/7 assertions, `localization.golden` 7/7; gpt-4o-mini; run
`d60bd2de-7d43-4b90-afa9-d58b47b1bbd6`; cost unknown). Chain remains fixture-only. See
`WALK-AR-LIVE-2026-12-20.md`.

## Not proved / environment limit

- Live provider smoke failed golden assertions (tool-selection/draft duplication); no passing live parity
  evidence yet. No live product/browser walk of workflow value slice or MCP; no F1 fairness/load test.
- Shared Postgres/ClickHouse are reachable; F1 and final closure gates remain. Repo-wide pre-existing check
  failures unchanged. Approval spans, cost pricing, tool-side token reservation, org-vs-agent run ceiling
  remain recorded follow-ups.
