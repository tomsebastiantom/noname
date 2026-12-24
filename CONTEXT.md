# CONTEXT.md — vocabulary

A glossary, not a spec. Four words decide most arguments in this repo; the classification
table says which domains are allowed to stay dumb. Evidence is code paths, read at
2026-11-27; anything I could not confirm says **not verified**.

## Terms

### org

**The tenant of record — the billing and authorization boundary.** Every stored row and every port
method is scoped by it.

- **Not:** a person, a user, a login, a site. An org can exist before it has any site configured.
- **Where:** `org` is a request variable set by the edge and required by the API
  (`packages/server/src/shared/org.ts:11,47,125`); the directory row is keyed by it
  (`packages/server/src/domains/tenant-registry/schema.ts:21-22`); storage methods take it as their
  first argument so tenancy is enforced in SQL rather than by convention
  (`packages/server/src/domains/documents/ports.ts:404-413`).
- **Identifier:** `orgId` in TypeScript, `org_id` in Postgres. Measured 2026-11-27: the token
  `orgId` occurs **4,720** times in `packages/server/src` and **87** times in `packages/client/src`.
  The token `tenantId` occurs **0** times anywhere under `packages/` (ripgrep, no matches). The
  earlier audit figure of ~422 was a narrower scope, not a different conclusion.

### site

**The public identity — a slug that becomes a hostname and serves the published surface.**
`{slug}.localhost:5173` in dev (`packages/client/src/auth/org.ts:9`).

- **Not:** the org. One org owns its site; the site is how the public reaches it. The platform
  console is not a tenant and not a customer site — the reserved slug `platform` resolves straight
  from `PLATFORM_ORG_ID` (`packages/server/src/shared/site-id.ts:13,33-34`).
- **Where:** the slug lives on the org's settings document, resolved through
  `findOrgIdByStoreSlug` / `resolveStoreSlug` (`packages/server/src/domains/documents/ports.ts:372,495`);
  the resolution helper is `packages/server/src/shared/site-id.ts:25-38`; the edge route is
  `/schema/:siteId` (`packages/server/src/domains/edge/http/api.ts:17-19`); the public route is
  `/api/tenants/resolve/:slug` (`packages/server/src/domains/tenant/routes/resolve.ts:7`).
- **Identifier:** `siteId` at the edge boundary and in `resolveStoreSlug(slug)`; **`slug`** almost
  everywhere else, and `store` in client code (`storeSlug`, storefront). "Site" is the word this
  document adopts; the code has not caught up — treat `siteId`, `slug` and `storeSlug` as one thing.

### publishing

**The manifest/bundle pipeline: what versions the client bundle a site loads, and where it is served
from.** It is `packages/server/src/domains/tenant` today.

- **Not:** tenant provisioning, and not the tenant record. Those are `tenant-registry`.
- **Where:** `packages/server/src/domains/tenant/index.ts` builds the build-status store, the R2 bundle
  storage, the routes and the catalog build worker. The manifest is **composed, never stored**: the
  types are `TenantManifest`/`TenantBootstrap` in `packages/server/src/domains/tenant/ports.ts`, the
  composition is `tenant/service.ts:getManifest` (release pointer + tenant settings), and the public
  read is `GET /api/tenants/:id/bootstrap` (`tenant/routes/bootstrap.ts`, mounted at
  `bootstrap.ts:692`). See `docs/2026-11-28/BOOTSTRAP-AND-MANIFEST.md`.
- **Identifier:** `orgId` (the manifest is per org) and `buildId`.
- **The name is historical.** The directory is called `tenant` because it was written when "tenant"
  meant both things; it is not the tenant record. The rename to `domains/publishing` is decided and
  **pending** — see the last section.

### editor / preview

Two different mechanisms, often confused; both are real in the code, so both are stated.

- **editor** — the in-browser visual layout editor in `packages/client/src/editor/`. It edits a layout
  document's spec and renders a derived `previewSpec` for the canvas
  (`packages/client/src/editor/hooks/use-edit-page-orchestration.ts:78`,
  `packages/client/src/editor/components/shell/VisualEditorShell.tsx:120-127`). It is **not** a server
  domain — there is no `packages/server/src/domains/editor`.
