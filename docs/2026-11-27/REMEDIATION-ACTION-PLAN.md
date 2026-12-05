> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Remediation action plan — consolidated from every 2026-11-27 review — 2026-11-27

> **Date:** 2026-11-27 · **Purpose:** read all the analyses produced today, remove the duplication between them, and turn them into **one ordered plan** where each action names the findings it closes.
> **Sources analysed:** the five documents created today — [TECH-DEBT-ASSESSMENT](TECH-DEBT-ASSESSMENT.md) (7 findings), [ARCHITECTURE-AUDIT](ARCHITECTURE-AUDIT.md) (8), [DDD-ARCHITECTURE-EVALUATION](DDD-ARCHITECTURE-EVALUATION.md) (9), [DDD-ARCHITECTURE-STYLES-EVALUATION](DDD-ARCHITECTURE-STYLES-EVALUATION.md) (9), [DATA-LAYER-POSTGRES-REDIS](DATA-LAYER-POSTGRES-REDIS.md) (19) — plus the two pre-existing registers they lean on: [CODEBASE-ARCHITECTURE-ANALYSIS](CODEBASE-ARCHITECTURE-ANALYSIS.md) (18 findings) and [ANALYSIS-DEV-ONLY-SHORTCUTS](ANALYSIS-DEV-ONLY-SHORTCUTS.md) (12, three P0).
> **Boundary:** the 2026-11-26 [repository audit](../2026-11-26/code-audit/README.md) (**190 findings / 37 S1 / 12 root causes**) is *not* re-scoped here. Only the P0 items it shares with today's documents appear, in Phase 0. If you want the 190 planned too, that is a separate exercise with its own register.
> **Status:** plan only. No code, schema, manifest or cache was changed; no earlier document was edited.
> **Count discipline:** 52 findings were raised across the five new documents. **They are not 52 units of work.** They collapse to **nine in-scope bundles (B1a–B9) plus one imported P0 bundle (B0)**; the biggest single action closes **12 findings**.

---

## 1. What the 52 findings actually are

| Document | Findings | Scoring | One-line summary |
|---|---:|---|---|
| TECH-DEBT-ASSESSMENT | 7 | **67/100** | 1 Critical (the 27-unit cycle), 3 Warnings, 3 Suggestions |
| ARCHITECTURE-AUDIT | 8 | **58/100** | same cycle as the debt doc, plus 7 boundary/seam findings |
| DDD-ARCHITECTURE-EVALUATION | 9 | none (evaluation) | 2 Critical (anemia, fake aggregate root) + 7 |
| DDD-ARCHITECTURE-STYLES-EVALUATION | 9 | none (conformance) | 9 layer violations against Layered/Onion/Hexagonal |
| DATA-LAYER-POSTGRES-REDIS | 19 | none (measured) | 2 Critical (no query guard rails, no Redis persistence) + 17 |
| *(pre-existing)* CODEBASE-ARCHITECTURE-ANALYSIS | 18 | — | A-01…A-05, Q-01…Q-05, T-01…T-04, O-01…O-04 |
| *(pre-existing)* ANALYSIS-DEV-ONLY-SHORTCUTS | 12 | — | F1–F12, three P0 |

## 2. The deduplication — one defect, several documents

This is why the plan has nine in-scope bundles instead of 52 tickets (B0 is imported from the pre-existing register and is not one of the 52). The same underlying defect was scored once per lens, because each document was asked a different question.

| Underlying defect | Scored in | Times counted | Fixed by |
|---|---|:---:|---|
| **Domain graph is one 27-unit cycle; 663/820 imports bypass declared surfaces** | debt R5 · audit F1 · DDD A8 · styles S9 | **4** | **B3** |
| **No real aggregate boundary**: the entity is an event bag, invariants have no owner | DDD A1 · A2 · A7 · styles S3/S6 | **5** | **B4** |
| **God port**: `documents/ports.ts` = 16+ interfaces across five contexts | DDD A4 · styles S7 | 2 | **B4** |
| **Money is a primitive pair** (`amount` + `amountMinor`) | debt R6 · DDD A3 | 2 | **B4** |
| **Interface layer inside the domain** (83 files import `hono`) | styles S1 · DDD A5 | 2 | **B3** |
| **Composition root bypassed by default construction** | styles S8 · DDD A5 (partly) | 2 | **B8** |
| **`tenant` vs `org` vocabulary** | audit F4 · DDD A6 · DDD A9 | 3 | **B6** |
| **Duplicated decisions** (collab protocol, ZITADEL token helper, issuer literal, validators) | debt R3/R4 · audit F2/F3 | 4 | **B5** |
| **Redis: no durability, no eviction policy, wrong client behaviour** | data R1/R2/R3/R4/R6/R7/R8/R9 | 8 | **B2** |
| **Postgres: no guard rails, no telemetry** | data P2 (+ P8/P9 as follow-ons) | 3 | **B1a** |

