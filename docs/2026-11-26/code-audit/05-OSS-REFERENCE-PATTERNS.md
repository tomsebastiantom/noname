> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# OSS reference patterns — how mature projects solve each class

> **Date:** 2026-11-26 · **Status:** reference document, analysis only
> Companion to [02-SYSTEMIC-ROOT-CAUSES.md](02-SYSTEMIC-ROOT-CAUSES.md). For each root cause: the
> pattern that fixes it, the projects that have it in production at scale, **what specifically to copy**,
> and **what not to copy**. Citations are architectural, not line-level: no repository paths are invented.

---

## 0. How to use this

Copy **invariants**, not implementations. The projects below are large and their designs are shaped by
constraints this repo does not have (multi-datacenter, plugin marketplaces with thousands of authors,
their own deployment control planes). The transferable part is one sentence per row: *what becomes
impossible after you adopt it.*

| RC | Pattern to adopt | Reference projects | What becomes impossible |
|---|---|---|---|
| RC-1 | Tenant-bound authorization request | Ory Kratos/Permify, OpenFGA, Supabase RLS, Postgres RLS | Acting on another tenant's row with a valid token |
| RC-2 | Capability-by-construction ports | VS Code extension host, Figma plugin sandbox, Cloudflare bindings | Enabling a feature with its verifier silently absent |
| RC-3 | Aggregate + guarded transitions | Medusa v2, Saleor, Temporal, Spring Data `@Version` | Two modules writing one status free-form |
| RC-4 | Transactional outbox + relay | MassTransit/Wolverine, Medusa event bus, Django `on_commit` | "Accepted but never attempted" |
| RC-5 | Read model / projection + cache with tags | Shopify storefront, Ghost content API, Next.js ISR/cache tags, Medusa index module | A render that joins normalized tables per request |
| RC-6 | Durable steps, activity separation, effect ledger | Temporal, Inngest, Restate, Trigger.dev v3 | A replay that sends twice, a timeout that does not stop |
| RC-7 | Route descriptor = schema, shared by both sides | tRPC, ts-rest/oRPC, Fastify + zod type provider | A client payload type that exists only on the client |
| RC-8 | Declared module contract + registry | Medusa modules, NestJS modules, Fastify plugin encapsulation, Nx boundaries | A composition root that must know domain internals |
| RC-9 | Closed error taxonomy, exhaustive mapping | Rust `thiserror`/`Result`, Effect-TS, Go `errors.Is`, NestJS filters | An unclassified throw silently becoming a 500 |
| RC-10 | Schema-validated config at boot | t3-env, NestJS `ConfigModule` + Joi, Rails credentials, k8s `required` | Starting production without a required secret |
| RC-11 | Migration linter + expand/contract | Rails `strong_migrations`, `gh-ost`, Django `SeparateDatabaseAndState` | A NOT NULL or index build that locks a live table |
| RC-12 | CI as the sole definition of "done" | Nx module boundaries, Bazel visibility, Rust `deny(warnings)` | A convention that drifts because nothing reads it |

---

## 1. RC-1 — Tenant-bound authorization

**What to copy.** In Zanzibar-style systems (Permify, OpenFGA, Ory Keto) every check is a triple
`(subject, relation, object)` where **the object id encodes the tenant**. There is no way to ask "may
this user manage auth?" without naming *which* org's auth. The tenant-scoping is not a middleware
convention; it is part of the request type.

**Concretely:** the OpenFGA/Permify request shape (`user: "user:123"`, `relation`,
`object: "org:acme/document:42"`) is the model to imitate. Supabase's row-level-security approach is the
same invariant enforced in the database: the policy is `org_id = auth.org_id()`, applied by Postgres on
every statement, so a handler *cannot* forget.

**What not to copy.** Do not adopt a full relationship engine (this repo already has Keto). Do not put
tenant checks only in RLS if the app layer also needs the answer for UI projection — do both, one
derivation.

**Transferable test that must pass after the fix:** "mint a token for org A, call every route that takes a
`:orgId`, expect 403 for B." That test is possible only if routes declare their parameter shape — which
makes it a good forcing function for RC-8.

---

## 2. RC-2 — Capability by construction

**What to copy.** VS Code's model: a manifest declares contributions and *capabilities*; the host validates
the manifest at load, and each host API checks the capability **at call time**. Figma's plugin sandbox
does the same: manifest capabilities + a sandboxed host API that refuses anything undeclared. Cloudflare
Workers goes further: an unbound binding is not "unrestricted" — it is absent, and the type system says so.

The pattern in one line: **the unconfigured state must be the unusable state, and it must be a type error
or a boot failure rather than a runtime `if`.**

**What not to copy.** Do not build a full sandbox (isolates/WASM) to fix a verification gap. The
reporting/webhook/approval findings are fixed with constructor-injected obligations, not with isolation.
Isolation is the fix for `EXT-01` (remote code execution), which is a different problem with a different
cost.

