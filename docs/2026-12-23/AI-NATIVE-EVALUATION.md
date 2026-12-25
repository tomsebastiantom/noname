# AI-native evaluation — is Noname AI-native from the ground up?

**Date:** 2026-12-23 (America/New_York)
**Evaluated at:** main @ `0974e10f` (working tree clean; latest CI run `51136859989` on `e4555fe4` = success)
**Method:** read-only. Architecture docs, lane plans, run-state close snapshots, acceptance matrix, and code verification via `git grep` / `git log` / file reads at HEAD. No tests executed, no infrastructure started, no source changed. Every "implemented" claim below cites a file path or commit that was actually read this session.
**Question:** is this project AI-native from the ground up — in identity, in how it is built, and in what actually runs?

---

## Verdict

**Yes on identity and process; yes, as of 2026-12-21/22, substantially on runtime architecture — with named, recorded gaps in scale, model-spend governance, and autonomy.**

Three axes, three different answers:

| Axis | Answer | One-line basis |
|---|---|---|
| A. Product identity | **Yes — from the founding docs** | "AI is your team member, not the engine" (2026-05-23); "set up by an agent in a day, run by the owner" (2026-11-23) |
| B. Development process | **Yes — the repo is run by an agent fleet under a binding contract** | Coordinator/lane/reviewer protocol, disk-as-memory, evidence-or-it-didn't-happen |
| C. Runtime architecture | **Yes since 2026-12-21 — the governed agent runtime is merged, with honest boundaries** | Native loop + gateway, single capability seam, run tree/budgets, traces, evals, approvals — all merged and gated; `@mastra` = 0 hits |

The honest caveat that qualifies all three: a static read at one commit proves code exists and recorded gates passed; it does not prove every behavior under live load everywhere. The project's own records are unusually explicit about where that line sits (see §5 and §6).

---

## 1. What "AI-native from the ground up" means here

Decomposed into four testable properties:

1. **Identity** — the product's reason for existing assumes agents as first-class actors, from the earliest documents, not as a bolted-on 2026 feature.
2. **Process** — the software is *built by* agents under real engineering governance (contracts, gates, evidence), not just *shipped with* AI features.
3. **Runtime** — agents execute inside a governed architecture of their own (scoped authority, budgets, drafts, approvals, traces, evals), not through an unstructured LLM-chat side door.
4. **Honesty** — the boundary between built, verified-live, measured-but-failing, and merely proposed is recorded and findable.

## 2. Axis A — product identity: AI-native from day one

**Earliest framing (2026-05-23).** `docs/2026-05-23/PRODUCT.md` positions the product as "AI is Your Team Member, Not the Engine" — agents that do work inside a real business system, with generation as commodity. `docs/2026-05-23/ROADMAP.md` Phase 0 already includes an AI Agent Manager (assign/execute/approve) alongside AI generation. This is May 2026: the AI premise predates the commerce vertical, the current identity stack, and every runtime discussed below.

**The anchor (2026-11-23).** `docs/2026-11-23/WHAT-ARE-WE.md`: "the operating layer for one niche, set up by an agent in a day, run by the owner." The product *is* the agent plus the guardrails around it.

**The strategy (2026-11-23).** `docs/2026-11-23/RFC-AGENTIC-OPERATING-LAYER.md` — "agents that author, the platform that enforces." Its central claims: "the agent is not the moat" — the moat is the operating layer (agent changes a page/workflow/segment/record *then proves what it changed*); drafts never touch live state; everything is budgeted, audited, kill-switchable; an MCP endpoint lets external agents (Claude, ChatGPT, Cursor) drive the platform's real tool surface. This RFC is the design that Club F and the 12-19 runtime program executed.

**The honest wrinkle.** The vision was *not* continuously on the roadmap. `docs/2026-09-14/AUTHORITATIVE-ROADMAP-CURRENT.md` lines 271–315 contain **zero** agent/AI work — the September reconciliation demoted the agent program entirely while the agent code sat quiet in the tree (verified-built by 2026-08-05 per `docs/2026-08-03/AGENT-PHASE-2-MASTRA-SPEC.md`). November re-promoted it, December executed it. So: identity AI-native from the start; execution paused ~6 weeks and then resumed harder. Early promises that were consciously dropped rather than delivered: the bandit/[Fix this] insights loop, per-visitor Context Engine targeting (retired 09-14 in favor of deterministic audiences/experiences), multi-model swappable routing, UCP/AP2 agentic commerce, self-improving stores. What survived is the narrower, defensible core — and the surviving core is what got built.

## 3. Axis B — development process: built by an agent fleet

The repo's own development is multi-agent under an enforceable contract — arguably the strongest "ground-up" evidence, because it is observable in every commit and doc:

