> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Platform evaluation — 2026-11-25

**Scope:** the whole platform as built — UI, backend workflows, RFC fidelity, data/analytics, SDK and extensibility,
agent layer and human supervision, commerce readiness.
**Mode:** read-only code-grounded review. No source file was modified; the only writes are this report and its eight parts.
**Baseline at review time:** `HEAD` = `5e6835a`; full suite **1,479 tests passed / 13 skipped / 0 failed** (282 files, 474 s,
run during this review); 24 server domains, 16 packages, 59 Postgres tables, 8 catalog/extension packs.
**Limits:** no live stack, no browser, no image reading; findings are static-code + test-suite evidence.

> This is an evaluation, not a build plan. Every claim below has a source pointer in the part report named in the
> right-hand column. Where the docs and the code disagree, the code is treated as the truth — and the disagreement is
> itself recorded as a finding.

---

## 1. Verdict

**This is a real platform, not a prototype.** It has a coherent declarative core, a green test suite, real identity,
real release machinery, and a comms stack that is closer to production than most seed-stage products. It is also
**not yet the product its own documents describe**: the workflow engine is 0% built, the commerce engine is a
storefront, tenancy is enforced by convention rather than by the database, and there is no installable SDK.

**Its centre of gravity is identity + documents + agent + comms — not commerce.** The largest domains by source files
are `agent` (56), `notifications` (67), `documents` (62) and `auth` (51). Commerce has no server domain at all; it is a
vertical package plus a UI extension. That is a deliberate architecture, and it is also the honest answer to "can this
be a big e-commerce platform in 12 months": not without reversing that premise.

### Scorecard (judgment, not measurement)

| Dimension | Grade | One line |
|---|---|---|
| Declarative core (spec → catalog → render) | **A−** | One node-safe IR shared by client, bundler and eval; the best idea in the repo, and it is built |
| Test discipline | **A−** | 1,479 green tests; failure paths, idempotency and concurrency are actually tested |
| UI product surface | **C+** | Pipeline is production-shaped; the operator surface is still a demo (pointer-only editor, fake responsive preview, heuristic SEO) |
| Backend workflows | **C** | XState core is sound; no workflow engine; several over-exposed routes; side effects are not durable |
| Data / tenancy / ops | **D+** | 0 RLS, 8 FKs, no orders table, no backup/PITR, one 1 GiB Postgres pod, pool of 10 |
| Extensibility / SDK | **D** | Real pack machinery, but 16/16 packages private, no third-party credential, no typed public contract |
| Agent layer | **C−** | Mastra is wired and works; supervision gates are mostly absent; published layouts are agent-writable |
| Human supervision / trust | **D** | Approval is a status flag nothing reads; revert is layout-only and unaudited |
| Commerce depth | **D+** | Money handling is genuinely good; there are no variants, no stock, no orders table, and a 200-SKU ceiling |
| **Overall** | **C+** | A credible *platform core* with a *demo product* on top, sold (in the docs) as a finished operating layer |

### The three questions the owner asked, answered directly

**Q1 — "Do we have an SDK for the platform that lets developers build on platform features?"**
**No.** Not installable, not versioned, not typed at the boundary, and with no credential a third party could use.
The only real developer-facing module is `@noname/browser-sdk`, which covers observability (analytics, flags, replay,
errors, trace) and nothing else. Every one of the 16 packages is `private: true` at `0.0.1`.

**Q2 — "Can we expose an SDK based on what we have?"**
**Yes — and roughly 60% of the machinery already exists.** The catalog pack format, the tenant pack compiler
(source → module-federation remote → public URL), the manifest that lists packs, the release pointer that pins a
tenant to a bundle, and a capability dispatcher with durable idempotency are all built. What is missing is the part a
developer actually touches: **a published package, an app credential, and a schema-generated contract**. Estimated
6–10 weeks to a coherent v1, in three slices (see §9).

