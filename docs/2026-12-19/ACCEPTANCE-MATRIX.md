# Agentic runtime — acceptance matrix (2026-12-20)

This matrix maps the build-plan §7 acceptance criteria and A–F workstreams to merged code and live
evidence. It is intentionally honest about recorded non-blocking boundaries.

## §7 criteria

| Criterion | Status | Evidence / residual |
|---|---|---|
| User request runs two different typed agents in one workflow; each acts only through capability tools; child grant = intersection; one shared budget envelope with child reservation | **Verified live** | Live workflow run `786cdc8f…` (workflow `live-two-agent-walk`): `site_builder` child `a85caf05…` and `localization` child `2af4ead3…` both completed; run_refs parent workflow d0 + two agent d1 children same root; site_builder caps include propose/layout but not translate, localization includes translate but not propose (child ∩ parent); shared parent envelope `c71f547f…`, parent spent 8151 = 4336 + 3815; `WALK-AR-WORKFLOW-LIVE.md`. |
| Every run/step/model/tool/approval visible in one trace tree with real timings and usage | **Verified live (AR-T1 re-check 2026-12-21)** | New live run `f90c8210…` on merged `c963e3d7`; ClickHouse trace `18d05f1c…` has **36 spans, 3 `run` spans (parent root `workflow` + two agent runs), 3 `approval` spans** in one tree. Parent root run duration 158,468 ms; approvals carry real approval UUIDs, decisions approved, park→decision durations 25,037/24,953/44,802 ms, parent child-run spans; pre-model toolCallIds are explicit `synthetic:pre-model:<tool>` markers (loop parks carry real provider ids). Prior trace `898ee7f9…` had 23 spans. Boundaries: timeout-expired approvals have no span; concurrent distinct-tool CAS-noop span race; top-level pre-model separate trace; nested workflow trees. |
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
| E1 trace store | Built; **verified live** | ClickHouse 0003 applied; ReplacingMergeTree; AR-T1 (`c963e3d7`, lane L78) workflow root run spans + E1 approval spans live-verified in run `f90c8210…` (36 spans, 3 run, 3 approval, same trace `18d05f1c…`); tests + embedded PG (store 12, approvals 5, route 10, runner 9 = 36) pass. Boundaries: pre-model toolCallIds synthetic markers, expired approval spans skipped (no approval row/UUID), concurrent distinct-tool CAS-noop span race, top-level pre-model/nested workflow trace trees documented. |
| E2 agent-eval | Built; **verified** | fixture 13/13; live golden 2/2; ClickHouse 0004; 13 rows per run; chain fixture-only. |
| D1 workflow agent step | Built; **verified live** | Workflow run `f90c8210…` done stepCount 2; both typed agents completed, approvals parked/resumed, live trace 36 spans with root run + approval spans, shared budget; demo product content draft validation failed (not orchestration). |
| C1/C2 native loop + Mastra removal | Built; **verified** | native ModelGateway+loop; Mastra removed completely; fixture 13/13; live golden 2/2; workflow executed natively; full tests 7031 pass. Live chain + cost unknown remain. |
| F1 fairness/quota/SLO | Built; **measured, SLOs not met** | shared Redis limiter + policy + worker/sweep/MCP integration + metrics + harness; load result committed. **SLO-F1-4 FAIL** (advance p95 2,325 ms > 25 ms), **SLO-F1-1 unstable** (latest 182.58 ms, earlier 806.28/2,286.89 ms vs 250 ms); no scale claim; BullMQ gauges not live on cluster-mode Redis. |

## Final gates

- `pnpm -r typecheck`: exit 0.
- `pnpm -r build`: exit 0 (client bundle warnings only, existing).
- Full `pnpm test` on final `c963e3d7`: **1027 files passed / 27 skipped; 7053 tests passed / 122 skipped; exit 0**.
- `pnpm agent:eval`: fixture 13/13; live golden 2/2 with real provider.
- Shared DB/CH: migrations 0018/0019 + 0003/0004 applied; DB suites pass; eval rows read back.
- Pre-existing repo-wide `pnpm verify` blockers remain unchanged on base (`check:contracts` wire baseline, biome errors, surface budgets); not introduced by this work. No full `verify` green claim.
