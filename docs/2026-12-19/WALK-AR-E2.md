# W-AR-E2 — standalone golden agent-eval harness

**Date:** 2026-12-19
**Row:** AR-E2 (workstream E, golden eval harness) + L68 fixture reconciliation
**Merged revision:** `3f5ce78d` (`l67-merged`; lane `lane/L67` tip `31f40ade`, fix `ea070cc0`), L68 integration fix `2a1991fa` (`l68-merged`; lane `lane/L68` tip `a2c89e11`); base `7572ed76`/`d65e80ff`
**Status:** **BUILT (walk owed — shared ClickHouse)** — fixture mode green; live ClickHouse migration/readback and live-model adapter are owed.

## Delivered

- New standalone `packages/server/src/domains/agent-eval/`: versioned suite/corpus schema
  (`schemaVersion 1`, semver `suiteVersion`), first-slice corpus `first-slice@1.1.0` (13 cases incl. chain, two tenants),
  fixture driver running real tools/validators/appliers/guards/executor mock path, live adapter interface with
  explicit `AGENT_EVAL_LIVE_UNAVAILABLE` (exit 2), outcome assertions (draft validates via real applier, tool
  selection, forbidden tool, approval required/labels, budget respected split for budget_exhausted vs token_ceiling,
  injection strictly inside UNTRUSTED envelope, cross-tenant, grant_denied, invalid output, no live writes).
- Own append-only ClickHouse table `agent_eval_results` via `0004_agent_eval_results.sql` (MergeTree, org/suite/
  version/case/time/run order, TTL, run bloom; Float64 accuracy) + adapter reads filtered by org; no `analytics_events`,
  no Evidence, no release-eval/shared-kernel coupling.
- Prometheus metrics `noname_agent_eval_*` with bounded labels (suite/agent/mode/enums; no org/run/case/prompt/model
  version); `/metrics` registration wired via `routes/health.ts` and tested by scraping.
- `pnpm agent:eval` fixture script + CI step with `agent-eval-report.json` artifact. Fixture execution reports
  `passed=13 failed=0 error=0`.
- Cross-lane: E2 extended shared `blockedApprovalTools()` in agent guards/executor (behavior-equivalent extraction)
  and health metrics import; coordinator acknowledged. L68 added in-memory fixture `AgentCapabilityRuntime`
  (`AgentEvalCapabilityRuntime` seam) so golden cases execute the merged B2 capability seam with fixture grant,
  default-deny Keto, in-memory idempotency/audit, permission-intersected effective caps, non-empty on-behalf-of suite rule.

## Review

- Standards first FAIL (org_id per multi-tenant suite row, driver mode mismatch, metrics not scraped, budget_respected
  token_ceiling unsatisfiable, injection false-pass, optional-row drift, mock ceiling/budget, fixture authorization,
  etc.) → fixes → delta FAILs (empty observation error) → fixed → final PASS.
- Spec/DDD first FAIL (same P1s + P2s) → fixes → delta PASS → final PASS after docs/row exactness/generationUsage.
- Shared ClickHouse walk still owed (host unreachable); migration `0004` edited in place before merge
  (Float32→Float64) — confirm no env applied an earlier version.

## Coordinator evidence

| Check | Result |
|---|---|
| `pnpm exec vitest run packages/server/src/domains/agent-eval` on merged main | 10 files / 72 tests passed (after L68) |
| `pnpm agent:eval` on merged main | first-slice@1.1.0 mode=fixture **passed=13 failed=0 error=0**, exit 0 |
| `pnpm -r typecheck` merged main | exit 0 |
| Full `pnpm test` on merged final | pending; see below |
| ClickHouse migrate/SHOW CREATE/readback | owed — host unreachable (`192.168.2.16`) |

Coordinator on merged final `424c7c54`: full `pnpm test` **995 files passed | 24 skipped (1019);
6742 tests passed | 107 skipped (6849); exit 0**; `pnpm -r typecheck` exit 0; `pnpm agent:eval`
**passed=13 failed=0 error=0**; guard run (encoding-guard, label-encoding, silent-catch, agent-eval)
**13 files / 77 tests passed**. L68 fixture reconciliation merged `2a1991fa`; L69 silent-catch
fix merged `7094c452`; L70 encoding fix merged `424c7c54`.

## Not proved / environment limit

- Live ClickHouse migration/readback not run; adapter tests use fake client; `agent:eval --store=clickhouse` read-back owed.
- Live model mode is an unavailable stub until AR-C1 builds the driver; `FixtureTenantRuntime` is the live seam's intended tenant runtime (documented decision).
- Shared ClickHouse walk; no Evidence; no release eval changes. Fixture mode runs real tools but live model tool-choice behavior awaits C1.