**Q3 — "Do the JSON spec and an SDK work together correctly?"**
**Yes, if the SDK is a facade and a pack format over the existing catalog IR — never a second runtime.** The spec, the
editor, the agent and a code SDK can all write the same layout documents, validated by the same Zod schemas, because
the catalog is already the single node-safe definition consumed by the client, the catalog bundler and the eval
service (`packages/catalog/src/index.ts:7-16`). The four ways that guarantee breaks — SDK writing to the database
directly, unpinned vocabulary, silent unknown-type fallbacks, and a second validator — are analysed with fixes in
[08-spec-sdk-composition.md](08-spec-sdk-composition.md).

> The blunt version: **the SDK is not a new platform. It is promotion, typing and a credential.** The hard part is not
> the API surface — it is the trust boundary around executing other people's code (§9.3), which today is five regexes.

---

## 2. Architecture as built

```
browser → client :5173 → /api → edge worker :8787 → JWT assertion + HMAC → API :3000
                                                                           ├─ Postgres (Drizzle, 59 tables)
                                                                           ├─ Dragonfly/Redis (cache + BullMQ, 11 workers)
                                                                           ├─ ClickHouse (analytics, 90-day TTL)
                                                                           ├─ ZITADEL (OIDC) + Keto (rebac)
                                                                           ├─ Vault (secrets), Nango (integrations), S3/R2 (assets)
                                                                           └─ module-federation catalog bundles (per tenant)
```

| Layer | Mechanism | Maturity |
|---|---|---|
| Page rendering | layout document → `/api/edge/schema` (composition: page tree, audience variant, flags, content merge, permission projection) → `CatalogUiShell` → json-render | **Production-shaped** |
| Catalog / IR | `@noname/catalog`, node-safe Zod schemas for components + actions, shared by client, bundler, eval | **Production-shaped** |
| Tenant packs | `POST /:id/components` → BullMQ → Rspack → MF remote → public R2 → merged registry | **Works, untyped, unsafe boundary** |
| Workflows | XState machines, JSON definitions, CAS commits, at-least-once relay | **Sound core, no engine** |
| Comms | 2 lanes, gate/fatigue/admission, 6 email providers + SMS + push, inbox + SSE, digest/broadcast | **Most mature domain** |
| Release | releases, artifacts, checks catalogue, approval hook, tenant pointer, channels, rollback | **Built (internal use)** |
| Eval | 6 check families (actions, manifest, reachability, references, routes, browser) with tiers, sampling, cache | **Built, not a publish gate** |
| Commerce | vertical package + extension; carts as machine instances; orders projected from evidence | **Storefront, not engine** |

**What is genuinely strong.** The declarative core is the differentiator and it is not a slide: one schema source, three
consumers, publish-time validation available, and an eval harness that reuses the same functions. The release/eval
machinery is also real — a tenant catalog URL can already be projected from a release's `client_bundle`
(`packages/server/src/domains/tenant/routes/catalog.ts:17-30`), which is exactly the version-pinning primitive a pack
SDK needs.

**What is structurally weak.** Everything that turns a platform into a business: the database does not enforce
tenancy, the commerce entities do not exist as tables, and the operator-facing surfaces are thinner than the docs
claim.

---

## 3. UI — production pipeline, demo product

Full report: [01-ui.md](01-ui.md).

- **Rendering is the strong half.** Spec → edge composition → registry merge → json-render; permission projection and
  `no_access` fallback are real; client-only `createRoot` (no SSR for humans; bots get a separate HTML path).
- **The editor is the most complete feature and still not safe for a non-engineer.** Canvas selection, drag-add and
  layer reorder are pointer-only; `role="application"` with four shortcuts (`01-ui.md` §3).
- **"Responsive preview" is a `max-width` clamp**, not a frame — component breakpoints still read the real viewport, so
  mobile preview can lie.
- **SEO is a heuristic**: `<title>` is the first string in the spec, description the next three joined by " · ", no
  canonical/OG/JSON-LD, `lang="en"` fixed.
- **Storefront palette leaks admin panels** through a hand-maintained denylist; the projection then silently deletes
  them for visitors.
