> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# DDD architecture evaluation — 2026-11-27

> **Status 2026-11-28 — snapshot, not a live register.** This document records the measured state of 2026-11-27
> and is not updated. For what is fixed, partial, open or deferred — with evidence per finding — read
> [FINDINGS-STATUS.md](../2026-11-28/FINDINGS-STATUS.md). A9 (the carve-out) is now written down in
> `CONTEXT.md`; A6 is documented but the rename is pending. A1–A5, A7 and A8 remain open.

> **Date:** 2026-11-27 · **Skill:** `ddd-architecture-awesome` (DDD applicability → complexity ladder → pattern boundaries → anti-patterns → implementation order) · **Scope:** the whole `packages/server` tree (26 domains, 541 files) plus `packages/verticals` (commerce), `packages/documents` and `packages/contracts` where they own domain vocabulary.
> **Status:** evaluation only. No source file changed, and no existing analysis document was modified — this is a new file.
> **Method:** the skill's decision tree and complexity ladder applied to evidence read from the code in this session: `shared/aggregate-root.ts`, the three `entity.ts` files, `domains/documents/{ports.ts,entity.ts,services/content-write.ts}`, `domains/evidence/routes.ts`, `verticals/src/commerce/{capabilities.ts,order-projection.ts}`, `domains/machines/engine.ts`, plus the import-graph and cycle measurements taken for the debt and architecture passes. Every claim below names a file and a line, or a count with the command that produced it.
> **Not verified:** no runtime, build or test run; team structure and domain-expert access are unknown (no `CODEOWNERS` exists), so one decision-tree dimension is marked unknown rather than assumed.

---

## 1. Applicability — is DDD the right frame for this codebase?

Walked through the skill's §2 tree, with the evidence that decides each branch.

| Dimension | This repository | Verdict |
|---|---|---|
| **Business complexity** | Orders, money, refunds, inventory (1,134-line `verticals/src/commerce/capabilities.ts`); a durable workflow engine (`domains/workflows`, runner 791 lines); multi-tenant publishing (`domains/documents`); permissions via Keto; six comms providers. Rules and state machines, not data entry. | ✅ **Suitable** — this is exactly the "complex rules + state machines" branch |
| **Lifecycle** | 46 dated design-record folders (`docs/2026-05-23` → `docs/2026-11-27`), 29 applied Drizzle migrations (`packages/server/drizzle/*.sql`), an RFC series still building (`RFC-WORKFLOW-*`, `RFC-COMMS-*`). | ✅ **Suitable** — long-lived |
| **Team** | 17 packages, 190 findings already triaged into a remediation plan; **no ownership artifact** in the repo. | ⚠️ **Unknown → Cautious** |
| **Engineering capability** | 211 server test files / 308 workspace-wide, a real observability stack, an eval harness. | ✅ **Suitable** |
| **Infrastructure volatility** | Postgres, ClickHouse, Redis/Dragonfly, R2, Zitadel — already behind adapters, and already swapped once (collab chunks moved from R2 to Postgres). | ✅ **Suitable** — ports have earned their place |

**Conclusion: DDD is the right frame — "Suitable", with one Cautious dimension (team ownership/domain expertise)**. The skill's counter-question ("is this actually CRUD?") is answered by the code: money moves, orders are refunded, workflows park and resume, tenants are provisioned — none of that is CRUD.

### Complexity ladder — where you are, where to go

| Level | Skill's definition | This repo |
|---|---|---|
| 1 | Simple layered (controller → service → repository) | **≈ where the 26 domains sit today**: routes → service → storage port |
| **1.5** | *Not in the ladder, but real here:* layered + domain events + a typed error taxonomy + an aggregate base class nobody enforces | **← your actual position** |
| 2 | DDD 4-layer with a **rich** domain model | **Target for 4–6 core contexts only** |
| 3 | Ports & adapters everywhere | Structurally true in most domains (`ports.ts` + `adapters/`); the problem is the boundaries, not the adapters |
| 4 | CQRS | Not yet — no proven read/write divergence |
| 5 | Event Sourcing | No — you have an audit log, which is the safe half |