- **preview** — two things, both "a draft view nobody else sees":
  1. a **content environment**: documents carry `environment: "preview"` next to `live`, and a
     snapshot is copied into it, then promoted (`publishToPreview` / `promoteSnapshot`,
     `packages/server/src/domains/documents/ports.ts:388-394`);
  2. a **session**: `packages/server/src/domains/preview/http/routes.ts:30` mints a signed, httpOnly cookie
     scoped to one org (and optionally one snapshot) that switches the visitor's environment
     (`packages/server/src/domains/preview/http/routes.ts:40-63`).
  **Not** a second deployment, and not a permission: the preview cookie adds no access, and the admin
  preview path still requires `TENANT_MANAGE` (`packages/server/src/domains/edge/http/api.ts:22-30`).

### state machine

**The kind of stateful thing — a cart, an order — and its current definition (`cart`).** Table
`state_machines`. The word comes from AWS Step Functions, XState and SCXML.

- **Not:** a workflow document. A machine cannot be executed; it is the artifact checkable *as a
  whole* — every event has a target, no two constructs slug to one document name, no `final: true`
  state keeps outgoing edges, a startable version exists.
- **Where:** the store is `packages/server/src/domains/runtime` (schema `state_machines`); the
  definition JSON is owned by the vertical (`packages/verticals/src/commerce`, the state-machine catalogue).
- **Identifier:** `StateMachineDefinition`, `stateMachines`. The retired spellings and the rationale are in
  `docs/2026-12-11/RFC-WORKFLOW-008-PUBLISH-COMPILE.md` §1; this file states the current vocabulary.

### state machine version

**One immutable version of a state machine's definition.** Table `state_machine_versions`. The
AWS state-machine-version / Camunda process-definition-version idea.

- **Not:** the live state. A new instance pins the highest version whose documents are **all
  published** (the start pin, `packages/server/src/domains/runtime/start-pin.ts`).
- **Identifier:** `stateMachineVersions`, `createStateMachineVersionReader`.

### state machine instance

**One live cart.** Table `state_machine_instances`. Camunda's "process instance" — durable, unlike
AWS "execution".

- **Not:** a workflow run. The instance owns `currentState`/`context`/`revision` (compare-and-swap);
  the run is one document execution that computed a transition on it.
- **Identifier:** `stateMachineInstances`; the column is `state_machine` and the wire field is `stateMachine`.
  One persisted spelling stays: the provider-correlation keys `aggregateInstanceId`/`aggregate_instance_id`, which are
  written into payment metadata by an external provider and are not this repository's vocabulary.

### transition

**One move: one event accepted, `fromState` → `toState`.** Table `state_machine_transitions`; the
word Camunda's history tables use.

- **Where:** append-only, written inside the state change's transaction; the relay publishes it and
  the post-commit projection hook runs after it. It is authoritative for "the state changed".
- **Identifier:** `stateMachineTransitions`.

### workflow document

**What the engine executes.** Table `workflow_documents`, one document per (name, version) with its
own `status`, author and publish time (`draft → published → retired`, RFC-WORKFLOW-005). The words are
Temporal's "workflow definition" and n8n's "workflow".

- **Not:** a state machine. A document is the artifact that can be executed, versioned, published and
  attributed; publishing a state machine version compiles its documents.
- **Identifier:** `WorkflowDocument*`, `workflowDocumentsDtoSchema`, table `workflow_documents`.

### compile

**The step that turns a state machine version into that version's workflow documents — one document per event.** Same
shape as a compiler: the state machine is the declaration, the documents are the executables.

- **Where:** `domains/workflows/compile-*.ts`, called by the runtime's publish path. There is **no** command, script or CLI
  for it; a second publish reports `reuse` for everything already compiled.
- **Not:** "translate" — that word also names the unrelated **guard translation** (`guard-translations.ts`), where a guard
  name becomes an expression.
- **Not:** a data migration. It is part of publishing, and it is the only thing that can create workflow documents from a
  state machine.

### workflow run

**One execution of a workflow document.** Table `workflow_runs` (unchanged). n8n calls it an
"execution", Temporal a "workflow execution".

- **Not:** the state change. `workflow_runs` is authoritative for "an attempt was made";
  `state_machine_transitions` is authoritative for "the state changed".

