# W-AR-E1 — shared ClickHouse trace store foundation

**Date:** 2026-12-19
**Row:** AR-E1 (workstream E, trace store)
**Merged revision:** `945716ca` (`l65-merged`; lane `lane/L65` tip `ab8e8589`, code fixes `4689d9e2` + `a5950327`, base `952fcedd`)
**Status:** **BUILT (walk owed — shared ClickHouse)** — 73 trace tests + guards pass on the lane; live ClickHouse migration/schema walk could not run because the Debian host is unreachable.

## Delivered

- New `packages/server/src/domains/traces`: `TraceContext` (W3C trace/span ids + UUID run ids, root/child helpers), wide observation model for `run → step → model_attempt → tool_call → approval`, real timing, normalized usage with unknown fields + costUnknown, redaction/payload policy with offload refs and inline limit, parent/child context, park/wake-safe `ref()`/`resumeSpan()` (adopt matching open handle idempotently; typed ref conflict), batched store with drain-on-close, retry-safe duplicate handling, strict stored-row mapping, ClickHouse adapter (queries use `FINAL`).
- Migration `packages/server/clickhouse/migrations/0003_trace_observations.sql`: dedicated `trace_observations` table, `ReplacingMergeTree(ingested_at)`, `PARTITION BY toYYYYMM(started_at)`, `ORDER BY (org_id, trace_id, run_id, started_at, span_id)`, per-row `TTL expires_at`, run_id bloom index. Not `analytics_events`.
- Contract `docs/2026-12-19/AR-E1-TRACE-STORE-CONTRACT.md`; ledger `docs/progress/L65.md`.
- No agent/workflow runtime wiring (C/D call the module); no Evidence/release-eval/analytics changes; no bootstrap wiring/readiness probe yet; ClickHouse client/env factory duplication recorded as follow-up.

## Review

- Standards: first FAIL — P1 flush()/close() race (close could resolve while a new batch was still writing), plus P2 duplicate retry semantics, handle leak, rejected end lost handle, migration column test gap, usage.raw unredacted. Fixed at `b924c275`; delta PASS after test-strength amendments (`20cabda6`).
- Spec/DDD: PASS with P2s; delta found one regression — `resumeSpan` used WeakRef liveness and failed nondeterministically for same-store park/wake. Fixed `4689d9e2`; delta PASS.
- Full test caught a raw `throw new Error` regression in payloads.ts → replaced with typed `traceError` at `a5950327`; scoped tests + error-taxonomy pass.

## Verified

| Check | Result |
|---|---|
| `vitest packages/server/src/domains/traces` (after error fix) | 8 files / 73 tests passed; with error-taxonomy 9 files / **77 tests passed** |
| Structural guards | 31 passed (9 files) |
| Server typecheck | exit 0; typecheck:test has 490 pre-existing repo errors, 0 in traces |
| Biome traces + migration SQL | exit 0, 18 files clean |
| `pnpm -r typecheck` on merged main | exit 0 |
| Full `pnpm test` on merged main | pending; see final result added below |

Full `pnpm test` on merged final `945716ca`: **981 files passed | 24 skipped (1005), 6643 tests
passed | 107 skipped (6750), exit 0**. Scoped traces tests after the final error fix: 9 files /
**77 passed** (with error-taxonomy).

## Not proved / environment limit

- Live shared ClickHouse migration not run (`192.168.2.16` unreachable; Debian host down). Owed walk: `pnpm clickhouse:migrate` → expect `0003_trace_observations`, `--status` head, `SHOW CREATE TABLE app.trace_observations` shows `ReplacingMergeTree(ingested_at)`, `TTL expires_at`, ORDER BY and run index; synthetic insert/read-back via adapter (FINAL). If an earlier `0003` was applied as plain MergeTree, recreate; but lane was never merged until now.
- No caller wires trace spans from agent loop/workflow/interceptor yet — C/D must call `createTraceStore`/context helpers and wrap `await handle.end(...)` so trace errors are reported rather than replacing run results.
- Large payload offload port exists; no concrete object-store adapter wired yet. No readiness probe/read UI/pagination beyond 5000 row cap; ClickHouse client factory duplication is a named follow-up.
- Trace aggregates derived directly from reads must use `FINAL` or dedupe by span id; at-least-once retry semantics documented.

## Next

Bring Debian host up; run ClickHouse migration/status/SHOW CREATE TABLE + synthetic insert-read on shared ClickHouse; flip AR-E1 VERIFIED. C/D/E2 use the trace module; F owns per-org retention policy source.