**Recommendation: climb to Level 2 in four to six core contexts** (`content`, `publishing`, `audiences`, `orders`, `workflows`, and `identity` if permissions are reworked), and *deliberately leave* secrets, schedules, fixtures, attestation, webhooks at Level 1. The skill's own rule is "each level adds real complexity; move up only when proven insufficient" — and for four contexts it is proven.

---

## 2. What is right now (keep these — they are the foundation)

These are not consolation prizes; each one is a seam that makes the Level-2 climb cheap. Verified, not assumed.

| # | Asset | Evidence | Why it matters for DDD |
|---|---|---|---|
| R1 | **26 domains with a consistent internal shape** — `service.ts` / `ports.ts` / `adapters/` / `routes/` | `packages/server/src/domains/*`; e.g. `flags/{index,service,ports,adapters/postgres,api}.ts` | The *location* for a model already exists; this is a reorganization, not a greenfield |
| R2 | **Ports and adapters are real, and substituted in tests** | `domains/flags/index.ts:9-14` (`storage?: FlagStorage` override) with `adapters/mock.ts`; `domains/workflows/memory-store.ts`; `domains/agent/mastra/mock-orchestrate.ts`; collab chunks moved R2 → Postgres in one commit (`0ff8e51`), which is the swap test passing in production | Level 3 is mostly achieved — the skill's "swap infrastructure" test passes today |
| R3 | **An aggregate base + a domain-event bus already exist** | `shared/aggregate-root.ts` (`AggregateRoot`, `flushEvents`), `shared/event-bus.ts`, 30 files publishing/subscribing | The event seam is built; what is missing is *enforcement* (§3, A2) |
| R4 | **A typed error taxonomy with one HTTP mapper** | `shared/domain-error.ts` (`DomainError`, `NotFoundError`, `ValidationError`, `ConflictError`, `ServiceUnavailableError`), `shared/error-handler.ts` | Failure semantics can be domain language rather than HTTP codes — a precondition for use cases |
| R5 | **An explicit state-machine engine instead of status strings** | `domains/machines/engine.ts` (481 lines), `engine-versioning.test.ts` | This is what DDD asks for instead of `if (status === "PAID")`; commerce already rides on it |
| R6 | **An append-only evidence log with correlation, causation and idempotency keys** | `domains/evidence/ports.ts:1-15` (`EvidenceRecordInput` with `correlationId`, `causationId`, `idempotencyKey`, `schemaVersion`) | Most DDD codebases never get an audit primitive; you have one — it just has no schema owner yet (A7) |
| R7 | **Auditable writes on domain events** | `@noname/auth` `WriteAudit` + `withWriteAudit` used in `documents/entity.ts:5,25` | "Who changed what" is already modelled; the event payload carries it |
| R8 | **Three real entities, with behavior and events** | `documents/entity.ts`, `flags/entity.ts`, `agent/entity.ts` — `ContentDocument.create/update/publish/deleteEntry` apply events | The pattern exists and compiles; it is a template to copy, not to invent |
| R9 | **A small honest bounded context already exists** | `domains/tenant-registry` — `TenantDirectoryEntry` + its own provisioning lifecycle (`pending/in_progress/ready/failed`, `provisioning/*`) | Proof the team *can* draw a context when it wants to |

Also true and worth stating: 23 of 26 domains have **no** `entity.ts`. That is not automatically wrong — the skill's "CRUD-heavy workflows may legitimately use transaction scripts" carve-out applies to `secrets`, `schedules`, `fixtures`, `attestation`, `webhooks`, `analytics`. The problem is that the carve-out is *not* a decision anywhere; it is the default (§3, A1).

---

## 3. What is wrong (mapped to the skill's anti-pattern catalogue)

