> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Remediation plan — sequenced, gated, cross-package

> **Date:** 2026-11-26 · **Status:** plan only; no code changed
> 175 findings reduce to **12 mechanisms** ([02](02-SYSTEMIC-ROOT-CAUSES.md)). This plan orders the
> mechanism fixes so that each phase removes a class and leaves a gate behind. Effort is for one
> experienced engineer; parallel tracks are marked.

---

## 1. Principles

1. **Security before correctness, correctness before scale, scale before tidiness.** Two items are
   exploitable today (§2); nothing else waits behind a big refactor.
2. **Mechanism, then instances.** Each phase creates or deletes a primitive and then migrates call sites
   in the same phase; a phase that only migrates is not a phase.
3. **Every phase ends with a test that fails without the phase.** The gate is part of the deliverable.
4. **No phase may increase the number of ways to do the same thing.** New primitives replace old ones in
   the same change, or they are not merged.
5. **The server is 76k lines.** Every structural phase is adoptable per domain; none requires a flag day.

---

## 2. Phase 0 — Stop the bleeding (0.5–1 day, blocks everything)

| # | Action | Why it is first | Gate |
|---|---|---|---|
| 0.1 | **Rotate `WORKER_SERVER_SECRET`** (edge↔API HMAC), redeploy edge + API together, then scrub the value from history and from `docs/2026-07-13/AUTH.md:72,81` | the value is in HEAD and in git history; it is the same value in the local `.env`/`.dev.vars` — `WRK-01` | new secret; old value removed from HEAD; a grep for the old value returns 0 |
| 0.2 | **Remove the literal secret fallbacks** in `preview/token.ts:24` and `reports/token.ts:23`; add both vars to `.env.example` | forgeable preview cookie for any org and forgeable report links — `SRV-CX-01`, `SRV-DO-*` | boot in `NODE_ENV=production` without the vars must fail |
| 0.3 | **Make webhook verification mandatory** for the 4 fail-open providers (`sendgrid`, `mailgun`, `postmark`, `brevo`) | unauthenticated writes to suppressions — `SRV-CM-01` | adapter contract test rejects when the verifier is absent |
| 0.4 | **Bind the acting org to the target org** in one middleware + `requirePermission(c, key, targetOrg)`; adopt on the 38 auth-surface routes first | cross-tenant admin actions — `SRV-ID-01/02/03` | route-table test: token for A gets 403 on every B route |
| 0.5 | **Delete `createAllowAllInOrgAdapter`** and any dead enforcement code | one import away from disabling document ACLs | grep returns 0 |

Phase 0 needs no schema change and no refactor. It is the only phase that is a hard prerequisite.

---

## 3. Phase 1 — Make regression impossible (1 day, parallel with Phase 0.5+)

| # | Action | Gate |
|---|---|---|
| 1.1 | Add CI: `pnpm check && pnpm -r typecheck && pnpm test` on every PR | red on an intentionally broken branch |
| 1.2 | Add the 5 architecture tests named in [03 §7](03-DDD-CONFORMANCE-SERVER.md) and each package doc's §5 (~120 lines) | they fail today; that is the point (`RC-12`) |
| 1.3 | Biome: `noExplicitAny: error` for new files, `noConsole: warn` outside `shared/observability`, `noNonNullAssertion: warn` | a new `as unknown as` fails |
| 1.4 | Fix `vitest.config.ts` visibility for the client (`CLI-07`) and add the first 5 client tests | `packages/client/src/**` appears in coverage |
| 1.5 | `scripts/audit/` — every "N of M" claim in these docs reproducible by a script | re-run reproduces the numbers (this audit had one wrong count from a terminal artifact) |

This phase is the multiplier: without it, every later phase decays. It is also the cheapest.

---

## 4. Phase 2 — Trust boundaries (3–5 days, one track)

Themes: **RC-2** (declared ≠ enforced) and the rest of **RC-1**.