Everything else in the 52 is genuinely separate work and lives in the deferred bundle (B9).

---

## 3. The bundles — B0 (imported) and B1a–B9 (the 52)

Each bundle states **what it closes**, **why those findings move together** (one change, one review, one deploy), the **effort**, and the **gate** that proves it landed.

### B0 — Security P0s (imported, ~2 h) — first
**Closes:** `ANALYSIS-DEV-ONLY-SHORTCUTS` F1 (preview cookie literal secret), F2 (unsubscribe HMAC fallback).
**Why together:** both are "a repo-known literal signs a production token"; one boot-time assertion kills both.
**Change:** remove the literal fallbacks, fail to boot without `PREVIEW_SESSION_SECRET` / `AUTH_SECRET` / `WORKER_SERVER_SECRET` in production; add both to `.env.example`.
**Gate:** boot with the vars unset in `NODE_ENV=production` exits non-zero with a named variable.

### B1a — Postgres guard rails (~2 h) — the cheapest severity drop in the repo
**Closes:** data **P2** (no timeouts, no slow log, no `pg_stat_statements`), **P8** (`schedule_runs` list = seq scan + sort), **P9** (never-vacuumed churn tables).
**Why together:** one `ALTER SYSTEM` batch + one index + one per-table autovacuum setting, all in one window, all verified by the same query.

```sql
ALTER SYSTEM SET statement_timeout = '30s';
ALTER SYSTEM SET lock_timeout = '5s';
ALTER SYSTEM SET idle_in_transaction_session_timeout = '60s';
ALTER SYSTEM SET log_min_duration_statement = '500ms';
ALTER SYSTEM SET track_io_timing = on;
SELECT pg_reload_conf();

CREATE INDEX CONCURRENTLY schedule_runs_started_idx ON schedule_runs (started_at DESC);
ALTER TABLE comms_deliveries SET (autovacuum_vacuum_scale_factor = 0.02,
                                 autovacuum_analyze_scale_factor = 0.02);
-- separate step, needs a server restart:
--   shared_preload_libraries = 'pg_stat_statements' ; then CREATE EXTENSION pg_stat_statements;
```
**Gate:** `EXPLAIN` on the recent-runs query shows an Index Scan; `SHOW statement_timeout` = 30s; a deliberate `pg_sleep(60)` is cancelled at 30s and logged.

### B2 — Redis/Dragonfly durability and CPU (~1 day) — the only certain data loss
**Closes:** data **R1** (no PVC, no snapshots, 351,489 unsaved writes), **R2** (one instance for queue + cache, `noeviction`), **R3** (1 proactor thread, 100 m CPU, `PING` 11–14 ms), **R4** (81,360 connections / 123,410 PINGs from per-probe `redis-cli`), **R6** (counters inherit `maxRetriesPerRequest: null`), **R7** (sticky rate-limit TTL), **R8** (manifest cache ttl −1), **R9** (no jitter).
**Why together:** one Dragonfly manifest change + one small client-construction change; they share the same deploy and the same verification (`INFO persistence`, `INFO memory`, slow log).

```yaml
# deploy/base/infra/dragonfly.yaml (excerpt)
args: ["--proactor_threads=2", "--cluster_mode=emulated", "--lock_on_hashtags",
       "--maxmemory=768mb", "--dir=/data", "--dbfilename=dragonfly"]
volumeMounts: [{ name: data, mountPath: /data }]
volumes: [{ name: data, persistentVolumeClaim: { claimName: dragonfly-data } }]
resources: { requests: { cpu: "1", memory: 256Mi }, limits: { memory: 1Gi } }
```
Probe: replace `redis-cli -h localhost ping` with `nc -z 127.0.0.1 6379` (or a long-lived client) and `periodSeconds: 20`.
Client: construct counters/breakers with `maxRetriesPerRequest: 1, enableOfflineQueue: false`; keep `null` only for BullMQ.
TTL: `if (value === 1 || (await connection.pttl(key)) < 0)`; manifest `EX 604800`; TTL × (0.9…1.1).

