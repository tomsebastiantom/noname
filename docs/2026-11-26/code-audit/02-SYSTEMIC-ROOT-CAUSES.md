> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Systemic root causes — the mechanisms that generate the findings

> **Date:** 2026-11-26 · **Status:** analysis only
> This is the document to fix from. The package documents list instances; this file lists the **twelve
> mechanisms** that produce them. A fix that removes an instance and leaves the mechanism is counted as
> not done.

---

## How to read this

Each root cause has: the **mechanism** (what is missing, stated as a missing primitive), the
**invariant** that would make the class impossible, the **instances** (finding IDs, by package), the
**one fix** that removes the class, an **OSS precedent** for that fix, and the **gate** that keeps it
fixed. Fixes are ordered in [06-REMEDIATION-PLAN.md](06-REMEDIATION-PLAN.md); this file is the *what*,
that file is the *when*.

Severity of a root cause = severity of its worst instance and how many packages it touches.

| RC | Mechanism | Worst instance | Packages touched |
|---|---|---|---|
| RC-1 | Authorization checks a permission, not a tenant | cross-tenant admin action (S1) | server (auth, tenant, documents, integrations) |
| RC-2 | Guarantees are declared and never enforced | unverified provider webhooks (S1) | server, extensions, catalog, verticals, workers |
| RC-3 | No aggregate boundary — one table serves N concepts | delivery status, 10 writers (S1) | server, verticals, documents |
| RC-4 | Two-store writes with no relay (no outbox) | row + queue, crash = lost send (S1) | server, verticals |
| RC-5 | The read path recomputes and writes on GET | storefront render = 9–13 queries + INSERTs (S1) | server (edge), workers, client |
| RC-6 | Effects have no deadline, cancellation or ledger | timed-out workflow advance keeps running (S1) | server (workflows, notifications, agent) |
| RC-7 | No contract home: HTTP shapes are re-declared per side | 1 of ~300 routes has a contract (S2) | server, client, contracts, catalog |
| RC-8 | Composition is a hand-written function over untyped bags + module singletons | 851-line `createApp` (S1) | server, client, workers |
| RC-9 | Failure semantics decided at the call site | 160/176 silent catches in domains (S2) | all |
| RC-10 | Config resolves to a silent default instead of refusing to start | literal HMAC secret fallback (S1) | server, workers, client |
| RC-11 | Schema evolution has no owner or rules | one journal, 18 owners, no expand/contract (S2) | server |
| RC-12 | Nothing is enforced by a machine (no CI, permissive linter) | all of the above recur | repo |

---

## RC-1 — Authorization checks a *permission*, never a *tenant*

**Mechanism.** `PermissionKey` is org-agnostic by design (`packages/auth/src/permissions.ts:16` —
"Platform-wide permission keys — same for every store (org)"). The **acting org** is re-derived per handler
from request input (path segment, header, body), and no primitive answers *"is the caller allowed to act
for this org?"*. Guards check the token's permission set; the handler then operates on whatever org it
resolved.

**Missing invariant.** `caller.org ∈ {target.org}` for every tenant-scoped operation, asserted once, in
one place, before the handler runs.

**Instances.** `SRV-ID-01` (51 route sites resolve the org from the path, **0** compare it to the caller;
38 in the auth surface), `SRV-ID-02` (Keto tuples keyed by a tenant-local slug, so grants collide across
tenants), `SRV-ID-03` (`shared/org.ts:70-76` accepts header identity when `WORKER_SERVER_SECRET` is unset,
while 4 sibling modules fail closed; `guards.ts:60` lets `x-user-id` outrank the verified `sub`),
`VER-01` (order lifecycle duplicated between a capability and a machine definition — the same
"two writers, no owner" shape at the commerce layer).

**The one fix.** A single middleware-produced value:

```ts
type Acting = { actor: Actor; actingOrg: OrgId; targetOrg: OrgId };
// denyUnlessActingForTarget(acting) -> 403 unless actingOrg === targetOrg (platform operators excepted by policy)
```

`requirePermission(c, key, targetOrg)` takes the target org as an argument, so a handler cannot forget it;
Keto tuples become `org:<orgId>#...#team:<orgId>:<slug>`; `x-user-id` is removed from the identity
decision (it may only *corroborate* the verified `sub`, and a mismatch is 401). The edge keeps resolving the
org from the path — that is fine once the API also binds the target to the acting org.

