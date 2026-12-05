> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Scalability and long-term risk — what breaks at 10× and 100×

> **Date:** 2026-11-26 · **Status:** analysis only (`static-only` where marked: nothing was load-tested)
> Companion to [02-SYSTEMIC-ROOT-CAUSES.md](02-SYSTEMIC-ROOT-CAUSES.md). This file ranks the **walls**,
> not the smells. A wall is something whose cost grows faster than the thing it serves.

---

## 1. What "scale" means for this system

Four independent axes, and the codebase is at a different point on each:

| Axis | Current shape (from code) | First wall |
|---|---|---|
| **Traffic** | stateless Hono replicas, `postgres({max: 10})` per replica, edge worker fan-out per request | storefront read path: ~9–13 SQL round trips per render, no cache |
| **Tenants** | 65 tables, 60 with `org_id`, one database, shared schema | per-tenant sweeps and per-tenant queues; no partitioning story |
| **Data** | append-only tables with no retention (`comms_delivery_events`, `analytics_events`, `*_audit`, `flag_evaluations`) | unbounded growth + a `DELETE` on the read path |
| **Authors/work** | 26 domains, 509 routes, 5 execution surfaces; sweep now batches 100 at concurrency 8 | one slow step stalls a batch; no per-run abort |

**What already scales well** (do not regress): the API replica split (`RUN_WORKERS`, separate pools), the
capability idempotency claim, per-step workflow checkpointing, Redis fan-out for SSE, ClickHouse as the
analytics sink, and the edge's statelessness.

---

## 2. The walls, ranked by cost-per-unit-growth

| # | Wall | Growth driver | Arithmetic | Evidence |
|---|---|---|---|---|
| **W1** | Storefront render cost | requests × queries | 9–13 round trips/render × page views; at 1k rps that is 9–13k QPS against a 10-connection pool per replica → queueing, not CPU | `SRV-CX-04`, `edge/service.ts:113` |
| **W2** | Writes on GET | page views × active flags | 1 `INSERT` per active flag per storefront GET, awaited before the response | `SRV-CX-05`, `flags/service.ts:90` |
| **W3** | Unbounded tables with no retention | time | deliveries/events/audit/analytics grow forever; the only cleanup is an unbounded, org-less `DELETE … WHERE expires_at <= now()` executed **inside** a read path | `SRV-DO-01/09`, `audiences/service.ts:261` |
| **W4** | Provider throughput under a process-local breaker | sends × providers | breaker is in-memory per replica, so N replicas allow N× the intended rate; no per-tenant queue isolation → one tenant's slow provider blocks others | `SRV-CM-06`, `SRV-CM-09` |
| **W5** | Execution throughput is a deployment constant, and a leaky one | run-advances | pre-fix ceiling was 72,000 advances/day; batching is in place, but the per-run timeout does not abort, so a hung step consumes a slot and then a second worker takes the lease | `SRV-EX-04/07`, [ANALYSIS-WORKFLOW-SCALE](../ANALYSIS-WORKFLOW-SCALE.md) |
| **W6** | Duplicate side effects per replica | replicas | event bus delivers locally **and** fans out: each subscriber runs once per process. Cost grows with replica count and is paid in duplicate emails/webhooks/ClickHouse rows | `SRV-C-02` |
| **W7** | Analytics on the request path | requests × spans | analytics writes are awaited on serving paths; a ClickHouse slowdown becomes user-visible latency (and a sink outage fails actions) | `SRV-DO-02` |
| **W8** | Edge bot cache keyed on request text | unique URLs (bots + query strings) | unbounded isolate `Map` + KV writes keyed by attacker-influenced pathname; no `waitUntil`, no eviction policy stated | `WRK-03` |
| **W9** | Eval in the API/worker process | eval runs | one `page.evaluate` with no deadline stalls the queue; `EVAL_WORKER_CONCURRENCY` default 1 | `EVAL-02` |
| **W10** | Extension build/exec in a platform process | extension installs | tenant source compiled by rspack in-process; timeout rejects without `compiler.close()`, so builds accumulate | `EXT-06` |
| **W11** | Migrations are not online | schema changes × table size | 0 `CREATE INDEX CONCURRENTLY` in 29 migrations; `NOT NULL` without default; `DROP`/recreate unique indexes on `documents` | `SRV-DO-07` |
| **W12** | One journal, 18 owners | number of domains | any domain can block another's deploy; the classifier that should gate this only runs for release artifacts | `SRV-DO-06/07` |