- **i18n is absent** — no i18n library, no `Accept-Language`, and the editor always edits the default locale even when
  the edge served another one.
- Two consistency models coexist (Automerge collab + `If-Match` saves that wipe undo), so conflict recovery discards
  local edits.
- Loading/error states are text-only, up to a 20 s timeout, with raw `Error: {msg}` and no retry.

**Judgment:** the pipeline is good enough to build a product on. The product surface is not yet good enough for the
buyer in `WHAT-ARE-WE` — a non-technical owner.

---

## 4. Backend and workflows

Full report: [02-backend-workflows.md](02-backend-workflows.md).

**The sound part.** XState execution is disciplined: one ephemeral actor per transition, restore-from-snapshot, one
event, compare-and-set commit inside a transaction (`machines/engine.ts:139-245`,
`machines/adapters/postgres.ts:111-149`), plus a marker-based relay that is explicitly at-least-once. That is a
better foundation than most "workflow" products ship.

**The absent part.** There is **no workflow engine**. No `domains/workflows`, no `workflow_*` tables, no `advance()`,
no `/api/workflows/*`. Five RFCs and an epic describe it; the code has none of it. The epic's definition of done is
0/6.

**The dangerous parts, by severity:**

| Sev | Finding | Evidence |
|---|---|---|
| S1 | `POST /api/machines/:id/:event` needs only `STOREFRONT_VIEW` and merges the raw request body into context — any non-cart machine instance can be transitioned by any holder of that permission | `machines/routes/instances.ts:172-194` |
| S1 | Path org beats authenticated org: `/:orgId/*` acts on the slug-resolved tenant while permissions are flat — cross-tenant invite/rebac is reachable | `shared/site-id.ts:16-38`, `auth/guards.ts:184-224` |
| S1 | Origin identity fails open: `x-org-id` is trusted when `WORKER_SERVER_SECRET` is unset; analytics ingest, flags and unsubscribe never call `denyUnless` | `shared/org.ts:68-76` |
| S2 | Side effects (order projection, attribution, notifications) ride one fail-soft in-request hook — state survives, consequences can be lost | `bootstrap.ts:342-369` |
| S2 | Capability idempotency can double-execute: `complete()` throwing routes to `fail()`, whose rows are reclaimable | `capabilities/routes.ts:116-133` |
| S2 | No retries/timeouts/cancellation on agent jobs; no DLQ; no rate limiting; one 10-connection pool shared by 11 workers | `agent/queue.ts:15-17`, `drizzle.ts:20` |
| S3 | `failStaleRuns` is dead code; schedule jobs declare no attempts; edge accepts a client-supplied `x-org-id` as last resort | `schedules/service.ts:247-255` |

**Judgment:** the primitives are better than the product. The gap between them is a supervision and durability layer,
not a rewrite.

---

## 5. Data, analytics and tenancy

Full report: [04-data-analytics.md](04-data-analytics.md).

- **59 tables, 453 columns, 8 foreign keys, 0 row-level security.** `org_id text` never references `tenant_directory`;
  tenancy is 162 hand-written `eq(tbl.orgId)` filters plus one middleware that fails open.
- **Money is never a column.** Commerce amounts live as integer minor units inside `evidence_records.data` jsonb, and
  **there is no `orders` table** — an order is an append-only projection of five sequential, non-transactional writes.
- **Three concrete cross-tenant defects:** `document_ops` dedups on a global `(client_id, client_seq)` and can return
  another tenant's `server_version`; `machine_transitions` never writes `org_id` and reads by instance id alone;
  `comms_delivery_events.provider_event_id` is globally unique.
- **Analytics is the healthiest path** — batched ingest, one ClickHouse insert, retries, 90-day TTL, org-guarded reads
  — but uses `MergeTree` with **no dedup**, so every retry inflates dashboards; `ReplacingMergeTree` on `event_id` is
  the fix. Anonymous `/api/analytics/track` has no rate limit and no event cap.
- **Frontend A/B dimensions are stripped before write**, so `conversionRates` grouping by `variant_id` is structurally
  blind.
