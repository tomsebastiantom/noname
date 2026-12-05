> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# 04 — Data layer & analytics, judged as built

Read-only review of the Postgres/Drizzle schema, its migrations, the ClickHouse analytics path, and the
cache/queue/ops substrate. Code beats docs; every claim below is tagged [VERIFIED] (read in source, not
executed), [INFERRED] (arithmetic from read code/config), or [GAP] (absent, and its absence is the risk).

**Reference date:** 2026-11-25. **Scope:** `packages/server/src/drizzle.ts`,
`packages/server/drizzle/**`, `packages/server/src/domains/{documents,evidence,machines,analytics,
notifications,forms}`, `packages/verticals/src/commerce`, `deploy/**`, `scripts/**`.

---

## Verdict

- **The schema is tidy and conventionally tenanted, and has almost no defensive depth.** 59 tables, 8
  foreign keys total, zero Row-Level Security, zero `org_id` FKs to `tenant_directory`, and every
  timestamp in the original 36-table baseline is `timestamp` (no time zone) while only migrations from
  0010 onward use `timestamptz`. Isolation is a code convention (`org_id` in every `WHERE`), enforced at
  exactly one place — the edge HMAC header — which is itself optional when `WORKER_SERVER_SECRET` is
  unset ([`shared/org.ts:64-76`](../../../packages/server/src/platform/org.ts)).
- **Analytics is the best-built subsystem in the reviewed scope, and still not safe under abuse.**
  Browser batch → BullMQ job carrying a 500-event batch → one ClickHouse `INSERT` per job, 5 attempts
  with exponential backoff, 90-day TTL, org-scoped reads. But `MergeTree` with no dedup on `event_id`, a
  single `analytics_events` table with no per-tenant partitioning, an anonymous `/api/analytics/track`
  with no rate limit and no body cap, and frontend events that have their A/B dimensions stripped before
  write — so the conversion dashboard is structurally blind.
- **Migrations are additive and hand-rolled "safe", but the toolchain is broken in the working tree.**
  `drizzle-kit migrate` runs as a pre-rollout Job (`deploy/base/app/api.yaml:138-155`), which is the
  right shape. However `packages/server/drizzle.config.ts` still lists two schema files that do not
  exist in `src/` (`:11` context, `:18` webhooks/inbound-schema), so any drizzle-kit command that loads
  the schema (`generate`, `push`, `check`) fails before it reaches the database [INFERRED — not executed],
  while the docs and scripts still instruct `db:push`.
- **Operationally this cannot survive production.** No backup job, no PITR, no restore drill, no
  PgBouncer, one Postgres pod (1 GiB limit, 10 GiB PVC), one ClickHouse pod without Keeper and with a
  2 GiB limit, and a single `postgres()` pool of 10 shared by API and in-process workers.

---

## Table inventory summary

**59 tables** created by `drizzle/0000..0022`, in six clusters:

| Cluster | Tables | Notes |
|---|---|---|
| Content/documents | `documents`, `document_ops`, `document_types`, `content_collections`, `content_teams`, `collab_automerge_chunks` | `documents.data jsonb` holds the page/layout payload |
| Evidence (append-only) | `evidence_records`, `evidence_activities`, `evidence_links`, `evidence_audit_events` | hash-chained audit; also the order book |
| Machines | `machines`, `machine_definitions`, `machine_definition_versions`, `machine_instances`, `machine_transitions` | carts are `machine_instances.context jsonb` |
| Commerce | — *(none)* | no `orders`, `order_items`, `carts`, `products`, `customers` table exists |
| Audience/flags | 8 `audience_*`, `flags`, `flag_evaluations` | all keyed `(org_id, …)` |
| Comms/notifications | 15 `comms_*`, `notification_preferences` | newest area (0017-0022) |
| Platform/release | `releases`, `release_artifacts`, `release_environments`, `release_channels`, `release_attestations`, `tenant_release_pointers`, `tenant_directory`, `tenant_provisioning`, `schedules`, `schedule_runs` | `schedules`/`schedule_runs` have **no `org_id`** (`drizzle/0013_ambiguous_lilith.sql:1-18`) |
| Agents/idempotency | `agent_tasks`, `registered_agents`, `agent_token_grants`, `ai_generations`, `capability_idempotency`, `provider_event_receipts`, `webhook_*` | |

