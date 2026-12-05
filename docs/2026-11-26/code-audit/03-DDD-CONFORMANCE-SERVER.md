> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# DDD conformance — `@noname/server`

> **Scope:** 26 domain folders, 753 non-test files, 75,928 lines, 65 tables.
> **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md) ·
> [area findings](PKG-server-02-identity-tenancy.md)

This document judges the server **as a domain model**, not as a file layout. The question is not "are
there folders called `domains/*`" — there are, and most of them are shaped like ports-and-adapters. The
question is: **where is each invariant enforced, and who is allowed to write it?**

---

## 1. Verdict

The codebase has the **vocabulary** of DDD and about **half** the mechanics:

| DDD element | Present | Evidence |
|---|---|---|
| Bounded contexts named and separated by folder | **Yes** (26) | `domains/*`, one `index.ts` factory each |
| Ports (interfaces) separate from adapters | **Yes, consistently** | `ports.ts` + `adapters/*` in every domain; 283 interface/type declarations across `ports.ts` files |
| Domain-specific errors, not HTTP codes, below the API layer | **Partly** | `shared/domain-error.ts` + `error-handler.ts`; but 123 plain `throw new Error(` (`SRV-C-05`) |
| Aggregates with invariants | **No** | one table = one aggregate; status is a bare `text` column with N free-form writers |
| Repositories returning aggregates | **No** | ports return row DTOs (`*DTO`), callers patch fields |
| Domain events as facts | **Half** | `domain-events.ts` has a name registry; delivery is in-process + Redis fan-out with no durable record (`SRV-C-03`) |
| Ubiquitous language enforced | **No** | the same concept is named 2–3 ways; see §5 |
| Context boundary enforced mechanically | **No** | 6 domains import another domain's adapter, 5 its `/schema` (`SRV-C-04`) |

So: **a well-factored modular monolith with an anemic domain model.** That is a coherent choice — but it
is not the model the repository's own docs describe, and the gap is where the S1 findings live.

---

## 2. The context map as built

Classified by what the code actually depends on. "Shared kernel" means *other contexts import its
internals*, not that it was designed as one.

| Context | Role | Upstream / downstream as built | Notes |
|---|---|---|---|
| `documents` | **Core** (the system of record) | upstream of 12 domains | 54 files import `documents/ports` — the de-facto shared kernel (`SRV-C-08`) |
| `edge` | Core read path | downstream of documents, audiences, flags, auth, analytics | 20 cross-domain imports, 7 of 13 targets are implementation modules (`SRV-CX-12`) |
| `audiences` | Core | downstream of documents, analytics | membership + binding |
| `auth` | **Supporting → accidental shared kernel** | 53 non-test files, 21 domains import it | adapters imported directly by other domains (`SRV-ID-05`) |
| `tenant` / `tenant-registry` | Supporting (data plane / control plane) | registry → IdP; tenant → documents | lifecycle has 5 writers (`SRV-ID-06`) |
| `notifications` | Supporting, but **the largest single service** (886 lines) | downstream of documents, secrets, integrations | no Delivery aggregate (`SRV-CM-02/05`) |
| `integrations` | Generic (provider gateway) | downstream of secrets | boundary record not matched by code (`SRV-CM-12`) |
| `secrets` | Generic | upstream of everyone who sends | uncached, process-local (`SRV-CM-10`) |
| `webhooks` / `schedules` | Generic infrastructure | — | no lease on schedules (`SRV-CM-09`) |
| `workflows` / `machines` / `capabilities` / `agent` / `eval` | **Five execution surfaces** | each downstream of documents/auth | no shared run model (`SRV-EX-01`) |
| `analytics` / `evidence` / `release` / `attestation` / `reports` | Generic / audit | analytics off the serving path *in intent* | analytics awaited on the read path (`SRV-DO-02`) |
| `collab` / `flags` / `forms` / `preview` | Supporting | — | collab auth once per socket (`SRV-CX-11`) |

**Consequence.** There is one genuinely shared kernel (`documents/ports`) that was never designed as one,
and one accidental utility library (`auth`). Every S1 in [PKG-server-02](PKG-server-02-identity-tenancy.md)
follows from the second: because `auth` exposes guards and adapters rather than a modelled *authorization
decision*, each context re-derives "which org is this?" locally (`SRV-ID-01`).

---

## 3. Aggregate inventory — where invariants live

Each row is a concept that behaves like an aggregate root, with the invariant it must protect and where
that invariant is actually enforced today.