| Work | Findings | Notes |
|---|---|---|
| Ports carry obligations: `WebhookAdapter` takes a mandatory verifier; `EmailSender` takes a deadline; `SecretStore` has an explicit error state | `SRV-CM-01/06`, `EXT-02` | constructor injection, no default |
| Enforce policy at the call boundary: `human_approval` becomes a run state; every agent tool takes an authorize dependency; `ReportDataset.permission` is read by the export function | `SRV-EX-08`, `SRV-DO-05` | a table-driven test over the tool/dataset registry |
| Extension host decision: either an isolated host (iframe/Worker + postMessage) or an explicit "trusted pack" model with signature verification | `EXT-01/02`, `CLI-03` | this is the largest single design decision in the audit; it can ship as "verify packs + CSP" first |
| Audit chain verification: a scheduled verifier + a metric, or delete the chain claim | `SRV-DO-03` | decide, do not leave it half-built |
| Preview isolation: preview reads must not be reachable without the cookie, and the cookie must fail closed | `SRV-CX-01` | pairs with 0.2 |

**Gate:** a conformance suite run against every adapter in each registry (webhooks, email, push, sms),
and a registry test that a declaration without a consumer fails.

---

## 5. Phase 3 — State integrity (2 weeks, two parallel tracks)

Theme: **RC-3** (aggregates) + **RC-4** (outbox).

**Track A — aggregates** (order by blast radius):

| # | Aggregate | Work | Findings |
|---|---|---|---|
| 3.1 | `Delivery` | state union + transition function + expected-version update + DB check; one writer | `SRV-CM-02`, `SRV-CM-04`, `SRV-CM-05` |
| 3.2 | `Layout` | draft/published separation (a row per version, `published_version_id` on the identity row), publish = insert, rollback = repoint | `SRV-CX-03`, `CAT-01` |
| 3.3 | `Tenant` | one lifecycle module, one router, `provisioningState` has no default; purge covers settings + manifest | `SRV-ID-06/07` |
| 3.4 | `Run` | see Phase 4 — do not split it | `SRV-EX-01` |
| 3.5 | Order lifecycle | one definition in the vertical; capabilities read it | `VER-01/02` |
| 3.6 | Content type versioning | `version` on the schema + a rewrite path or an explicit "immutable fields" rule | `DOC-01` |

**Track B — outbox** (independent of Track A):

| # | Work | Findings |
|---|---|---|
| 3.7 | `outbox` table + relay + reconciler metric; convert notifications outbound first (worst instance) | `SRV-CM-03` |
| 3.8 | Convert event bus publishes to outbox-backed with `eventId` + cluster/local scope | `SRV-C-02/03` |
| 3.9 | Schedules: run lease + overlap guard | `SRV-CM-09` |
| 3.10 | Extension install state: CAS on the Redis blob or move to a table | `EXT-04` |

**Gate:** kill-between-commit-and-enqueue test (3.7); replay test (3.8); two-replica sweep test (3.9);
aggregate-writer test per aggregate (3.1–3.6).

---

## 6. Phase 4 — Execution kernel (1.5–2 weeks)

Theme: **RC-6**. Prerequisite: 3.7 (outbox) and 3.1 (Delivery).

| # | Work | Findings |
|---|---|---|
| 4.1 | `Runner` primitive: run record, step, effect ledger, deadline (AbortSignal), cancellation token, retry policy value object | `SRV-EX-04/05/06` |
| 4.2 | Port `workflows` onto it (it already has the checkpoint shape — smallest change) | `SRV-EX-03` |
| 4.3 | Port `agent` (delete `composite-executor`, one table of `type → executor`) | `SRV-EX-02/08/09` |
| 4.4 | Port `machines` (keep XState; stop accepting definition fields it does not execute) | `SRV-EX-10` |
| 4.5 | Port `eval` jobs (deadline + attempts + backoff, concurrency > 1) | `EVAL-02/10` |
| 4.6 | Notifications outbound driver on the same primitive | `SRV-CM-06` |

**Gate:** replay test per driver (each effect exactly once), `AbortSignal` assertion in the provider contract
test, a hung-step test that a run is reclaimed and not double-advanced.

---

## 7. Phase 5 — Read path (1–2 weeks)

Theme: **RC-5**. Highest leverage for latency and for the 10× question; do it once Phases 3–4 make writes
trustworthy (a projection is only as good as its inputs).