- **Ops are absent, not weak:** no backup/PITR/restore drill anywhere in `deploy/` or `scripts/`, no PgBouncer, one
  Postgres pod (1 GiB limit, 10 GiB PVC, `Recreate`), one ClickHouse pod with no Keeper, pool `max: 10`.
- Migration commands point at two **deleted** schema files, so schema tooling cannot run as configured.

**Scale limits (inferred):** ~10k tenants exhausts default connections and seq-scans jsonb on every OAuth callback;
~100k tenants fills the 10 GiB PVC at a few percent of that count; at 10k orders/day the per-tenant audit-chain lock
serialises order writes.

---

## 6. RFC posture

Full report: [03-rfc-audit.md](03-rfc-audit.md). Tally over 30 RFCs: **10 implemented · 8 partial · 8 spec-only ·
1 contradicted · 3 superseded.**

- **The workflow series is the gap:** WORKFLOW-001/002/003, COMMS-005 and the epic are all specified and unbuilt.
  `EPIC-WORKFLOW-ENGINE` is the one **contradicted** document — status "Active" plus a definition of done, with no
  tables, routes or files.
- **REPORTS-001 is the honest template** — every "what exists" claim verified line-for-line, including the 10,000-row
  cap and the fact that the route drops `truncated` so the download lies about completeness.
- **Comms is the inverse of its own evidence base:** the older narrative says "zero APNs/FCM, no suppression, no
  digest"; the code now has push adapters, a gate, digest buffering and broadcast. The docs are stale *against* the
  platform.
- **Status drift runs both ways:** SCHEDULES, TENANT-PROVISIONING and FORM-001 are marked proposal over shipped code.
- **Contradictions:** the epic numbers its children two ways; `call` is v1 in one RFC and a v1 non-goal in another;
  "v1" means three different scopes.
- **D5/D6 check:** no RFC sells attestation (D6 clean). D5 is strained — the epic makes a commerce re-platform a
  definition-of-done item, and all six 2026-11-25 docs ignore the revised scope's #1 (custom domains + TLS).

**Judgment:** the RFC culture is strong and unusually honest at the document level; the failure is that documents are
published as "Active" before the code exists, which is how a team ends up arguing about a system that was never built.

---

## 7. Agent layer and human supervision

Full report: [06-agent-supervision.md](06-agent-supervision.md).

**The rig, named:** **Mastra** (`@mastra/core` 1.57.0), in-process — one `Agent` (`noname-orchestrator`) built per
run, `agent.generate()` non-streaming, wrapped in a custom task/queue/tool layer. Transport is **OpenAI-compatible
Chat Completions**, default `openai/gpt-4o-mini` (`MASTRA_PLANNER_MODEL`), with a second path to
`claude-sonnet-4-20250514` for `generate*` calls. Execution is a **BullMQ worker inside the API process**
(concurrency 4); the client polls the task row — no SSE, no WebSocket. Authority is split between in-process service
deps + Keto checks keyed on the agent slug (with an owner fallback) and ZITADEL RFC-8693 token exchange for external
callers. **MCP does not exist anywhere in the repo.**

**Supervision is the weak axis.**

- **No approval gate exists.** `human_approval` in `guards.ts` has zero consumers; `approve` flips a status nothing
  reads; runs are queued immediately.
- **Published layouts are agent-writable.** `patchLayoutDraft` explicitly includes published layouts and the layouts
  service has no status guard — contradicting the system prompt's "drafts are not live until publish".
- **`nango_trigger` and `readAnalytics` have no actor check** — injected content can drive arbitrary connected-OAuth
  actions.
- **No spend ceiling:** `maxSteps` is caller-supplied and uncapped, tokens are recorded but never budgeted, and the kill
  switch is a process-wide env flag.
- **Revert is layout-only and unaudited;** content field edits persist after rejection.
- **Injection surface is wide:** tenant layout JSON is spliced into the system prompt, and tools read full documents.

