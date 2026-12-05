> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/server` — audit, area 6: persistence, analytics, release/evidence, eval, reports, schedules (part 1)

> **Scope:** **102 non-test files, 10,301 lines** across `drizzle.ts` + `drizzle/**` (29 SQL files) + `domains/{analytics,release,evidence,attestation,reports,schedules,eval}/**` + all 21 `schema` modules + `shared/{retention,csv,pagination,bullmq-queue,bullmq-queues,bullmq-trace,bullmq-workers}.ts`. **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · continued in [part 2](PKG-server-06-data-and-release-part2.md) (findings `SRV-DO-07`–`12`, §4–§6).
> Root causes: this document defines local `RC-D*` IDs; the first two are systemic candidates for `02-SYSTEMIC-ROOT-CAUSES.md` when that file lands (it does not exist yet, so it is not linked).

---

## 1. Contract — what this area is for

One Postgres database (`drizzle.ts`) owns every domain's rows; one ClickHouse database owns analytics
events; one R2 bucket owns report exports. The area's job:

- **Persist** 65 tables for 18 domain folders through a single Drizzle migration journal.
- **Ingest and query** product analytics with ClickHouse as a *sink* that must never gate serving traffic.
- **Record releases, attestations, evidence and audit** as chain-linked, supposedly immutable facts.
- **Export** report CSVs as durable objects with signed links.
- **Schedule** the platform's own background jobs (retention purges, comms scans, workflow resume).
- **Run eval** as machine-only endpoints plus a BullMQ worker.

What it must never do: put an analytics outage on a user's request path; let a tenant-scoped route read
across orgs; mutate an audit row; or make one domain's schema change undeployable because of another's.

**Counted inventory (reproducible):**

| Measure | Value | Command |
|---|---|---|
| Tables in final schema | **65** | `(Get-Content drizzle/meta/0028_snapshot.json -Raw \| ConvertFrom-Json).tables.PSObject.Properties.Count` |
| Indexes in final schema | **138** | sum of `.indexes` per table in that snapshot |
| Migration files | **29** (`0000`–`0028`) | `(Get-ChildItem packages/server/drizzle/*.sql).Count` |
| `CREATE TABLE` **65** / `ALTER TABLE` **33** / `DROP` **2** | — | `Select-String -Path *.sql -Pattern 'CREATE TABLE'` etc. |
| Schema modules | **21** files (18 `domains/*/schema.ts` + 3 extras) | `(Get-ChildItem packages/server/src/domains/*/schema.ts).Count` = 18 |
| Foreign keys | **8** — **6** point at `releases`, **0** cross a domain boundary | `Select-String -Path *.sql -Pattern 'FOREIGN KEY'` |
| `CREATE INDEX CONCURRENTLY` | **0** | `Select-String -Path *.sql -Pattern CONCURRENTLY` |
| Tables with `org_id` | **60 of 65** | snapshot column scan |
| Tenant tables with no index leading on `org_id` | **6** (4 have `org_id` as PK) | snapshot index scan |

---

## 2. Findings

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `SRV-DO-01` | S1 | SCALE | Invariant enforced in the adapter / hidden I/O | `../../../packages/server/src/domains/audiences/service.ts:261` | RC-D1 |
| `SRV-DO-02` | S1 | AX | Leaky abstraction / hidden temporal coupling | `../../../packages/server/src/domains/edge/service.ts:259` | RC-D2 |
| `SRV-DO-03` | S1 | OPS | Dead code (verifier never called) | `../../../packages/server/src/domains/evidence/chain.ts:89` | RC-D3 |
| `SRV-DO-04` | S2 | SEC | Convention over enforcement | `../../../packages/server/src/domains/evidence/schema.ts:29` | RC-D3 |
| `SRV-DO-05` | S1 | SEC | Dead declaration (capability never checked) | `../../../packages/server/src/domains/reports/datasets.ts:30` | RC-D4 |
| `SRV-DO-06` | S2 | OPS | Configuration sprawl (three schema lists) | `../../../packages/server/drizzle.config.ts:22` | RC-D5 |
| `SRV-DO-07` | S2 | OPS | Ambiguous ownership (one journal, 18 owners) | `../../../packages/server/drizzle/0009_outstanding_jasper_sitwell.sql:1` | RC-D5 |
| `SRV-DO-08` | S2 | OPS | Duplicated source of truth (DDL in app code) | `../../../packages/server/src/domains/analytics/adapters/clickhouse.ts:73` | RC-D6 |
| `SRV-DO-09` | S2 | SCALE | Missing primitive (retention is opt-in) | `../../../packages/server/src/platform/retention.ts:55` | RC-D1 |
| `SRV-DO-10` | S2 | SCALE | Index designed per column, not per query | `../../../packages/server/src/domains/schedules/schema.ts:50` | RC-D5 |
| `SRV-DO-11` | S3 | DX | Primitive obsession (unvalidated query params) | `../../../packages/server/src/domains/analytics/query-filters.ts:7` | RC-D4 |
| `SRV-DO-12` | S3 | AX | Hidden temporal coupling (process role from env) | `../../../packages/server/src/domains/eval/index.ts:26` | RC-D2 |

**Severity totals:** S1 = 4 (`01`,`02`,`03`,`05`) · S2 = 6 (`04`,`06`,`07`,`08`,`09`,`10`) · S3 = 2 (`11`,`12`).

**Root causes (local).** `RC-D1` *Retention is a helper the caller must remember, not a property of a
table* — so sweeps are pasted onto whatever path was nearby, and new tables are born with none.
`RC-D2` *No isolation primitive for a non-critical write* — the failure mode of an analytics write is
decided at each call site, and "am I the API process?" is ambient env, not composition.
`RC-D3` *Tamper-evidence is a library, not a control surface* — chain writing, chain verification and
DB-level write restriction are three separate things, and only the first ships.
`RC-D4` *Contracts declared in types and never read* — `permission`, `pii`, date ranges exist as fields
with no consumer. `RC-D5` *Schema evolution has no owner and no lock/backfill rules* — three schema
lists, 18 owners, one journal, and a classifier that files every `ALTER TABLE` as "expand".
`RC-D6` *The second database's schema ships with the code that queries it*.

**Answer to "is there a cross-domain FK / shared kernel by accident?"** There are **0** cross-domain
foreign keys: all 8 point inside `release` (6), inside `audiences` (1) or at nothing external (baseline
`audience_experience_outcomes → audience_experience_decisions`). Every cross-context reference is a bare
`uuid`/`text` with no constraint — `evidence_records.subject_id`, `release_attestations.release_id`
(deliberate, documented at `attestation/schema.ts:20-28`), `report_exports.workflow_run_id`,
`workflow_runs.definition_id`, `comms_deliveries.contact_id`, `machine_transitions.org_id`. The shared
kernel by accident is therefore invisible to the database: the real one is the `documents` table, whose
seven `type` values are read by content, preview, forms (`form_version`), tenant settings, layout, assets
and reports (`documents/schema.ts:15-30`, `forms/schema.ts:20-22`). One row per tenant
(`type='tenant_settings', key='default'`) is read by nearly every request path, so its availability is a
platform-wide dependency that no FK expresses.

---

## 3. Findings in detail

### `SRV-DO-01` — an unbounded cross-tenant DELETE runs on the storefront read path
- **Symptom:** every experience resolution and every render confirmation executes
  `DELETE FROM audience_experience_decisions WHERE expires_at <= now()` with no tenant predicate, no
  `LIMIT` and no supporting index. As the ledger grows, rendering gets slower and the delete holds row
  locks across all tenants.
- **Evidence:** `../../../packages/server/src/domains/audiences/service.ts:261` (also `:305`, `:325` —
  `await storage.cleanupExpiredExperienceDecisions(new Date())`) →
  `../../../packages/server/src/domains/audiences/adapters/postgres.ts:496-498`
  (`delete(audienceExperienceDecisions).where(lte(…expiresAt, at))`). Indexes on that table are
  `(org_id, decision_id)` and `(org_id, verified_user_id, goal_event, rendered_at, expires_at)` —
  `../../../packages/server/src/domains/audiences/schema.ts:122-129` — neither can serve a bare
  `expires_at <=` predicate, so it is a sequential scan of every tenant's ledger. 3 of 3 mutation
  methods call it.
- **Root cause:** RC-D1 — the retention gate (`shared/retention.ts:55`) exists to bound exactly this
  (interval claim, non-overlap, never fail the write) and is not used here; the delete is inlined.
- **Impact now:** a storefront read issues a global write; `resolve()` p99 inherits ledger size.
- **Impact at 10×:** fastest-growing audience table; every page view scans it and contends on rows other
  requests are updating. First query to fall over.
- **Fix:** delete the three inline calls; register the table with the gate
  (`createRetentionGate({ name: "audience_experience_decisions", … })`) where the other three sweeps are
  triggered; add `index("audience_decisions_expiry").on(expiresAt)`; bound the delete
  (`DELETE … WHERE id IN (SELECT id … LIMIT 5000)`). Invariant afterwards: *no read path contains a
  `DELETE` statement.*
- **OSS precedent:** GitLab's `Gitlab::Cleanup` cron workers move every age-based purge into an
  idempotent, batched, separately scheduled job so request latency is independent of table size.
- **Effort / risk:** S / low; **Depends on:** nothing.
- **Do not:** only add an index on `expires_at` — that makes the unbounded delete fast instead of
  removing it from the read path.

### `SRV-DO-02` — analytics writes are awaited on serving paths; a sink outage is not isolated
- **Symptom:** a storefront render awaits `analytics.ingestServerEvent("experience.served")`; a commerce
  transition hook awaits `experience.outcome`; two event types bypass the queue with a synchronous
  ClickHouse `INSERT`. A Redis (queue) or ClickHouse outage fails user actions, contradicting the
  adapter's own claim that "analytics is a sink, not a dependency of serving traffic".
- **Evidence:** `../../../packages/server/src/domains/edge/service.ts:259` — `await
  analytics.ingestServerEvent("experience.served", …)` inside the resolve path;
  `../../../packages/server/src/bootstrap.ts:353` — awaited inside the machine transition hook;
  `../../../packages/server/src/domains/analytics/service.ts:98-102` — `if (AUDIT_EVENTS.has(eventType))
  { await storage.ingest(event) }` (one row per `INSERT`, adapter `:260-266`), while everything else is
  `await queue.add(…)` (`:63-67`), also unguarded; Redis queue with 5 attempts
  (`../../../packages/server/src/domains/analytics/queue.ts:58-67`).
- **Root cause:** RC-D2 — one `ingestServerEvent` serves both "must be durable" and "best effort"
  callers, so failure semantics are decided by whoever calls it. No `trackBestEffort()`/outbox primitive.
- **Impact now:** `AUDIT_EVENTS` get a synchronous ClickHouse insert from a request/transition path;
  every other path pays a Redis round trip on the hot path.
- **Impact at 10×:** Redis failover becomes storefront latency; ClickHouse maintenance becomes failed
  order transitions. Partial mitigation that exists: the event-bus listener path
  (`analytics/listeners.ts:8`) does swallow subscriber errors (`shared/event-bus.ts:20-29`), so today's
  blast radius is the two direct call sites, not the whole bus.
- **Fix:** split the port into `ingestCritical` (documented: may throw) and `ingestBestEffort` (catches,
  increments `analytics_dropped_total`, never throws); use the latter at both call sites; route
  `AUDIT_EVENTS` through the queue or a Postgres outbox shared with `machine_transitions`. Invariant:
  *no analytics call is reachable from an HTTP handler without a `catch`.*
- **OSS precedent:** the transactional-outbox pattern (Spring Modulith's publication registry, Debezium)
  makes the database the buffer so a downstream outage cannot fail the primary write — the repository
  already hand-rolls this for `machine_transitions.published_at`
  (`domains/machines/schema.ts:119-141`); apply it rather than adding a second mechanism.
- **Effort / risk:** M / med (touches the edge contract and tests); **Depends on:** nothing.
- **Do not:** wrap the calls in `void …` — that trades a visible error for a silently dropped event.

### `SRV-DO-03` — the audit hash chain is write-only: nothing verifies it
- **Symptom:** `verifyAuditChain` has no production caller. No job, route, CLI command or health check
  recomputes the chain, so "a direct `UPDATE` to an evidence row is detected" cannot be observed. The
  only non-test importer in the repo is a manual backfill script.
- **Evidence:** `../../../packages/server/src/domains/evidence/chain.ts:89` defines it; `grep
  verifyAuditChain` over `packages/server/src` returns only `chain.ts` and `chain.test.ts`; the only
  other importer is `../../../scripts/backfill-audit-chain.ts:20,97`. The design states the control and
  the acceptance test that depends on it: `docs/2026-11-07/AUDIT-LOGGING-DESIGN.md:182` ("verification
  job recomputes the chain and alerts on mismatch") and `:252` ("A direct `UPDATE` to an evidence row is
  detected by the integrity check").
- **Root cause:** RC-D3 — writing the chain shipped as a domain function; verifying it stayed a library
  export with no trigger. `schedules/definitions.ts:23-68` has six definitions, none for audit.
- **Impact now:** tamper evidence is decorative — a row edited by SQL is undetectable in production,
  while the SOC 2 evidence pack claims detection.
- **Impact at 10×:** more writers, more never-verified rows; the longer it stays unwired, the more
  "verified" history has in fact never been checked.
- **Fix:** add schedule definition `audit-chain-verify` (default `0 5 * * *`, dry-run default like the
  others) whose handler pages each org through `evidence_audit_org_sequence_idx` and calls
  `verifyAuditChain`, exporting `audit_chain_broken{org}`; add `GET /api/platform/audit/verify?orgId=`
  returning the same verdict; persist the last verified head so a deleted tail (truncation) is
  detectable too.
- **OSS precedent:** certificate transparency separates append from audit: the log writes, an
  independent monitor verifies, and inclusion proofs are an endpoint. sigstore's `rekor` exposes
  verification as a service surface with a persisted checkpoint — not an internal function.
- **Effort / risk:** M / low; **Depends on:** `SRV-DO-04` (same tables).
- **Do not:** call `verifyAuditChain` inside `audit()` — that is O(n) per write.

### `SRV-DO-04` — audit/evidence immutability is a coding convention; the stated DB control does not exist
- **Symptom:** the app connects as the database owner (`POSTGRES_USER=noname`) with full DDL/DML rights.
  No `INSERT`-only role, no `GRANT`/`REVOKE`, no trigger, no revoked privilege on `evidence_*`.
  Append-only holds only because no domain adapter issues `UPDATE`/`DELETE` — and one script does
  exactly that on `evidence_audit_events`.
- **Evidence:** `deploy/base/infra/postgres.yaml:69` — `{ name: POSTGRES_USER, value: noname }`; `grep
  'GRANT|REVOKE|CREATE ROLE'` under `deploy/` returns **0 matches**;
  `../../../packages/server/src/domains/evidence/schema.ts:29` declares `integrityHash`, which `grep`
  shows is never computed (only `evidence/ports.ts:13` and the column);
  `../../../scripts/backfill-audit-chain.ts:131-134` issues `tx.update(evidenceAuditEvents).set({…})`.
  **No `UPDATE`/`DELETE` on `evidence_*` exists in domain adapters** — verified: the only write path is
  `insert` + `onConflictDoNothing`
  (`../../../packages/server/src/domains/evidence/adapters/postgres.ts:38-46,68-78,99-103,158-169`).
  The S1 "code mutates audit rows" is **not present**; the gap is enforcement.
- **Root cause:** RC-D3 — the control was specified at the DB-role layer
  (`docs/2026-11-07/AUDIT-LOGGING-DESIGN.md:180`) and implemented at the application layer; nothing
  connects the two, so the doc's strongest claim has the weakest enforcement.
- **Impact now:** one buggy query builder can rewrite history, and the hash chain that would catch it is
  unread (`SRV-DO-03`).
- **Impact at 10×:** an auditor's sample of "immutable" records cannot be defended.
- **Fix:** two roles in `scripts/init-dbs.sh` and the k8s Jobs — `noname_app` (DML everywhere;
  `SELECT, INSERT` only on `evidence_records|activities|links|audit_events` and
  `release_attestations`) and `noname_migrator` (DDL). Point `DATABASE_URL` at `noname_app`, keep the
  backfill on `noname_migrator`, add a migration that revokes `UPDATE, DELETE` from `noname_app`. Either
  compute `integrity_hash` or drop the column.
- **OSS precedent:** the append-only audit-table pattern (Superset, Airflow) puts the invariant in
  privileges (`GRANT INSERT` only) rather than in code review; privileges survive refactors.
- **Effort / risk:** M / med (role provisioning in every environment); **Depends on:** `SRV-DO-03`.
- **Do not:** add a `BEFORE UPDATE` trigger that raises — it breaks the documented backfill and the
  owner role can disable it anyway.

### `SRV-DO-05` — a report dataset's declared permission is never checked, so `REPORTS_EXPORT` reads form PII
- **Symptom:** any actor holding `REPORTS_EXPORT` can export `forms.submissions` (`pii: "high"`), which
  is declared to require `CONTENT_DRAFT_WRITE`. The dataset's `permission` field is written and never
  read.
- **Evidence:** `../../../packages/server/src/domains/reports/ports.ts:72-77` ("A dataset is a declared
  contract: permission, cap, filters…"); `../../../packages/server/src/domains/reports/datasets.ts:30-31`
  (`permission: PERMISSIONS.CONTENT_DRAFT_WRITE, pii: "high"`);
  `../../../packages/server/src/domains/reports/service.ts:25-64` — `createExport` reads
  `dataset.resolve`, `dataset.rows`, `dataset.maxRows`, never `dataset.permission`;
  `../../../packages/server/src/domains/reports/routes.ts:14` gates the endpoint on
  `PERMISSIONS.REPORTS_EXPORT` only. `grep permission` in `domains/reports/*.ts` returns the declaration
  and the two route checks — no consumer.
- **Root cause:** RC-D4 — cross-domain access is expressed as a field on the dataset object, but the
  registry has no authorisation step, so the field is documentation.
- **Impact now:** a reports-only operator or service account exfiltrates submission PII tenant-wide in
  one request, with a checksum and a signed link.
- **Impact at 10×:** every new dataset inherits the hole; each is a new cross-context read.
- **Fix:** in `createExport`, before `dataset.resolve`, call `requireActorPermission(c,
  dataset.permission)` — pass the `Context` (or an `authorize(permission)` callback) into the service so
  the check lives with the dataset, not the route. Add a registry test asserting every dataset's
  `permission` is exercised. Invariant: *a dataset without a permission check cannot be registered.*
- **OSS precedent:** Metabase binds each card/dataset to a permission at query time rather than route
  time: "the object that knows the data also knows who may read it" — what `ReportDataset.permission`
  already expresses.
- **Effort / risk:** S / low; **Depends on:** nothing.
- **Do not:** add a second route-level check — two places must then agree, and the next dataset diverges.

### `SRV-DO-06` — three schema lists disagree; the only check in the repo cannot see it
- **Symptom:** `drizzle.config.ts` lists 21 schema modules, one of which does not exist; the runtime
  registry in `drizzle.ts` spreads 13; the filesystem has 20. Rows are generated from list A, queried
  through list B, and nothing validates either.
- **Evidence:** `../../../packages/server/drizzle.config.ts:22` — `"./src/domains/webhooks/inbound-schema.ts"`
  (`Test-Path` → `False`; the folder holds `schema.ts` and `routes/inbound.ts`);
  `../../../packages/server/src/drizzle.ts:3-15,22-36` registers 13 modules and omits `release`,
  `attestation`, `reports`, `schedules`, `tenant-registry` (+provisioning), `workflows`. Running
  `node_modules/.bin/drizzle-kit check` prints **"Everything's fine 🐶🔥"** despite the dangling entry —
  `db:check` validates the journal/snapshots, not the schema globs. The consequence is masked today:
  `grep 'db.query.'` → 0 matches.
- **Root cause:** RC-D5 — schema registration is three hand-maintained lists with no single source and no
  test, so drift is silent until someone writes `db.query.<omittedTable>`.
- **Impact now:** `db:generate` reads a config naming a missing file; the first relational query against
  `releases`/`workflows` fails at runtime with an unhelpful error.
- **Impact at 10×:** each new domain adds a fourth place to forget.
- **Fix:** one exported `const SCHEMA_MODULES` consumed by both `drizzle.config.ts` and
  `createDatabase`, plus a test that every listed module resolves and every `pgTable` under `domains/**`
  is reachable from it. Delete the dangling path.
- **OSS precedent:** Prisma and Drizzle both support a glob (`./src/**/schema.ts`); Cal.com moved to a
  directory glob for this reason — the schema set is derived from the filesystem, never enumerated.
- **Effort / risk:** S / low; **Depends on:** nothing.
- **Do not:** fix only the missing path — the two lists still disagree about eight modules.

---

**Continued in [part 2](PKG-server-06-data-and-release-part2.md):** `SRV-DO-07`–`SRV-DO-12` in detail,
§4 what is already right, §5 enforcement, §6 not verified.