### 🔴 A1 — Anemic Domain Model, by default rather than by decision

**Symptom:** 23 of 26 domains have no domain object at all; behaviour lives in `service.ts` / `services/*.service.ts` and state lives in DTOs. Where an entity exists, it is thin: `ContentDocument.update(data)` replaces the whole bag (`documents/entity.ts:26-31`) and validates nothing — the validator runs outside, in the service (`services/content-write.ts:184`).

**Evidence:** `git ls-files 'packages/server/src/domains/**/entity.ts'` → 3. Service sizes: `notifications/service.ts` 886, `audiences/service.ts` 310-line factory, `workflows/service.ts` 292, `documents/services/layouts.service.ts` 238.

**Why it hurts (this repo specifically):** the invariant "a published content entry may not be silently rewritten" has no home. `update()` accepts any `Record<string, unknown>`, the schema validator checks *shape per field*, and nothing checks *lifecycle legality* — so the rule is enforced by whichever route remembered it. That is the same mechanism the architecture audit traced for tenant binding: a rule restated per call site.

**Fix:** pick one context and make one aggregate carry one real invariant. Start with `ContentDocument`: `publish()` requires non-empty required fields and freezes `data`; `update()` throws `ConflictError` on a published entry unless `unpublish()` came first; a `version` (already present as a row revision) is the optimistic-lock input. The skill's §7 heuristic then applies (`<500` lines of root, 1–5 entities).

### 🔴 A2 — The aggregate root is an event recorder, not a consistency boundary

**Symptom:** `shared/aggregate-root.ts` is 23 lines: `apply(name, data: unknown)` pushes `{name, data, timestamp}` (lines 8-10); `flushEvents` publishes them (19-23). There is no identity type, no version, no invariant hook, no transaction scope, no rule that external code must go through the root. `data: unknown` means the event payload cannot be type-checked against the aggregate's state.

**Evidence:** `shared/aggregate-root.ts:3-23`; usage is 10 import sites across 3 entities; the storage layer writes rows independently (`documents/adapters/postgres.ts`, 762 lines).

**Why it hurts:** an aggregate root's whole value is that it is the *only* door into its invariant set (skill §6.2: "Only root referenced externally"). Today a service can, and does, write the same row through `storage` without ever constructing the entity — the event is optional, so replay/audit coverage is accidental. That is why the evidence log and the row writes can disagree.

**Fix:** make the root mandatory at the write boundary — the service constructs the entity, mutates it, then persists *from* the entity (`storage.save(entity)`), and `commit()` is the only source of events. No behaviour change for readers.

### 🟡 A3 — CRUD thinking: the domain payload is an untyped bag

**Symptom:** `data: Record<string, unknown>` on the aggregate, on evidence records, and on machine instance contexts (`checkoutSnapshot`, `checkoutAmount`). Money is persisted twice under two names in one record (`verticals/src/commerce/order-projection.ts:130-131` → `amount` **and** `amountMinor`), even though `verticals/src/commerce/money.ts` already provides `toMinorUnits`/`fromMinorUnits` (lines 28, 41).

**Why it hurts:** field-level shape is validated; *meaning* is not. A second currency exponent (JPY, KWD) or a fee line will update one name and not the other, and no type error will say so — the boundary type is `Record<string, unknown>` (`domains/evidence/ports.ts:7`).

**Fix:** one `Money` value object (`{ amountMinor, currency, minorUnitExponent }`) for all new writes; read `amount` only for `schemaVersion < 2` records. Same treatment for `OrgId`/`SiteId` as branded types so a site id cannot be passed where an org id is expected.

### 🟡 A4 — God port: one "domain" file holds five contexts

**Symptom:** `domains/documents/ports.ts` is 560+ lines and declares 16+ DTO interfaces spanning content entries, layouts, assets, folders, **and** tenant settings, LLM/comms/oauth integrations, login/auth config, branding, team roles. Layout and content-version behaviour share one storage interface (`adapters/postgres.ts`, 762 lines).