- **Binding contract.** `AGENTS.md` + `docs/AGENT-OPERATING-CONTRACT.md`: full autonomy, root-cause fixes, decisions recorded, review and live verification never skipped; progress lives on disk (`docs/progress/<lane>.md`, mandatory `Resume` sections); "never report a check you did not run."
- **Control plane.** `docs/2026-12-04/AGENT-CONTROL-PLANE.md` (decided 2026-12-04): one coordinator owning `main`, lane subagents in isolated worktrees on owned paths, reviewer subagents read-only per axis, lanes return `GATE REQUEST`s instead of running shared resources, locks in `.dsh/run-state.json`. This document governs the repo's *coding* agents — dev-time dogfooding of the exact discipline the product sells.
- **Scale of the fleet.** `docs/LANE-PLAN.md` (18 lanes / 6 waves), `docs/2026-12-19/AGENT-RUNTIME-LANE-PLAN.md` (AR-A…F + T lanes), 12-21 and 12-22 lane plans — with per-lane contract docs in `docs/2026-12-19/` and walk records (`WALK-AR-*.md`, `WALK-AR-AA.md`, `WALK-CLEANUP-NOTIFY.md`, `WALK-L83-L84.md`, `WALK-UNIFIED-ALL-LANES.md`).
- **Evidence trail.** Machine-readable run closes: `docs/progress/run-state-snapshots/2026-12-21-agent-runtime-close.json` (`goalComplete: true`, per-lane merge SHAs, lastGate live-run IDs), `2026-12-21-approval-authority-close.json`, `2026-12-22-cleanup-notify-close.json`. Docs carry explicit status headers; superseded docs are banner-marked rather than silently rewritten.

This session's own evaluation — two independent verification agents (one tracing the vision across 20 documents, one verifying plan claims against the tree with grep and line numbers) reporting to an integrating lead — ran on the same pattern.

## 4. Axis C — runtime architecture: plan vs. implementation matrix

Baseline for "plan": `docs/2026-12-19/AGENTIC-RUNTIME-BUILD-PLAN.md` (contract §4, workstreams A–F, stages 0–5). Its header said "Planning only — nothing implemented" on 2026-12-19; **that header is stale** — the run closed 2026-12-21 (`2026-12-21-agent-runtime-close.json`, `goalComplete: true`, final SHA `c963e3d7`) and the acceptance criteria were verified in `docs/2026-12-19/ACCEPTANCE-MATRIX.md` (re-checked 2026-12-21). Status legend: ✅ implemented (+ verified), 🟡 partial / measured-but-failing, ❌ absent.