| # | Work | Findings |
|---|---|---|
| 5.1 | `RenderModel` projection keyed `(orgId, environment, locale, audienceVariant, route)`, built on document/flag/audience events, stamped with a version | `SRV-CX-04` |
| 5.2 | Edge reads the projection: ≤ 3 queries per render; cache headers with the variant in the key | `SRV-CX-04`, `WRK-*` |
| 5.3 | Telemetry off the request path (queue) — no analytics await, no flag-evaluation INSERT on GET | `SRV-CX-05`, `SRV-DO-02` |
| 5.4 | Fix the tenant-settings reader (one reader, use the existing cache) **before** adding caches | `SRV-CX-08` |
| 5.5 | Retention as a table property + a gated sweeper; delete the inline DELETE | `SRV-DO-01/09`, `SRV-CX-06` |
| 5.6 | Edge bot cache: normalized key, TTL, `waitUntil`, bound | `WRK-03` |

**Gate:** query-count budget test on the edge read path (≤3 SELECTs/render); a test that a GET performs no
writes; a test that the cache key varies with audience and locale.

---

## 8. Phase 6 — Contracts (incremental, 0.5–1 day per domain, parallel forever)

Theme: **RC-7**. Adopt one domain per PR, in this order (stability × value):

1. `flags` evaluate (tiny, hot, already typed),
2. `audiences` definitions,
3. `documents` layouts + content entries (largest),
4. `notifications` preferences/deliveries,
5. `edge` — already done, keep it as the reference,
6. catalogue component props (from `zod` schema → exported types; deletes 21 hand-written declarations)
   — `CAT-02`,
7. client `core/actions/*` — replace hand-declared payload types with imports — `CLI-09`.

**Gate (per domain):** the server route test parses its own response through the schema; a repo rule that
`fetch(` in the client lives only in `lib/api.ts` and uses an imported contract type.

---

## 9. Phase 7 — Composition (1–2 weeks, mechanical, one domain per PR)

Theme: **RC-8**.

1. Introduce `defineDomain({name, prefix, deps, create, start, stop})` and a registry; prove it on
   `flags`, `audiences`, `documents`.
2. Move the ZITADEL `fetch` out of `bootstrap.ts` into the auth adapter (it is already an adapter method).
3. Move the two `db.delete` calls on other domains' tables into those domains' services.
4. Remove module-scope mutable composition state (9 setters) — `SRV-C-06`.
5. Make event subscription scope explicit (`local | cluster`) — closes `SRV-C-02` structurally.

**Gate:** `bootstrap.ts` has no `fetch(`, no `db.*`, no route string, no `process.env`; each domain's deps
are type-checked; the registry test asserts every domain declares a prefix and a lifecycle.

---

## 10. Phase 8 — Hygiene (continuous, batch with other work in the same files)

| Work | Findings | Note |
|---|---|---|
| Error taxonomy: closed kinds + exhaustive mapper + no-silent-catch lint | `SRV-C-05`, `SRV-ID-09`, `RC-9` | migrate the 123 plain throws as files are touched |
| Migration linter + single schema list + expand/contract rules | `SRV-DO-06/07/10`, `RC-11` | `strong_migrations` model |
| Retry/timeout/budget value object everywhere (post-Phase 4 leftovers) | `SRV-EX-06/07` | |
| Seeding: dry-run honored, no key rotation, deterministic ids | `SEED-01/02/03` | |
| Client: route/gate primitives, draft state, fetch timeout | `CLI-01/02/05/07`, C1–C5 | see [ANALYSIS-CLIENT-COMMON-PATTERNS](../ANALYSIS-CLIENT-COMMON-PATTERNS.md) |
| Layout defaults: schema validation + a generation step | `LAY-*` | |
| Docs: refresh the boundary records to match the target model | `03 §6` | |

---

## 11. Every S1 → its phase