**Concrete shape for this repo:**

```ts
// the verifier is not optional, and it is not a field on a payload
export function createSendGridAdapter(deps: { verify: WebhookVerifier }): CommsWebhookAdapter
```

An adapter registry that constructs adapters with `verify` makes `if (publicKey)` unrepresentable.

---

## 3. RC-3 — Aggregates and guarded transitions

**What to copy.** Medusa v2's modules: each module owns its tables and exposes `updateX` operations that
validate a state transition; cross-module work happens in *workflows* (composition), not by one module
writing another's rows. Saleor's GraphQL layer exposes status enums and rejects illegal transitions with a
typed error. Temporal persists a run's state through a state machine and treats an illegal transition as a
bug, not a runtime string.

Spring Data's `@Version` / JPA optimistic locking is the cheapest mechanical part: a `version` column and
`WHERE id = ? AND version = ?`, with 0 rows updated ⇒ 409. This repo needs exactly that on
`comms_deliveries`, `documents`, and `tenant_registry`.

**What not to copy.** Full event sourcing. Medusa and Saleor are both *state-stored* with events used for
integration, not as the system of record. Event sourcing would add replay/versioning/snapshot problems this
codebase does not need; the outbox (RC-4) gives the integration benefit without the cost.

---

## 4. RC-4 — Outbox and relay

**What to copy.** MassTransit/Wolverine's transactional outbox: the message row is inserted in the same
transaction as the state change; an outbox dispatcher publishes after commit and marks delivered; consumers
dedupe on message id. Medusa's event bus has the same rule (emit after the module service commits).
Django's `transaction.on_commit` is the minimal version of the same idea.

**What not to copy.** Do not make the queue the system of record unless the queue is durable *and* the
state is derived from it — that is a bigger architectural bet (Kafka-as-source-of-truth) than this codebase
needs. Keep Postgres authoritative; the outbox is a table.

**Operational detail worth copying.** Every outbox has a reconciler: "rows older than N seconds with
`published_at IS NULL`" must be a metric and an alert. Without it, the outbox is just a nicer silent
failure.

---

## 5. RC-5 — Projections and cache tags

**What to copy.** Shopify's storefront renderer separates *sections* (server-rendered per-request data) from
*cached fragments* keyed by resource version. Ghost's Content API serves a pre-rendered HTML/JSON cache
invalidated on publish. Next.js cache tags (`revalidateTag`) are the modern ergonomic form: a projection
carries tags, and a write invalidates by tag.

**The property that matters here:** the key must contain every dimension that changes the output —
`(orgId, environment, locale, audience variant, route)`. A cache key missing the audience dimension serves
one segment's page to another, which is worse than no cache.

**What not to copy.** Do not add Redis in front of every query as a first move. The findings show the one
existing cache is bypassed by 4 of 5 readers (`SRV-CX-08`); fix the read path to a single reader first, then
cache the projection. Caching a fan-out hides it rather than fixing it.

---

## 6. RC-6 — Durable execution

**What to copy.** Inngest is the closest architectural match: `step.run(id, fn)` memoizes the result, so a
replay re-uses the recorded outcome instead of re-executing the effect. Temporal is the rigorous version:
deterministic workflow code + activities (side effects) with heartbeats, per-activity timeouts, and
cancellation propagated as an exception. Restate and Trigger.dev v3 offer the same idea with a smaller
operational footprint.

Given this repo already has per-step checkpoints and a stable effect key
(`runner.ts:279-320`, `:595`), the missing pieces are exactly three: **deadline propagation** (AbortSignal
into every effect), **cancellation** (a token checked between steps *and* passed to effects), and **an
effect ledger** (a table keyed by run/step/effect that makes "already done" answerable).

**What not to copy.** Do not adopt a workflow DSL for everything. This repo's `document.ts` already defines
a YAML-ish workflow grammar; the gain is in the *runtime*, not in more authoring surface.

---

## 7. RC-7 — Contract as schema

**What to copy.** tRPC's insight — the router's types *are* the contract, so drift is a compile error. For
REST-shaped APIs, ts-rest and oRPC define a route contract (`method`, `path`, `params`, `body`, `response`)
that both sides import; a single `fetch` client is generated from it. Fastify + `fastify-type-provider-zod`
turns the schema into both validation and types on the server.

**What not to copy.** Codegen for a single-language monorepo. A generated OpenAPI client adds a build
artifact and a "regenerate first" failure mode without adding type safety over `z.infer` — this is exactly
the reasoning already recorded in [RFC-CLEANUP-001](../RFC-CLEANUP-001-DUPLICATES.md) §9, and it
still holds. Add `zod-to-openapi` when a non-TypeScript consumer appears.

