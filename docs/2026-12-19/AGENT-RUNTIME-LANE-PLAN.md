# Agent runtime build — run plan and backlog

**Run:** `2026-12-19-agent-runtime` (new run; previous runs closed/stale, never reused).
**Date:** 2026-12-19. **Coordinator:** lead.
**Inputs:** [AGENTIC-RUNTIME-BUILD-PLAN.md](./AGENTIC-RUNTIME-BUILD-PLAN.md),
[Stage 0 synthesis](./research/AGENT-LOOP-PATTERN-SYNTHESIS.md),
[Stage 0 brief](./STAGE-0-AGENT-LOOP-RESEARCH-BRIEF.md), [operating contract](../AGENT-OPERATING-CONTRACT.md).
**Live state (untracked):** `.dsh/runs/2026-12-19-agent-runtime/state.json`.
**Scratch:** `.dsh/scratch/2026-12-19-agent-runtime/`.
**Lane ledgers:** `docs/progress/L61.md`, `L62.md`, `L63.md` — one per lane; coordinator ledger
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
| AR-B1 | B | Capability catalogue + `invokeCapability` actor context for the first-slice domains (domain-owned definitions, exposure/effect metadata, derived Mastra tool adapter); default-deny external grant fields/enforcement | capabilities domain/registry, verticals capability definitions, agent tool adapter, capability tests | AR-A1 | OPEN (blocked) |
| AR-B2 | B | External connection identity + explicit per-user grant + connection-filtered `tools/list` + revocation tests | capabilities/mcp/auth-facing tables + routes, tests | AR-B1 | OPEN (blocked; must pass before any new MCP exposure) |
| AR-E1 | E | One trace store: ClickHouse observations tables + Postgres refs; trace context API (`RunRef`/spans); write path; tests | trace module/tables, ClickHouse migrations, telemetry adapters, tests | AR-A1 | OPEN (blocked) |
| AR-E2 | E | Golden eval harness: corpus layout, fixture mode, live mode adapter, outcome assertions, metrics; CI fixture invocation | agent eval harness/corpus/tests, CI config | AR-E1, AR-B1 | OPEN (blocked) |
| AR-D1 | D | Workflow `agent` step + explicit wake/resume + existing approvals + trace propagation, idempotent child find-or-create; tests from research D-1…D-8 | `domains/workflows` step grammar/runner/ports, workflow <-> agent wake integration, tests | AR-A1, AR-B1 | OPEN (blocked) |
| AR-C1 | C | Model gateway (AI SDK provider adapter) + native loop behind `AgentExecutor`; stop causes, tool dispatch via capabilities, budgets, trace; fixture tests | agent runtime/gateway/loop module, agent worker/executor wiring, tests | AR-A1, AR-B1, AR-E1 | OPEN (blocked) |
| AR-C2 | C | Eval parity Mastra vs native loop; switch and remove `@mastra/core` | agent domain tool adapters/wiring, tests | AR-C1, AR-D1 (eval slice) | OPEN (blocked) |
| AR-F1 | F | Tenant quota policy source, shared Redis limiter (agent worker + workflow resume), per-org concurrency, SLO metrics + multi-tenant load harness | policy/limiter module, worker/sweep wiring, load tests, docs | AR-A1, AR-E1 | OPEN (blocked) |

**First wave = AR-A1 only.** Its contracts are shared vocabulary for B/C/D/E/F; do not run writing
lanes concurrently with conflicting schema or capability contracts. After A1 merges and its
contracts are frozen in main, re-plan the next wave from evidence (likely B1 + E1 in parallel if
write scopes stay disjoint). Do not jump to C/D before A/B/E foundations.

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