**Gate:** `INFO persistence` shows a non-empty `last_saved_file` and `rdb_changes_since_last_success_save` falling; delete the pod and confirm queued test job survives; `SLOWLOG` no longer contains `PING`.

### B3 — The boundary pass (1–2 weeks) — unlocks everything else
**Closes:** debt **R5**, debt **R2**, audit **F1**, DDD **A5**, DDD **A8**, styles **S1**, **S2**, **S9** (8 findings, 4 of them the same defect).
**Why together:** declaring one importable surface per domain, moving the HTTP layer out of the domain, killing `Database` in domain imports, and adding the enforcement rule are one mechanical pass; doing them separately means three rounds of the same big diff. It also lands the three cycle-breaking edges (`auth↔documents`, `auth↔release`, `collab↔agent`).
**Order inside the bundle:** (1) `index.ts`/`ports.ts` only; (2) break the three mutual pairs; (3) move `api.ts`/`routes/` under `http/`; (4) `Db` type alias in `shared/ports.ts`; (5) `dependency-cruiser` rules (new dev dependency — it is **not** installed today) with today's tree as a failing baseline.
**Gate:** the rule fails on `HEAD` before the pass and passes after; `git grep 'from "hono"' -- packages/server/src/domains` returns only files under `domains/*/http/`; no new `../../drizzle` import.

### B4 — Real aggregates + an application layer, starting with `documents` (2–3 weeks)
**Closes:** debt **R1** (function sizes), debt **R6** (money), DDD **A1**, **A2**, **A3**, **A4**, **A7**, styles **S3**, **S4**, **S5**, **S6**, **S7** — **12 findings, the largest single win**.
**Why together:** the application layer is where the transaction moves (S4), where orchestration separates from rules (S3), where DTO mapping appears (S6), and where a use case owns the aggregate (A1/A2). Splitting the god port (A4/S7) is what makes the aggregate's repository exist. They are one design, not five.
**Sequence:** `ContentDocument` invariants + `version` + `save(entity)` → `application/<command>.ts` per use case → split `ports.ts` by aggregate → `http/response-mapper.ts` → adapter error translation (`translatePostgresError` in the remaining 15 adapters) → `Money` value object for new writes.
**Gate:** an illegal transition fails at the entity; a use-case test runs on an in-memory outbound port with no DB; no route file imports a storage port; a driver error becomes `ConflictError` in a test.

### B5 — Kill the duplicated decisions (~1 week, parallelisable)
**Closes:** debt **R3** (collab protocol owned twice), debt **R4** (dead validator + dead rich-text copy), audit **F2** (runtime → `@noname/eval` → `playwright-core`), audit **F3** (issuer literal in 7 modules).
**Why together:** each is a small, self-contained extraction with the same shape — move to one owner, delete the copies, one test. Four independent PRs.
**Gate:** `git diff --no-index` on the moved pairs is empty where they must be identical; `git grep 'localhost:8080' -- packages/server/src` returns only `shared/zitadel-issuer.ts`, its auth re-export and tests; `@noname/eval` disappears from `packages/server`'s runtime deps.

### B6 — Vocabulary and the carve-out (~1 day, docs + one rename)
**Closes:** audit **F4**, DDD **A6**, DDD **A9**.
**Why together:** they are one decision written down once: `org` = tenant of record, `site` = public identity, `publishing` = the manifest/bundle pipeline (`domains/tenant` renamed), plus the Core/Supporting/Generic table for all 26 domains with "transaction script is correct here" as a legal answer.
**Gate:** `CONTEXT.md` exists; `domains/tenant` no longer exists under that name; the classification table has 26 rows.

### B7 — Gates (~1 week, after B3)
**Closes:** the *enabling* items for `T-01…T-04` and the missing CI in the pre-existing register; adds the nine checks in `DDD-ARCHITECTURE-STYLES-EVALUATION` §7.
**Why together:** a workflow file that runs typecheck + tests + the new architecture rule + the grep budgets is one artifact; scattered checks are the current state and why nothing above regresses visibly.
**Gate:** a PR that re-introduces a cross-domain internal import fails CI; a PR that adds `db.transaction` in an adapter fails CI.