**The important counterweight:** the **non-agent default path is complete.** Commerce/orders/inventory, content, comms,
forms, workflows, audiences, flags, analytics, release/eval all work without any LLM; `aiPipeline` is reachable only
from the agent. That matters for the SDK story: the platform is agent-optional, not agent-dependent.

---

## 8. Commerce and scale

Full report: [07-commerce-scale.md](07-commerce-scale.md).

**What is good.** Money handling is the strongest engineering in the commerce path: integer minor units, CLDR exponent,
tolerance-checked conversion, server-side price authority, immutable price snapshot on the order, amount/currency
guard on payment callbacks. Capability idempotency and provider-event receipts are genuinely well built.

**What does not exist.** No `orders` table; no variants, SKU, stock or tax/shipping/discount entities; inventory is a
placeholder whose reserve/release have zero callers; refunds have a real money-loss path (provider call precedes the
CAS transition, and the idempotency key derives from a mutable revision, so a stale retry can double-refund).

**Two hard product ceilings** — both cheap to fix, both fatal to a "big platform" claim:

1. **200 SKUs.** Checkout loads the whole catalog via `findByType` → `listDocuments` (default 200, cap 500), so SKU
   #201 is unbuyable.
2. **One purchase per browser tab.** The cart id is never cleared, so after a paid *or declined* payment that tab can
   never add to cart or check out again.

**Scale:** JSONB `ILIKE` search with no index, OFFSET pagination, an unindexable `CASE` sort in admin orders, uncached
edge schema per page view, unbounded carts, no rate limiting on storefront/capability routes.

**Verdict:** credible as a storefront/CMS selling a small catalogue; **not** credible as a big e-commerce platform in
12 months without reversing the "orders are workflow context" premise — and that premise underpins orders, evidence
and refunds today, which is why it is the hardest of the five must-be-true conditions.

---

## 9. SDK and extensibility — the answer in detail

Full reports: [05-sdk-extensibility.md](05-sdk-extensibility.md) and [08-spec-sdk-composition.md](08-spec-sdk-composition.md).

### 9.1 What exists today

| Surface | Installable | Typed | Versioned | Auth for third parties | Covers |
|---|---|---|---|---|---|
| `@noname/browser-sdk` | ❌ private | ✅ | ❌ | ❌ (public ingest) | analytics, flags, replay, errors, trace |
| `@noname/catalog` | ❌ private | ✅ Zod | ❌ | n/a | component/action schemas, validation |
| `@noname/extensions` | ❌ private, raw `.ts` | ✅ | ❌ | n/a | one hardcoded extension (commerce) |
| `POST /api/capabilities/:name` | HTTP only | ❌ `input: unknown` | ❌ | user JWT or publishable key | 11 capabilities |
| Tenant pack publish | HTTP only | ⚠️ | ⚠️ hash not verified | `tenant:manage` | MF remote → registry |
| MF remote (`./catalog`) | URL | ❌ | ⚠️ | none | React components + actions in host page |

### 9.2 What a developer can actually build

1. **Instrument a storefront** — works well, but cannot be `npm install`ed.
2. **Ship a private pack** — works, but the contract is undocumented globals (`userCatalog`, `userComponents`,
   `userActions`), no props schema travels with the pack, and the only sandbox is five regexes + 100 KB.
3. **Call capabilities server-side** — works, with good idempotency and per-call extension checks, but the body is
   `{input: unknown}` and the only typed description is private to a 1,186-line vertical file.

Nobody can build a content/orders/auth client without reading server source; nobody can subscribe to events as a
third party; nobody can add a component type without write access to this repo.

### 9.3 The four blockers, in dependency order

1. **Trust boundary (highest).** Pack source is uploaded, compiled and published to a **public** R2 URL, then executed
   inside the storefront page origin via module federation. Repo-wide there is **no CSP** (`Content-Security-Policy`,
   `script-src`, `frame-ancestors`: zero matches), and `validateComponentSource` is a five-regex denylist
   (`bundler.ts:9-31`). Any pack author today gets arbitrary JavaScript with full DOM, cookie and token access on that
   tenant's visitors. **Nothing public should ship before one of:** CSP + signed packs, iframe/worker isolation with a
   message protocol, or central review + signature verification (the `signing` package already exists). The plain-language
   explanation, the precedents (Figma, Shopify, Cloudflare, VS Code, Forge) and the recommended four-tier model are in
   [09-pack-trust-model.md](09-pack-trust-model.md).