**Evidence:** `ports.ts` exports `ContentEntryDTO`, `LayoutDTO`, `TenantSettingsDTO`, `TenantLlmIntegration`, `TenantCommsIntegration`, `TenantOAuthConnection`, `TenantLoginConfig`, `TenantAuthConfig`, `TenantBrandingConfig`, `TeamMemberRole`.

**Why it hurts (skill §6.3 "should this be its own aggregate?"):** content entries and tenant auth config can never be consistent together, are changed by different actors, and are locked by the same 762-line adapter. One transaction touches both. Two bounded contexts are being forced into one module — the skill's *God Aggregate* smell at port level.

**Fix:** split `documents` into `content` (entries, versions, layouts) and `tenant-settings` (integrations, auth, branding). The adapter split follows the invariant split, not the other way round.

### 🟡 A5 — Infrastructure inside domain modules (the "leaking" direction is inverted here)

**Symptom:** `domains/tenant` is a **publishing pipeline**: `adapters/bundler.ts` (199 lines, in-process bundling), `adapters/r2.ts`, `adapters/redis-manifest-store.ts`, `worker.ts` — it owns infrastructure artefacts, not a domain concept, and the actual tenant record lives in `domains/tenant-registry`. Elsewhere `domains/eval/job.ts:109` constructs a Redis client inside the job instead of the injected `EvalResultStore`, and 20+ domain `index.ts` files import `../../drizzle` for the `Database` type.

**Why it hurts:** the skill's "domain has ZERO external dependencies" is the one rule that makes models testable; here the domain layer is where the bundle and the bucket are known. It is also why `domains/tenant` cannot be reasoned about from its name (see A6).

**Fix:** rename `domains/tenant` → `domains/publishing` (it is the publishing pipeline), move the R2/Redis/bundler adapters behind `ports.ts` interfaces it already defines, and make the domain import only its ports. This is a rename + interface pass, no behaviour change.

### 🟡 A6 — Ubiquitous language is split: `org`, `tenant`, and a module that is neither

**Symptom:** the code calls the tenant `orgId` **422 times and `tenantId` 0 times** (`git grep -c` over `packages/server/src`), while the module names use `tenant` — and `domains/tenant` is the manifest/bundle pipeline (A5). `siteId` appears 10 times for the public-facing identity of the same tenant.

**Why it hurts:** this is the skill's *Ubiquitous Language* failure with a measurable cost: an engineer looking for "tenant lifecycle" lands in the publishing domain, and a reviewer approves a diff in the wrong context. It also blocks A4 — you cannot name new contexts until the existing words are settled.

**Fix:** record the equivalence in a `CONTEXT.md` (org = tenant = billing/tenant of record; site = public identity; publishing = manifest/bundle pipeline), then rename modules mechanically (`tenant` → `publishing`) with no behaviour change.

### 🟡 A7 — No invariant owner for cross-aggregate flows

**Symptom:** the codebase says so itself. `domains/evidence/routes.ts:24`: *"domain extensions must validate their own payloads and preserve business invariants."* Invariant ownership is delegated outward, by design, to every producer. Commerce projections then write `amount`+`amountMinor` (A3), and the order lifecycle exists in **two** owners: the vertical's capability code (`verticals/src/commerce/capabilities.ts`) and a machine definition; the prior audit recorded the same duplication as `VER-01`.

**Why it hurts:** a cross-aggregate rule (order paid ⇒ payment receipt ⇒ inventory reserved) has no single gate, so "money moved before the refund committed" (2026-11-26 audit) is a structural outcome, not a slip. The skill's *Cross-Aggregate TX* anti-pattern names this exactly: cross-aggregate consistency belongs to domain events, not to one transaction.