**OSS precedent.** Ory Kratos/Zanzibar-style checks always carry the resource's namespace *and* object id;
Permify/OpenFGA requests are `(user, relation, object)` where the object encodes the tenant. Multi-tenant
SaaS gateways (e.g. Supabase's RLS, Postgres row-level security) enforce the tenant predicate in one place
— the database — rather than per handler. The transferable rule: **tenant binding belongs to the
authorization request, not to the handler's variable naming.**

**Gate.** An architecture test that every route registering a `:orgId`/`:siteId` param calls the
`resolveActingOrg` helper; plus a test that a token for org A gets 403 on every route of org B (a table
test over route definitions, not a hand-written list).

**Effort.** M (2–4 d): one primitive + mechanical adoption across ~51 sites + the table test. Do it
**first**; it is the only finding here that is exploitable today.

---

## RC-2 — Guarantees are declared, then never enforced

**Mechanism.** The codebase is rich in *declarations of intent* and poor in *enforcement points*. A port
describes a data shape, not an obligation; a guard label is a string; a policy field has no reader. Nothing
fails when the obligation is skipped, so each implementer re-decides.

**Missing invariant.** Every declared obligation has exactly one enforcement point and one test that fails
when it is bypassed.

**Instances (this is the widest cluster).**

| Instance | Declaration | Reality |
|---|---|---|
| `SRV-CM-01` | webhook port implies "authenticated" | 4 of 7 providers do `if (publicKey) { verify }` — unset secret means **no verification** |
| `SRV-EX-08` | `TOOL_GUARDS` includes `human_approval` | only `=== "denied"` is read; 5 tools marked "needs approval" run without it; 2 tools get no authorization dep at all |
| `SRV-DO-03` | audit chain is tamper-evident | `verifyAuditChain` is never called outside a backfill script |
| `SRV-DO-05` | `ReportDataset.permission` gates an export | field is declared (`datasets.ts:30`), never read |
| `EXT-02` | extension manifest has a `hash` | hash is a cache key only; never verified |
| `CAT-01` | layouts are validated | `validateSpec` checks "is an object"; `validateCatalogElement` has one caller (offline eval) |
| `SRV-ID-06` | tenant lifecycle is a state machine | `provisioningState` defaults to `ready` |
| `SRV-CX-03` | "published is immutable" | nothing checks it |
| — | `createAllowAllInOrgAdapter` exists (`auth/adapters/allow-all-in-org.ts`) | dead code today; one import away from disabling all document ACLs |

**The one fix.** Make the obligation part of the boundary, not of the documentation:

- **Ports carry preconditions.** A `WebhookAdapter` constructor takes a mandatory `verify: (raw) => boolean`
  (no default), so "unverified" is unrepresentable. Same shape for `EmailSender` (deadline), `SecretStore`
  (explicit error state).
- **Host APIs check grants per call** (extensions), not at load; `human_approval` becomes a queue-and-resume
  state in the run, not a label.
- **Policy fields are consumed at the single choke point** (`ReportDataset.permission` read by the one
  export function) — otherwise delete them.
- **Dead enforcement code is deleted**, not kept "for v1" (`allow-all-in-org`).

**OSS precedent.** VS Code's contribution points are validated at manifest load *and* the host API
re-checks capability per call; Figma's plugin sandbox grants capabilities per manifest and enforces each
host call; Cloudflare Workers' bindings are typed and absent unless bound. The rule: **an unconfigured
capability must be unusable, not unrestricted.**

**Gate.** Per-port conformance test (every adapter in the registry passes the same contract test, including
"reject when the verifier is missing"), plus a lint rule: a `.ts` file that defines an exported function
with no non-test importer fails after N weeks (dead-code ratchet).

**Effort.** M (2–3 d) for the webhook + reporting + audit-verify instances; S for deleting dead code.

---

## RC-3 — There is no aggregate boundary; the table is the aggregate

**Mechanism.** One row shape serves several concepts, so no single module owns an invariant. Status is a
bare `text` column; updates are blind patches; there is no expected-version predicate. Where an invariant
*is* declared, it lives in a comment or a route rather than in a transition function.

**Missing invariant.** One writer per aggregate, guarded transitions, optimistic concurrency.

**Instances.** `SRV-CM-02` (delivery status: 10 writers, 9 unguarded, no `orgId` in `WHERE`),
`SRV-CX-02/03` (documents: ~30-method port for 8 concepts; draft/published not separated; `version` always
1), `SRV-EX-01` (5 run records, 5 status vocabularies, 0 shared abstraction), `SRV-ID-06` (tenant
lifecycle: 5 writers), `VER-01` (order state in two places), `DOC-01` (no schema version on content types),
`SRV-C-08` (documents/ports as accidental shared kernel).

**The one fix.** Name the aggregates, then make the write path the only write path:

1. per aggregate: `aggregate.ts` with the state union + `transition(state, event): State | Illegal`;
2. repository exposes intention methods (`publish(id, expectedVersion)`), never `update(patch)`;
3. a `version` column + `WHERE version = $expected` on every guarded update (0 rows → 409);
4. DB `CHECK` constraint mirroring the state union.

**OSS precedent.** Medusa v2 splits order/cart/payment into modules with `updateX` guarded mutations and
a `BigNumber`/status enum model; Saleor uses status enums in GraphQL and a single `Order` service; Temporal
persists run state via a state machine (transition table). All three make **illegal transition** a
representable error, which this codebase cannot express today.

**Gate.** Aggregate-writer test (§7 of [03-DDD-CONFORMANCE-SERVER.md](03-DDD-CONFORMANCE-SERVER.md)); a
`status` column without a matching enum fails the schema test.

**Effort.** L per aggregate (1–2 d each); sequence by blast radius: Delivery → Layout → Tenant → Run.

---

## RC-4 — Two-store writes with no relay

**Mechanism.** "Accepted" and "will be attempted" are two facts written non-atomically (DB row, then
`queue.add`; or state, then `eventBus.publish`). A crash between them loses the second fact silently, and
nothing reconciles. Conversely, a retry can duplicate the first.

**Missing invariant.** Either the state change and the intent-to-act commit together (outbox), or the queue
is the system of record.

**Instances.** `SRV-CM-03` (deliveries, webhooks, provider events: a `queued` row that never sends, and
`retryDelivery` refuses non-`failed` rows so it is not operator-recoverable), `SRV-C-03` (event bus:
17 of 34 publishes are `void`; no durable record), `SRV-EX-03` (replay mints a second child run and a
second set of sends), `VER-02` (irreversible provider effect before commit), `SRV-CM-09` (schedules with
no run lease → duplicate execution across replicas).

**The one fix.** Transactional outbox: `outbox(id, topic, payload, created_at, published_at)` written in the
same transaction as the aggregate change; one relay per process publishes and marks; consumers dedupe on
`outbox.id`. For BullMQ specifically: enqueue *from* the relay, never from the request handler. Add a
reconciler that reports rows stuck in `queued` beyond N seconds — that is the operational safety net.

**OSS precedent.** MassTransit and Wolverine transactional outbox; Medusa's event bus with subscribers
after commit; Django `transaction.on_commit`. The invariant is always the same sentence: *an intent to act
does not exist unless the state change committed.*

**Gate.** A test that kills the process between commit and enqueue (or an injectable failing relay) and
asserts the reconciler repairs it; a metric for oldest-unpublished outbox row.

**Effort.** M–L (3–5 d) for the primitive + converting notifications (worst instance); S per additional
publisher.

---

## RC-5 — The read path recomputes from the write model, and does work on GET

**Mechanism.** There is no read model and no cache. Every storefront render re-queries normalized tables
(9–13 round trips), re-evaluates flags and audiences, and **writes telemetry inline** before responding.
The one cache that exists is attached to a service instance and bypassed by 4 of its 5 readers.

**Missing invariant.** A GET is side-effect free and bounded; a hot read path is O(1) round trips against a
materialized projection.

**Instances.** `SRV-CX-04` (edge: ~9–13 SQL round trips per render, 0 caches, 0 cache headers),
`SRV-CX-05` (the storefront GET inserts `flag_evaluations` + experience decision + Redis publish),
`SRV-CX-07` (N+1 in ref resolution), `SRV-CX-08` (tenant-settings cache bypassed by 4 of 5 readers),
`SRV-DO-02` (analytics awaited on serving paths; a ClickHouse outage fails user actions), `SRV-CX-06`
(unbounded org-less DELETE per personalized view), `WRK-*` (origin fan-out per request),
`CLI-06` (client has 6 state truths, two writers).

**The one fix.** A `RenderModel` projection keyed `(orgId, environment, audienceVariantHash, locale, route)`,
built by a projector on document/flag/audience events, stored in Postgres (or KV at the edge) with a
version stamp; the read path becomes one lookup + one asset manifest. Telemetry moves to the existing queue.
GET-writes are forbidden by test.

**OSS precedent.** Shopify's storefront renderer + section cache; Ghost's content API with a rendered
cache; Next.js ISR/`unstable_cache` with tag-based revalidation; Medusa's index module (a read model for
search). The transferable design: *project, then serve; never join at request time.*

