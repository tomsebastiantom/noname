# Open issues for the next runs

A running list of defects, environment failures and gaps found during live verification. Each item is scoped, has an
owner/layer and a next action; close it by linking the commit that fixes it.

## Environment / local stack (P1 — blocks every live walk)

| # | Issue | Evidence | Next action |
|---|---|---|---|
| E-01 | Local cluster networking is unstable: NodePorts (`30432` Postgres, `30123` ClickHouse) intermittently time out, and `kubectl port-forward` processes die every few minutes. | `CONNECT_TIMEOUT 127.0.0.1:30432`, `ECONNREFUSED 127.0.0.1:30123/30900/8080` recurring; API boot `port 3100 busy` loops from duplicate watchers. Observed again 2026-12-08: all three forwards dead → login 500 → regression 5/6; restarting them restored **6/6**. | Stabilise the Rancher Desktop VM (memory/CPU), run **one** API watcher, and a single supervised forward manager; add a `pnpm dev:stack` health check that fails loudly. |
| E-02 | ClickHouse readiness probe uses a 1 s timeout and flaps under load (`0/1` with 830 failures observed), taking analytics/replay down. | `Readiness probe failed: clickhouse-client --query SELECT 1 timed out after 1s`. | Raise the probe timeout / start period; add a resource request; document the restart. |
| E-03 | API OOMs with a Node `Realloc` assertion under build + browser + three watchers. | Crash trace in the API job output, twice. | Cap watcher count, run builds when the stack is idle, and set `NODE_OPTIONS=--max-old-space-size` deliberately. |
| E-04 | `pnpm verify` flakes at full parallelism: `agent-jwt` tamper test failed once and passed alone. | First verify exit 1 on that test, immediate rerun exit 0. | Give the crypto/agent tests a retry-free isolation rule or lower suite workers; record the flake budget. |

| E-06 | **`POST /api/capabilities/commerce.checkout` is not callable by either credential.** With `x-publishable-key` (guest cart, edge accepts the route as public) the origin answers **403 FORBIDDEN**; with a valid browser Bearer token the edge's `optionalAuth` path forwards no identity and the origin answers **401 UNAUTHORIZED** (`/api/auth/yogastore/session` with the same token is 200, so the token is valid). | 2026-12-08 live walk: guest cart `active` rev 2 with a line item, checkout → 403; same call with Bearer → 401. This blocks the paid/refund half of the A5 walk. | Decide the intended credential for checkout: (a) permission-check the publishable-key caller (the edge policy comment says "checkout only also accepts an optional JWT"), (b) forward the JWT identity on the `optionalAuth` policy, or (c) require an authenticated owner cart. Add an endpoint test for each credential; the walk is blocked until one is true. |
| E-05 | `init:nango:connect` **wiped the tenant slug** (and every other settings write did the same). | 2026-12-08: after storing `yogastore-stripe-test`, `/api/tenants/resolve/yogastore` and login returned 404/400 "org id required"; `tenant_settings.data.slug` was null. Restored with `jsonb_set(..., '{slug}', '"yogastore"')`. | **FIXED by L47** (`3bde3b1e`): `tenant-settings.service.ts` no longer collapses omitted and null; omitted preserves the stored slug, explicit null is a coded 400, and only the site-domain writer can change it. Parent: 7 failed (received `slug: null`); after: 26/26, service+routes 48 files/316 tests. ISSUES entry closed 2026-12-09. |
| E-09 | **L34's rename swept the audiences vocabulary in code but migration 0057 did not rename the audience schema** — `audience_type_versions` / `audience_type_version` / `type_version` in code vs `audience_definition_versions` / `audience_definition_version` / `definition_version` in the DB. Every admin schema read answered **500** (`DrizzleQueryError … column "type_version" does not exist`, 42703) and the UI rendered `Error: HTTP 500`. | 2026-12-09 walk-b after the L34 merge; `GET /api/edge/schema/yogastore?template=admin_forms` 500 and `GET /api/flags/evaluate` 500 on a freshly booted API. | Fixed by **migration 0058** (`0058_audience_type_vocabulary.sql` + snapshot + journal): renames the table, its PK and two indexes, and the two columns; applied to the dev DB, API restarted, `schema` **200**, `verify-ui` **6/6 ALL PASS**. Root cause: the rename lane's migration enumerated only `machine_*` tables while its code sweep renamed the audience tables too; its `pnpm verify` green did not catch it because the DB-gated tests skip without `DATABASE_URL`. Follow-up test (drift guard: code `pgTable` names vs `drizzle` journal) recorded in L34's ledger. |
## Replay (P2)