| # | Planned capability | Status | Evidence (paths/commits actually read) |
|---|---|---|---|
| 1 | Framework-free native agent loop; remove Mastra completely (Stage 4) | ✅ | `git grep "@mastra"` over `*.ts/*.tsx/*.json` = **0 hits**; removal commit `61457025`; native layer at `packages/server/src/domains/agent/native/` (executor.ts, loop.ts, tools.ts, transcript.ts, usage.ts, resume-batch.ts, trace.ts); wired in `composition/agent-executors.ts:12,139,158` |
| 2 | Model gateway owning retry/credentials/allowlist/usage (AR-C1) | ✅ | `domains/agent/native/gateway.ts:21-96` (retryable statuses, capped backoff + jitter, fail-closed `allowedModels`, vault-first credential resolution); usage normalization in `native/usage.ts` |
| 3 | One capability seam: agents, workflow steps and MCP are adapters over `invokeCapability` | ✅ | 13 files call it (`domains/capabilities/invoke.ts`, `composition/agent-executors.ts`, `agent/capabilities/runtime.ts`, `mcp/http/routes.ts`, …); seam note at `bootstrap.ts:555-557` |
| 4 | Run tree (root/parent/depth, actor, effective caps) | ✅ | `domains/run-tree/schema.ts:34-69`; `effectiveCaps` NULL = fail-closed (`schema.ts:30-32`); migration `drizzle/0018_run_tree_budget_envelopes.sql` |
| 5 | Hierarchical budget envelopes + reservations (shared parent/child envelope) | ✅ | `run-tree/schema.ts:77-120` (never-negative/never-over-limit CHECKs, `(envelope_id, idempotency_key)` reservation guard); live two-agent workflow verified shared envelope `c71f547f…`, parent spend 8151 = 4336 + 3815 (`ACCEPTANCE-MATRIX.md` §7 row 1) |
| 6 | Workflow `agent` step that parks on a real child and wakes once | ✅ | `workflows/agent-step-park.test.ts` (AR-D1; deadline cancels child, `agent_failed` surfacing, kill-switch stop); live run `f90c8210…` stepCount 2, both typed agents completed |
| 7 | One trace store, run/step/model/tool/approval spans | ✅ | ClickHouse `trace_observations` (`clickhouse/migrations/0003_trace_observations.sql`); `domains/traces/types.ts:10` span kinds; no Postgres trace table by design; **verified live**: trace `18d05f1c…` = 36 spans, 3 run + 3 approval spans in one tree on merged `c963e3d7` |
| 8 | Golden eval harness + first-slice corpus + tool-selection accuracy | ✅ | `domains/agent-eval/` (runner.ts, corpus/first-slice.ts, metrics.ts with accuracy counters, replay-gateway.ts); fixture **13/13**; **live 2/2** with `openai/gpt-4o-mini` (`site-builder.golden`, `localization.golden`) — chain case fixture-only |
| 9 | External connections/grants + MCP default-deny | ✅ | `domains/external-connections/` (service/store/authority/token/audit); `agent/schema.ts:152-165` grants table; MCP `tools/list` filtered, deny = JSON-RPC error; live walk: connection with `forms.render` only → list exactly `[forms.render]`, `forms.submit` 403, revoke → `[]` |
| 10 | Effect-bound approval authority; drafts until human apply; reviewer UI; notifications | ✅ | Run `2026-12-21-approval-authority-close.json`: backend merged `fa1d7491` (migration 0020, approvals DB 8/8), UI `d5d29c1a`; `domains/agent/authority.ts`, `effect-policy.ts`, approval-service/park; `packages/client/src/components/agents/effect-approval-card.tsx` + `effect-approval-model.ts`; guarded live effect run `b22b6d8e` (2 approved, 16 spans) |
| 11 | Tenant fairness/quota + kill switches (AR-F1/F2) | 🟡 | Built and merged (`35779093`; shared Redis limiter in `runtime/redis-limiter`, run-start policy in `agent/worker.ts:274`; kill switches fail-closed across worker/executors/routes). **But its own SLOs failed**: SLO-F1-4 FAIL (advance p95 2,325 ms vs 25 ms), SLO-F1-1 unstable, no scale claim; `agent/rate-limit.ts:1-9` documents the fixed-window limiter as deliberately process-local for the single-replica posture |
| 12 | Legacy cleanup: one approval model, legacy `agent_approvals` dropped | ✅ | Commit `ca7bdb6f` (drop after 0020 copy); live-verified absent (`WALK-UNIFIED-ALL-LANES.md`: `to_regclass = null`); verify after cleanup 1032 files / 7113 tests (`2026-12-22-cleanup-notify-close.json`) |
| 13 | LLM provider/credential/model/limit governance | ❌ RFC-only | `docs/2026-12-22/RFC-LLM-PROVIDER-KEYS-MODELS-AND-LIMITS.md`: "Status: Design proposal — no implementation yet." Gateway resolves credentials but there is no provider-admin domain, no per-tenant/per-key model defaults or limits, no spend attribution to the paying credential |
| 14 | Autonomous agent mode | ❌ by design | `docs/2026-11-07/AGENT-IDENTITY-MIGRATION.md`: autonomous mode "does not exist"; every agent action is delegated + attributable to an owner and human-approved where effects demand it. This is a deliberate product decision, not an unimplemented plan item |