Shape observations, all [VERIFIED]:

- **Only 8 FKs across 59 tables** (`0000:491`, `0001:23`, `0003:11-12`, `0004:9-10`, `0005:12-13`). Every
  child (`document_ops.document_id`, `evidence_links.from_id/to_id`, `machine_transitions.instance_id`,
  `form_submissions.form_id`) is an unenforced UUID; orphans are possible and nothing notices.
- **`org_id` is `text` everywhere and never references `tenant_directory`** — the tenant registry is a
  parallel universe (`0010_neat_beyonder.sql:1-10`). Deleting a tenant leaves every row behind.
- **Stringly-typed booleans**: `tenant_directory.is_platform text`, `schedules.paused/dry_run/is_default
  text`, `machine_transitions.success text DEFAULT 'true'`.
- **`capability_idempotency.result` is `json`, not `jsonb`** (`0000:442`) — the stored result of every
  idempotent command, unindexable.
- **Money is never a column.** `numeric` appears twice, both as `attribution_window_days numeric(14,12)`
  (`0000:344`, `0000:365`) — which cannot store a value above 99, an odd day count. Commerce amounts are
  integer minor units inside JSONB (`packages/verticals/src/commerce/money.ts:28-39`,
  `order-projection.ts:130-131`) — correct, except `order-projection.ts:158` also writes a major-unit
  `transition.params.amount` into the same field, so one field carries two units.
- **Soft delete in three places only**: `comms_contacts.deleted_at`, `form_submissions.deleted_at`,
  `documents.status='archived'`.
- **Timestamps drift**: baseline 36 tables are naive `timestamp`; migrations from 0010 use `timestamptz`.
  ClickHouse and BullMQ are UTC-aware; documents/machines/evidence are not.
- **Unbounded text**: `documents.data jsonb`, `evidence_*.*data jsonb`, `agent_tasks.prompt`,
  `comms_deliveries.body_html`, `collab_automerge_chunks.binary text`. No size constraints anywhere.

---

## Tenancy isolation assessment

**There is no RLS.** No `ENABLE ROW LEVEL SECURITY`, no `CREATE POLICY`, no `pgPolicy` in any schema or
migration [VERIFIED — repo-wide search]. The app connects as `noname`, the owner, so even adding policies
later would be bypassed until a separate role is introduced.

**The enforcement point is one header check, and it is conditional.** `orgMiddleware` reads `x-org-id`,
`x-user-id`, `x-role`, and only rejects when `x-auth-hmac` is present but invalid, **or** when a secret is
configured and no HMAC was sent (`shared/org.ts:70-76`). If `WORKER_SERVER_SECRET` is unset, any caller
that can reach the API port sets its own `x-org-id` and is trusted [VERIFIED]. Everything downstream — all
reads, all writes — trusts `getOrgId(c)`. The stage-2 identity assertion (`org.ts:85-99`) closes this only
when configured.

**Filtering is convention, applied per adapter.** 162 explicit `eq(<table>.orgId, orgId)` filters across the
non-test server tree; the adapters that matter (`documents`, `evidence`, `audience`, `machines`, `forms`,
`notifications`) take `orgId` as the first argument of every method. Manual inspection of the reads carrying
no org predicate found four deliberate cases and four defects. Deliberate: `evidence.listAuditAcross`
(documented platform surface, route-guarded — `evidence/adapters/postgres.ts:249-277`);
`documents.findOrgIdByStoreSlug` and `findOrgIdByOAuthConnectionId` (the slug/connection id *is* the lookup
key — `documents/adapters/postgres.ts:62-100`); `forms.purgeExpired` (cross-tenant sweep —
`forms/adapters/postgres.ts:146-168`); and `schedules.*`, whose table has no tenant column
(`domains/schedules/service.ts:79-228`).

Defects, in descending severity:

1. **`machine_transitions` is effectively un-tenanted.** `logTransition` inserts without `org_id`
   (`machines/adapters/postgres.ts:315-326`) — the column is nullable (`0000:156`) — and `listTransitions`
   filters on `instanceId` alone (`:327-333`). Tenant scoping is inherited from the caller having an
   instance UUID. [VERIFIED]