**`publish` (a document) is not `publishing` (the bundle pipeline).** Publishing a document takes it
`draft → published → retired`; *publishing* above is the manifest/bundle pipeline that ships the
client bundle a site loads.

## Naming rule

New code says **`org`**, never `tenant`.

- A field, parameter, column, table, event or URL segment added from now on uses `org` / `orgId` /
  `org_id`.
- The only exception is a name that belongs to an external system — a provider's own field, credential
  or connection record. Those keep their own spelling **and are translated at the adapter boundary**,
  never carried inward. The existing boundary is
  `packages/server/src/domains/integrations/provider-events.ts`, which normalises provider payloads to
  `NormalizedProviderEvent` (`packages/server/src/domains/integrations/index.ts:25-29`).
- Do not introduce `tenantId`. There is none in the codebase today; keep it that way.
- The one new `tenant` spelling is the **value** `funding = "tenant"` (who pays: the org's own BYOK key, as
  opposed to `"platform"`), used in `llm_credentials`, `llm_usage`, `agent_tasks.funding` and the LLM
  contracts/DTOs. It is a payer value, not a column/table/field name; every id and scope field added with
  it is still `org_id` / `orgId` (`org_policy`, `platform_org_policy`, `org_member_policy`).
- Legacy names are tolerated where they already exist: the `tenant_settings` document type, the
  `tenant_directory` table and the `domains/tenant` directory. Tolerated means *not renamed in a
  drive-by*; the directory rename is tracked below.

## Domain classification

One row per directory under `packages/server/src/domains` — the same 27 the plan counts, verified by
`Get-ChildItem packages/server/src/domains -Directory | Measure-Object` → **27**. `packages/server/src/shared`
is a sibling of `domains/`, not a 28th domain.

Kind is about the business, not the code size: **Core** is what a customer would notice missing,
**Supporting** is necessary but not differentiating, **Generic** is infrastructure any product needs.
"Transaction script" is a legal and expected answer; 24 of these 27 are scripts today and are meant to
stay that way.