2. **Credential.** There is no app identity: no API keys, no client-credentials, no scopes granted to an application.
   Every external integration must borrow a human's token. The SDK needs a machine identity with a permission
   projection — the capability/permission catalogue is the right source for it.
3. **Contract.** No OpenAPI, no generated types, no published schemas; `CatalogManifest` and `CapabilityContext` are
   hand-duplicated across packages and already diverging. Generate types from the existing Zod definitions and publish
   them with the package.
4. **Packaging.** 16/16 `private: true`, `@noname/extensions` and `@noname/catalog` export raw `.ts`, no changesets, no
   publish config. This is a day of work, not a project.

### 9.4 What I would ship, in three slices

| Slice | What it is | New runtime? | Est. |
|---|---|---|---|
| **A. Spec SDK** | `@noname/spec` — typed builders that emit the *existing* layout/content documents, validated by the *existing* catalog schemas. Zero new runtime. | No | 2–3 wk |
| **B. Runtime SDK** | `@noname/sdk` — one `createClient` over capabilities, content, catalog manifest and analytics; hides envelope, idempotency keys and edge headers; server package for webhook signature verification. Needs the app credential. | No | 3–4 wk |
| **C. Pack kit** | `@noname/catalog-kit` — replaces the globals contract with a typed `definePack()`, emits `./catalog`, carries props schemas, declares peer catalog version. Gated on the trust boundary. | Build step only | 2–3 wk |

The composition rules that keep spec and code from diverging are in
[08-spec-sdk-composition.md](08-spec-sdk-composition.md) §4: one writer per artefact (SDK calls the API, never the DB),
publish-time vocabulary check, additive-only changes within a major, and an explicit placeholder for unknown types.

---

## 10. The strategic tension nobody has written down

The identity documents (`WHAT-ARE-WE`, decision D7) say the buyer is **someone starting a business**, and the product
is **set up by an agent, run by the owner, not a developer**. An SDK is, almost by definition, for developers.

These are compatible only if the SDK is scoped as a **channel**, not as the identity:

| Door | Who | Surface | What they do |
|---|---|---|---|
| Operator | owner/operator | agent + editor + admin | runs the business |
| Pack developer | agency, vertical partner | catalog kit + spec SDK | adds blocks and flows for a niche |
| Platform integrator | ISV, internal team | runtime SDK + capabilities | syncs systems, builds clients |

Three consequences worth stating plainly:

1. **Do not let the SDK pull the roadmap back into commerce depth.** The moment developers arrive, "we need variants,
   webhooks, API parity" becomes the backlog — and D5 explicitly refuses commerce depth. The SDK should expose what
   exists, not expand the domain.
2. **"No-developer agency" is currently aspirational.** If the agent can write published layouts and approval is a
   status flag, the owner is not in control — the agent is. The supervision gate is not a nice-to-have; it is the
   product claim's precondition.
3. **The SDK is the best distribution wedge you have** *if* it stays thin: a niche partner can build five vertical
   blocks without forking the platform, and every pack is a reason to stay. That is a stronger moat than another
   feature in the admin panel.

---

## 11. Top risks, ranked

