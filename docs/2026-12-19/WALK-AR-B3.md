# W-AR-B3 — external agent connections, explicit grants and filtered MCP

**Date:** 2026-12-20
**Row:** AR-B3 (workstream B, external authority)
**Merged revision:** `be64f260` (`l74-merged`; lane `lane/L74` tip `0c64e138`, review fix `7c0b72ad`, earlier `a1436b98`; base `b140a2b0`)
**Status:** **BUILT (walk owed — shared Postgres/live MCP)** — dual review PASS after fixes; coordinator gates pending below.

## Delivered

- New `domains/external-connections`: org+user-scoped `external_connections` and `external_connection_grants`
  tables (migration `0019_external_connections.sql`), SHA-256 hash-only `nmec_` credentials (32 random bytes,
  shown once), label/status/revokedAt/expiresAt/createdBy, explicit named grants (no wildcard/inherit-all;
  unknown/wildcard/internal-only/over-user-ceiling/extension-disabled rejected against live registry + live
  ZITADEL project-role permissions). Self-service HTTP routes create/list/replace grants/revoke (human JWT +
  membership, own connections only; no UI). UUID id validation; malformed ids → 404.
- MCP is connection-only: `tools/list` = explicit grant ∩ external/public exposure ∩ current user permissions
  ∩ extension availability; no/invalid/revoked/expired connection → `{tools: []}`. `tools/call` default deny
  (401 no connection, 403 non-granted/internal/unpermitted/disabled, 404 unknown); malformed tool name →
  JSON-RPC invalidParams; no JWT/publishable-key MCP fallback. HTTP `/api/capabilities` user behavior unchanged.
- External calls use the shared `invokeCapabilityForRun` seam with actor `{userId, agent:{kind:"external",
  id:connectionId}, grantId:connectionId, channel:"mcp"}`, surface `mcp`, and an `external_call` run row whose
  id is the connection id (A1 authority snapshot + actor/channel). Audit includes connectionId/userId/channel +
  actor/run; idempotency hashes actor/grant/run/surface; same key on another connection conflicts 409, never
  cross-replays.
- Revocation/expiry/grant-removal/permission-loss take effect next request; revoke-vs-replace-grants race
  re-checks active state under FOR UPDATE in PG (typed 409) and memory store; revoke CAS audits only the win.
  Unaudited MCP denial metric restored; permission-lookup failure → tools []/audited 503; disabled extension
  omitted/403; edge route-manifest comment updated to connection-only nmec_.
- Bootstrap ratchet: 968 lines / 14 mounts; composition helpers extracted. No budget envelope for direct
  external calls (run row attribution only; F1 rate/quota later) — recorded decision. No UI, C2/F1/release-eval/
  Evidence changes.

## Review

- Standards first FAIL: stale boot-time `mcpExposed` snapshot rejected late-registered public (forms.*)
  capabilities (P1); concurrent revoke vs replaceGrants (P2); malformed tool names non-JSON-RPC 400;
  low id validation/metrics/dead helper/imports/comment/test gaps. Fixed `a1436b98`; delta PASS.
- Spec/DDD first FAIL: same P1 live exposure, malformed tool name JSON-RPC, revoke/grant race; fixed
  `a1436b98`; delta PASS. Residual non-blocking: revoke audit grant list from pre-CAS read can be stale;
  malformed-name JSON-RPC HTTP 200 vs audit 400 convention; in-flight call window around revocation; no rate
  limit/budget envelope for direct calls (F1).
- Coordinator must run shared Postgres 0019 migration + DB-gated integration; live MCP walk with real
  signed-in connection creation/filter/revoke.

## Coordinator evidence

| Check | Result |
|---|---|
| Lane scoped/embedded PG | scoped vitest 168 pass/4 skip; platform 164 pass; embedded PG 17 migration exit 0 + integration 4/4; typecheck/biome/db:check green |
| `pnpm -r typecheck` on merged main | exit 0 |
| `pnpm agent:eval` | 13 passed / 0 failed / 0 error |
| Full `pnpm test` on merged final | pending; see below |
| Shared Postgres live MCP walk | owed — Debian host unreachable |

Coordinator on final merged main (before docs commit, `be64f260`): full `pnpm test` **1016 files
passed | 25 skipped (1041); 6946 tests passed | 112 skipped (7058); exit 0**; `pnpm -r
typecheck` exit 0; `pnpm agent:eval` **13 passed / 0 failed / 0 error**; embedded Postgres 17 B3
walk (`run-b3.mjs` from main) migration exit 0, external-connections integration **4/4 passed**.
First full run caught unvalidated external-connection HTTP responses (4 unparsed); fixed by
`7c0b72ad` response contracts + CONTRACTED_DOMAINS; route-contracts test 6/6 green (the other
failure, forms password throttle timing test, passed standalone and on full rerun — pre-existing
flake, untouched). Shared Postgres migration/live MCP browser walk still owed (Debian host
unreachable).

## Not proved / environment limit

- Shared Postgres `192.168.2.16:30432` unreachable: migration 0019 + real-store race/revoke-CAS integration
  not run there; coordinator embedded PG run gives DB semantics. No live browser walk of connection create →
  MCP tools/list → denied call → revoke yet; no UI exists for connections (HTTP routes only).
- Direct external calls have no budget envelope/rate limiter yet (F1); in-flight calls resolved before a
  concurrent revoke may complete (next request guaranteed denied); role changes bounded by existing 30s
  project-role cache; revoke audit grant list can lag a concurrent grant replacement (state authoritative).