2. **`document_ops` dedup is global, not per tenant.** The unique index is
   `(client_id, client_seq)` with no `org_id` (`0000:495`), `client_id` comes from the caller's
   `x-client-id` header (`shared/request-audit.ts:16`), and the dedup pre-check has no org filter
   (`documents/adapters/postgres.ts:369-383`). Two tenants that happen to send the same client id and
   sequence will have the second write **silently deduped against the first tenant's op and handed back
   that tenant's `server_version`**. [VERIFIED]
3. **`comms_delivery_events.provider_event_id` is globally unique** (`0000:557`); a provider event id
   reused across two tenants (same provider account connected twice, or a provider that reuses ids) makes
   the second delivery event unrecoverable. [VERIFIED]
4. Minor: `findDeliveryByProviderMessageId` looks up deliveries across all tenants
   (`notifications/adapters/postgres.ts:265-278`) — correct for a provider webhook, but it returns another
   tenant's row to a caller that has no org until that row is read.

**Globally-unique keys that arguably should be per-tenant:** `document_ops_client_dedup` (above),
`documents_store_slug_unique` on `(data->>'slug')` (`0000:503` — deliberate, storefronts route by slug, but
tenant A can permanently squat tenant B's future slug with no reservation namespace),
`comms_delivery_events_provider_event_id_idx`.

**Read-path tenancy is otherwise good.** All five analytics read routes go through
`denyUnlessAnalyticsView` + `requireTrustedOrgId` and never read org from query/body
(`analytics/routes/query.ts:45-148`, `analytics/read-guards.ts:25-31`), and the edge strips client-supplied
`orgId` from public bodies before forwarding (`packages/workers/src/routes/strip-public-org.ts:3-9`).

---

## Analytics pipeline assessment

**Path.** `@noname/browser-sdk` batches 50 events / 5 s in memory (`browser-sdk/src/core/transport.ts:16-17`)
and POSTs to `/api/analytics/track`, which the edge treats as a public anonymous route
(`packages/workers/src/routes/public-routes.ts:37-40`) after resolving org from `Host`. The API sanitizes
(`analytics/browser-ingest.ts:48-59`), and enqueues: one job per ≤500 events
(`analytics/service.ts:69-79`, `analytics/queue.ts:45-56`). The worker awaits a single multi-row insert into
ClickHouse (`analytics/worker.ts:23-44`, concurrency 1 by default at `:65`). Server-side audit events
(`machine.transition`, `task.failed`) bypass the queue and write synchronously
(`service.ts:98-102`) — a ClickHouse hiccup blocks that request.

**Event schema.** One table, 18 columns, `ORDER BY (org_id, event_type, timestamp)`, monthly partitions,
`TTL timestamp + INTERVAL 90 DAY`, `MergeTree` (`analytics/adapters/clickhouse.ts:73-98`). `meta` is a
**String** holding JSON, and identity stitching does `JSONExtractString(meta,'userId')` at query time
(`:200-205`, `:528-533`).

Assessment:

- **Good:** batching at enqueue time rather than in-process buffering is the right call, and the queue's own
  comment explains why (`queue.ts:5-18`). Retry (5, exponential 1 s) plus a durable job payload makes ingest
  at-least-once. `removeOnComplete: {count: 0}` keeps Redis from growing (`worker.ts:66`). ClickHouse
  failing never gates boot (`clickhouse.ts:130-169`).
- **No deduplication, by design and by admission.** `MergeTree` + no `event_id` uniqueness + at-least-once
  retry = duplicates whenever a commit succeeds and the ack is lost; the code says so (`queue.ts:27-29`).
  Every dashboard number is an upper bound. Fix is `ReplacingMergeTree` on `event_id` (or
  `insert_deduplicate` with a batch id) — neither is present.
- **No rate limit and no event-count cap on a public endpoint.** `parseTrackIngest` accepts any array length
  (`browser-ingest.ts:85-97`), and `queue.ts:31-32` says outright "the track endpoint does not cap how many
  events a client may send". Anyone can POST multi-MB batches against any tenant's Host header; the only
  backpressure is Redis memory.
- **Frontend A/B dimensions are stripped before write.** `sanitizeFrontendEvent` keeps only `eventType`,
  `sessionId`, `meta` (`browser-ingest.ts:48-59`), so `buildFrontendEvent` always writes `schemaId: null,
  variantId: null` (`service.ts:49-50`). `conversionRates` groups by `variant_id`
  (`clickhouse.ts:364-415`) — every frontend impression lands in one NULL bucket, so conversion reporting
  depends entirely on some server path supplying `variant_id`. [VERIFIED]
- **Ordering hurts the most common query.** `ORDER BY (org_id, event_type, timestamp)` forces "last 7 days
  for org X" to read every event type's range within the org; `(org_id, timestamp)` would be strictly better.
- **No per-tenant lifecycle.** One table, no per-plan TTL, no `PARTITION BY org`, and no path that deletes
  one tenant's analytics — GDPR erasure of a data subject would need a ClickHouse `ALTER … DELETE` mutation
  over rows matching `meta`, and no such code exists.
- **Retention:** hardcoded 90 days in DDL (`clickhouse.ts:97`), not env-tunable. Replay chunks go to S3 under
  `replays/{orgId}/…` (`analytics/read-guards.ts:34-39`) with **no lifecycle rule** in
  `deploy/base/infra/s3.yaml` [GAP] — rrweb blobs grow forever.
- **Replay:** gzip-on-ingest, per-session chunks, org-prefixed keys, `SESSION_REPLAY` guard, user stitching
  at read time by scanning `meta` (`docs/2026-07-27/ANALYTICS-REPLAY-PENDING.md:52-59`). Correct, but the
  user filter scans the org's full 90 days, and the doc's own open item is "ClickHouse `user_id` column — in
  `meta` today; optional perf follow-up" (`:46`).
- **Dashboards** reach ClickHouse only through the read API, bounded by `parseLimitOffset` and a 30-day cap
  on audience performance (`routes/query.ts:17-40`). That is sound.

---

## Scale limits table

Loads below are per-platform unless stated; arithmetic is [INFERRED] from the DDL, pool sizes, and storage
limits above.

| Load | First thing that breaks | Why |
|---|---|---|
| **~1k tenants**, 1k orders/day | Nothing structural; 10 GiB PVC ~15% full | ~600 documents/tenant × ~2 MB of layout JSONB ≈ 1.2 GB, plus WAL/bloat; `evidence_records` ≈ 6 rows per paid order ≈ 2.2 M rows/yr |
| **10k orders/day** | Order list latency, then the audit advisory lock | Orders are records in `evidence_records` (`order-projection.ts:114-141`), so "unfulfilled orders" is a fold over ~10k creates + 10k payments + 10k activities + 20k links **per day**; and every state change takes `pg_advisory_xact_lock(hashtext(org_id))` (`evidence/adapters/postgres.ts:127`), serialising all writes for that tenant |
| **10k tenants** | Postgres connections, then the JSONB path scan | 10 API + 1 worker pod × `max: 10` (`drizzle.ts:20`) = 110 conns against default `max_connections=100` once replicas grow; and every Nango/OAuth callback runs `jsonb_path_exists` over all tenant_settings rows with no index (`documents/adapters/postgres.ts:76-100`) |
| **100k tenants** | The 10 GiB PVC (long before), then ClickHouse | 100k × ~600 documents is ~60 M rows and ~200 GB of JSONB on a 10 GiB volume — the DB is full at roughly 1–3% of this tenant count. ClickHouse: 100k × 2k events/day = 200 M events/day, 18 B rows retained at 90 days, on a single node with a 2 GiB limit and no Keeper (`deploy/base/infra/clickhouse.yaml:16,25,57`) |
| **10k events/day/tenant** | Fine alone (900k rows); the ceiling is platform-wide insert rate | One insert per job means ClickHouse merges fall behind once sustained inserts exceed a single node's merge throughput, and `max_server_memory` is unset while the pod is capped at 2 GiB → OOM-kill |
| **Any load, one bad day** | Everything, irrecoverably | No backup, no PITR, no restore drill (`docs/2026-11-21/DECISIONS-AND-SCOPE.md:60` matches the tree: `deploy/` and `scripts/` contain no backup reference) |

Index-size notes: the large indexes are `evidence_records_org_type_recorded_idx` and
`evidence_records_org_subject_idx` (both ~50–70 bytes/row → ~1.5 GB/yr at 10k orders/day), and
`document_ops` (unbounded, ~200 bytes/op, one row per edit — a busy editor at 500 ops/day is 180k rows/yr
per document). `documents_store_slug_unique` stays tiny (one row per tenant) but its expression index is the
only indexed JSONB path in the schema; everything else that reads JSONB is a seq scan.

---

## Top 10 risks, ranked

1. **No backups, no PITR, no restore drill** [VERIFIED GAP]. A single `Deployment` + `Recreate` + 10 GiB
   PVC (`deploy/base/infra/postgres.yaml:44,53`). One bad migration or one `rm` is the end of the company's
   order history — and the order history *is* the evidence chain.
2. **Cross-tenant exposure is one unset env var away.** `orgMiddleware` trusts `x-org-id` when
   `WORKER_SERVER_SECRET` is absent (`shared/org.ts:74-76`), and there is no RLS to catch it. With the API
   reachable inside the cluster, that is full read/write of every tenant.
3. **Orders have no table.** They are JSONB in an append-only log (`order-projection.ts:114-141`,
   listing via `evidence.listRecords` at `evidence/adapters/postgres.ts:190-206`). No status column, no
   amount column, no per-order row to index or lock; reporting is a fold, and a projection failure between
   the five sequential writes (`order-projection.ts:114-191` — 2 records + 1 activity + 2 links, each its
   own transaction) leaves a half-written order.
4. **Single Postgres with a 1 GiB limit and no PgBouncer** (`deploy/base/infra/postgres.yaml:89`;
   no `pgbouncer` anywhere in `deploy/`). An OOM-kill mid-checkout is worse than a crash, and connection
   math fails at ~10 replicas.
5. **Anonymous analytics ingest with no cap and no rate limit** (`browser-ingest.ts:85-97`;
   `workers/src/routes/public-routes.ts:37-40`) — a free write-amplifier pointed at any tenant's partition.
6. **`document_ops` is unbounded and globally deduped.** No retention (only three gates exist:
   `idempotency-retention.ts:39`, `evaluation-retention.ts:34`, `provider-event-retention.ts:37`), and the
   cross-tenant dedup at `documents/adapters/postgres.ts:369-383` can silently swallow another tenant's edit.
7. **Analytics dedup is absent and admitted** (`queue.ts:27-29`): at-least-once delivery plus `MergeTree`
   means every retry inflates every dashboard.
8. **Frontend A/B dimensions are discarded before storage** (`browser-ingest.ts:48-59` →
   `service.ts:49-50`), so `conversionRates` cannot attribute anything the browser sent.
9. **`evidence_audit_events` is serialised per tenant by an advisory lock**
   (`evidence/adapters/postgres.ts:127`) taken on the request path, and grows forever — a single-writer
   queue per tenant.
10. **The migration toolchain cannot rebuild the schema from the tree.**
    `drizzle.config.ts:11,18` reference `context/schema.ts` and `webhooks/inbound-schema.ts`, neither of
    which exists in `src/` (the `dist/` declaration for `webhook_receipts` proves the file was deleted).
    `db:push` is what dev actually runs (`scripts/README.md:42`), so practice has already diverged from the
    `drizzle-kit migrate` Job in `deploy/base/app/api.yaml:155`.

---

## Evidence

| Claim | Source |
|---|---|
| 59 tables / 8 FKs / no RLS | `packages/server/drizzle/0000_baseline.sql:491`, all `0*.sql`; repo-wide search for `pgPolicy|CREATE POLICY` returns nothing |
| `org_id text`, no FK to registry | `packages/server/drizzle/0000_baseline.sql:9`, `0010_neat_beyonder.sql:1-10` |
| Naive timestamps in baseline | `packages/server/drizzle/0000_baseline.sql:13,45` vs `0010_neat_beyonder.sql:9` (`timestamptz`) |
| Conditional identity trust | `packages/server/src/platform/org.ts:64-76` |
| Read guards per route | `packages/server/src/domains/analytics/routes/query.ts:45-148` |
| Global client-op dedup | `packages/server/drizzle/0000_baseline.sql:495`; `packages/server/src/domains/documents/adapters/postgres.ts:369-383` |
| Untenanted transitions | `packages/server/src/domains/machines/adapters/postgres.ts:315-333`; `0000_baseline.sql:156` |
| Cross-tenant audit surface | `packages/server/src/domains/evidence/adapters/postgres.ts:249-277` |
| Advisory lock per tenant | `packages/server/src/domains/evidence/adapters/postgres.ts:127` |
| Order = 5 sequential JSONB writes | `packages/verticals/src/commerce/order-projection.ts:114-191` |
| ClickHouse DDL/TTL/order-by | `packages/server/src/domains/analytics/adapters/clickhouse.ts:73-98` |
| No dedup, stated | `packages/server/src/domains/analytics/queue.ts:27-32` |
| Batch → one insert | `packages/server/src/domains/analytics/service.ts:69-79`; `worker.ts:23-44` |
| A/B dims stripped | `packages/server/src/domains/analytics/browser-ingest.ts:48-59`; `service.ts:49-50` |
| 90-day hardcoded TTL | `clickhouse.ts:97` |
| Public anonymous ingest | `packages/workers/src/routes/public-routes.ts:37-40`; `strip-public-org.ts:3-9` |
| Pool of 10 | `packages/server/src/drizzle.ts:20` |
| Migration Job | `deploy/base/app/api.yaml:138-155` |
| Broken schema config | `packages/server/drizzle.config.ts:11,18`; `packages/server/dist/domains/webhooks/inbound-schema.d.ts` |
| No backups / PgBouncer | `deploy/**`, `scripts/**` (no `pg_dump|pgbackrest|wal-g|backup` match); `docs/2026-11-21/DECISIONS-AND-SCOPE.md:60` |
| Single-node infra + limits | `deploy/base/infra/postgres.yaml:44,53,89`; `clickhouse.yaml:16,25,57` |
| Retention coverage | `packages/server/src/platform/retention.ts:5-19`; `forms/adapters/postgres.ts:146-168` |

---

## SQL I would run to prove this (static review — none executed)

```sql
-- 1. Confirm no RLS is enabled (expect 0 rows)
SELECT relname FROM pg_class WHERE relrowsecurity;

-- 2. Tables with org_id but no FK of any kind (expect ~48 rows)
SELECT c.relname
FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='org_id'
WHERE c.relkind='r' AND NOT EXISTS (
  SELECT 1 FROM pg_constraint k WHERE k.conrelid=c.oid AND k.contype='f');

-- 3. FK census (expect 8)
SELECT conname, conrelid::regclass FROM pg_constraint WHERE contype='f';

-- 4. Child rows that already dangle (run per relation; expect >0 if any delete ever happened)
SELECT count(*) FROM document_ops o
LEFT JOIN documents d ON d.id=o.document_id AND d.org_id=o.org_id WHERE d.id IS NULL;

-- 5. Transitions with no org (proves machines never tenant-scope)
SELECT count(*) FILTER (WHERE org_id IS NULL) AS null_org, count(*) AS total
FROM machine_transitions;

-- 6. Global client dedup collisions across tenants
SELECT client_id, client_seq, count(DISTINCT org_id) AS orgs
FROM document_ops WHERE client_id IS NOT NULL
GROUP BY 1,2 HAVING count(DISTINCT org_id) > 1;

-- 7. Order book growth and its read plan (replace the tenant id)
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM evidence_records
WHERE org_id='<org>' AND type='commerce.order.created'
ORDER BY recorded_at DESC LIMIT 50;

-- 8. Index bloat by table, to size the write amplification (needs pgstattuple)
SELECT relname, pg_size_pretty(pg_total_relation_size(oid)) AS total,
       pg_size_pretty(pg_indexes_size(oid)) AS idx
FROM pg_class WHERE relkind='r' AND relnamespace='public'::regnamespace
ORDER BY pg_total_relation_size(oid) DESC LIMIT 20;

-- 9. Advisory-lock contention (proves the per-tenant audit serialisation under load)
SELECT locktype, objid, mode, granted, count(*) FROM pg_locks
WHERE locktype='advisory' GROUP BY 1,2,3,4;

-- ClickHouse: duplicates are the headline, so measure them
SELECT count() AS rows, uniqExact(event_id) AS distinct_events,
       rows - distinct_events AS duplicates
FROM analytics_events WHERE org_id='<org>' AND timestamp > now() - INTERVAL 1 DAY;

SELECT table, partition, sum(rows) FROM system.parts
WHERE table='analytics_events' AND active GROUP BY 1,2 ORDER BY 2;
```