**Adoption order matters more than the pattern.** One domain per PR, starting with one whose shape is
stable (flags evaluate, audiences definitions). A big-bang contract migration on 509 routes is how these
initiatives die.

---

## 8. RC-8 — Declared modules

**What to copy.** Medusa v2's module registration (`modules: [{ resolve, options }]` + a container that
resolves declared dependencies), NestJS modules (`imports`/`providers`/`exports` make the dependency graph
explicit and the DI container is just the executor), Fastify's plugin encapsulation (a plugin's
decorations are invisible to siblings unless exported via `fastify-plugin`).

All three share one idea: **a module declares what it needs and what it provides; the root only lists
modules.** That single change removes 90% of an 851-line composition root.

**What not to copy.** A heavyweight DI container with decorators and reflection. This repo's style is
functional factories; `defineDomain({name, prefix, deps, create})` gives the same invariant (a declared
dependency list, checked by the type system) with no runtime machinery.

---

## 9. RC-9 — Error taxonomy

**What to copy.** Rust's `Result<T, E>` with `thiserror` makes unhandled variants a compile error; Effect's
tagged errors require exhaustive handling; Go's `errors.Is/As` with `%w` keeps wrapping and classification
separate. NestJS's exception filters are the server-side mapping layer done once.

The repo's existing six-class taxonomy is a fine *start*; what is missing is (a) exhaustiveness at the HTTP
mapper and (b) a rule that a caught error is handled, translated, or rethrown.

**What not to copy.** Do not turn every error into an HTTP-shaped class in the domain layer. Domain errors
carry a kind; the API layer maps kind → status. That separation is what makes `SRV-ID-09` (upstream IdP text
leaked to clients) impossible.

---

## 10. RC-10 — Config at boot

**What to copy.** t3-env (zod schema per environment, typed `env` export, build-time failure), NestJS
`ConfigModule.forRoot({ validationSchema })` (Joi/zod, fail fast), Rails encrypted credentials (`fetch`
raises), Kubernetes `envFrom: secretRef` with `required` semantics.

The specific anti-pattern to delete is the literal fallback (`?? "dev-…-do-not-use-in-production"`). Its
replacement is a tagged union (`{mode:"dev"} | {mode:"prod", secret}`) so production code paths cannot
compile into the dev branch.

**What not to copy.** A secrets manager rewrite. Vault is already present and fine; the finding is about
*when the absence is detected* (boot), not where the value lives.

---

## 11. RC-11 — Safe migrations

**What to copy.** Rails' `strong_migrations` is the model: it fails the build for `ADD COLUMN ... NOT NULL`
without a default, for index creation without `CONCURRENTLY`, for type changes that rewrite a table, and it
prints the rewrite to use. `gh-ost`/`pt-online-schema-change` are the operational counterpart. Django's
`SeparateDatabaseAndState` + a backwards `RunPython` is the pattern for renames (add, backfill, dual-write,
switch reads, drop).

**What not to copy.** A migration framework change (Drizzle is fine). The finding is process + lint, not the
tool.

---

## 12. RC-12 — CI as the definition of done

**What to copy.** Nx's `@nx/enforce-module-boundaries` (the import graph is a lint rule), Bazel's
`visibility`, Rust's `#![deny(warnings)]` in CI, Kubernetes' `hack/verify-*.sh` run by Prow. The common
mechanism: **the rule lives in the repository as a check, and the check blocks merge.**

**What not to copy.** A giant bespoke lint framework. Five architecture tests of ~25 lines each, plus the
existing `pnpm verify`, cover everything in this audit's §5 sections.

**The one that would have prevented this audit:** a test that a doc's "N of M" claim is reproducible by a
script. This audit's own first measurement of encoding corruption was wrong because a console read invented
mojibake; a script in `scripts/audit/` that produced the number would have made the error visible in
review.

---

## 13. Cross-cutting: what the best of these projects have that this repo does not

| Capability | Present in | This repo |
|---|---|---|
| A module/contract boundary enforced by a check | Medusa, NestJS, Nx, Bazel | folder convention only |
| A single durable-execution kernel | Temporal, Inngest, Trigger.dev | five run tables, no shared abstraction |
| An outbox with a reconciler metric | MassTransit, Wolverine | none |
| A read model for the hot path | Shopify, Ghost, Medusa index | none (`edge` joins per request) |
| Tenant binding inside the authz request | OpenFGA, Permify, Supabase | permission-only checks |
| Safe-migration linter in CI | Rails `strong_migrations` | none; `drizzle-kit check` passes on a dangling path |
| A projection/cache keyed by every variant | Shopify, Next.js tags | one service-local cache, bypassed |
| A first-party extension sandbox | VS Code, Figma, Cloudflare | remote JS in the platform origin |

None of these requires a rewrite. Each is a module-sized change with a test that makes the class
impossible. That is the whole argument of this audit.
