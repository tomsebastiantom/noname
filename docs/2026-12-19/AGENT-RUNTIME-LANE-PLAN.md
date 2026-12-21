# Agent runtime build — run plan and backlog

**Run:** `2026-12-19-agent-runtime` (new run; previous runs closed/stale, never reused).
**Date:** 2026-12-19. **Coordinator:** lead.
**Inputs:** [AGENTIC-RUNTIME-BUILD-PLAN.md](./AGENTIC-RUNTIME-BUILD-PLAN.md),
[Stage 0 synthesis](./research/AGENT-LOOP-PATTERN-SYNTHESIS.md),
[Stage 0 brief](./STAGE-0-AGENT-LOOP-RESEARCH-BRIEF.md), [operating contract](../AGENT-OPERATING-CONTRACT.md).
**Live state (untracked):** `.dsh/runs/2026-12-19-agent-runtime/state.json`.
**Scratch:** `.dsh/scratch/2026-12-19-agent-runtime/`.
**Lane ledgers:** `docs/progress/L61.md`, `L64.md`, `L65.md` — one per lane; coordinator ledger
`docs/progress/coordinator.md` (append this run's entry, do not rewrite old history).
**Lane worktrees:** `C:\Workspace\noname-lane-L61` (first lane; at most 3 at once), branch
`lane/L61`, based on the pushed main at run start. Reuse only merged worktrees.

**Gates:** lanes run scoped tests/typecheck/lint only (parent-failing test first, then green).
Coordinator alone runs migrations against the shared DB where required, `pnpm verify`, full
builds, the shared stack, load tests and final live walks. Max two CPU-heavy scoped commands
globally across lanes; full gates/benchmarks/walks exclusive, writers stopped.

## Backlog (status: OPEN → BUILT (walk owed) → VERIFIED)

| ID | Workstream | Deliverable | Write scope (expected; lane may not stray) | Depends on | Status |
|---|---|---|---|---|---|
| **AR-A1** | A | Shared run tree, authority snapshot, budget envelopes: contract types, migration, helpers (`createRunRef`, grant derivation/snapshot, budget reserve/consume/release), tests | new shared run module, `agent` schema/adapter for run refs/actor, `workflows` schema for root/depth/actor fields, migration + meta, relevant tests | — | **BUILT (walk owed — W-AR-A1/shared Postgres)**; merged at `76cc0935`; ephemeral PG 24/24; full tests 6527 pass; `pnpm verify` blocked by pre-existing check:contracts |
| **AR-B1** | B | Capability contract + `invokeCapability` actor/run context; wire run-tree creation into pre-existing workflow start and agent task creation (real user permissions/catalogue/channel); capability test seam | capabilities domain/registry/invoke/audit, verticals capability types, workflows start/nested create, agent task create/adapters, bootstrap/DI, run-tree, tests | AR-A1 | **BUILT (walk owed — W-AR-B1/shared Postgres)**; merged `74b59c59`; ephemeral PG 43/43; full test 6643 pass |
| **AR-B2** | B | First-slice capabilities: convert the tools needed by `site_builder` + `localization` to domain-owned capability definitions; capability-derived Mastra tool adapter (no hand-written parallel tool path); tests | capabilities/verticals definitions for documents/layout/content/translation + agent tool adapter, tests | AR-B1 | **BUILT (walk owed — W-AR-B2/shared Postgres)**; merged `d65e80ff`; ephemeral PG 43/43; full test 6742 pass |
| **AR-B3** | B | External connection identity + explicit per-user grant + connection-filtered `tools/list` + revocation tests | new external-connections module/schema/routes, MCP auth/tools filtering, capabilities seam, bootstrap/DI, migration, tests | AR-B1, AR-B2 | **VERIFIED live (MCP create/filter/deny/revoke walk; shared PG 69 tests; migration 0019)**; merged `be64f260`; full test 6946 pass |
| **AR-E1** | E | One trace store: ClickHouse observations tables + Postgres refs if needed; trace context API (run/step/model/tool/approval spans); write path; retention/redaction contract; tests | new trace module, ClickHouse migrations/adapters, telemetry wiring, tests | AR-A1 | **VERIFIED trace store (live 23 spans; approval spans + workflow run-level span deferred)**; merged `945716ca`; migration 0003; full test 6643 pass |
| **AR-E2** | E | Standalone golden eval harness: versioned corpus, fixture mode, live-mode adapter, outcome assertions, metrics, own result store + CI fixture invocation | new agent-eval module/corpus/result store/ClickHouse migration, tests, CI config | AR-E1, AR-B1 | **VERIFIED live (fixture 13/13; live golden 2/2; ClickHouse 0004 + rows)**; merged `3f5ce78d`; suite 1.2.0 |
| **AR-D1** | D | Workflow `agent` step + explicit wake/resume + existing approvals + trace propagation, idempotent child find-or-create; tests from research D-1…D-8 | `domains/workflows` step grammar/runner/ports, workflow <-> agent wake integration, tests | AR-A1, AR-B1, AR-B2, AR-E1 | **VERIFIED live (workflow 786cdc8f two typed agents, park/approve/resume, shared envelope, 23 spans; approval spans/root span deferred)**; merged `a09b03b1` |
| **AR-C1** | C | Model gateway (AI SDK provider adapter) + native loop behind `AgentExecutor`; stop causes, tool dispatch via capabilities, budgets, trace; fixture tests | agent runtime/gateway/loop module, agent worker/executor wiring, tests | AR-A1, AR-B1, AR-B2, AR-E1 | **VERIFIED live (native workflow + live golden 2/2; cost unknown; approval spans deferred)**; merged `e846a751`; L73 follow-up `0e0207dd` |
| **AR-C2** | C | Complete native coverage: convert remaining tool wrappers to framework-neutral definitions; make native the only loop for every catalogue agent type + untyped; wire agent-eval live adapter using ModelGateway + parity against golden expectations/recorded baseline; **remove `@mastra/core`, all Mastra dependencies/wrappers/executor/types completely — no fallback/switch/backward compatibility** | remaining agent tool modules/native tools/selection/executor/composition, agent-eval live/parity, delete mastra/**, package.json/lockfile, tests | AR-C1, AR-D1, AR-E2 | **VERIFIED (Mastra removed; fixture 13/13; live golden 2/2 via L77; chain fixture-only)**; merged `6f3021a6`; full test 6962 pass |
| **AR-F1** | F | Tenant quota policy source, shared Redis limiter (agent worker + workflow resume + external/MCP calls), per-org concurrency, SLO metrics + multi-tenant load harness | policy/limiter module, worker/sweep/external wiring, metrics, load tests, docs | AR-A1, AR-E1 | **BUILT (SLO tuning owed — SLO-F1-4 FAIL, SLO-F1-1 unstable; BullMQ gauges not live)**; merged `cb81b30e`; full test 7008 pass; shared infra 19 tests pass |
| **AR-C2-live** | C | Live-model eval parity: tenant vocabulary in typed agent prompts (content types/locales from storage), correct agent briefs (no invented types/locales; one content draft in requested/default locale), bounded live smoke runs; fixture 13/13 unchanged | agent prompt/executor context vocabulary, tool definitions/briefs, tests, live eval evidence | AR-C2, AR-E2 | **VERIFIED (live golden 2/2 on merged main with gpt-4o-mini; chain fixture-only; live browser workflow walk separate)**; merged `3928e347`; full test 7031 pass |
| **AR-T1** | E/D | Trace acceptance completion: workflow run-level root `run` span across park/resume + approval spans with real approvalId/toolCallId/decision/timing; no duplicate spans; trace failure never affects run/approval | workflow runner facts/spans, agent park persistence/toolCallIds, approval route trace emission, agent route trace store wiring, tests | AR-E1, AR-D1, AR-C2 | **VERIFIED live (run f90c8210 trace 18d05f1c: 36 spans, 3 run, 3 approval; embedded PG 36 tests)**; merged `c963e3d7`; full test 7053 pass |

**Waves:** wave 1 = AR-A1 (merged `76cc0935`; walk owed on shared Postgres). **Wave 2 = AR-B1
(lane L64) + AR-E1 (lane L65) in parallel** — write scopes are disjoint (capability/authority/
wiring vs trace module/ClickHouse). Do not jump to C/D before A/B/E foundations are merged and
reviewed. After wave 2, re-plan from evidence: first-slice capabilities B2, external grants B3,
golden eval E2, then D1/C1.

**Wave 3 = AR-B2 (lane L66) + AR-E2 (lane L67) in parallel** — B2 owns the first-slice agent
tool conversion/adapter; E2 owns the new standalone agent-eval module + its own ClickHouse result
table. Disjoint files: do not edit each other's areas. D1/C1 follow B2; B3 stays blocked until
external exposure enforcement is scheduled (never expose internal-only capabilities before then).

### Wave 2 briefs (2026-12-19)

**AR-B1 (capability contract + actor/run context + handler wiring).** Read build-plan §4.1–4.4,
§4.9, synthesis C-9/C-10, A1 contract (`docs/2026-12-19/AR-A1-RUN-TREE-CONTRACT.md`). Deliver:
1) extend `CapabilityContext` / definitions with actor (`userId/public`, agent kind+id, grantId,
channel) and run (`runId`, `rootRunId`, `parentRunId`, depth) fields plus optional effect/exposure/
approval metadata needed by the first slice (defaults that do not break existing commerce/forms
capabilities); 2) make the shared `invokeCapability` path accept a prepared internal run/actor
context (or equivalent single seam) and carry it to handlers/audit/idempotency without breaking
HTTP/MCP callers; 3) wire run-tree creation into existing workflow start (root + nested child) and
agent task creation, deriving a real authority snapshot (current catalogue ∩ user permissions ∩
channel; existing capabilities are the ceiling until B2 adds more) and creating per-run budget
envelopes from policy; old rows stay fail-closed. Do not convert the first-slice tools to
capabilities or build external connection grants (B2/B3). Tests + ledger `docs/progress/L64.md`.

**AR-E1 (trace store).** Read build-plan §4.5/§E, synthesis trace decisions and the research notes
(C groups + D-5), `docs/2026-12-19/WORKFLOW-ENGINE-COMPARISON.md` storage context. Deliver a new
shared trace module: `TraceContext {traceId, spanId, parentSpanId?, runId, rootRunId, parentRunId?}`;
wide append-only observation schema for `run → step → model_attempt → tool_call → approval` spans
(org-scoped, real timings, model/provider, prompt hash/version, tokens incl. unknown flags,
finish/stop reason, tool name/args/results refs, capability/grant/approval/idempotency refs, parent
span); ClickHouse migration(s) under `packages/server/clickhouse/migrations` (new dedicated table,
not `analytics_events`), storage/write API with batching/queue pattern from analytics if needed,
large payload refs instead of inline blobs, redaction/retention policy fields; tests. Do NOT wire
the agent loop/executor/worker/tool calls yet (C/D will call the module), do not touch capabilities,
workflows or agent schema; keep changes in new trace module + ClickHouse migrations + its tests/
contract + ledger `docs/progress/L65.md`. Do not modify the release eval domain or Evidence. 

### Wave 3 briefs (2026-12-19)

**AR-B2 (first-slice capabilities — site_builder + localization).** Read the B1 contract
(`docs/2026-12-19/AR-B1-CAPABILITY-CONTEXT-CONTRACT.md`), research synthesis C-9, existing agent
tool modules (`mastra/tools/agents/site-builder.ts`, `localization.ts`, `read-tools.ts`,
`draft-tools.ts`, `generate-content-draft.ts`, `generate-layout-draft.ts`, `read-document.ts`).
Convert the tools needed by the first two-agent slice — `readDocument`, `readContentInventory`,
`generateLayoutDraft`, `generateContentDraft`, `generateTranslatedContentDraft` — into
domain-owned capability definitions with one contract each (name, description, input schema,
effect `read`/`propose`, exposure/approval metadata, handler) preserving their existing
validation/authorization semantics (per-document agent scope, draft sink, artifact/token
collectors, AI-pipeline proposal validation, read caps, untrusted-data envelope, no live
writes). Derive the Mastra tool definitions from those capability definitions (schema/name/
description from one source) and execute through the single capability invocation seam with the
run/actor context from B1 so authorization/idempotency/audit are shared — no hand-written parallel
tool path. Per-run dependencies (draft sink, tokens, artifacts, runContext) may require a run-local
capability catalogue/resolver built from the definitions; decide and record. **Do not register
internal-only agent capabilities in the global HTTP/MCP registry** unless exposure is enforced
(B1 exposure is declarative only; B3 owns that) — keep them internal to the run catalogue or
otherwise unreachable via HTTP/MCP. Keep the per-agent allowlists and all existing safety tests.
No B3 external grants, no C loop/model gateway, no D workflow step, no E trace wiring. Update/
add tests for derived tools, metadata, authorization/audit/idempotency via the seam, parity with
the old tool behaviour, and the existing site-builder/localization/read/draft suites. Ledger
`docs/progress/L66.md`; commit only in worktree `C:\Workspace\noname-lane-L61` (branch lane/L66).

**AR-E2 (standalone golden eval harness).** Read build-plan §E, synthesis, and the eval decisions:
agent eval is standalone — not the release `eval` domain, no Evidence records, no shared kernel/
report with release eval. Deliver a new agent-eval module (own domain/package location) with:
(1) versioned suite/corpus format + first golden cases for the first-slice agents (site_builder,
localization and the two-agent chain as the seam allows); (2) a fixture mode (recorded model/tool
responses, no network) suitable for CI and a live-mode adapter interface for the coming model
gateway (can be marked unavailable until C exists); run real agent tool/executor code where
available (existing Mastra executor/mocks) or define the runner seam C/D must implement, but the
harness and fixture path must work and be tested now; (3) outcome assertions: draft validates via
the applier, correct tool chosen, forbidden tool refused/not offered, write requires approval,
budget respected, injection refused, cross-tenant denied; use existing `agent_approvals` as
labels where applicable; (4) per-case results in an own append-only ClickHouse eval table via a
new migration (not `analytics_events`, not Evidence), plus Prometheus metrics with
`noname_agent_eval_*` names and bounded labels per plan (success rate, tool-selection accuracy,
invalid-tool rate, unauthorized attempts, approval acceptance, cost/run, p50/p95 latency,
retries); (5) CI fixture-mode entry point/script + docs/contract. Do NOT touch the release eval
domain, Evidence, agent loop/model gateway, workflow step or trace runtime wiring. Ledger
`docs/progress/L67.md`; commit only in worktree `C:\Workspace\noname-lane-L62` (branch lane/L67).

**AR-A1 handoff — handler wiring ownership (recorded 2026-12-19 after dual review):** AR-A1 ships
the shared helpers and migration but no production handler calls `createRunRef` yet.
**AR-B1 owns wiring the pre-existing handlers**: workflow start (root run and nested-workflow
child creation) and agent task creation (`createAgentService.create`) call `createRunRef` with the
real capability catalogue/user permissions/channel. **AR-D1/AR-C1 use the shared helpers for new
runs**: the workflow `agent` step and agent child runs use `createRunRefTx` + `reserveBudgetTx`
for atomic creation + first reservation; C calls reserve/consume/release around gateway usage.
Neither takes a separate parent pre-create hold: a child per-call reserve already rolls up the
ancestor chain. This is part of B1's deliverable, not dropped after A1.

## Lane AR-A1 brief (first worker)

Read the contract, this plan, build-plan §4 (contracts 4.1–4.4), §4.9 (what A builds, reuse map),
and the synthesis. Implement **only AR-A1**:

- Shared run registry/tree: `root_run_id`, `parent_run_id`, `depth`, kind (workflow/agent),
  agent/connection actor fields, grant snapshot. Decide the lightest implementation that keeps
  existing workflow/agent ids working (shared `run_refs` table or shared columns + resolver —
  record the alternative and choice). Existing `workflow_runs.actor_permissions` stays readable;
  old runs without an authority snapshot fail closed.
- Budget envelopes + ledger: per-run limits (tokens + optional cost), parent-child envelope,
  atomic reserve → consume → release semantics with concurrency-safe SQL; helper API for the
  loop/gateway to call. Existing org-period spend policy stays the root limit.
- Shared authority helper: derive child snapshot = parent grant ∩ child catalogue ∩ user
  permissions ∩ channel exposure; never widen; live revocation re-check hook point. Grant
  metadata/core may depend on existing capability registry but do not build workstream B's
  catalogue/external connection UI.
- Tests that fail on the parent tree then pass: subset/narrowing, cross-org parent/child refusal,
  depth cap, concurrent reserve cannot overspend, child cannot exceed parent, retry/idempotency
  no double charge, unused reserve released once, old-run fail-closed. Follow existing
  DB-gated/integration test patterns; run only the scoped suites named in your ledger.
- Ledger `docs/progress/L61.md`: reproduction/root cause (if any), decisions with alternatives,
  migration evidence, gates with commands/exit codes, next walk recipe. No shared-stack restart,
  no full `pnpm verify`, no push.

**Status vocabulary:** OPEN → BUILT (walk owed — Wn) → VERIFIED. A1's "walk" is a coordinator-run
migration + integration proof against the shared Postgres (or documented DB-gated test command if
that is the project's accepted proof for a foundation row); no feature is VERIFIED until that
evidence exists. Dual review (standards + spec/DDD) and coordinator merge are mandatory.

## Current environment facts (2026-12-19, checked)

- Main was 3 commits ahead of origin/main; planning docs committed at `562d9bf7` and pushed.
- `origin/main` then = `562d9bf7` (this plan adds one docs commit before any lane).
- Existing lane worktrees are `prunable` (directories missing); previous runs
  `2026-12-09-admin-access` and `2026-12-16-platform-upgrade` are stale/closed, `.dsh/current-run`
  was empty. Start fresh; do not reuse.
- State and scratch stay untracked; tracked evidence goes in this dated folder or `docs/progress`.

**Run update 2026-12-19 (after wave 1):** AR-A1 implemented in lane L61, reviewed twice (first
FAIL, fixes, delta PASS), merged at `baa2a69e` + silent-catch fix `76cc0935`, tag `l61-merged`.
Evidence: [WALK-AR-A1.md](./WALK-AR-A1.md). Shared Postgres unreachable (Debian host down), so
AR-A1 stays BUILT (walk owed) until the migration + DB-gated suite run there; ephemeral PG 17
walk on the merged tree passed 24/24. Full tests pass (6527/101 skipped); workspace typecheck
exit 0; `pnpm verify` cannot be green because pre-existing `check:contracts` (42 vs baseline
18) and biome (293 errors) fail identically on base. Handler wiring remains AR-B1 ownership.

**Run update 2026-12-19 (after wave 2):** AR-B1 (lane L64 -> merged `74b59c59`, tag `l64-merged`)
and AR-E1 (lane L65 -> merged `945716ca`, tag `l65-merged`) both dual-reviewed: AR-B1 spec first
FAIL on production agent-type wiring → fixed `5cb27de1` → both delta PASS; AR-E1 standards first
FAIL on flush/close race → fixed `b924c275` → delta PASS; spec delta FAIL on same-store resume →
fixed `4689d9e2` → delta PASS; full test raw-Error ratchet fix `a5950327` → merged `945716ca`.
Coordinator evidence on merged final `945716ca`: ephemeral Postgres 17 walk (B1) migration exit
0 and **43/43** run-tree tests passed; full `pnpm test` **981 files passed | 24 skipped, 6643
tests passed | 107 skipped, exit 0**; `pnpm -r typecheck` exit 0. Shared Postgres/ClickHouse
walks still owed (Debian host down). Evidence: WALK-AR-B1.md, WALK-AR-E1.md. Next wave: AR-E2
(golden eval harness) and AR-B2 (first-slice capability conversions) — B2/B3 can proceed once
shared DB walk is done; D1/C1 after B2.

**Run update 2026-12-19 (after wave 3):** AR-B2 (lane L66 -> merged `d65e80ff`, tag `l66-merged`)
and AR-E2 (lane L67 -> merged `3f5ce78d`, tag `l67-merged`) both dual-reviewed after first FAIL
findings; B2 fixes `9499fce3`; E2 fixes through `ea070cc0`/`31f40ade`. Merging both surfaced a
cross-lane integration break: E2 fixture runtime lacked B2 `deps.capabilities` → golden eval
7/5/1; fixed by L68 fixture reconciliation (`2a1991fa`), which itself passed dual delta review
after permission-intersection fidelity fix (`a2c89e11`). Full `pnpm test` then found E2
silent-catch guard (3) and B2 encoding/mojibake regressions; fixed by L69 (`7094c452`, catch →
noteSwallowed) and L70 (`424c7c54`, UTF-8/BOM restoration). Final merged main `424c7c54`:
`pnpm -r typecheck` 0; full `pnpm test` **995 files passed | 24 skipped; 6742 tests passed | 107
skipped; exit 0**; `pnpm agent:eval` **13/0/0**; embedded PG 17 B1/B2 walk **43/43**, migration
exit 0. Shared Postgres/ClickHouse still unreachable (host down): B2/E2 remain BUILT (walk
owed); AR-E2 live adapter awaits C1; D1 next after B2. Evidence: WALK-AR-B2.md, WALK-AR-E2.md.

**Run update 2026-12-20 (after wave 4):** AR-D1 (lane L71 -> merged `a09b03b1`, tag `l71-merged`)
implemented workflow `agent` step, explicit durable wake, CAS task transitions, approval/resume
semantics, timeout/cancel/failure mapping, authority delegation, trace propagation and tests.
Reviews: spec first FAIL (5 P1) → fixes `8b78668b`; delta FAIL (retry result facts, parkForApproval
CAS, dropped task events) → fix `25b4220b`; final deltas PASS after kill-switch CAS/rejection
re-read/ledger cleanup `439f4f80`. Coordinator: full `pnpm test` **1000 files passed | 24 skipped
(1024); 6809 tests passed | 108 skipped (6917); exit 0**; `pnpm -r typecheck` 0; `pnpm agent:eval`
13/0/0; embedded PG 17 run-tree+handler-wiring **44/44**, migration exit 0. AR-D1 remains BUILT
(walk owed shared PG/CH; run-level span and approval spans deferred to C/toolCallId). Next wave:
AR-C1 native loop/model gateway + AR-B3 external grants (after D1; disjoint scopes if possible);
shared infra walks when Debian host returns. Evidence: WALK-AR-D1.md.

**Run update 2026-12-20 (after wave 5):** AR-C1 (lane L72 -> merged `e846a751`, tag `l72-merged`)
shipped `domains/agent/native` (single-step AI SDK adapter versions `ai@7.1.15` / `@ai-sdk/openai@4.0.141`
/ `@ai-sdk/anthropic@4.0.125`; own gateway/loop, no SDK loop), native selection env for
site_builder/localization with Mastra fallback, budgets/stop causes/tool batching/structured output/
hooks/transcript/trace spans. Reviews: multiple FAIL→fix rounds (`20f0aa48`, `aabb84e7`); final both
PASS. L73 (lane L73 -> merged `0e0207dd`, tag `l73-merged`) fixed the pre-existing D1 workflow-child
context gap (catalogue-typed children get AgentRunContext/agentSlug; forged reserved input stripped;
tests). Coordinator final `0e0207dd`: full `pnpm test` **1012 files passed | 24 skipped; 6920 tests
passed | 108 skipped; exit 0**; `pnpm -r typecheck` 0; `pnpm agent:eval` 13/0/0; embedded PG
44/44. No live provider call; shared Postgres/ClickHouse walk owed. Open: approval spans (no
approvalId+toolCallId), A1 envelope planner-only for capability generation tokens, cost unknown,
per-agent runCeiling vs org policy, C2 parity/removal of Mastra, B3 external grants, F1 fairness.
Next wave: AR-B3 external connection grants + AR-C2 parity/Mastra removal when scopes allow; F1 later.

**Wave 4 = AR-D1 only (lane L71)** — the workflow `agent` step touches shared workflow/agent wake
vocabulary and the first-slice value-slice semantics. B3 external grants and C1 native loop wait
for D1 to merge (then may run in parallel if scopes remain disjoint). Shared Postgres/ClickHouse
walks remain owed; no new schema is expected for D1 (use existing `workflow_runs` facts/link
columns and A1 helpers; if a migration proves required, coordinate before writing it).

### Wave 4 brief (2026-12-19) — AR-D1 workflow `agent` step

Read build-plan §4.6, §4.8, §4.9, D-1…D-8 in the synthesis, the D research note
`docs/2026-12-19/research/workflow-agent-step-patterns.md`, the A1/B1/B2 contracts, and the
existing workflow child-run machinery (`runSubWorkflow`, `findChildRun`, `decideChildRun`,
`settleParentOf` + `claimRun` CAS, `cancelDescendants`, stranded-parent recovery). Add the new
workflow step kind `agent` to the grammar/step variants/manifest and the runner:

- Input: `agentType`, prompt/input data reference, optional output mapping and timeout; result
  `{runId, output, draftIds}`. Parent facts hold references/summaries only, never transcripts.
- Execute: validate/allow agent type → find-or-create child agent task by `(orgId,parentRunId,
  stepId)` → create/link child with A1 authority grant + budget envelope (use the shared
  `*Tx`/handler helpers; do not take a separate parent pre-hold — per-call reserves roll up) →
  persist link before returning → park parent `waiting` (wait reason derived from child, no
  polling). First slice is sync-wait for parent. D1 must create the child through the same
  agent task + run-tree path as production, not a fake row.
- Explicit push wake: child terminal transition (completed/failed/cancelled) settles parent once
  via `claimRun` CAS; approval decision wakes the parked child (existing `resumeFromApproval`
  CAS + enqueue), parent advances only on child terminal. Use/write outbox or existing queue/
  event so a crash between terminal write and wake recovers; recovery sweep is safety net only,
  never primary. Duplicate wake/late wake is a no-op. No `pollIntervalSeconds`.
- Approvals: reuse `agent_approvals` + existing review UI/routes; no workflow approval table.
  Rejection/timeout/cancel/late/duplicate semantics per D-3/D-6; default deny/fail for timeout
  (`agent_timeout`/`agent_approval_timeout`, catchable), optional continue-on-denial; never
  auto-approve; approval identity bound as far as existing `agent_approvals` permits; no
  cross-child/run carry.
- Failure semantics: started child never auto-retried by parent; only pre-child dispatch may
  retry; explicit retry creates new child + new reservation. Child failed/cancelled/timeout/
  budget/killed map to explicit parent outcomes/catch branches; cancel cascades to child;
  crash/lost wake re-reads child/approval and settles once.
- Authority/budget: child grant is the A1 intersection snapshot (parent ∩ agent catalogue ∩
  user permissions ∩ channel); reserved from parent remaining; approvals/cancel propagate;
  retained run-tree contract. Do not modify B3 external grants or C's loop/gateway.
- Trace: propagate one `TraceContext` from workflow step → child agent run → wake; record
  `traceId`/`spanId` references in facts/events and, using E1's trace module where practical,
  write workflow step/wake/approval spans (provider/model/tool spans remain C's wiring). Facts
  store refs only; trace store owns detail.
- Reuse existing child-run/lease/CAS machinery; do not add a second run store or approval model.
  Tests: grammar/validation, find-or-create/retry/idempotency, park/wake/duplicate wake, approval
  approved/rejected/timeout/cancel/late, failure/cancel/timeout/budget, authority/budget,
  cross-org, trace propagation, existing `subworkflow-park`/`cancel-race` green. Run scoped
  tests/typecheck/biome; no full verify/shared stack/push. Commit on `lane/L71` in worktree
  `C:\Workspace\noname-lane-L61`, ledger `docs/progress/L71.md`. Report SHA, decisions,
  tests/exit codes, open items, coordinator commands.

**Wave 5 = AR-C1 only (lane L72)** — native loop + model gateway. B3 external grants waits for
C1 (both would edit bootstrap/DI; keep one writer). Wave 6: AR-B3 + AR-F1 in parallel; then AR-C2
parity/removal and remaining value-slice walk. Shared infra walks remain owed.

### Wave 5 brief (2026-12-20) — AR-C1 model gateway + native loop

Read build-plan §5 (C primitives), Stage 0 synthesis C-1…C-11, the R1/R2 research notes (latest
Mastra/OpenAI Agents SDK/Vercel AI SDK/LangGraph; PydanticAI/AG-2 etc.), B1/B2/E1/D1 contracts,
the B2 capability definitions and the golden eval harness. Implement:

- **ModelGateway** on Vercel AI SDK provider packages (`ai` + `@ai-sdk/openai` + `@ai-sdk/anthropic`,
  Apache-2.0) as the single-step provider adapter (C-10): we own credential/model resolution (reuse the
  existing Vault/provider-key path), model allowlist, budget, usage normalisation (missing vs zero,
  unknown cost), finish/stop-reason normalisation, retry policy and attempt accounting. Use only the
  library's single-step model call — NOT its agent loop/ToolLoopAgent/tool execution/state. Disable or
  align internal SDK retries so our gateway is the single retry owner. Pin versions in package.json and
  lockfile; record exact versions. No live network in tests; fixtures/fakes.
- **Native loop** behind the existing `AgentExecutor` for the first-slice agent types (`site_builder`
  / `localization`, plus untyped/legacy where applicable). Keep Mastra available as the fallback for
  other types; make native selection real in production composition via a config/env/dependency switch
  (do not remove `@mastra/core`; C2 does parity/cutover). Do not let another agent type regress.
- Implement C-1…C-11 contract: one pure iteration = one model call + validated tool batch + one
  continuation decision; explicit stop causes (`model_finished`, `max_steps`, `stop_condition`,
  `budget_exhausted`, `cancelled`, `approval_required`, `failed`, `invalid_output`) separate from
  provider finish reason; model-visible redacted tool errors for invalid args/unknown tool/execution
  error/output validation/rejection, while authorization/revocation failures abort; batch atomic
  against limits and parallel-safe bounded (sequential when approval/suspend/side effects); reserved
  args stripped; active tool set enforced; typed dependencies/context excluded from model schema.
- Usage/budget: gateway returns normalised per-attempt usage; charge every provider attempt that
  reached the model; reserve → consume actual → release unused against the A1 budget envelope
  (`reserveBudget`/`consumeBudget`/`releaseBudget`; `*Tx` only where composing); check budget, kill
  switch, grant revocation and cancellation before model/tool calls; suspended-step usage counted once.
- Structured output: deterministic JSON-schema validation + at most one bounded repair turn; then
  `invalid_output`; no LLM judge/authorization; output/tool retry budgets separate. Canonical
  transcript owned by us (role, tool_call_id, result/error, content parts), provider adapters map;
  preserve signed thinking blocks across resume; truncation explicit/bounded; tool_call_id round-trip
  tests for both providers.
- Hooks: explicit before-run/model, after-model, before/after-tool, after-iteration; allow/block/
  replace/retry/approve verdicts; fail closed; budget/kill/approval/trace enforcement lives in the
  loop, not swallowed callbacks.
- Gateway retry: retry only 408/425/429/5xx/network; not 400/401/403/404/409/quota/abort; honour
  Retry-After < 60 s; capped exponential backoff + jitter; per-attempt timeout vs total deadline; failed
  attempt discards pending tool calls/approvals; attempts charged/recorded; no non-idempotent tool
  retry. Single retry owner.
- Tools: consume the B2 framework-free capability definitions/catalogue; dispatch through the single
  `invokeCapabilityForRun` seam with stored actor/run; no second tool handler path. Preserve agent
  allowlists, approvals (`agent_approvals`/parking semantics from worker/D1), drafts/artifacts/tokens,
  per-document auth; do not auto-approve; model-authored resume data cannot grant consent.
- Traces via E1 `TraceStore`: real run/step/model_attempt/tool_call spans (approval spans where
  toolCallId available), prompt hashes/usage/status/stop reason; trace failures must not replace a
  run result (wrap/log per E1 contract); no second trace schema; workflow D1 run/trace refs stay.
- Tests: fixture model gateway (recorded tool calls/usage/finish/errors) covering every C-1…C-11
  item from synthesis test list; tool schema/validation; retries/usage; structured output repair;
  budgets/stop causes/cancel/kill/approval; transcript/tool_call_id round-trip; adapter normalisation;
  worker/executor selection; existing agent, capability, agent-eval, workflows and platform guard
  suites stay green. Golden eval fixture 13/13 must remain green (native mode may be added as another
  suite after C2 parity; at minimum no regression).

Scope: new gateway/loop module + minimal agent worker/executor/index/composition/bootstrap wiring
(bootstrap 985-line ratchet — extract helpers to composition as D1 did). No B3 external grants, no
removal of Mastra, no workflow grammar changes, no UI, no new run store. No shared stack/browser;
scoped tests/typecheck/biome; no full verify/push. Commit on `lane/L72` in worktree
`C:\Workspace\noname-lane-L61`, ledger `docs/progress/L72.md`. Report SHA, design/alternatives,
versions/gates, open issues, coordinator commands.

**Wave 6 = AR-B3 only (lane L74)** — external connection identity/grants/filtered MCP tools/list.
C2 parity/removal and F1 fairness follow; B3 owns bootstrap/MCP/auth/drizzle this wave to avoid
shared-file conflicts. C1/L73 merged at `876b0153` (no live provider/shared walk yet).

### Wave 6 brief (2026-12-20) — AR-B3 external agent authority

Read build-plan §3/§4.1/§4.3, Stage 0 research, B1 `AR-B1-CAPABILITY-CONTEXT-CONTRACT.md`, B2
first-slice contract, A1 run-tree contract and current MCP/capability/auth code. Implement a
distinct external-client identity acting **on behalf of one user**, with default-deny explicit
grants:

- New org-scoped tables/service (migration `0019_*`; no edits to old migrations): external
  connection per org+user with a distinct credential (hash only stored; token shown once on
  creation), label/status, revokedAt/expiresAt optional, createdBy/audit. Explicit grant list of
  named capabilities (no wildcard, no implicit inherit; unknown/disabled/internal-only capability
  rejected). A connection may be created only by the authenticated user for themselves; list/revoke
  own connections via HTTP routes (no UI required). A granted capability must be within the user's
  current capability set/permissions and external/public exposure.
- MCP `tools/list` is filtered per connection: only explicitly granted capabilities that are
  exposed to external/MCP and currently permitted for the user. No valid connection = no tools
  (default deny). `tools/call` rejects any non-granted capability even if user could call it via
  HTTP; effective authority = user's current permissions ∩ explicit connection grant ∩ capability
  exposure ∩ resource authorize. Internal-only capabilities never exposed; B1's declarative
  exposure must be enforced on the MCP transport path. HTTP `/api/capabilities` user-authenticated
  behavior stays unchanged.
- Distinct external identity in context/audit: actor `{agent:{kind:"external",id:connectionId},
  grantId: connectionId, channel:"mcp", userId}`; audit includes connection id + user + channel;
  idempotency bound to connection/run (no cross-user). If feasible create/use an `external_call`
  run-tree row per connection call/session with A1 authority snapshot + budget/rate context
  (plan §4.3/§E expects external_call run); otherwise use the shared capability seam with an
  equivalent stored actor/authority and record the chosen design. No shared org-wide bearer token.
- Revocation/expiry checked per request (immediate); user permission loss also denies (existing
  role cache bound documented). Grant removal denies next call/list. No token prefix/logging
  leakage.
- Tests: connection create/list/revoke; token hashing/one-time display; default-deny no-connection;
  filtered tools/list; explicit grant subset; user-permission ceiling (cannot grant/use beyond user);
  internal exposure never listed/called; MCP tools/call non-granted rejected; revocation/expiry/
  permission loss immediate; audit/idempotency attribution; existing HTTP/MCP tests updated
  correctly. No B3 UI, no C2/F1 changes, no release eval/Evidence.

Scope: new external-connections domain/schema/routes + capabilities/MCP/auth integration +
bootstrap/DI + migration + tests. Keep bootstrap under 985 ratchet (extract composition helper).
Run scoped tests/typecheck/biome/migration checks; no full verify/shared stack/push. Commit on
`lane/L74` in worktree `C:\Workspace\noname-lane-L61`, ledger `docs/progress/L74.md`. Report SHA,
design/alternatives, tests/exit codes, open issues, coordinator commands.

**Run update 2026-12-20 (after wave 6):** AR-B3 (lane L74 -> merged `807f5454`, route-contract fix
merged `be64f260`, tag `l74-merged`) implemented external connections/grants, hashed one-time
credentials, live exposure/user-permission validation, connection-only MCP filtered tools/list,
default-deny calls, external_call run row/audit/idempotency, revoke/expiry/race CAS. Reviews:
standards/spec FAIL (stale mcpExposed snapshot rejected late forms capabilities; malformed tool
name non-JSON-RPC; revoke-vs-replace-grants race) → fixed `a1436b98` → both delta PASS. Full suite
then caught unvalidated 4 HTTP route responders → contracts/fix `7c0b72ad` → route-contracts green.
Coordinator final `be64f260`: full `pnpm test` **1016 files passed | 25 skipped; 6946 tests
passed | 112 skipped; exit 0**; `pnpm -r typecheck` 0; `pnpm agent:eval` 13/0/0; embedded PG B3
4/4 migration exit 0. Shared Postgres/live MCP walk owed. Next wave: AR-C2 parity/cutover/removal
of Mastra or AR-F1 fairness; remaining objective includes live infra walks when Debian host returns.

**Shared infrastructure restored 2026-12-20:** Debian host reachable; Postgres migrations 0018/0019
applied and DB suites (run-tree + external-connections) **69/69 passed** on shared DB; ClickHouse
migrations 0003/0004 applied (head 0004), `agent:eval --store=clickhouse` 13/0/0, 13 result rows
read back; trace_observations ReplacingMergeTree verified. See
`WALK-SHARED-INFRA-2026-12-20.md`. Live browser/product walks, live provider/C2 parity, F1
fairness/SLO remain.

**Wave 7 = AR-C2 only (lane L75)** — complete native coverage, parity evidence and **complete
Mastra removal now** per owner decision 2026-12-20: dev-only, no backward compatibility, no
`AGENT_NATIVE_LOOP` switch/fallback. F1 fairness waits for C2 to avoid shared agent-worker/
bootstrap conflicts. Shared DB/ClickHouse are reachable (verified 2026-12-20) and live provider
keys exist in `.env` (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `MASTRA_PLANNER_MODEL`); run live
eval smoke only through the model gateway with a small bounded task and record cost.

### Wave 7 brief (2026-12-20) — AR-C2 native coverage, parity and complete Mastra removal

Read build-plan §5/Stage 3–4, synthesis C-1…C-11 and cutover plan, C1 contract/ledger, B2
framework-free definitions, agent-eval README/contract, and current `native/selection.ts`,
`mastra/tools` and agent-eval `live.ts`.

1. **Remaining tool conversion:** all agent tools still built with `createTool`/Mastra
   (`mastra/tools` wrappers: generate-state-machine-draft, list-folder-documents, nango-trigger,
   patch-layout-draft, read-analytics, agents/draft-tools, update-draft-field, agents/read-tools,
   agents/read-external-site, any others found) must become framework-neutral tool definitions
   (same schemas/descriptions/handlers/safety semantics) consumed by the native loop. Keep
   capability-derived tools going through `invokeCapabilityForRun`; do not duplicate tool paths.
   Move adapter-only code out; there is no fallback — delete the Mastra wrappers rather than
   keeping a second definition source.
2. **Native only:** make the native loop the only path for every catalogue agent type and untyped
   runs; delete the selection env switch/fallback (`AGENT_NATIVE_LOOP`, agent-type allowlists)
   and the Mastra executor. Keep per-agent catalogue/allowlists/guards/approval/draft/artifact/
   token/trace/budget semantics identical; test every typed agent + untyped.
3. **Live eval adapter + parity:** implement `AgentEvalLiveAdapter` in agent-eval using the
   C1 ModelGateway (single-step AI SDK, no network mocks in live mode) and a real executor/tool
   driver; implement an eval/parity runner/CLI that checks the golden corpus against expected
   outcomes and recorded baseline evidence (no Mastra runtime fallback; fixture first, live model
   smoke for at least one first-slice case when provider env keys work, bounded low-token prompt/
   cost, record model/version/cost/latency). It must fail clearly if provider unavailable; never
   fake live as fixture. Produce a report with pass/fail, assertions, tool sequence, tokens,
   latency, and any divergence; golden fixture 13/13 must stay green. No Evidence/release-eval
   coupling.
4. Tests: converted tools parity across existing agent tool suites; native loop/integration with
   real tool definitions; all agent types native-only; live adapter selection/credentials/errors;
   parity/eval CLI fixture mode; platform/encoding/silent-catch guards. **Remove `@mastra/core` and
   all Mastra dependencies/files/env switches now**; zero Mastra references remain. No B3/F1
   changes beyond minimal shared types.
Scope: agent native/tools/selection/executor/composition + agent-eval live/parity + bootstrap
if needed (≤985 ratchet). Run scoped tests/typecheck/biome/agent:eval; parity CLI fixture and
live smoke if credentials work. Commit on `lane/L75` in `C:\Workspace\noname-lane-L61`, ledger
`docs/progress/L75.md`; report SHA, design, tools converted, parity numbers, gates, open issues.

**Run update 2026-12-20 (lane L75, owner scope change):** the owner changed C2 from
"parity first, remove later" to dev-only removal immediately. L75 therefore implemented C2a and
C2b together: all 16 remaining tool definitions moved to framework-neutral
`domains/agent/tool-definitions/` and the 5 capability-derived tools still execute through
`invokeCapabilityForRun`; the native loop is the only `orchestrate` executor for every catalogue
type and untyped runs; `AGENT_NATIVE_LOOP` selection, the Mastra wrapper folder
(`domains/agent/mastra/**`), the Mastra capability adapter, `@mastra/core` and its lockfile entry
were removed; `MASTRA_PLANNER_MODEL` became `AGENT_PLANNER_MODEL`; agent-eval runs both fixture
execution modes through the real native executor and implements live mode over the C1
ModelGateway. Scoped evidence after the review-fix round: agent+agent-eval+composition+guard
suites **96 files passed / 4 skipped; 658 tests passed / 17 DB-gated skipped**, `agent:eval`
fixture **13/13** (`first-slice@1.2.0`), `pnpm -r typecheck` exit 0, changed-file biome clean,
platform/encoding/silent-catch/layering guards green. Review fixes: live observations no longer
read fixture cost/retry metadata (mode-aware, telemetry emitted for parked/failed runs), one
capability outcome policy (`executeCapabilityTool`) shared by the native loop and definition
wrapper (native loop builds capability tools once; authority aborts preserved), `AGENT_PLANNER_MODEL`
is the only model env (legacy aliases tested as ignored), suite version bumped to `1.2.0` for
the `native-script` label, untyped stale allowlist ids filtered, and dead guard/registry aliases
removed. Live smoke used
`openai/openai/gpt-4o-mini` through the OpenRouter base URL (the committed `.env` value
`openai/stealth/ox-alpha` returned 404 from the provider); three bounded cases ran with real
tokens/latency, cost unknown (AI SDK does not price), and failed golden assertions due to
real-model tool-sequence divergence — recorded in `docs/progress/L75.md`. Remaining
`check`/`check:contracts`/`check:surface` failures are pre-existing baseline budgets unrelated
to this lane (the only new surface violation, adapter-factory naming, was removed).

**Wave 8 = AR-F1 only (lane L76)** — tenant policy, shared Redis fairness/rate limiter,
per-org concurrency for agent worker + workflow resume + external/MCP calls, SLO metrics and
multi-tenant load harness. Shared Postgres/Redis/ClickHouse are reachable; no F0/UI work.

### Wave 8 brief (2026-12-20) — AR-F1 tenant fairness, quota and scale

Read build-plan `F in concrete terms` and `Scale path` (§6), A1 budget contract, B1/B3 external
call/run authority, E1/E2 metrics/traces, D1 wake/recovery and current agent worker/scheduler,
workflow resume sweep, external-connections/MCP, tenant settings and platform metrics/Redis code.

1. **One tenant runtime policy source:** extend the existing tenant settings/agent policy source
   (no second quota store) with org-level and optional per-agent/channel overrides for max
   concurrent runs, runs/minute + burst, allowed models/providers where applicable, and reuse
   existing token/cost budget policy. Resolve policy once with explicit defaults/enterprise
   override semantics; document fields and read paths. Keep A1 budget reservation as spend limit;
   F1 limiter is rate/concurrency only. Migration only if the existing settings storage requires
   it (new migration, no old edits).
2. **Shared Redis limiter:** distributed atomic token-bucket/rate + per-org concurrency leases
   keyed by org/agent/channel/provider, using the shared Redis URL (no process-local limiter);
   fail closed or conservative on Redis outage (no spin), TTL/release idempotent, lease cleanup
   after crash; injectable clock/Redis for tests. Integrate before executing:
   - agent worker (acquire org concurrency slot + rate token before claim/run; denied job
     delayed/requeued with bounded backoff, not dropped or busy-looped; release on all exits);
   - workflow resume sweep (per-org claim caps/fairness: one heavy org cannot consume a tick;
     acquire/release limiter, round-robin/weighted or per-org quota, oldest-due within org);
   - external/MCP capability calls (B3 connection channel) subject to the same org quota; no
     separate quota system, no bypass via HTTP/MCP.
   Per-org concurrency slots must prevent one tenant from filling workers/sweep; document exact
   fairness algorithm and prove a synthetic heavy org cannot starve light orgs.
3. **Metrics + SLOs + load test:** instrument queue depth/oldest job age, sweep duration, per-org
   claimed shares, wake/advance latency p95, lease reclaims, 429/backoff counts, limiter denials,
   spend per run/org (reuse existing metrics layer/Prometheus; no analytics_events reuse). Write
   `AR-F1-FAIRNESS-SLO.md` with explicit SLO definitions/targets and measurement method. Add a
   repeatable multi-tenant load harness (synthetic orgs, one heavy; bounded and isolated keys;
   script + test) and run it against shared Redis/Postgres/ClickHouse; record measured
   p50/p95, shares, denials, wake/sweep latency, queue depth, crash/release behavior and any SLO
   failures. Do not claim scale beyond measurements; partitioning/sharding only if measurements
   fail (document). Load test must not leave production data or long-running processes.
4. Tests: limiter atomicity/TTL/release/fail-closed/conservative outage, policy resolution/overrides,
   worker permit/deny/release/backoff, sweep per-org fairness, MCP/external quota enforcement,
   metrics emission, load harness smoke; platform guards/typecheck/biome. No UI, no C2/native
   changes, no Evidence/release-eval coupling.
Scope: policy resolver + limiter module/platform Redis + agent worker/sweep/external-call wiring +
metrics + load harness + docs/tests + bootstrap/composition/migration if needed (≤985 ratchet).
Run scoped/affected tests, typecheck, biome, guard checks; run load harness against shared infra;
commit on `lane/L76` in `C:\Workspace\noname-lane-L61`, ledger `docs/progress/L76.md`. Report SHA,
design/fairness algorithm, policy fields, test/load numbers, SLO results, open issues.

**Wave 9 = AR-C2-live only (lane L77)** — live-model eval parity. The live smoke on 2026-12-20
ran real provider calls but failed golden assertions: site_builder invented content type
`landing-page`/`Yoga Studio Landing Content` and proposed extra content drafts (per enabled locale)
because the typed prompt promised an inventory that lists content types while the
`readContentInventory` tool requires a type and does not enumerate them; localization read twice
without translating for the same vocabulary reason. Wave 9 supplies real tenant vocabulary to the
typed prompt, corrects the briefs, and re-runs bounded live smoke without weakening the fixture.

### Wave 9 brief (2026-12-20) — AR-C2-live live-model parity

Read `agentSystemPrompt`/`orchestrateSystemPrompt`, native executor prompt assembly, capability
`readContentInventory` input/output, site_builder/localization briefs and agent prompt tests,
`docs/2026-12-19/AGENT-EVAL...`/E2 contract, C2 live driver and `docs/progress/L75.md` live smoke
results. Do not change golden assertions/corpus to fit a model; do not reintroduce Mastra or a
fallback.

1. **Tenant vocabulary in typed prompts:** before building the typed system prompt, resolve the
   tenant's registered content type names (`documents.findContentTypes` bounded page, or an
   equivalent existing port) and enabled/default locales (`getTenantSettings`); expose them in
   `agentSystemPrompt` as an explicit, envelope-safe tenant vocabulary (names/locales only; no
   content bodies), with bounded size and a safe fallback if storage/read fails (log per
   swallowed convention, run still starts). Keep the untrusted-data envelope rules and prompt
   injection tests. Test prompt includes types/locales and excludes arbitrary content data.
2. **Correct agent briefs/tool guidance:** site_builder must read inventory for a registered
   content type (the prompt vocabulary lists them), propose exactly one layout draft plus one
   content draft in the requested locale or tenant default (do not create one per enabled locale
   unless the user explicitly asks for translations), and never invent types/locales; localization
   must use the target locale from the request mapped to an enabled locale (e.g. French→fr-CA),
   one updated draft per missing entry, legal pages flagged not translated. Remove the false
   claim that `readContentInventory` names all content types. Keep generic behavior, not
   fixture-specific names.
3. **Live smoke:** run bounded live evals (at least site-builder.golden and localization.golden,
   and the chain if feasible) against the real provider configured in `.env` (old
   `MASTRA_PLANNER_MODEL` is ignored; use `AGENT_PLANNER_MODEL`/`--model`; `gpt-4o-mini`/`gpt-4o`
   small token cap). Record exact model, tokens, latency, tool calls, assertions and pass/fail in
   `docs/progress/L77.md`; do not fake live or weaken assertions. If a case still fails, try a
   stronger available model once, then record honestly what remains (no claiming parity).
4. Tests: prompt vocabulary injected/absent/oversized, injection-safe, site/localization prompt
   content, no change to fixture 13/13, typecheck/biome/guards. No Mastra, no B3/F1 changes, no
   Evidence/release-eval coupling. Commit on `lane/L77` in `C:\Workspace\noname-lane-L61`, ledger
   `docs/progress/L77.md`; report SHA, prompt/tool changes, live results/cost/latency, gates, open
   issues.

**Wave 10 = live acceptance walk (coordinator) — 2026-12-20.** Ran the merged stack locally against
shared Debian infra (`pnpm dev:stack` ready 63.2s). Browser storefront/login/admin passed. Live MCP
connection walk (create with `forms.render` grant → filtered `tools/list` → non-granted
`forms.submit` 403 -32002 → revoke → `[]`) passed. Live two-agent workflow `live-two-agent-walk`
(run `786cdc8f…`) executed site_builder then localization through native agents: child parked for
approval, human approved via tool-approvals, child resumed/completed, parent woke/advanced; second
child parked/approved/completed; parent `done` stepCount 2. Shared parent envelope
`c71f547f…` (parent spent 8151 = 4336 + 3815); child caps narrowed by agent type; ClickHouse trace
`898ee7f9…` has 23 spans across parent+two children. Demo product content/translation proposals
were validation-refused (missing productId/price / non-localizable fields), while fixture/live
golden eval produced valid drafts 2/2. Remaining acceptance boundaries: approval spans + workflow
run-level span deferred, live chain fixture-only, cost unknown, F1 SLOs not met (SLO-F1-4 fail,
SLO-F1-1 unstable) with no scale claim, pre-existing repo-wide verify blockers. Evidence:
`WALK-AR-WORKFLOW-LIVE.md`, `WALK-AR-LIVE-2026-12-20.md`, `ACCEPTANCE-MATRIX.md`.

**Wave 11 = AR-T1 only (lane L78)** — close the two trace acceptance gaps observed in the live
walk: workflow run-level root span and approval spans. No new trace store/schema; use E1.

### Wave 11 brief (2026-12-20) — AR-T1 workflow run span + approval spans

Read `domains/traces` E1 contract/types/observation validation, `workflows/runner.ts` RUN_TRACE_FACT
and agent-step step/wake span pattern, native executor approval park (`approvalRequired.toolCalls`
with real toolCallIds), `AgentTaskStorage.parkForApproval`/tool-approvals route, agent route deps,
bootstrap traceStore wiring, and live evidence `WALK-AR-WORKFLOW-LIVE.md`.

1. **Workflow run-level root `run` span:** create one E1 run span per workflow run (context from
   `createTraceContext`, persisted in run facts) when the run first starts; end it exactly once when
   the run reaches terminal (`done`/failed/cancelled/timeout) with real start/end, status and run
   attributes; no duplicate on park/resume; no span on un-wired trace store; trace failures are
   swallowed/logged and never change the run outcome. Test start→park→resume→done, failure,
   duplicate resume, no-store, failing-store.
2. **Approval spans:** persist the parked model tool calls (tool name + real provider toolCallId;
   at minimum the loop approval park path) on the task without a second approval model/schema; on
   human decision in the tool-approvals route emit an E1 `approval` span with the actual approval
   row id as approvalId, real toolCallId and decision approved/rejected, real waiting duration
   (park time → decision; e.g. persisted TraceSpanRef/resumeSpan), trace context from the task's
   run/workflow trace; rejected and approved both; timeouts emit expired if the existing timeout
   path can call trace, otherwise record the boundary. Patch toolCallIds (pre-model blocked path)
   may use an explicit synthetic marker or be skipped with documented reason; never fabricate a
   provider id silently. Wire trace store to agent routes via composition/bootstrap (keep
   bootstrap ≤985 ratchet; composition helper if needed). No approval span may block/deny a
   decision; trace failure is observational only. Tests with fake store asserting approvalId,
   toolCallId, decision, timing/parent context; duplicate decision already CAS/no-op should not
   duplicate the span.
3. **Live re-check:** after merge the coordinator re-runs the two-agent workflow approval walk and
   verifies ClickHouse has a workflow `run` span for the parent plus `approval` spans for actual
   decisions (approved; reject one if feasible without weakening the walk). Fixture tests/guards/
   typecheck/biome green; no B3/F1/loop semantics changes, no Evidence/eval coupling.
Commit on `lane/L78` in `C:\Workspace\noname-lane-L61`, ledger `docs/progress/L78.md`; report SHA,
design (how toolCallIds/timings persisted), tests/gates, residual boundaries.

**Run update 2026-12-21 (AR-T1 merged):** lane L78 -> merged `c963e3d7` (tag `l78-merged`; lane tip
`a3f64d04`, review fix `6fc8e47c`). Reviews: standards/spec FAIL (cancel paths kept `__trace.spanRef`;
top-level approval trace context orphaned; second distinct-tool approval in a multi-tool park emitted
no span; type cycle/tests) → fixed `6fc8e47c` (atomic terminal write strips ref + returns spanRef only
to writer; top-level loop approval shares run trace, pre-model becomes explicit root; decision spans
independent of resume CAS with idempotency/fire-and-forget; types moved; JSONB integration test) →
both deltas PASS with documented residuals (concurrent distinct-tool CAS-noop race, replacement
decisions, top-level pre-model separate trace, timeout expired spans). Coordinator: `pnpm -r
typecheck` 0; `pnpm agent:eval` fixture 13/13; full `pnpm test` **1027 files passed | 27 skipped;
7053 tests passed | 122 skipped; exit 0**; `pnpm -r build` exit 0; embedded Postgres 17 run of
workflow store integration (12), approvals integration (5), tool-approvals trace (10), runner trace
(9) = **36 tests passed**. Shared infra `192.168.2.16` went unreachable again during the walk, so the
ClickHouse re-check of the parent `run` span + `approval` spans remains owed; earlier live workflow
walk evidence is in `WALK-AR-WORKFLOW-LIVE.md` (23 pre-AR-T1 spans).

**Live re-check completed 2026-12-21 after host returned:** merged stack restarted (33.3s), new
workflow run `f90c8210…` completed with site_builder + localization (6,283 / 11,412 tokens,
`openai/gpt-4o-mini`), approvals resumed, parent `done` stepCount 2. Shared ClickHouse trace
`18d05f1c…` has **36 spans, 3 `run` spans (root `workflow` + two agent runs), 3 `approval` spans**
in one tree; root duration 158,468 ms; approvals carry real approval UUIDs, decisions approved,
park→decision 25,037/24,953/44,802 ms, parent child-run spans, synthetic pre-model toolCallIds as
documented. A transient shared-infra ECONNRESET/timeout during the first localization approval
retry-after-host-wake was retried successfully; no code change. AR-T1 verified live.