| Concept | Invariant that must hold | Enforced where (today) | Verdict |
|---|---|---|---|
| `Layout` | a published version is immutable; draft ≠ live | **nowhere** — `update` writes the live row in place, `publish` flips a column, unique index allows one row per identity so `version` is always 1 | **violated** (`SRV-CX-03`) |
| `ContentEntry` | a published entry is what the storefront reads | partly — a `status` column; no transition guard | **weak** (`SRV-CX-02`) |
| `Delivery` | status only moves along legal transitions | **10 writers, 9 unguarded**, `status` is bare `text`, patch has no expected-status predicate and no `orgId` in `WHERE` | **violated** (`SRV-CM-02`) |
| `WorkflowRun` | a step effect happens at most once per (run, step) | per-step checkpoint + send key — genuinely good — **except** child-run creation on replay | **mostly right** (`SRV-EX-03`) |
| `Tenant` | one lifecycle: created → provisioning → ready → suspended → purged | **5 writers, 2 columns, 2 routers**; `provisioningState` defaults to `ready` | **violated** (`SRV-ID-06/07`) |
| `AgentTask` | an approval-gated tool cannot run unapproved | **`human_approval` is declared and never read**; 2 of 9 tools have no subject check | **violated** (`SRV-EX-08`) |
| `MachineInstance` | state transitions come from the definition | engine enforces states, but silently drops `entry`/`exit`/`actions` declared in definitions | **partial** (`SRV-EX-10`) |
| `Audience` | membership is a function of activity; receipts are facts | activity receipts are nulled when consumed, so recompute is impossible | **violated** (`SRV-CX-09`) |
| `Release` / `Evidence` | append-only, hash-chained, verified | chain is written, `verifyAuditChain` is **never called** outside a backfill script | **violated** (`SRV-DO-03`) |
| `Capability` | one execution per idempotency key | correct — claim/complete + durable outcome | **right** (protect it) |
| `FormSubmission` | a submission belongs to its form and org | ok | **right** |
| `ReportExport` | a dataset's declared permission gates the export | `ReportDataset.permission` is declared and **never read** | **violated** (`SRV-DO-05`) |

**The pattern.** Six of twelve "aggregates" have **no single writer**, and five of those invariants are
*declared somewhere else as data* — a `permission` field, a `human_approval` guard label, a `publish`
route, a chain verifier. The declaration exists; the enforcement does not. That is root cause **RC-2**.

---

## 4. Violations, by DDD pattern

### `DDD-1` — The aggregate is the table (no boundary inside a context)
- **Evidence:** `documents` has one `DocumentStorage` port with ~30 methods (`ports.ts`, 560 lines)
  covering eight `DocumentType`s and eight concepts (`SRV-CX-02`); `notifications/service.ts` is 886
  lines with 27 public methods; `ContentEntryDTO` and `DocumentDTO` are the same shape.
- **Root cause:** RC-3.
- **Why it matters:** an invariant needs one owner. With one row shape for eight concepts, "which fields
  are legal in which state" is a comment, not a rule (`SRV-CX-03`).
- **Fix:** split by aggregate — `Layout` (spec + publish/rollback), `Page` (route tree), `ContentEntry`
  (typed body + workflow status), `Asset`, `TenantSettings`. One repository each; the shared `Document`
  row can remain the storage strategy *behind* those repositories.
- **OSS precedent:** Payload (collections vs globals vs versions), Directus (collections/fields as data,
  but each item CRUD is per-collection), Strapi (content-type service per type). All three keep one
  storage engine and separate per-type services — the split we lack.

### `DDD-2` — Status is a string, transitions are free-form
- **Evidence:** 14 status declarations across `domains/*/schema.ts`, some `z.enum`, some bare `text`
  (`SRV-CM-02`, `SRV-EX-01`); `capabilities/schema.ts:21` is untyped `text`; `machines/schema.ts:80` is a
  free-form state name.
- **Root cause:** RC-3 + RC-2.
- **Fix:** a `Status` value object per aggregate with an exhaustive transition function
  (`transition(from, event): To | IllegalTransition`), a DB `CHECK`/enum mirroring it, and an
  optimistic-concurrency `version` column on every guarded update.
- **OSS precedent:** Medusa's order/payment status enums + `updateX` guards; Saleor's GraphQL enums;
  Temporal's run state machine. The invariant is: *status changes go through one function.*

### `DDD-3` — Repositories return storage shapes, and callers patch them
- **Evidence:** `*DTO` return types in every `ports.ts`; `updateDelivery(patch)` is a blind partial
  update; `layouts.update` writes caller-supplied fields directly (`SRV-CM-02`, `SRV-CX-03`).
- **Root cause:** RC-3.
- **Fix:** repositories accept/return aggregates and expose intention methods (`publish(layoutId,
  expectedVersion)`), not field patches. Hydration stays in the adapter.