| # | Issue | Evidence | Next action |
|---|---|---|---|
| R-01 | Legacy rows for recordings whose blobs were lost are now removed by the retention sweep (38 sessions / 400 chunks in one run), but **dry-run does not report them** (preview is storage-free). | CLI apply output `orphaned=38 sessions/400 rows`; ClickHouse row count 557 → 157. | Give `previewReplayRetention` an optional probe so `--dry-run` reports orphans too. |
| R-02 | `deleteReplayChunkEvents` reported `written_rows: 0` after a real delete; the audit line said "removed=0 rows". | CLI output vs ClickHouse count; adapter now falls back to the requested batch size when `written_rows` is 0. | Verify against another ClickHouse version and, if possible, read `deleted_rows`/a post-count instead of a fallback. |
| R-03 | Availability is judged on the **first** chunk only: a session whose first chunk is gone but later chunks exist is hidden by default. | Probe design (one bounded HEAD per session). | Decide whether "first chunk missing" is the right playability rule; if not, sample up to N keys or record `blob_state` at ingest. |
| R-04 | No scheduled job runs replay retention; the sweep is manual (admin button / CLI). | Deploy has no replay-retention CronJob. | Add a CronJob (deploy) calling the existing CLI or an admin-secret route; one owner, audited. |
| R-05 | UI hides unavailable sessions by default, but the toggle and the badge have no component test (client has no DOM harness — D-015). | — | Covered when the DOM test layer lands; until then the live walk is the evidence. |

| R-06 | A **browser-fleet outage** makes every tier-2 check `skip`, so an eval can still report `passed: true`; only `counts.unverified` downgrades it downstream. | L27 review (2026-12-08), server-side path `domains/eval/gate.ts` vs check skip semantics. | Decide: treat a wholly-skipped tier 2 as `unverified`/blocked at the gate (not just a downstream count), or require the endpoint/reachability check before the run. |

**Owner decision 2026-12-08 — defer:** R-01 (dry-run orphan reporting) and R-04 (retention CronJob) are deferred:
retention already works through the admin/CLI, and both are ops polish rather than product behaviour. Revisit when
replay operations becomes routine.

## Known data loss (documented, unrecoverable)

- Recordings stored before the `s3-data` PVC existed were deleted by `s3` pod restarts while their ClickHouse rows
  survived. The surviving rows were purged on 2026-12-08 (38 sessions / 400 chunks). Those recordings cannot be
  recovered; only the bucket objects that still exist (181 replay keys at the time) remain playable.

## Local stack reliability (2026-12-12)

| # | Issue | Evidence | Next action |
|---|---|---|---|
| OP-01 | **Readiness lies**: `/health` answers 200 on API and edge while authentication is dead because the ZITADEL port-forward is gone (tenant admin and every seeded account 500/503). | 2026-12-12: `zitadel_healthz=000`, `POST /api/auth/yogastore/login` → `503 {"error":"Upstream unavailable","code":"origin_timeout"}`; after `kubectl -n noname port-forward svc/zitadel 8080:8080` all nine seeded logins **200**. Same class when Postgres/ClickHouse/S3 forwards drop (API log: `CONNECT_TIMEOUT 127.0.0.1:30432`, `ECONNREFUSED 127.0.0.1:30124/30900`). | Make readiness assert the dependencies (ZITADEL issuer, Postgres, ClickHouse, S3) or have `scripts/dev.mjs` own and re-establish the forwards; a health 200 must mean "sign-in works". |
| OP-02 | **Port squatting blocks restarts**: `dev.mjs` fails with "port 3100 is busy" when a stale `tsx watch` survives, and a stale `workerd` holding `:8787` makes the edge flap. | 2026-12-12: `node scripts/dev.mjs` → `[startup] port 3100 is busy (10/10)` with the old watcher alive; edge log `The Workers runtime crashed unexpectedly and is being restarted (crash #1)` while two workerd processes fought over the port. | `dev.mjs`/start scripts should identify the port owner (PID + command), kill their own previous generation, and only then bind; never leave two edges. |
| OP-03 | **Cold-start first request fails**: the first edge→API request after boot returns `503 origin_timeout` (and the first login can 500) while both services are merely warming. | 2026-12-12: immediately after `dev.mjs` reported ready, the first `POST /api/auth/yogastore/login` → 503; the retry 5 s later → **200**. API/edge boot measured 60–100 s each. | Gate readiness on the origin being warm (a real request or a warm-up probe) before declaring the stack up; document retry-once in the dev skill. |