| domain | kind | why | aggregate? | note |
|---|---|---|---|---|
| `agent` | Supporting | queues LLM agent tasks and holds the agent registry | no | Has `entity.ts` (`AgentTask`), but transitions are unguarded — `complete()` runs from any status (`agent/entity.ts:74-85`), so the entity is an event recorder, not a boundary. |
| `ai-generation` | Generic | generation pipelines and targets, no routes of its own | no | Injected as an `AIPipeline` port into `agent` (`ai-generation/index.ts:13-22`). Its provider adapter calls the `llm` runtime (`providers.ts`: no env key, no env base URL, no model constant; the mock is an explicit test double). |
| `analytics` | Generic | event sink and query surface over ClickHouse | no | ClickHouse is a sink on purpose; boot proceeds without it (`analytics/index.ts:13-15`). |
| `attestation` | Supporting | append-only hash-chained release attestations | no | The chain (`payloadDigest`/`previousDigest`, `attestation/ports.ts:12-13`) is the only rule; appends only, no state to guard. |
| `audiences` | **Core** | decides who a visitor is and which experience they get | **yes** | Invariant: one active definition version per audience key — activation only from `draft` (`audiences/service.ts:83`), and each decision pins the version it used (`audiences/service.ts:155`). |
| `auth` | Supporting | login and permission guards over an external identity provider | no | The identity store is Zitadel (`adapters/zitadel/`); what is local is the permission mapping, not user state. |
| `capabilities` | Generic | registry, policy and idempotency for extension commands | no | Registry plus an idempotency store; owns no persisted business state (`capabilities/registry.ts`, `capabilities/idempotency.ts`). |
| `collab` | Generic | in-process Yjs rooms for live layout and rich-text editing | no | Single-replica by design; a shared sync is explicitly deferred (`collab/index.ts:21`). |
| `documents` | **Core** | the content, layouts, assets, pages and settings the product edits and renders | **yes** | Invariant: a published entry must not be edited in place. `ContentDocument.update()` replaces `data` with no status check (`documents/entity.ts:32-36`); only `LayoutDocument.publish()` guards anything (`documents/entity.ts:118-121`). This is the gap B4 closes. |
| `edge` | Generic | resolves one request: layout + audience match + flags + analytics | no | Pure orchestration over other domains' ports; holds no state (`edge/index.ts:14-22`). |
| `eval` | Supporting | runs quality checks and records a gate decision as evidence | no | Its gate sink writes one `platform.eval.run` evidence record per decision (`eval/gate.ts:4-10`, `recordGateDecision`); `release/verdict.ts:9` reads those records to derive eligibility. Eval never decides; release never re-runs checks. |
| `evidence` | Supporting | append-only audit log: records, links, activities | no | Append-only by construction — nothing to guard, nothing to transition. |
| `flags` | Supporting | flag definitions and evaluation | no | Has `flags/entity.ts`, but the aggregate is not enforced; the plan's four do not include it. |
| `forms` | Supporting | form definitions plus submissions with a published version pin | no | A publish already freezes a snapshot (`FormSnapshot`, `forms/index.ts:17`), so the freeze is a script rule today; the plan does not argue it as an aggregate. |
| `integrations` | Generic | provider adapters (OAuth, comms) and their event receipts | no | Normalises provider payloads at the edge of the domain (`integrations/provider-events.ts`); no domain rules. LLM moved to `domains/llm`; the legacy tenant `/api/integrations/:orgId/llm` route, `integrations` LLM slice and `tenant_settings.integrations.llm` were deleted with the new `AI & LLM` / `Platform LLM` UI (L4), so `integrations` is comms/OAuth/webhooks again. |
| `llm` | Supporting | the model-access layer: providers/credentials/models, Vault paths, policy → effective limits/allowlists/defaults, usage ledger and the model-call runtime (gateway/transport) shared by `agent` and `ai-generation` | no | Leaf domain: no import of `agent`/`ai-generation`/`run-tree`/`secrets`/`integrations`/`documents` (`domains/llm/boundary.test.ts`). Secrets are Vault-only in `llm/adapters/vault.ts` (no env key/base URL); policy is pure (`policy.ts`/`selection.ts`/`limits.ts`) and the gateway takes a structured `{providerId, modelId}` plus an ordered credential-resolver port. `llm` is the single authority for limits/defaults/allowlists; `run-tree`/`redis-limiter` stay enforcement mechanisms. Not an aggregate: rows + policy resolution, no life-cycle invariant beyond credential status transitions. |
| `runtime` | Supporting | the instance store (rows + CAS) and the orchestrator around commerce's transitions | no | **No transition computer lives here since L31**: composition injects `createDocumentTransitionComputer`, so a transition executes the instance's pinned published workflow document; the guard a transition evaluates is a condition in that document (the old `registerGuard` registry is deleted), and state lives in rows, not in a root. |
| `notifications` | Supporting | message, delivery, consent, digest and broadcast plumbing | no | Kept a script here per the plan's four. The code audit argues a `Delivery` aggregate is needed (`SRV-CM-02`); that is a disagreement recorded, not a decision taken. |
| `preview` | Generic | mints and reads the signed preview cookie | no | Three modules, one concern (`preview/token.ts`, `preview/http/routes.ts`); no persistence. |
| `release` | Supporting | release artifacts, channels, environments, pointers, retention | no | State is a closed union and promotion goes through the pointer service; the plan does not argue an aggregate for it. |
| `reports` | Generic | dataset registry and export to object storage | no | A dataset is a query plus a writer (`reports/datasets.ts`, `reports/storage.ts`). |
| `schedules` | Generic | cron definitions in code, run state in the database | no | Explicitly allowed to stay a script; handlers are injected so it need not import the domains it runs (`schedules/index.ts:15-29`). |
| `secrets` | Generic | Vault/env secret store for non-LLM secrets (comms, webhooks, auth-provider clients) | no | Explicitly allowed to stay a script; a store with a policy, no lifecycle of its own. The LLM key slice (`resolveLlmApiKey`/`resolveLLMProvider`, LLM cache, `openai_api_key`/`anthropic_api_key` env entries) was removed in the LLM RFC; LLM credentials are Vault-only in `domains/llm`. |
| `tenant` | Supporting | builds and serves the catalog manifest and client bundle | no | This is **publishing**; the directory name is historical. Rename pending — see below. |
| `tenant-registry` | Supporting | the org directory: slug, lifecycle status, provisioning state, selectability | no | Today's script. `tenant-registry/schema.ts:19-39` records that `status` needs one owner; the audit (`SRV-ID-06`) argues for a `Tenant` aggregate — not in the plan's four, so not claimed here. |
| `webhooks` | Generic | inbound receipts, outbound subscriptions, delivery retries | no | Transport with retries; no invariant beyond "deliver once, eventually". |
| `workflows` | **Core** | user-authored automations: definition → run → step advance | **yes** | Invariant: a run pins its definition version and only advances while it owns the claim; only `waiting` runs are scanned (`workflows/ports.ts:3`, `workflows/runner.ts:21-32`). |