### B8 — Seams and composition discipline (~1 week)
**Closes:** audit **F5** (eval sweep builds its own Redis cache), audit **F6** (provisioning binds fs/network/env at module scope, no test), styles **S8** (default construction inside domains).
**Why together:** all three are "the composition root is bypassed, so substitution is impossible"; the fix is the same deps-bag pattern applied in three places.
**Gate:** sweep-cache test with an in-memory store passes; provisioning tests run against a temp dir + fake fetch; no `create*Storage(`/`create*Adapter(` call outside `bootstrap.ts`.

### B9 — Deferred / trigger-based (11 findings, do when the trigger fires)
**Closes:** debt **R4b** (628 unreferenced exports), audit **F7** (client editor cycle), audit **F8** (seeding's unused `@noname/client`), data **P1** (GIN/trigram — **trigger: `documents` > 10k rows**), **P3** (uuidv7 for new append-only tables — design decision), **P4** (FKs + child indexes), **P5** (PgBouncer), **P6** (`count(*)` totals), **P7** (keyset pagination), **P10** (partitioning — **trigger: 100 GB**), data **R5** (Stream + consumer group for fan-out).
**Why not now:** each is either volume-triggered (P1, P5, P6, P7, P10), a design choice that must not be rushed (P3, P4, R5), or cosmetic-but-real cleanup with no coupling to the rest (R4b, F7, F8).

---

## 4. Order, and what blocks what

```mermaid
flowchart LR
  B0["B0 security P0s<br/>~2 h"] --> P1["deployable today"]
  B1a["B1a PG guard rails<br/>~2 h"] --> P1
  B2["B2 Redis durability<br/>~1 day"] --> P1
  B5["B5 de-duplication<br/>~1 wk"] --> P2w["week 1-2"]
  B6["B6 vocabulary<br/>~1 day"] --> P2w
  B8["B8 seams<br/>~1 wk"] --> P2w
  B3["B3 boundary pass<br/>1-2 wk"] --> P3w["week 3-4"]
  B3 --> B7["B7 gates<br/>1 wk"]
  B7 --> B4["B4 aggregates + app layer<br/>2-3 wk"]
  B4 --> P5w["week 5-7"]
  B9["B9 deferred<br/>on trigger"] -.-> P6w["ongoing"]
```

Hard dependencies worth stating explicitly:

- **B7 (gates) must follow B3**, never precede it: the boundary rule fails on 663 of 820 imports today, so enabling it first produces a permanently red build that gets disabled.
- **B4 (aggregates) depends on B3's folder decision** — the `application/` layer needs a domain that is not already importing `hono`.
- **B2 (durability) must precede B9's Stream work** (R5): at-least-once delivery on a store with no persistence is a fiction.
- **B1a's index is independent**, which is why it can ship in the same window as B0.
- **DDD A3 (money) is split**: the value object belongs to B4 for new writes; collapsing historical records is a migration and stays deferred.

---

## 5. What cannot be fixed together — and why

| Tempting bundle | Why it must not be merged |
|---|---|
| **Scores/severity across documents** | The 58, 67 and the loop of Criticals are *different lenses on the same defects*; deleting one document's finding because another reported it would lose the consequence that lens proved. Keep every finding, fix once. |
| **All 26 domains → aggregates** | 23 domains are transaction scripts; the skills' own carve-out (CRUD/secrets/schedules) is the correct answer for most. Only `documents`, `audiences`, `orders`, `workflows` are proven to need a model. |
| **Add FKs + RLS in one sweep** | RLS before the acting-org derivation is fixed would give the appearance of isolation around the same hole the 2026-11-26 audit found. FKs can land early; RLS cannot. |
| **GIN indexes + keyset pagination + `count(*)` fix now** | All three are volume-triggered. At 57 documents the planner ignores a GIN index (measured), so doing them now adds write cost and review risk for zero gain. |
| **Dragonfly: enable `cache_mode` to "fix" memory** | That trades a visible OOM for vanished BullMQ jobs. Split instances (B2) is the only safe answer. |
| **CONCURRENTLY inside a Drizzle migration** | The migrator wraps migrations in a transaction; `CREATE INDEX CONCURRENTLY` cannot run there. Needs its own non-transactional step. |
| **One big boundary PR for all 17 packages** | Scope B3 to `packages/server` first; the client editor cycle and seeding's unused dep are unrelated and cheap later (B9). |

---

## 6. Projected effect after Phases 0–3

| Document | Now | After B0–B8 | What remains |
|---|---:|---:|---|
| TECH-DEBT-ASSESSMENT | 67/100 | **99/100** | the unreferenced-exports suggestion (B9) |
| ARCHITECTURE-AUDIT | 58/100 | **98/100** | client editor cycle + seeding dep (B9) |
| DDD-ARCHITECTURE-EVALUATION | — | A1–A8 closed | money history migration (deferred) |
| DDD-ARCHITECTURE-STYLES-EVALUATION | 4 pass / 2 partial / 4 fail (Layered) | 11 of 14 checklist items green | coverage measurement (foreign to the plan) |
| DATA-LAYER (measured) | 2 Critical, 17 | both Criticals closed, 4 warnings closed | P1/P3/P4/P5/P6/P7/P10 + R5 on trigger |

Operational targets to re-read after each phase (from the live baseline in the data-layer doc):

| Metric | Baseline (2026-11-27 18:38 UTC) | Target |
|---|---|---|
| `rdb_changes_since_last_success_save` | 351,489 (and growing) | < 10,000 |
| `last_saved_file` | empty | non-empty |
| `SLOWLOG` content | `PING` 11–14 ms | real commands only, > 10 ms |
| `total_connections_received` | 81,360 / 10.8 days | flat after the probe fix |
| `statement_timeout` | 0 | 30 s |
| `schedule_runs` recent-runs plan | Seq Scan + Sort (3.0 ms) | Index Scan |
| Cross-unit imports bypassing a surface | 663 / 820 | < 20% |

---

## 7. Execution checklist, in order

**Today (B0 + B1a + B2, ~1.5 days total, three deploys):**

- [x] B0: production guard in `preview/token.ts`, `assertProductionSecrets()` at boot, `.env.example` keys — **shipped 2026-11-27** (see §9)
- [x] B1a: `ALTER SYSTEM` batch + `pg_reload_conf`; `schedule_runs_started_idx`; `comms_deliveries` autovacuum; `pg_stat_statements` — **all shipped 2026-11-27** (see §9)
- [x] B2: Dragonfly PVC + `--dir` + explicit `--maxmemory` + `cpu: "1"` + `--proactor_threads=2`; probe → `nc -z`; restart and verify `INFO persistence`; `R6`–`R9` client repairs — **shipped**; the `R2` cache/queue split is not (see §9)

**Week 1–2 (B5 + B6 + B8, parallel):**

- [x] B5 (part): `zitadelIssuer()` in all **11** sites (the "7" was a floor); delete `documents/validator.ts` + `documents/richtext.ts` (no importers)
- [ ] B5 (rest): collab protocol → one package; `createServiceAccountToken` → `@noname/auth`
- [x] B6 (docs): `CONTEXT.md` (org/site/publishing) + 26-domain classification — **shipped**
- [ ] B6 (rest): rename `domains/tenant` → `domains/publishing` (deferred to B3; gate recorded in `CONTEXT.md`)
- [ ] B8: eval job takes `deps.store`; provisioning takes a deps bag; no adapter construction outside `bootstrap.ts`

**Week 3–4 (B3):**

- [ ] one surface per domain (`index.ts` + `ports.ts`); three cycle edges cut; `http/` split; `Db` alias; `dependency-cruiser` baseline

**Week 5–7 (B7 then B4, `documents` first):**

- [ ] CI runs typecheck + tests + the architecture rule + grep budgets
- [ ] `ContentDocument` invariants + version; `application/*` per command; split `ports.ts`; response mapper; adapter error translation; `Money` for new writes

**Ongoing (B9, on trigger):** GIN at 10k documents · keyset pagination · `count(*)` totals · PgBouncer · FKs · uuidv7 for new tables · Stream for fan-out · partitioning at 100 GB.

---

## 8. The single next action

If only one thing happens tomorrow: **B2's Dragonfly PVC**. It is the only finding in all 52 where the damage is *certain and already accumulating* — 351,489 writes with no checkpoint, a queue whose contents are the platform's scheduled work, and a restart required for every one of the fixes above. It is also a manifest change plus one restart, with a verification (`INFO persistence`) that either passes or does not.

> **Superseded 2026-11-27 (later):** B2's PVC shipped, so the next action is the **B2 client-side remainder (`R6`–`R9`)** and **B0**, which was withdrawn and then re-instated the same day. See §9 for the measured status.

The second is **B1a**, because it makes everything after it diagnosable rather than arguable.

---

*New document. All seven sources are unchanged. One source needed an internal correction during this consolidation — the data-layer document had a numbering gap (P8 missing); it now reads P1–P10 contiguously, edited in its own file, not here.*

---

## 9. Status after the 2026-11-27 lane pass (added later the same day)

Three lanes ran against this plan, then a third pass closed `R2`, the issuer duplication and the vocabulary. The source analyses stay unchanged, because they are dated snapshots and this section is the record. Everything below was re-measured on the live stack, not inferred from the diffs.

| Bundle | Status | Shipped | Still open |
|---|---|---|---|
| **B0** security P0s | **shipped** | production guard in `preview/token.ts`; `assertProductionSecrets()` at boot (throws before any DB work); `.env.example` keys; 29 tests | — |
| **B1a** Postgres | **shipped** | `statement_timeout=30s`, `lock_timeout=5s`, `idle_in_transaction=60s`, `log_min_duration=500ms`, `track_io_timing=on`; `schedule_runs_started_idx` built `CONCURRENTLY`; `comms_deliveries` autovacuum 0.02; `pg_stat_statements` 1.10 preloaded + extension | — |
| **B2** Redis | **shipped** | PVC + `--dir=/data` + `--dbfilename` + per-minute `--snapshot_cron` + `preStop SAVE`; explicit `--maxmemory=512MiB`; `--proactor_threads=2` + `requests.cpu: "1"`; `tcpSocket` readiness at 20 s; `R6` cache vs queue connections; `R7` sticky-TTL guard; `R9` jitter (eval cache); **`R2` split**: `dragonfly-cache` (cache_mode, 256 MiB, no PVC) + `CACHE_REDIS_URL` with fallback, wired for both host dev (NodePort 30380) and in-cluster (`redis://dragonfly-cache:6379`) | — |
| **B5** de-duplication | **partly shipped** | `F3`: one `zitadelIssuer()` owner — **11** literal fallbacks collapsed (the plan said 7); dead `documents/validator.ts` + `documents/richtext.ts` deleted after proving zero importers | R3 partial: the presence protocol pair is unified in `documents/collab-presence.ts` (automerge-spec, tiptap, ws and doc-handle pairs remain); the `createServiceAccountToken` home is blocked on a decision (`FINDINGS-STATUS.md` §10) and the adapter's dead re-export is removed; the dead-validator work in `documents/validation/` |
| **B6** vocabulary | **docs shipped** | `CONTEXT.md`: org/site/publishing glossary + naming rule; 26-of-26 domain classification (3 Core / 12 Supporting / 11 Generic) | the `domains/tenant` → `domains/publishing` rename (gated at the bottom of `CONTEXT.md`, best done with B3) |
| **B3** | **partial** | two of the three pairs cut: `auth → release` (`requirePlatformOperator` moved to `domains/auth/platform-guard.ts`) and `collab → agent` (`RichTextYjsEditor` moved to `domains/collab`). `auth ↔ documents` is blocked on where the tenant-auth vocabulary lives (`FINDINGS-STATUS.md` §10); the collab barrel now exposes the agent-facing surface (14 symbols) so agent no longer deep-imports collab internals; the `flags`, `machines`, `agent`, `tenant`, `attestation`, `analytics`, `notifications`, `webhooks`, `documents`, `reports`, `eval`, `capabilities`, `forms`, `release`, `audiences`, `tenant-registry` (directory + provisioning), `preview`, `schedules`, `edge`, `evidence`, `workflows`, `integrations` and `collab` HTTP layers (`api.ts` where present, `routes/`, plus flags' SSE listener, analytics' Hono-Context guards/filters, the notifications unsubscribe page and the moved route tests) now live under `domains/<name>/http/`; the tenant move also lifted `ClientBundleResolver` into `ports.ts` so core no longer imports route deps, and the documents move replaced a bootstrap deep import of a route file with a barrel export — step 3: 24 domains touched, auth's shared middleware blocked on a decision. The auth middleware decision is in `FINDINGS-STATUS.md` §10; step 3 is complete (24 domains, Hono confined and CI-enforced); step 1 progress: `auth/http/middleware.ts` is enforced by `pnpm check:surface`, and 42 deep cross-domain imports remain (asset URL helpers into `@noname/documents`, R2 config/client into `shared/r2`) (`normalize-layout-spec` moved into `@noname/documents`). Classification: 18 decision-bound (documents `contracts` 12 = decision ①, `schema` 6 = data ownership/B4), ~12 test-only (auth test-tokens, documents test-helpers, worker-disable/provider-event tests), ~6 event constants/composition (agent/machines `events`, root `domain-events`), and singles needing a documents/adapter surface (the `zitadelIssuer` helper moved to `shared/zitadel-issuer`, removing 5 adapter imports) (auth `authorization-port` merge removed 19; audiences type-surface export removed 10). Step 4 progress: the `Database` handle is gone from `notifications` (store port), `evidence` (bootstrap builds the service), `collab` (dead dep removed) and `schedules` (store port); only `auth` still takes it and is parked on a decision. A CI ratchet (`pnpm check:surface` rule 2) now rejects drizzle in any other domain factory. Step 5 (tool choice) remains | — |
| **B7** | **partial** | `.github/workflows/ci.yml` runs `pnpm verify` (biome check + workspace typecheck + tests) on push to `main` and on PRs, plus two boundary steps now that they are green: `hono` only under `domains/*/http/`, and no doubled-slash relative imports. Making it green required fixing the 13 pre-existing biome findings on `main` (formatting/import order, two unused imports, one `= undefined`). Three of the section-7 grep budgets are now enforced as ratchets at today's baselines (`db.transaction` files in adapters: 7; `ports.ts` over 120 lines: 9; adapter construction outside adapters/tests/bootstrap: 0), each with a self-test that proves it can fail. `translatePostgresError` now exists in `shared/postgres-errors.ts` (unique violation ⇒ `ConflictError`, everything else passed through unchanged) B4 first slice shipped: `documents/ports.ts` (582 lines, 54 declarations) split into `documents/ports/*.ts` by aggregate with an `index.ts` barrel (largest file 118 lines); the `documents/ports` specifier still resolves, so no caller changed and no re-export shim was added. The port-size budget now covers `ports/*.ts` and dropped from 10 to 9. After the DDD review, the split's attribution was fixed (banners, `DocumentEnvironment` → common, `CreateDocumentInput` → services) and the union gained its three missing live types; narrowing the DTO `type` fields and splitting the 30-method `DocumentStorage` are the recorded next B4 slices. Remaining B4: invariants, application layer, money VO. Also, six adapters use it so far (`forms`, `audiences`, attestation, `release`, evidence, `flags`), each with adapter-level tests. An audit of every adapter with an insert found the rest either already conflict-aware (`documents`, `machines`, both `notifications` adapters, `webhooks`, `tenant-registry`, agent registry) or having no unique constraint to violate (agent tasks, AI audit log, ClickHouse, schedules); `reports` complete: a retried export that races on the partial `(orgId, idempotencyKey)` index returns the existing row, and an unresolvable collision is a `ConflictError`. Section-7 item 5 is therefore **done**: every adapter either translates, is already conflict-aware, or has no unique constraint to violate, each with a test. The dependency-graph rule is a repo-owned detector (decision ② option b, no install): `pnpm check:surface` runs Tarjan SCC over **value** imports and fails on any cycle (today: **0**); `--cycles-type` reports type-only cycles separately (7 today, all intra-domain — the largest contains `documents/ports.ts`, the god-port/B4 signal, and is erased at runtime) | — |
| **B8** | **done** | F5: eval sweep cache port + sweep-reuse test. F6: `AgentProvisionerPort` + 7 temp-dir tests. S8: 20 domain factories now receive adapters/stores from `bootstrap.ts` (`flags`, `attestation`, `release`, `secrets`, `auth`, `collab`, `audiences`, `documents`, `machines`, `agent`, `reports`, `tenant-registry`, provisioning, `tenant`, `workflows`, `notifications`, `analytics`, `webhooks`, `ai-generation`) | S8 residuals: none outstanding — `notifications` no longer takes `db`; `createAuthorization` now lives in `auth/adapters/`; the seven comms webhook parsers were verified to be pure module-scope functions (no `let`/`var`, no injected state), so the composition-root rule does not apply to them. `notifications` no longer takes `db`: `NotificationsStore` port + `adapters/postgres-store.ts` are built by bootstrap, and bootstrap calls the port for the scheduled/digest sweeps too — listed in `FINDINGS-STATUS.md` §5 |
| **B9** | deferred | — | unchanged, on trigger |

Measured before → after (same queries, same cluster):

| Metric | Before | After |
|---|---|---|
| Recent-runs plan | Seq Scan + top-N Sort, 3.0–6.0 ms | Index Scan, no Sort, 0.61–0.95 ms |
| `statement_timeout` / slow log | `0` / off | `30s` / 500 ms |
| `last_saved_file` | empty (never saved) | `/data/dump-summary.dfs`, 60 s cadence |
| `rdb_changes_since_last_success_save` | 360,787 | 79 |
| Delayed job across a pod delete | lost | survived |
| `maxmemory` | 819.20 MiB (80 % of the limit) | 512.00 MiB (explicit) |
| Readiness probe | `redis-cli ping` every 5 s | TCP accept every 20 s |
| Counter key that already existed with no TTL | permanent (TTL −1) | TTL set on the next increment (59,999 ms measured) |
| `pg_stat_statements` | not installed | 1.10 preloaded, 160+ statements tracked |
| Cache vs queue instance | one instance, `noeviction`, 819 MiB | cache 256 MiB `cache_mode:cache`, queue 512 MiB `noeviction`; counter lands on cache (TTL 59,999 ms), manifest on queue (TTL −1) |

Four honest caveats about "fixed":

1. **`SLOWLOG` stopped logging `PING`, but it is not empty.** It now shows `INFO` at 13–18 ms and `LREM` at 11 ms. The probe defect is closed; the CPU finding behind it (`R3`) is only half answered — two proactor threads and a real CPU request help, and this is the metric to re-read before calling `R3` done.
2. **`R6` shipped with one deliberate deviation from the text above.** The plan prescribed `enableOfflineQueue: false` as well as `maxRetriesPerRequest: 1`. Measured on a cold client, that flag rejects the *first* command with "Stream isn't writeable and enableOfflineQueue options is false", so every counter and cache would fail once after each boot or reconnect. The shipped change keeps the offline queue (which carries the command across the handshake) and relies on the retry cap for outages: against a dead port it rejects in ~525 ms. The gate's intent — no indefinite queueing — holds.
3. **`R8` was wrong as written, and is now resolved by removing the thing it assumed.** The plan assumed the database was the source of truth for `tenant:manifest:<org>`; measured, the catalog route was the **only** writer and nothing rebuilt it from Postgres, so a TTL (or `cache_mode` eviction) would have deleted the only copy. The manifest was therefore kept durable and TTL-free — and then removed entirely the next day: `extensions` moved into tenant settings and the client's boot document is composed from durable sources (`GET /bootstrap`), so there is no manifest cache to expire. `R8` is closed as *no longer applicable*; `R9`'s jitter shipped on the eval result cache. See [BOOTSTRAP-AND-MANIFEST](../2026-11-28/BOOTSTRAP-AND-MANIFEST.md).
4. **`R2` is closed but inert without the env var.** The split only takes effect where `CACHE_REDIS_URL` is set: the local overlay exposes 30380 for host dev (`.env` has it), and the base manifests set `redis://dragonfly-cache:6379` for in-cluster api/worker. With the variable unset, every cache client falls back to `REDIS_URL` — that is the tested default, not a silent half-migration.

**Whole-tree verification after these commits** (not just the changed packages): `pnpm -r typecheck` → 17 of 18 projects, exit 0; `pnpm test` → **309 files / 1,705 tests passed**, 5 integration files (13 tests) skipped because they need live external services, exit 0, 372 s. The five-path UI gate was 5/5 before and after. Nothing in the suite regressed.

The verification-pipeline fixes are a different register ([VERIFICATION-PIPELINE-PLAN](VERIFICATION-PIPELINE-PLAN.md) §13) and all four shipped: `F1` port documentation, `F2` `tsconfig.test.json` + `typecheck:test`, `F3` `scripts/dev.mjs`, `F4` `scripts/verify-ui.mjs` (5/5 green, 0/5 red with a trace).

**Revised next action:** the `B5` remainder (collab protocol, service-account token) and `B8` in parallel, then `B3` → `B7` → `B4`. `B0`, `B1a`, `B2` (including the `R2` split), `B5`'s issuer/dead-code half and `B6`'s documentation are done; `R8` is closed as not-applicable because the stored manifest was removed (2026-11-28).
