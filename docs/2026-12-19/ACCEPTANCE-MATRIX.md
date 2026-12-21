# Agentic runtime — acceptance matrix (2026-12-20)

This matrix maps the build-plan §7 acceptance criteria and A–F workstreams to merged code and live
evidence. It is intentionally honest about recorded non-blocking boundaries.

## §7 criteria

| Criterion | Status | Evidence / residual |
|---|---|---|
| User request runs two different typed agents in one workflow; each acts only through capability tools; child grant = intersection; one shared budget envelope with child reservation | **Verified live** | Live workflow run `786cdc8f…` (workflow `live-two-agent-walk`): `site_builder` child `a85caf05…` and `localization` child `2af4ead3…` both completed; run_refs parent workflow d0 + two agent d1 children same root; site_builder caps include propose/layout but not translate, localization includes translate but not propose (child ∩ parent); shared parent envelope `c71f547f…`, parent spent 8151 = 4336 + 3815; `WALK-AR-WORKFLOW-LIVE.md`. |
| Every run/step/model/tool/approval visible in one trace tree with real timings and usage | **Partially verified; AR-T1 built (live re-check owed)** | Live trace `898ee7f9…`: 23 ClickHouse spans across parent + both children (`agent`, `agent-step`, `agent-wake`, `iteration`, `model_attempt`, `tool_call`) with real timings 19:49:39–19:53:23 UTC. AR-T1 (lane L78) adds the workflow run-level root `run` span and approval spans: pre-model parks (this walk's first child park) use the explicit `synthetic:pre-model:<tool>` marker, loop parks use real provider `toolCallId`s; duplicate/CAS-no-op decisions emit nothing; expired timeouts emit no span (E1 requires a real approvalId). Coordinator re-runs the live walk and verifies ClickHouse after merge. |
| A write is a draft/proposal until human approval; workflow parks and resumes on approval | **Verified live** | Child parked `awaiting_approval` for `generateLayoutDraft`+`generateContentDraft` (and later `generateTranslatedContentDraft`); admin approved via `PUT /api/agents/tasks/:id/tool-approvals`; child resumed and completed; parent advanced/woke; layout draft created; no live write. Demo product content/translation proposals were validation-refused (`invalid_output` missing productId/price / non-localizable), so no content draft was created for the demo product tenant; fixture/live golden eval proves layout+content/translation drafts (2/2) with a fixture schema. |
| Golden evals pass in CI (deterministic) and on live models; metrics recorded | **Verified for golden cases** | Fixture `first-slice@1.2.0` **13/13**; live real provider `openai/gpt-4o-mini` **2/2** (`site-builder.golden`, `localization.golden`, run `d60bd2de…`, tokens 4366/3733, latency 6.6s/4.1s, cost unknown); ClickHouse result table 13 rows + live reports tracked under `docs/2026-12-19/L77-live/`. Chain is fixture-only (`applyDrafts` live chain unsupported by harness); adversarial cases remain deterministic fixture/distillation cases, not live-model targets. |
| No regression on existing single-agent tasks; `@mastra/core` isolated until Stage 4 | **Verified** | Full `pnpm test` on final `c963e3d7`: **1027 files / 7053 tests passed**; native is the only orchestrate executor; `@mastra/core` and all Mastra files/deps/switches removed (`git grep` packages/lock = 0) per owner directive (Stage 4 executed). Legacy single-agent tasks still use the legacy executor for non-orchestrate types. |
| Multi-tenant checks: tenant B cannot read/modify tenant A runs/drafts/traces; external grants default-deny; revocation and kill-switch next step boundary | **Verified** | Live MCP walk: connection with `forms.render` only → `tools/list` exactly `[forms.render]`, `forms.submit` 403 JSON-RPC -32002, DELETE revoke, subsequent list `[]`; cross-tenant/DB suites; kill-switch CAS and approval revocation tests; tenant-scoped reads in trace/eval adapters. Shared DB run-tree/external 69 tests, agent+eval+run-tree+external 690 tests. |

## A–F workstreams

| Row | Status | Evidence / residual |
|---|---|---|
| A1 run tree/authority/budget | Built; shared DB verified | migrations 0018/0019 applied; 69 run-tree+external tests; live workflow shared envelope/child reservations verified. Cost pricing unknown (costMicros null). |
| B1 capability context/wiring | Built; shared DB verified | capability suites; live workflow children execute capability tools; live MCP uses `invokeCapabilityForRun` external_call seam. |
| B2 first-slice capabilities | Built; verified | capability-seam tests; live golden 2/2; live workflow tool calls (demo product draft validation gaps noted). |
| B3 external connections/grants/MCP | Built; **verified live** | migrations, 69 DB tests; live MCP create/filter/deny/revoke walk. No rate/budget envelope for direct external calls (F1 limiter applies channel quota; no cost). |
| E1 trace store | Built; **AR-T1 spans merged; live re-check owed (remote host down)** | ClickHouse 0003 applied; ReplacingMergeTree; 23 live spans pre-AR-T1; AR-T1 (`c963e3d7`, lane L78) implements workflow root run spans + E1 approval spans with approvalId/toolCallId/decision/timing and no duplicates; tests + embedded PG (store 12, approvals 5, route 10, runner 9 = 36) pass. Live re-check blocked because `192.168.2.16` became unreachable again; pre-model toolCallIds are explicit synthetic markers, loop toolCallIds provider-real; timeout expired spans skipped (no approval row/UUID); concurrent distinct-tool CAS-noop span race documented. |
| E2 agent-eval | Built; **verified** | fixture 13/13; live golden 2/2; ClickHouse 0004; 13 rows per run; chain fixture-only. |
| D1 workflow agent step | Built; **verified live (prior walk); AR-T1 live span re-check owed (remote host down)** | workflow run done stepCount 2; park/wake/approval/resume/trace; live trace and budget; demo product content draft validation failed (not orchestration). AR-T1 adds root run span + approval spans; live ClickHouse re-check pending host return. |
| C1/C2 native loop + Mastra removal | Built; **verified** | native ModelGateway+loop; Mastra removed completely; fixture 13/13; live golden 2/2; workflow executed natively; full tests 7031 pass. Live chain + cost unknown remain. |
| F1 fairness/quota/SLO | Built; **measured, SLOs not met** | shared Redis limiter + policy + worker/sweep/MCP integration + metrics + harness; load result committed. **SLO-F1-4 FAIL** (advance p95 2,325 ms > 25 ms), **SLO-F1-1 unstable** (latest 182.58 ms, earlier 806.28/2,286.89 ms vs 250 ms); no scale claim; BullMQ gauges not live on cluster-mode Redis. |

## Final gates

- `pnpm -r typecheck`: exit 0.
- `pnpm -r build`: exit 0 (client bundle warnings only, existing).
- Full `pnpm test` on final `c963e3d7`: **1027 files passed / 27 skipped; 7053 tests passed / 122 skipped; exit 0**.
- `pnpm agent:eval`: fixture 13/13; live golden 2/2 with real provider.
- Shared DB/CH: migrations 0018/0019 + 0003/0004 applied; DB suites pass; eval rows read back.
- Pre-existing repo-wide `pnpm verify` blockers remain unchanged on base (`check:contracts` wire baseline, biome errors, surface budgets); not introduced by this work. No full `verify` green claim.
