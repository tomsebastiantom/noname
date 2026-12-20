# W-AR-B1 — capability actor/run context + handler run-tree wiring

**Date:** 2026-12-19
**Row:** AR-B1 (workstream B, first slice)
**Merged revision:** `74b59c59` (`l64-merged`; lane `lane/L64` tip `840fa3ef`, code `5cb27de1`, base `952fcedd`)
**Status:** **BUILT (walk owed — shared Postgres)** — reviewers re-ran the embedded-Postgres proof; coordinator walk on the merged tree pending.

## Delivered

- `CapabilityContext.actor` and `.run` on the shared verticals contract; metadata (`effect`/`exposure`/`approval`) with backwards-compatible defaults; registry validation.
- One internal seam `invokeCapabilityForRun` sharing the extension gate, idempotency, resource authorize, handler and audit tail with HTTP/MCP; requires run authority; re-checks current user permissions against the stored run actor (revocation); rejects caller-supplied scopes until B3 binds grants; scopes included in hash/derived key for the future.
- Run-tree creation wired into production workflow start (root + nested child) and agent task creation (`createAgentDomain`, `service.create`), with the catalogue agent type resolved in production (per-agent envelope), real user permissions/catalogue/channel intersection and budget envelopes from existing policy. Pre-enqueue per-agent rate/budget checks are now active (intended F4 behaviour).
- Boundary: no B2 first-slice tool conversion, no B3 external grants/filtered `tools/list`, no C/D/E. `exposure` is declarative only on HTTP/MCP until B2/B3 — documented prerequisite.

## Review

- Standards: PASS (first round P2s fixed, delta PASS).
- Spec/DDD: first FAIL — production agent task wiring never resolved the catalogue agent type (agentType=null; wrong actor id; org ceiling instead of per-agent envelope; tests masked it by hand-wiring). Fixed in `5cb27de1` with production composition test; delta PASS.
- Reviews and fixes recorded in `docs/progress/L64.md` and `docs/2026-12-19/AR-B1-CAPABILITY-CONTEXT-CONTRACT.md`.

## Verified (on lane / by reviewers on merged content)

| Check | Result |
|---|---|
| Focused B1 suites | 103 passed, 29 skipped (unit/DB-gated) |
| Affected domain suites (agent/capabilities/mcp/workflows/run-tree/runtime) | 1026 passed, 67 skipped |
| Delta fixes review | 493 passed, 47 skipped across 73 files; embedded PG **43/43** passed (24 A1 + 6 B1 integration + unit), migration exit 0 |
| Server + verticals typecheck | exit 0 |
| Biome on changed files | clean (2 pre-existing diagnostics in untouched imports: bootstrap.ts, workflows/store.ts) |
| `pnpm -r typecheck` on merged main | exit 0 |
| Full `pnpm test` on merged main | pending; see final result added below |

Coordinator on merged final `945716ca`: ephemeral Postgres 17 walk (`node .dsh/scratch/pgtest/run-b1.mjs`)
— migration exit 0, run-tree suite **43/43 passed** (24 A1 + 6 B1 handler-wiring integration +
unit). Full `pnpm test`: **981 files passed | 24 skipped (1005), 6643 tests passed | 107 skipped
(6750), exit 0**.

## Not proved / environment limit

- Shared Postgres `192.168.2.16:30432` unreachable (Debian host down): migration `0018_run_tree_budget_envelopes` not applied there, B1 integration not run against shared DB. No Rancher fallback started.
- No production caller invokes `invokeCapabilityForRun` yet — B2/C/D wire the first-slice tools and loop. Agent tasks in old/backfilled runs remain fail-closed; `document-interpreter` workflow runs are not wired.
- Run creation writes `run_refs` before the domain row (non-atomic across existing store insert ports); failure can leave fail-closed orphan `run_refs` (documented residual).
- Revocation is bounded by the existing 30s project-role cache; runs with no delegating user skip live check by design.
- New pre-enqueue per-agent rate/budget checks are active; coordinator live walk should still exercise normal agent task creation under default limits.

## Next

Bring Debian host up, apply migration `0018` on shared Postgres, run the B1/run-tree DB-gated suite there, flip AR-B1 to VERIFIED. Then B2 first-slice capability conversions / B3 external grants / D1 agent step depend on this contract.