**Fix:** an evidence schema registry (one zod schema per `type` + `schemaVersion`, validated in `EvidenceService.appendRecord`) makes the log self-defending; then move the checkout side effects to events with an outbox (prior root cause "row-then-queue is not an outbox" — cite, don't re-derive).

### 🟡 A8 — One bounded context in practice: the source graph is a single cycle

**Symptom:** all 26 domains + `shared` + the app root form **one 27-unit SCC** on value-only imports; **663 of 820** cross-unit imports (81%) bypass `index.ts`/`ports.ts`. Measured in this session and recorded in the sibling audit.

**Why it hurts (strategic design, skill §6.1):** a bounded context is a boundary *within which a model is consistent* — with three production mutual pairs (`auth ↔ documents`, `auth ↔ release`, `collab ↔ agent`) and 81% internal reach-through, "context" is a folder name. Context mapping is impossible to draw, so the skill's context-mapping vocabulary (Partnership, ACL, Shared Kernel) has nothing to attach to.

**Fix:** the same pass the architecture audit prescribes — one surface per domain, three cycle-breaking edges first, then an executable rule. DDD-wise this is the precondition for everything else; it belongs in Phase 0, not Phase 4.

### 🟢 A9 — The carve-out was never written down

**Symptom:** 23 domains have no model. Some genuinely do not need one; others (audiences, flags, workflows) are arguably core. No document says which is which.

**Fix:** a one-page context map listing each of the 26 domains as **Core / Supporting / Generic**, with "transaction script is correct here" as an allowed, recorded answer. This is the cheapest finding to close and it makes A1 tractable.

---

## 4. How to implement (skill §9 order: discover → model → ports → use cases → adapters last)

Six phases, each with a gate. The order is deliberate: language and boundaries before code, one aggregate before twenty, enforcement before expansion.

### Phase 0 — Context map and language (1 week, no production code)

Write `CONTEXT.md`: the `org` / `tenant` / `site` / `publishing` equivalence (A6), and a table of all 26 domains classified **Core / Supporting / Generic**, with an explicit "transaction script is the right shape here" for the supporting/generic ones (A9). Draw the six target contexts: `content`, `publishing`, `audiences`, `orders`, `workflows`, `identity`.
**Gate:** every domain has a classification, and the six contexts have names the code will use.

### Phase 1 — One real aggregate (2 weeks)

`ContentDocument` becomes the reference implementation: invariants in the entity (`publish()` freezes, `update()` on a published entry throws `ConflictError`), `version` as optimistic lock, `save(entity)` the only write path, `commit()` the only event source (A1, A2). Split `documents/ports.ts` into `content/ports.ts` and `tenant-settings/ports.ts` (A4) — a type-only move first, adapters second.
**Gate:** a test that attempts the illegal transition and fails at the aggregate, not at the route; the write path contains no `as unknown as`.

### Phase 2 — Value objects (1–2 weeks)

`Money` built on the existing `money.ts` helpers, used by all new commerce records; `OrgId` / `SiteId` branded types. Collapse `amount` + `amountMinor` on new writes only (A3).
**Gate:** one schema-version bump produces records with a single money shape, and the reader handles both versions.

### Phase 3 — Application seam (2–3 weeks)

For `content`, `audiences`, `orders`: one use-case function per command, routes call only use cases, and the use case is where the transaction and the aggregate meet. This is the skill's Layer-2 boundary — not a new package, just a `usecases/` file per operation inside the domain.
**Gate:** no route file calls a storage port directly (`services/*` and `routes/*` separated by grep).

### Phase 4 — Make the boundary executable (1 week)

Dependency rule as a test: no import of `domains/*/(?!index|ports)`, plus the three cycle-breaking edges from the architecture audit (A8).
**Gate:** the rule fails on today's tree before the fix and passes after; the CI entry exists.

### Phase 5 — Eventual consistency for cross-aggregate effects (2–3 weeks)

Evidence schema registry (A7) + outbox for checkout side effects, replacing the synchronous multi-write flow. Until this lands, document the current order of operations as an accepted risk.
**Gate:** a replay of the outbox produces the same order/payment/inventory state; a killed worker loses nothing.

### Phase 6 — Extend and ratchet (ongoing)

Three more aggregates with named invariants (`flags` rollout rules, `audiences` membership, `workflows` run state), then stop. Measure with the skill's §7 sizing and with two counters that must fall: domains without an entity, and cross-context imports per change.
**Gate:** the context map has 6 core contexts with ≥1 invariant each; the other 20 are documented as transaction scripts on purpose.

---

## 5. What NOT to do (the skill's over-engineering guard, applied)

- **Do not adopt COLA** or transliterate the pack's Java/Maven layering into a TypeScript monorepo — the skill's own §4 says COLA is an enterprise-Java landing option, not a universal template.
- **Do not introduce CQRS or Event Sourcing.** Level 3–5 need a proven read/write divergence or a temporal-query requirement; you have an audit log (which is the safe half of ES) and no evidence for the rest.
- **Do not split into microservices.** The problem measured here is *inside* one process; a network would make the 27-unit cycle slower, not smaller.
- **Do not build an aggregate for `secrets`, `schedules`, `fixtures`, `attestation`, `webhooks`, `analytics`.** CRUD, or infrastructure, or both — the carve-out is legitimate.
- **Do not rename everything at once.** One mechanical rename (`tenant` → `publishing`) with no behaviour change, then stop.
- **Do not treat the audit's 190 findings as a DDD backlog.** Most are reliability and tenancy defects; this document's list is about model ownership only.

---

## 6. How you will know it worked

| Signal | Today | Target |
|---|---|---|
| Domains with a domain object | 3 / 26 | 6 core + documented carve-outs |
| Aggregates with a named invariant test | 0 | ≥ 6 |
| Value objects for money / identity | 0 (helpers exist, unused at the boundary) | 1 Money VO, 2 branded ids |
| Cross-unit imports that bypass a public surface | 663 / 820 (81%) | < 20% |
| Domain-to-domain cycles | 1 SCC of 27 units | 6 contexts, acyclic |
| Invariant tests failing at the entity, not the route | none | one per core aggregate |

---

## 7. Which of the installed DDD skills to use per phase

This evaluation is the *entry* skill. Each phase hands off to a more specific one — the pack is designed as a journey, and using the wrong rung is how the work stalls.

| Phase | Skill to load next |
|---|---|
| Context map, Core/Supporting/Generic | `/ddd-architecture-selector` (context classification + microservice split guidance) |
| Phase 1 — the first aggregate | `/ddd-domain-designer` (aggregate design 5 principles + 6 rules) |
| Phase 2 — value objects | `/ddd-architecture-awesome` §6.3 (Entity vs VO decision tree), then `/ddd-domain-designer` |
| Phase 3 — application seam | `/ddd-architecture-hexagonal` (ports as use-case boundaries, not framework folders) |
| Phase 4 — executable rule | `/ddd-architecture-clean` (dependency rule as a test, ArchUnit equivalent) |
| Phase 5 — events and consistency | `/ddd-cqrs-architecture` (domain event lifecycle, idempotency) — read only the event chapters, not CQRS |
| Re-check after each phase | `/ddd-code-reviewer` (anemia detection, scoring) and `/ddd-architecture-evaluator` (maturity level, debt scoring) |
| Write it up for the team | `/ddd-architecture-doc` (C4 + ADR templates) |

Note: these skills answer in Chinese and default to Java/Spring examples. Ask for `English, TypeScript + Postgres` at the start of a session, or the output will describe Maven modules you cannot use.

---

*New document. The two sibling analyses from today (`ARCHITECTURE-AUDIT.md`, `TECH-DEBT-ASSESSMENT.md`) were not modified; where this document needs a measurement they produced, it cites it rather than restating it.*