---

## 3. Correctness that *only* appears at scale

These are not performance issues; they are races that a single-replica dev environment hides.

| Race | Mechanism | Evidence |
|---|---|---|
| **Double advance / double send** | `resumeRun` (HTTP) and the sweep both load a `waiting` row; `saveRun` is an unconditional `UPDATE` guarded only against reviving a terminal state | `SRV-EX-04`, [ANALYSIS-WORKFLOW-SCALE](../ANALYSIS-WORKFLOW-SCALE.md) §2 |
| **Duplicate workflow child run** | `runSubWorkflow` creates a child unconditionally, so a replay mints a second child and a second set of sends | `SRV-EX-03` |
| **Refund moves money before committing** | provider refund is called before the CAS transition; the idempotency key derives from a mutable revision, so a 409 loses the money and makes `REFUND_CONFIRMED` unreachable | `VER-02` |
| **Lost delivery** | row insert then `queue.add`; a crash in between leaves a `queued` row that never sends, and the retry route refuses non-`failed` rows | `SRV-CM-03` |
| **Duplicate scheduled job** | no lease/overlap guard on schedules; two replicas run the same cron | `SRV-CM-09` |
| **Lost extension install** | install state is one Redis JSON blob with two writers and no CAS | `EXT-04` |
| **Webhook events collapsed or dropped** | SendGrid processes only `events[0]`; SES/Postmark key on `messageId:type`; `matched:false` returns 200 so nothing retries | `SRV-CM-04` |

**The shared mechanism** is RC-4 (no outbox/relay) and RC-6 (no effect ledger). Fixing those two removes
seven of the eight rows; the refund ordering is RC-3 (guarded transition).

---

## 4. Cost drivers (the ones that scale with success)

| Driver | What grows | Cheap control that exists | Missing control |
|---|---|---|---|
| ClickHouse rows | every analytics event, every span | batching queue (100 events/job) | retention/TTL per table (`SRV-DO-09`) |
| Provider messages | deliveries, retries | suppression/consent | provider-level budget alert |
| R2 storage | report exports, replay chunks | signed links expire | lifecycle rule + deletion on export expiry |
| KV operations | edge bot cache per unique URL | — | key normalization + TTL (`WRK-03`) |
| LLM tokens | agent runs, eval judge | step caps | cost envelope per run (`SRV-EX-09`) |
| Postgres | every unbounded table | — | retention as a table property (`SRV-DO-01`) |

---

## 5. The three things that will actually hurt first (z-order from the code, not a load test)

1. **The storefront read path** (`W1`+`W2`+`W7`). It is the highest-QPS surface, it has no cache, it writes
   on GET, and it awaits analytics. All three fixes are one change: a `RenderModel` projection + telemetry
   off the request path (RC-5). Until then, adding replicas multiplies database load *and* duplicate writes.
2. **Duplicate side effects per replica** (`W6`). This is cheap to fix (scope the subscriber set) and it
   gets worse every time a replica is added — including during an incident, when autoscaling is exactly
   what an operator reaches for.
3. **Unbounded growth + non-online migrations** (`W3`+`W11`). The first is a slow-motion cost and correctness
   problem (the `DELETE` on the read path); the second turns any future schema change on a big table into an
   outage risk. Together they are the reason "just add a column" is not currently safe at 100×.

---

## 6. What this audit does *not* claim

- No load test was run. Every number here is derived from code shape (queries per call, pool size, batch
  sizes, retry counts) and is labelled `static-only`.
- The system is **not** near a wall today at demo scale. The point is that the walls are *structural*, so
  they arrive together rather than gradually, and each has a known cheap fix now and an expensive one later.
- Horizontal scaling of the API is genuinely supported (`RUN_WORKERS`, stateless Hono) — the failure is that
  scaling it multiplies work that should be exactly-once (W6) and queries that should be cached (W1).