- **OSS precedent:** the repository pattern as described by Vernon/Fowler, and concretely: Spring Data
  repositories returning entities with `@Version`; Doctrine unit-of-work. The tell in this repo is
  `updateX(patch)` — every one of them is a place an invariant can be skipped.

### `DDD-4` — Events are notifications written after the fact
- **Evidence:** `eventBus.publish` awaits local handlers then fans out (`event-bus.ts:57-62`); no durable
  record; 17 of 34 publishes are `void` (`SRV-C-03`); with API+worker replicas each event runs once **per
  replica** (`SRV-C-02`) — duplicate ClickHouse rows and duplicate extension POSTs.
- **Root cause:** RC-4.
- **Fix:** transactional outbox in the same transaction as the state change, a relay that publishes with
  an `eventId` and `aggregateVersion`, and subscribers declared with `scope: local | cluster` so
  "run once in the fleet" is expressible. Consumers must be idempotent on `eventId`.
- **OSS precedent:** MassTransit/Wolverine outbox, Medusa's event bus + subscribers, Django's
  `transaction.on_commit` + Celery. The invariant: *an event exists iff the state change committed.*

### `DDD-5` — Contexts reach into each other's tables and adapters
- **Evidence:** measured 745 cross-boundary edges, 247 cross-domain over 149 files; 6 import another
  domain's `/adapters`, 5 its `/schema` (`SRV-C-04`); `auth/scope` holds SQL against documents-owned
  tables; `shared/**` imports 7 domain modules (`SRV-C-07`).
- **Root cause:** RC-8 (no read port to call) + RC-2.
- **Fix:** any cross-context read goes through a **published port** of the owner; a context that needs
  "documents by id" depends on `DocumentReader`, never on `documents/adapters/postgres`. Enforce with a
  dependency test (see §7).
- **OSS precedent:** Medusa v2 modules + workflows, Shopify's service boundaries, Spring Modulith's
  `@ApplicationModule(allowedDependencies)`. All three make the import a build failure, which is the only
  enforcement that survives a deadline.

### `DDD-6` — The shared kernel is accidental (and growing)
- **Evidence:** `documents/ports` imported by 54 files in 12 domains; `auth/guards` by 40 files in 22
  domains; `shared/` is a 42-file utility grab-bag that also reaches *up* into domains (`SRV-C-08/07`).
- **Root cause:** RC-8.
- **Fix:** name it. Promote the two real kernels into explicit packages (`@noname/access` for the
  authorization decision, `@noname/content-model` for document types) with a published, versioned surface;
  forbid domain → domain imports except through those. The 3+ consumer rule already in
  [`RFC-CLEANUP-001`](../RFC-CLEANUP-001-DUPLICATES.md) §8 is the right bar for admission.
- **OSS precedent:** Django's `django.contrib.*` boundaries; Rails engines with explicit dependencies;
  Nx's `enforce-module-boundaries` lint rule.

### `DDD-7` — Ubiquitous language drifts at the seams
- **Evidence (counted):** `org_id` 68 vs `tenant_id` 1 in schemas — mostly consistent; but the *same*
  concept is named differently per layer: layout vs spec vs `shellRef`/`renderAs` (229 vs 105
  occurrences in `documents`), run vs job vs task vs execution (466 in the two execution domains), and
  "delivery" vs "message" (332 vs 305 in `notifications`). The drift is not vocabulary *alone*: it is
  that `ContentEntryDTO = DocumentDTO` and `Order` is defined in the vertical while `Checkout` lives in
  capabilities.
- **Root cause:** RC-2 (no owner for the definition) + RC-7.
- **Fix:** a `CONTEXT.md`/glossary per context (the paper trail the `domain-modeling` skill expects), and
  type-level single-sourcing: one exported type per concept, imported everywhere. Rename on the way in,
  not on the way out (anti-corruption layer at the adapter).
- **OSS precedent:** the ubiquitous-language section of Evans' book is the source; operationally, the
  `CONTEXT.md` files used in the `domain-modeling` skill and in repositories like Ghost's
  `docs/architecture`.

### `DDD-8` — Primitive obsession on identity and money
- **Evidence:** tenant-local slugs used as globally-scoped Keto tuple keys (`SRV-ID-02`); `orgId` a bare
  `string` in 100s of signatures; catalogue `price: z.number()` (float, no currency) while the vertical
  converts to minor units with `toMinorUnits` (`catalog/src/commerce.ts:167`, `verticals/.../capabilities.ts:524`).