**Boundary rows worth stating plainly** (all from the project's own records, cited above):

- Draft/review notifications work in-app and are **live-verified**; email delivery is env-blocked (no Resend credentials) — proven only to the failure point with the delivery-failure row visible (`WALK-UNIFIED-ALL-LANES.md`).
- The restricted-reviewer path was blocked by seed roles in the live walk and is covered by tests instead.
- Cost attribution is incomplete: `costMicros` null in places (pricing unknown), and the RFC notes budgets are not attributed to the credential that paid.
- "Legacy single-agent tasks still use the legacy executor for non-orchestrate types" (`ACCEPTANCE-MATRIX.md` §7 row on Mastra) — native is the only *orchestrate* executor; a legacy path remains for simpler task types.
- Pre-existing repo-wide `pnpm verify` blockers (contracts wire baseline, biome, surface budgets) were unchanged by this program and remain uncleared.

## 5. What changed 2026-12-19 → 2026-12-22 (why the "not implemented" era is over)

1. **2026-12-19:** build plan published as planning-only; Stage 0 research (`AGENT-LOOP-PATTERN-SYNTHESIS.md`) complete; workstreams A–F contracted per-lane.
2. **2026-12-20:** deterministic two-agent live walk (`786cdc8f…`) proves Stage 2 (child grant intersection, shared envelope, park/resume on approval, one trace tree).
3. **2026-12-20 (owner decision):** Stage 4 pulled forward — no fallback flag, delete Mastra entirely once evals pass.
4. **2026-12-21:** run closed at `c963e3d7` — full suite 7053 pass, fixture 13/13, live golden 2/2, native-only orchestrate executor; fairness SLO failures recorded, not hidden.
5. **2026-12-21:** approval-authority run closed (`fa1d7491`/`d5d29c1a`) — execution-scoped durable approvals, authority ceiling, grouped draft review, Create-with-AI launcher.
6. **2026-12-22:** cleanup + notifications closed (`47343e03`, `0e599459`) — legacy approvals table dropped, reviewer notifications shipped; L83/L84 hardening merged; **unified live walk over all merged lanes** on recovered infra, migrations 0022/0023 applied, CI green.

The decisive fact for this evaluation: between the 12-19 plan and the 12-22 unified walk, the entire governed runtime went from "nothing implemented" to merged-and-gated on `main`, with the two recorded failures (fairness SLOs; email env) and all owed walks written down.

## 6. Gaps and risks (ranked)

1. **Scale is unproven and its gate is red.** AR-F1's own SLOs failed and no scale claim exists. For a product whose thesis is "agents run the operating layer," throughput/latency under multi-tenant load is the largest open engineering risk.
2. **Model-spend governance is the biggest unbuilt capability.** Credentials still admit env fallback alongside Vault; no per-tenant/per-key defaults, limits or spend attribution (`RFC-LLM-PROVIDER-KEYS-MODELS-AND-LIMITS.md`, RFC-only). Without it, BYOK and platform-funded ceilings — the RFC's own two paying modes — have no governed home.
3. **Single-replica posture.** The process-local rate limiter is an explicit, documented trade-off (`agent/rate-limit.ts:1-9`); horizontal scale would change fairness behavior.
4. **No autonomy, by design.** Every agent is delegated and approval-gated; nothing runs unattended on live state. Defensible for the thesis ("run by the owner") but it bounds any claim that the system *operates itself* today.
5. **Live-vs-fixture asymmetries.** Eval chain case fixture-only; demo-product content drafts hit validation refusals in the live walk (draft path proven, that specific content outcome not created); email unproven for lack of credentials.
6. **Verification debt unrelated to agents.** Pre-existing `pnpm verify` blockers (contracts baseline, biome, surface budgets) mean the repo-wide gate is not green even though tests/CI are.
7. **Dropped-promises debt.** Bandit, per-visitor personalization, UCP/AP2, multi-model routing were publicly promised in May–August and silently dropped in September's reconciliation. They are recorded as retired/suspended — honest, but a reader of the early docs will meet ghosts.

## 7. Re-evaluation checklist (what would change this verdict)

A cold reader should re-run these before trusting the ✅ column further:

- [ ] `pnpm agent:eval` with **live** golden cases on current HEAD reproducing 2/2 (today's evidence is pinned to `c963e3d7`-era runs).
- [ ] AR-F1 load re-run until SLO-F1-4 and SLO-F1-1 pass — or an owner decision formally re-scoping them.
- [ ] RFC-LLM-PROVIDER either implemented (Vault-only keys, per-key limits, spend attribution) or explicitly parked.
- [ ] Repo-wide `pnpm verify` green (clear the pre-existing blockers), not just `pnpm test` + CI.
- [ ] An end-to-end live walk of the flagship promise itself: "set up by an agent in a day, run by the owner" — a non-technical operator intent → agent drafts → approvals → running automation, recorded as a walk doc.
- [ ] Email review-notification delivered with real Resend credentials.
- [ ] `costMicros` populated end-to-end so budget envelopes and evals report real cost.
- [ ] Multi-replica posture decision for the fairness limiter (shared-Redis path is designed but was not needed at one replica).

## 8. Limits of this evaluation

- Static read at one commit (`0974e10f`). Live-behavior claims inherit the project's recorded live runs (`WALK-*` docs, close snapshots, acceptance matrix) rather than fresh execution — no tests or infrastructure were run for this evaluation, per its scope.
- Two findings rest on ranged reads with known unread middles: `AGENT-CONTROL-PLANE.md` L61–189 (lock mechanics, dev-time only) and build-plan L493–548 (Stage 5 tables). Neither affects a status above.
- "Implemented" ≠ "proven at scale": §5/§6 record exactly where the project itself draws that line.
- Cross-checks used: `docs/2026-12-19/ACCEPTANCE-MATRIX.md` (project's own gate record) against independent grep/read verification of the tree at HEAD; the two agree on every row, with the matrix's recorded boundaries preserved rather than upgraded.

---

*Prepared by lead, 2026-12-23, from: 20 architecture/plan docs traced 2026-05→2026-12; three run-state close snapshots; the acceptance matrix and unified walk; and code verification at HEAD (grep + file reads, 198 commits since 2026-12-18 reviewed by name).*