**Gate.** A query-count budget test on the edge read path (e.g. `SELECT` count ≤ 3 per render, asserted with
a counting adapter); a test that a GET performs no INSERT/UPDATE/DELETE.

**Effort.** L (1–2 weeks) but the highest leverage for latency and for the "10× traffic" question.

---

## RC-6 — Effects have no deadline, cancellation, or ledger

**Mechanism.** Retry, timeout and idempotency are hand-rolled per call site. A timeout is a `Promise.race`
that resolves the *wrapper* while the work keeps running; a lease then hands the same run to a second
worker. Provider HTTP calls have no `AbortSignal`. There is no effect ledger, so replay safety depends on
each executor's conventions.

**Missing invariant.** Every effect is (a) bounded by a deadline propagated to the transport, (b)
cancellable, and (c) recorded in a ledger keyed by `(runId, stepId, effectId)` so a replay cannot duplicate
it.

**Instances.** `SRV-EX-04` (`withTimeout` never aborts; "timed out" advance keeps firing effects while
`reclaimExpiredLeases` runs a second worker), `SRV-EX-03` (no effect ledger; child-run creation on replay),
`SRV-EX-05` (cancel is a status write), `SRV-EX-06` (11 queue retry declarations + 3 hand-rolled loops),
`SRV-CM-06` (9 provider calls, 0 `AbortSignal`, no idempotency key, under a 30 s lock),
`SRV-CM-04` (per-provider webhook semantics disagree).