- **Root cause:** RC-1 (identity) + RC-7 (no shared value objects).
- **Fix:** branded ID types (`OrgId = string & {__brand}`), an `OrgScopedId` for tuple keys, and one
  `Money` value object (integer minor units + ISO currency) exported from the contract package; the
  renderer receives `{amountMinor, currency}` and formats.
- **OSS precedent:** Saleor's `Money` object, Medusa's `BigNumber` + currency, Stripe's integer minor
  units. The invariant: *a monetary amount never exists without its currency and unit.*

---

## 5. What the model gets right (protect it)

1. **Ports are real.** Every domain has `ports.ts` + `adapters/*`; the composition root injects adapters.
   That is why most findings are "a missing rule", not "unmaintainable spaghetti".
2. **Fail-closed authorization adapter.** `auth/adapters/keto/authorization.ts` throws
   `ServiceUnavailableError` on any non-2xx instead of allowing — see the `check()` at `:157-170`. Do not
   trade this for availability.
3. **Capability idempotency** (claim → complete, durable outcome) is the one execution model that is
   correct; it should be the template for the others (`SRV-EX-01`).
4. **Workflow per-step checkpoint + stable effect key** (`runner.ts:279-320`, `:595`). Keep the shape when
   adding the ledger.
5. **Domain event name registry** (`domain-events.ts`) exists; the delivery mechanism is what is missing.
6. **Tenant column discipline**: 60 of 65 tables carry `org_id`; only 6 tenant tables lack an index
   leading on it (`PKG-server-06`). Better than most codebases at this size.

---

## 6. Target model (the consolidation this implies)

Not a rewrite: **26 folders, 26 contexts** is too many to defend, because each pair is a boundary someone
must respect. The context map above supports merging or re-homing eight:

| Change | From | To | Why |
|---|---|---|---|
| Merge execution | `workflows`, `machines`, `agent`, `capabilities`, `eval` run rows | one `runtime` context with one `Run` aggregate and per-kind drivers | five run records, zero shared abstraction (`SRV-EX-01`) |
| Absorb `preview` into `documents` | `preview` (2 files) | `documents` publication | a preview is a document read with a different environment |
| Absorb `flags` evaluation into `edge` | `flags` read path | `edge` (flags owns CRUD) | the read path calls flags per request; evaluation is an edge concern |
| Split `notifications` | one 886-line service | `messaging` (message + template), `delivery` (attempts, provider events), `consent` | three aggregates in one service today |
| Split `documents` | one port | `content` (entries, types), `layout` (specs, publish), `site` (pages, routing, settings) | eight concepts in one port |
| Re-home `auth` | utility library | `access` (decision) + IdP adapter | org-agnostic permission + per-adapter authz is the root of `SRV-ID-01` |
| Keep | `secrets`, `webhooks`, `schedules`, `analytics`, `evidence`, `release`, `attestation`, `reports`, `integrations`, `audiences`, `collab`, `forms`, `tenant-registry`, `tenant` | — | single-purpose, coherent |

Stop rule for new contexts (from [DOMAIN-BOUNDARIES](../../2026-11-14/DOMAIN-BOUNDARIES.md) §4, kept):
delete test, arrow test, verb test — plus one addition: **the aggregate test** — can you name the single
invariant it owns? If not, it is a service, not a context.

---

## 7. Enforcement (make conformance mechanical)

Nothing in this document survives without tests. In priority order, each is one file:

1. **`packages/server/src/architecture.test.ts`** (vitest, `node:fs`, same technique as
   `packages/client/src/layout-catalogue.test.ts`):
   - no `domains/a/**` import of `domains/b/(adapters|schema)` — fails today (11 files, `SRV-C-04`);
   - no `shared/**` import of `domains/**` — fails today (7 files, `SRV-C-07`);
   - every `domains/*/schema.ts` table name starts with its domain prefix;
   - every table with a `*_id` FK has the referenced table in the same domain or a declared exception.
2. **Aggregate-writer test per context** (SQL-level): for the six aggregates in §3, assert that only the
   documented module writes the status column — a grep over source, e.g. `shipments.status` set only in
   `delivery/aggregate.ts`. This is cheap and it is the one test that would have caught `SRV-CM-02`.
3. **Transition-table test**: each aggregate's status union + transition function is a table; assert
   every DB enum value is reachable and every terminal state has no outgoing edge.
4. **Event contract test**: `eventBus.publish` payload types are compile-checked against a registry, and
   `publish` from outside a transaction is a lint error (see RC-4).
5. **Glossary test** (weakest but cheap): `CONTEXT.md` per context listing its aggregates; the test
   asserts each `domains/<ctx>/` has one, so a new context cannot be added without declaring its
   invariant.