| # | Risk | Sev | Cheapest mitigation |
|---|---|---|---|
| 1 | Pack code executes with full page authority; no CSP | **Critical** | CSP + signed packs before any public SDK; iframe/worker isolation before any marketplace |
| 2 | Tenancy is convention (0 RLS, 8 FKs, `x-org-id` fail-open) | **Critical** | RLS on tenant tables; require `WORKER_SERVER_SECRET`; fix the three cross-tenant defects |
| 3 | Agent can write published layouts; approval gates are inert | **High** | Enforce draft/publish in the service, not the prompt; make `approve` mean apply |
| 4 | No backup / PITR / restore drill; 1 GiB Postgres | **High** | `pg_dump` → S3 + one performed restore; raise the limit; PgBouncer |
| 5 | Commerce ceilings (200 SKUs, one purchase per tab) | **High** | Paginate checkout catalog; clear cart on terminal state |
| 6 | Refund double-spend path | **High** | Idempotency key from immutable order revision; provider call after CAS |
| 7 | Machine invoke over-exposed | **High** | Require the machine's own capability + instance ownership |
| 8 | Analytics double-counts on retry | **Med** | `ReplacingMergeTree` on `event_id` |
| 9 | Docs claim "Active" for unbuilt systems | **Med** | Status must reflect code; add a "verified at commit" field |
| 10 | Editor unusable without a mouse; fake responsive preview | **Med** | Keyboard model; device frame with viewport context |
| 11 | No i18n; editor edits default locale | **Med** | Locale in the draft key; per-locale documents |
| 12 | No app credential for third-party code | **Med** | API keys + scopes from the permission catalogue |

---

## 12. What to do in the next 90 days

**Track 1 — trust and durability (weeks 1–4).** RLS on tenant tables + the three cross-tenant fixes; enforce
`WORKER_SERVER_SECRET`; backup + one performed restore; PgBouncer and a real pool budget; enforce draft/publish in the
layouts service (not the prompt) and make agent approval mean apply; require the machine's capability on invoke.

**Track 2 — one honest product surface (weeks 3–8).** Custom domains + TLS (the revised scope's #1, ignored by every
new RFC); fix the two commerce ceilings; make the editor keyboard-operable and give it a real device frame; turn the
eval vocabulary check into a mandatory publish gate; fix SEO to canonical/OG/JSON-LD.

**Track 3 — SDK v1 (weeks 5–10).** Ship slice A (spec SDK, zero runtime) first because it needs no new trust model;
then the app credential + slice B; hold slice C (packs) until CSP + signing land. Publish under a real versioning
policy with generated types.

**Do not start** the workflow engine, tenant code execution, or commerce depth until tracks 1–2 are done. The RFCs for
those are good; starting them now would add surface to a platform whose floor is not yet load-bearing.

---

## Part index

| Part | Report | Words |
|---|---|---|
| 01 | [UI and editor](01-ui.md) | 2,201 |
| 02 | [Backend workflows](02-backend-workflows.md) | 2,185 |
| 03 | [RFC audit](03-rfc-audit.md) | 2,413 |
| 04 | [Data and analytics](04-data-analytics.md) | 2,460 + SQL |
| 05 | [SDK and extensibility](05-sdk-extensibility.md) | 2,338 |
| 06 | [Agent and supervision](06-agent-supervision.md) | 2,200 |
| 07 | [Commerce and scale](07-commerce-scale.md) | 2,202 |
| 08 | [Spec × SDK composition](08-spec-sdk-composition.md) | 1,500 |
| 09 | [What the pack finding means + four-tier trust model](09-pack-trust-model.md) | 2,000 |
| 10 | [Marketplace trust model + tenant options](10-marketplace-trust-model.md) | 1,900 |
| 11 | [How Shopify apps actually work](11-shopify-apps-deconstructed.md) | 1,400 |
| 12 | [No-code platform trust models](12-nocode-platform-trust-models.md) | 1,500 |
| 13 | [API separation + staged exposure](13-api-separation-and-staged-exposure.md) | 1,300 |
| 14 | [Excluding sensitive pages: what it buys](14-sensitive-surface-exclusion.md) | 1,200 |

**Method note.** Eight passes ran in parallel over the same working tree; each wrote one file under this directory and
modified no source. Claims were re-checked against `HEAD 5e6835a`; the full test suite was run once by the lead
(1,479 passed). During the review, `docs/2026-11-25/` was being edited by a concurrent writer — `RFC-WORKFLOW-007` was
created and the epic/001/003/README changed — so line references into those four files may drift; the findings do not
depend on them.