**The one fix.** One `Runner`:

```
run = { id, definition, state, attempts, deadline, cancellationToken }
step(stepId, { effect, retryPolicy, deadlineMs })  // records intent, executes, records outcome
```

with an `AbortController` per run, `deadline` propagated to `fetch`, and `effectLedger(runId, stepId)` as
the dedupe key. Everything else (workflows, machines, agent, eval, notifications outbound) becomes a driver
over it.

**OSS precedent.** Temporal (workflow vs activity, deterministic replay, heartbeat/timeout per activity),
Inngest (`step.run` memoization — the closest match to this codebase's shape), Restate, Trigger.dev v3.
Inngest is the right reference: it is the "durable steps without a workflow DSL" model that
`workflows/runner.ts` is already reaching for.

**Gate.** Replay test: execute a run, kill after step N, resume, assert each effect fired exactly once (a
fake effect that records calls); an `AbortSignal` assertion in the provider contract test.

**Effort.** L (1–2 weeks). Do after RC-4, because the outbox and the ledger are the same idea at two layers.

---

## RC-7 — There is no contract home; HTTP shapes are re-declared on each side

**Mechanism.** The server declares request/response shapes inline in route files (76 `z.object(` in server,
mostly local), the client re-declares what it expects (31 hand-declared payload types; 170 fetch sites),
and `@noname/contracts` — created for exactly this — holds **one** endpoint's schema (the edge response),
imported by one server file and one client file. **~300 route registrations, 1 contract.** (The first
draft of this audit said 509; that count included unrelated `.get(`/`.delete(` calls. A strict
`routes.<method>(` count is 278 non-test, a broader count 297 — the exact figure does not change the
finding, but the measurement is stated so it can be reproduced.)

**Missing invariant.** A shape that crosses HTTP is declared once, as a schema, and both sides import it;
drift fails a test.

**Instances.** `CON-*` (contracts package), `CLI-09` (31 hand-declared payload types, 7 of 14 sampled
already drift), `CAT-02` (catalogue schemas are not the source of the prop types; 21 hand-written
declarations for 63 components, with real drift), `DOC-03` (union re-enumerated), `SRV-CX-12` (edge port
types re-exported by hand), `EXT-04` (manifest shape known in 3 places).

**The one fix.** Per-domain contract modules:

```ts
// contracts/src/audiences.ts
export const audienceDefinition = z.object({...});
export type AudienceDefinition = z.infer<typeof audienceDefinition>;
export const route = { method: "PUT", path: "/api/audiences/:orgId/definitions/:key", body: audienceDefinition, response: ... };
```

Server validates with it; client imports the type and (optionally) the validator for optimistic UI. Adopt
one domain per PR — the cleanest first (flags evaluate or audiences definitions), never a big-bang. No
codegen: `z.infer` already is the generation; add `zod-to-openapi` only when a non-TS consumer appears
(the reasoning in [RFC-CLEANUP-001](../RFC-CLEANUP-001-DUPLICATES.md) §9 is correct).

**OSS precedent.** tRPC (router types as the contract), ts-rest / oRPC (route descriptors shared by client
and server), Fastify + `fastify-type-provider-zod`, GraphQL codegen. The transferable rule: **the route
descriptor and the schema are the same object.**

**Gate.** A contract test per domain: server response parsed by the schema in a route test; a repo rule
that `fetch(` in the client may only appear in `lib/api.ts` and must reference an imported contract type.

**Effort.** M (incremental, 0.5–1 d per domain). Highest-value first: edge (done), flags, audiences,
documents, notifications.

---

## RC-8 — Composition is a hand-written function over untyped bags and module singletons

**Mechanism.** A domain factory returns an untyped bag (`{service, storage, routes, worker, relay}`) with no
declared dependencies, lifecycle or route prefix. Only a hand-written function can order, mount and start
them, so every ordering decision, missing port operation and cross-domain effect lands in one 851-line
`createApp`. Composition state is 14 module-scope `let`s with 9 setters, so graph order is expressed by
import order and caller discipline.

**Missing invariant.** A domain declares its name, route prefix, dependencies and lifecycle; the root only
registers domains.

**Instances.** `SRV-C-01` (god module: 26 domains, 30 mounts, 39 factories, plus a ZITADEL `fetch` and
`db.delete` on two other domains' tables), `SRV-C-06` (14 `let`, 9 setters, late-bound seams),
`SRV-C-07` (`shared/**` imports 7 domain modules upward), `SRV-C-02` (event bus delivers locally *and* fans
out → once per replica), `CLI-01/04/05` (client: a 29-entry route table is the real composition root; a
106-line `core ⇄ admin` cycle), `EXT-03` (extension enable is one array write; nothing wires the rest).

**The one fix.**

```ts
export const audiencesDomain = defineDomain({
  name: "audiences",
  prefix: "/api/audiences",
  deps: { db, documents: documentsReader, events },
  create(deps) { ... },
  start(ctx) {},   // workers, relays
  stop() {},
});
```

The root builds a registry, topologically sorts by `deps`, mounts by `prefix`, and starts/stops by phase.
No module-scope mutable state: everything the domain needs arrives in `deps` (a test can pass fakes).

**OSS precedent.** Medusa v2's module registration + `medusa-config`; NestJS modules with `imports`/
`providers` (the DI graph is the composition); Fastify plugin encapsulation (`fastify-plugin` boundaries);
Spring Boot auto-configuration. Reject a generic DI container here: the value is the *declared dependency
list*, not the resolution mechanism.

**Gate.** An architecture test: `bootstrap.ts` has no `fetch(`, no `db.*`, no `process.env`, and no route
string; each domain's `defineDomain` compiles only if `deps` are satisfied (TS does this for free).

**Effort.** L (1–2 weeks) but mechanical; can be done domain by domain (the first three prove the shape:
flags, audiences, documents).

---

## RC-9 — Failure semantics are decided at the call site

**Mechanism.** 123 plain `throw new Error(` coexist with a six-class taxonomy
(`DomainError` + `NotFoundError`, `ValidationError`, `UnauthorizedError`, `ConflictError`,
`ServiceUnavailableError`, `StorageError` in `shared/domain-error.ts`); the HTTP mapper has a universal 500
fallback, so an unclassified throw is invisible. **336 of 431 catch blocks** in the
workspace neither rethrow nor log (measured with brace matching; many are legitimate best-effort telemetry,
but 137 of them are in the server). Upstream provider text is returned to clients.

**Missing invariant.** A closed error taxonomy with an exhaustiveness check, and "no silent catch" as a
mechanical rule.

**Instances.** `SRV-C-05` (123 plain Errors; 160/176 catch blocks in `domains/` silent), `SRV-ID-09`
(ZITADEL error text becomes the client-facing message), `BSDK-*` (16 silent catches, some justified),
`SRV-DO-11`, `SRV-CM-05`.

**The one fix.** A discriminated error union (`DomainError` kinds, each with a code + HTTP mapping), a
mapper with a `default: never` exhaustiveness check (so a new kind fails compilation until classified), and
a lint rule banning `catch {}` / `catch (e) {}` without `throw`/`log` (allow an explicit
`// best-effort: <reason>` marker). Upstream errors are translated at the adapter boundary into domain
kinds, never forwarded.

**OSS precedent.** Rust's `Result` + `thiserror` (compile-time exhaustiveness), Effect-TS's tagged errors,
Go's `errors.Is`/`As` with `%w` wrapping, NestJS exception filters (one mapping layer). The transferable
rule: **a caught error is either handled, translated, or rethrown — never dropped.**

**Gate.** lint rule + the exhaustiveness `never` + a test that the error mapper covers every `kind`.

**Effort.** S–M (1–2 d for the taxonomy + lint; incremental migration of 123 throws).

---

## RC-10 — Configuration resolves to a silent default instead of refusing to start

**Mechanism.** 128 distinct environment variables are read at 232 sites in 81 files; a missing one is
handled locally, usually by falling back to something functional. The worst form is a **literal secret
fallback**: `PREVIEW_SESSION_SECRET ?? AUTH_SECRET ?? "dev-preview-session-secret-do-not-use-in-production"`
(`preview/token.ts:24`) and the same shape in `reports/token.ts:23`. Neither variable appears in
`.env.example`, so a deployment that follows the example runs with the published secret.

**Missing invariant.** Config is parsed once, at boot, against a schema; production fails to start if a
required secret is absent; no secret has a literal default.

**Instances.** `SRV-CX-01` (preview cookie forgery for any org — S1), `SRV-DO-*`/reports (same fallback,
forged download links), `SRV-CM-01` (webhook verification skipped when the secret is unset), `SRV-ID-03`
(`WORKER_SERVER_SECRET` unset → header identity accepted), `SRV-CM-08` (config read through ad-hoc casts by
3 modules), `SRV-C-01` (8 `process.env` sites in the composition root).

**The one fix.** One `config.ts` with a zod schema per environment (dev/test/prod), parsed at import, typed
export; `secret(name)` returns a value or throws at boot; `.env.example` generated from the schema. For
secrets that *may* be absent in dev, the schema models a tagged union (`{mode: "dev", ...} | {mode: "prod",
secret: string}`) so production cannot compile into the dev branch.

**OSS precedent.** Zod-validated env in t3-env, NestJS `ConfigModule` with Joi validation, Rails
credentials + `fetch` raising on missing keys, Kubernetes `required` env refs. The rule: **a missing
production secret is a startup error, not a degraded mode.**

**Gate.** Boot test in `NODE_ENV=production` with the example env: must fail; a repo check that no
`process.env.X ?? "<literal>"` matches a secret-shaped name.

**Effort.** S (0.5 d) — this is the cheapest S1 in the audit. Do it with RC-1.

---

## RC-11 — Schema evolution has no owner and no rules

**Mechanism.** 65 tables live in 21 schema modules, three disagreeing lists (drizzle config, `drizzle.ts`
registry, migration journal), one journal with 29 migrations and no expand/contract convention; a migration
classifier exists but only runs for release artifacts and files every `ALTER TABLE` as "expand".
`drizzle.config.ts` names a file that does not exist (`webhooks/inbound-schema.ts`) and `drizzle-kit check`
still passes.

**Missing invariant.** One generated schema index; every migration is classified (expand/contract) and
reviewed against rules (no `NOT NULL` without default on a populated table, no table rewrite without
`CONCURRENTLY`, index additions paired with the query that needs them).

**Instances.** `SRV-DO-06` (three lists; one dangling path), `SRV-DO-07` (0009 adds `NOT NULL` without
default; 0026 drops/recreates unique indexes on `documents`; 18 owners, one journal), `SRV-DO-10` (index
per column, not per query; 6 tenant tables without an `org_id`-leading index), `DOC-01` (no schema version
on content types).

**The one fix.** Generate the schema list (`drizzle.config.ts` imports a generated index), add a migration
linter in CI (rules above, `CONCURRENTLY` for indexes on tables > N rows), and require the query that
justifies each new index in the migration's comment. The existing classifier becomes a required check for
every migration, not only release artifacts.

**OSS precedent.** Rails' strong_migrations (bans unsafe DDL with actionable messages), GitHub's
`gh-ost`/pt-osc for online changes, Django's `SeparateDatabaseAndState`/`RunPython` with a
backwards step. strong_migrations is the closest fit: a linter, not a process.

**Gate.** `pnpm migrations:lint` in CI; a schema test that every `org_id`-bearing table has an index
leading on it.

**Effort.** M (2 d) for the linter + fixing the three lists; the risky migrations are separate.

---

## RC-12 — Nothing is enforced by a machine

**Mechanism.** There is **no CI** (`.github/` does not exist), so `pnpm verify` is a suggestion. Biome
disables the three rules that would catch the most common defects here (`noExplicitAny`, `noConsole`,
`noNonNullAssertion` are `off`), and the architecture rules the repo documents (in comments and skills) have
no test. The result is 77 `as unknown as` casts, 336 silent catches, 202 `console.*` calls, and every
layering rule in this audit drifting.

**Missing invariant.** A pull request that violates a stated rule fails a check, not a review comment.

**Instances.** `SRV-C-12` (the audit's own first encoding count was wrong because nothing validates
measurements), `CLI-07` (vitest config cannot see `packages/client/src` — 0 tests in core/auth/platform),
`VER-09`/`CAT-*` (structural rules asserted only for one surface), and the *absence* of gates in every
package doc's §5.

**The one fix.** In order of payoff:

1. CI: `pnpm check && pnpm -r typecheck && pnpm test` on every PR (the commands already exist);
2. fix `vitest.config.ts` to include client tests (`packages/**/*.test.ts` already does; the *client has no
   tests* — so add the first ones from `CLI-07`'s plan);
3. turn on `noExplicitAny` as `error` for new files (or `warn` + a ratchet count), `noConsole` as `warn`
   outside `shared/observability`, `noNonNullAssertion` as `warn`;
4. add the architecture tests named in each package doc's §5 — five files, ~120 lines, and they fail today;
5. a "measurement test": any doc claim of the form "N of M" must be reproducible by a script in
   `scripts/audit/`, so numbers do not rot (this audit had one false count from a terminal artifact).

**OSS precedent.** Every mature monorepo: Nx's module-boundary lint, Bazel's visibility, Rust's
`deny(warnings)` in CI, Kubernetes' `verify-*` scripts run by Prow. The rule: **a convention that is not in
CI does not exist.**

**Gate.** A PR that deletes a test or adds `catch {}` must fail. Start with CI existing at all.

**Effort.** S (0.5 d for CI) + S per architecture test. This is the multiplier on every other fix.

---

## What is *not* a systemic root cause (checked)

- **Hono, Drizzle, XState, Zod, BullMQ** are not the problem; the findings are about how they are used.
- **Microservices** are not the fix. This is a modular monolith with an anemic model; the fixes above are
  in-process boundaries (module contracts, aggregate writers), not network ones.
- **File length.** Several large files are pure and healthy (`spec-utils.ts` 511 lines, `field-controls.tsx`
  486). The signal is *state count × responsibility count*, not lines.
- **The `domains/` folder structure** is a genuine strength; nothing here argues for replacing it.