| S1 | Phase | S1 | Phase |
|---|---|---|---|
| `WRK-01` committed secret | **0.1** | `SRV-CM-04` webhook semantics | 3.1 |
| `SRV-CX-01` preview secret | **0.2** | `SRV-EX-01` no kernel | 4.1 |
| `SRV-CM-01` fail-open webhooks | **0.3** | `SRV-EX-02` executors | 4.3 |
| `SRV-ID-01/02/03` tenant binding | **0.4** | `SRV-EX-04` timeout no abort | 4.1 |
| `AUTH-02` permission bundle | 2 | `EVAL-02` no deadline | 4.5 |
| `EXT-01/02` extension trust | 2 | `EVAL-10` policy row as run | 4.5 |
| `CLI-03` remote code integrity | 2 | `SRV-CX-04` no read model | 5.1 |
| `BSDK-01/02` redaction/consent | 2 | `SRV-CX-05` writes on GET | 5.3 |
| `SRV-DO-03` unverified chain | 2 | `SRV-DO-01` unbounded DELETE | 5.5 |
| `SRV-CM-02` delivery status | 3.1 | `WRK-03` cache key | 5.6 |
| `SRV-CX-03` draft/published | 3.2 | `CAT-01` no props validation | 3.2 + 6 |
| `SRV-ID-06/07` tenant lifecycle | 3.3 | `CAT-02` schema not types | 6 |
| `SRV-CM-05` god service | 3.1 | `DOC-01` no schema version | 3.6 |
| `SRV-CM-03` no outbox | 3.7 | `VER-01/02` order + refund | 3.5 |
| `SRV-C-01/02` composition + bus | 7 | `SRV-DO-02` analytics on path | 5.3 |
| `SRV-DO-05` permission unread | 2 | `SRV-ID-03` header identity | 0.4 |
| `LAY-03` login providers | 3.2 (data fix) | `BSDK-01` replay PII | 2 |

---

## 12. Indicative schedule (one engineer; parallel tracks noted)

| Week | Work | Milestone |
|---|---|---|
| 1 | Phase 0 + Phase 1 | no known exploit; CI green on an architecture test that fails on `main` |
| 2–3 | Phase 2 (trust) ∥ Phase 3 Track B (outbox) | every adapter has a conformance test; outbox relay live for notifications |
| 3–4 | Phase 3 Track A (Delivery, Layout) | delivery + layout have one writer each; PII export gated |
| 5–6 | Phase 3 (Tenant, order) ∥ Phase 6 start | aggregates done; first two domains on contracts |
| 7–8 | Phase 4 (Runner) | replay test green for workflows + agent |
| 8–9 | Phase 4 (machines, eval, comms driver) | one execution primitive, five drivers |
| 10–11 | Phase 5 (RenderModel) | ≤3 queries per storefront render; GET has no writes |
| 12 | Phase 7 (composition) start + Phase 8 batching | `defineDomain` proven on 3 domains |

Realistic completion of Phases 0–5: **~11 weeks** for one senior engineer, ~6–7 weeks for two working on the
two tracks. Phase 6 continues indefinitely (it is per-domain); Phase 7 is mechanical; Phase 8 is absorbed
into ordinary work.

---

## 13. What not to do

- **Do not start with the composition root** (`bootstrap.ts`) even though it is the largest smell. It is
  pure churn until the module contract exists, and it touches every domain — the worst possible first
  change while security fixes are pending.
- **Do not add a framework** (NestJS, Medusa, Temporal) to fix a mechanism. Each phase's primitive is
  ~100–300 lines and fits the existing style; adopting a framework would import a second composition model
  and a migration of 76k lines.
- **Do not rewrite the client around a router/query library.** The seams exist; they are missing
  capabilities (see C1–C5).
- **Do not "fix" large pure files.** `spec-utils.ts` (511 lines of pure functions) is healthy.
- **Do not chase S3/S4 findings until Phases 0–2 are done.** They are noise next to an exploitable
  cross-tenant write.

---

## 14. Definition of done, per mechanism

| RC | Done when |
|---|---|
| RC-1 | a route cannot be registered without naming its target org, and a cross-tenant table test passes |
| RC-2 | every port that implies an obligation has it as a constructor argument, and the registry test fails without it |
| RC-3 | six aggregates have one writer each, guarded transitions, and an expected-version update |
| RC-4 | every "accepted" row has a relay and a reconciler metric; kill-between-commit test passes |
| RC-5 | the storefront render is a projection lookup with a variant-complete cache key; GET performs no writes |
| RC-6 | one Runner; replay test proves each effect once; deadline reaches the transport |
| RC-7 | a client payload type that exists only on the client is impossible (lint + import rule) |
| RC-8 | `bootstrap.ts` registers domains and nothing else; module deps are type-checked |
| RC-9 | the HTTP mapper is exhaustive; no silent catch (lint); upstream text never reaches a client |
| RC-10 | production boot fails on a missing required secret; no secret has a literal default |
| RC-11 | migrations lint in CI; one generated schema list; indexes justified by a query |
| RC-12 | CI blocks on typecheck + tests + architecture tests + migration lint |