**27 of 27 domains classified** — 3 Core (`audiences`, `documents`, `workflows`), 13 Supporting
(`agent`, `attestation`, `auth`, `eval`, `evidence`, `flags`, `forms`, `llm`, `runtime`, `notifications`,
`release`, `tenant`, `tenant-registry`), 11 Generic (`ai-generation`, `analytics`, `capabilities`,
`collab`, `edge`, `integrations`, `preview`, `reports`, `schedules`, `secrets`, `webhooks`).

### The fourth aggregate candidate has no row

The plan names four domains as proven to need a real aggregate: `documents`, `audiences`, `orders`,
`workflows`. Three are directories above. **`orders` is not one**: there is no
`packages/server/src/domains/orders`, and no `orders` directory anywhere in the workspace outside
`node_modules`. What exists is an order **projection** —
`createCommerceOrderProjector` in `packages/verticals/src/commerce/order-projection.ts:80`, which
composes evidence records into a read model, plus `money.ts` helpers beside it. Order *commands* are
capability names (`commerce.orders.search`, `commerce.orders.cancel` — see
`packages/server/src/domains/capabilities/routes.test.ts:259-275`). So orders is a commerce concern in
`packages/verticals`, not a server domain; if B4 models it, that is where it lands. Whether the plan
intends `packages/verticals` to grow that aggregate is **not verified** — the plan's wording does not
say.

## Pending: `domains/tenant` → `domains/publishing`

Decided, deliberately not done in this pass.

**What changes**

- The directory: `packages/server/src/domains/tenant` → `packages/server/src/domains/publishing`
  (15 non-test modules, 3 test files, ~913 lines).
- The symbols it owns: `createTenantDomain` → `createPublishingDomain`, and the `Tenant*` names inside
  it (`TenantCatalogService`, `createTenantCatalogService`, `createTenantRoutes`,
  `TenantDomainDeps`, `TenantRouteDeps`).
- Every import of `domains/tenant`: the composition root is the first
  (`packages/server/src/bootstrap.ts:79,688`), and the mount at `bootstrap.ts:692` decides whether the
  public path `/api/tenants/:id/bootstrap` also changes. **Not verified** whether the plan wants the URL
  to change; renaming the directory does not require renaming the route.
- Manifest references stay, only the module path moves: `TenantManifest`/`TenantBootstrap` and
  `CatalogManifestRemote` (`tenant/ports.ts`), `build-store`, `r2`, `bundler`, and
  `routes/{bootstrap,components,publishable-key,resolve}.ts`.

**What does not change**

- `org_id` / `orgId` — the manifest is still cached per org, and `siteId` still resolves to an org
  before the manifest is read (`shared/site-id.ts:25-38`).
- The manifest shape, the publishable-key rotation, and `startCatalogBuildWorker` → `bundleCatalog`
  (`tenant/worker.ts:14,39`).
- Note: the brief for this pass says "`buildCatalog`/manifest references". There is **no `buildCatalog`
  symbol** in the repo (ripgrep: no matches under `packages/`); the build entry point is
  `startCatalogBuildWorker`.

**Why not now.** It is one mechanical diff spread across the server and the composition root — every
path segment, import and factory name, with no behaviour to reason about. B3 is already rewriting
import paths and domain boundaries; doing this first means reading the same diff twice, and a rename
that lands alone makes the B3 review noisier than it needs to be.

**Gate for doing it.** (1) typecheck clean across the workspace; (2) the `domains/tenant` tests green —
`service.test.ts`, `adapters/bundler.test.ts`, `adapters/redis-manifest-store.test.ts`; (3) no
`domains/tenant` path left in any import (`grep -r "domains/tenant" packages` returns nothing) and no
`createTenantDomain` left anywhere.
