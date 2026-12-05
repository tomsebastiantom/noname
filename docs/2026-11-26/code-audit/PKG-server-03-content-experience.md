> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/server` — content, experience, edge rendering, collaboration — audit

> **Scope:** 140 non-test files, 16,259 lines across seven server areas (`documents` 63/6,335 ·
> `edge` 8/1,168 · `audiences` 12/2,372 · `collab` 23/3,059 · `flags` 19/1,487 · `forms` 12/1,677 ·
> `preview` 3/161), plus `@noname/documents` (24/2,919) and `packages/contracts/src/edge.ts` (75)
> read only where the server consumes them. **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md)

## 1. Contract — what this package is for

Seven server areas, one shared job: turn authored content into a rendered page.

| Area | Responsibility | Public surface |
|---|---|---|
| `documents` | Versioned JSON documents: layouts (json-render specs), content entries, page routing, assets, tenant settings, content-type schemas, preview snapshots | `DocumentService` facade ([service.ts:19-62](../../../packages/server/src/domains/documents/service.ts:19)); six sub-services + `resolveRefs` / `findInboundRefs` over one `DocumentStorage` port |
| `edge` | The read path for every storefront request: layout + content + flags + audience variant + permission projection → one `EdgeSchemaResponse` | `GET /api/edge/schema/:siteId` ([api.ts:17](../../../packages/server/src/domains/edge/api.ts:17)), `POST /api/edge/experience/rendered` ([api.ts:57](../../../packages/server/src/domains/edge/api.ts:57)) |
| `audiences` | Activity → membership (write path) and membership + binding → experience variant (read path) | `AudienceService` over `AudienceStorage` |
| `collab` | Automerge layout rooms and Yjs rich-text rooms over WebSocket, ticket-authenticated, cross-replica via Redis relay | `POST /api/collab/{layout,richtext}/ticket`, `GET /api/collab/{layout,richtext}/ws` |
| `flags` | Flag CRUD + per-request evaluation and evaluation telemetry | `FlagService` |
| `forms` | Form definitions (documents) + submissions (a table) | `FormsService`, `FormSubmissionsService` |
| `preview` | Signed cookie that switches one browser to the `preview` environment / one snapshot | `POST /api/preview/sessions`, `GET /api/preview/enter` |

**Must never:** leak a `preview`-environment row to a live storefront read; return another tenant's
document; let a visitor trigger writes it cannot shed; lose a keystroke an editor was told was saved.

**Who imports it:** `bootstrap.ts` (composition), the Cloudflare worker via HTTP, and the client
through `@noname/contracts`. Edge makes **20** cross-domain imports (counted over the non-test
`edge/*.ts` files: `from "../<domain>/…"`), resolving to **13** distinct targets: **5** are `ports`
or service-interface modules (`analytics/ports`, `audiences/{membership,experience-attribution}`,
`documents/ports`, `flags/ports`), **1** is a pure helper (`audiences/audience-key`), and **7** are
implementation modules — three `auth/adapters/zitadel/*`, `auth/guards`, `auth/edge-assertion`,
`documents/services/pages.service` (imported for one string helper,
[service.ts:19](../../../packages/server/src/domains/edge/service.ts:19)) and `preview/routes`
([api.ts:8](../../../packages/server/src/domains/edge/api.ts:8)). It imports **0**
documents/audiences/flags adapters. So **7 of 13** targets cross a boundary they should not; see
`SRV-CX-12`.

## 2. Findings

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `SRV-CX-01` | S1 | SEC | Configuration sprawl / fail-open default | [preview/token.ts:24](../../../packages/server/src/domains/preview/token.ts:24) | RCX-2 |
| `SRV-CX-02` | S2 | AX | God module / ambiguous ownership | [documents/ports.ts:355](../../../packages/server/src/domains/documents/ports.ts:355) | RCX-1 |
| `SRV-CX-03` | S1 | DDD | Anemic aggregate / invariant enforced nowhere | [layouts.service.ts:82](../../../packages/server/src/domains/documents/services/layouts.service.ts:82) | RCX-1 |
| `SRV-CX-04` | S2 | SCALE | Unbounded fan-out on a hot read path, no cache | [edge/service.ts:113](../../../packages/server/src/domains/edge/service.ts:113) | RCX-3 |
| `SRV-CX-05` | S1 | SEC | Hidden I/O in a read path (writes on GET) | [flags/service.ts:90](../../../packages/server/src/domains/flags/service.ts:90) | RCX-3 |
| `SRV-CX-06` | S2 | SCALE | Unbounded DELETE in request handling | [audiences/adapters/postgres.ts:494](../../../packages/server/src/domains/audiences/adapters/postgres.ts:494) | RCX-6 |
| `SRV-CX-07` | S2 | SCALE | N+1 (loop of awaits on the DB) | [refs/resolve.ts:45](../../../packages/server/src/domains/documents/refs/resolve.ts:45) | RCX-4 |
| `SRV-CX-08` | S2 | AX | Two readers for one row, one cached | [shared/locale.ts:13](../../../packages/server/src/domains/documents/shared/locale.ts:13) | RCX-5 |
| `SRV-CX-09` | S2 | DDD | Derived state stored, not recomputable | [activity receipts cleared](../../../packages/server/src/domains/audiences/adapters/postgres.ts:370) | RCX-6 |
| `SRV-CX-10` | S2 | OPS | Durability by debounce, silent no-op | [richtext-yjs-room.ts:149](../../../packages/server/src/domains/collab/richtext-yjs-room.ts:149) | RCX-6 |
| `SRV-CX-11` | S2 | SEC | Authorization evaluated once per socket | [collab/routes.ts:173](../../../packages/server/src/domains/collab/routes.ts:173) | RCX-7 |
| `SRV-CX-12` | S3 | DX | Optional bounds → silent truncation / layer bypass | [content.ts:45](../../../packages/server/src/domains/documents/routes/content.ts:45) | RCX-4 |

**Severity counts:** S1 × 3, S2 × 8, S3 × 1.

### Package-local root causes (all candidates for `02-SYSTEMIC-ROOT-CAUSES.md`)

- **RCX-1 — No aggregate boundary inside "documents".** One table, one DTO, one 30-method port for
  eight concepts, so no invariant has an owner and every lifecycle decision is made by whichever
  service happens to write last. *(systemic candidate: the same "one table serves N concepts" pattern
  appears in `notifications` and `release`.)*
- **RCX-2 — Secrets resolve to a default instead of refusing.** A missing configuration variable
  silently downgrades a credential to a value the repository publishes.
- **RCX-3 — The storefront read path recomputes from first-party writes every time.** There is no
  read model and no cache, and telemetry writes share the request. *(systemic candidate: every
  per-request "evaluate and record" path in the workspace inherits it.)*
- **RCX-4 — The storage port is single-row shaped and its bounds are optional.** A batch has to be a
  loop, and a list has a default limit instead of a required one.
- **RCX-5 — A cache is attached to a service instance while the port it caches stays injectable.**
  A second, uncached read path always exists.
- **RCX-6 — Lifecycle work (retention, replay, persistence) is done inline in request handling**
  instead of by a committed store plus a gated sweeper. *(systemic candidate.)*
- **RCX-7 — A bearer token is used as a session.** Authorization is computed once at handshake and
  never re-derived.

## 3. Findings in detail

Findings `SRV-CX-01` … `SRV-CX-06` are detailed here; `SRV-CX-07` … `SRV-CX-12` continue in
[part 2](PKG-server-03-content-experience-part2.md). Sections 4–6 below cover all twelve.

### `SRV-CX-01` — The preview cookie is signed with a secret that nothing in the repository sets

- **Symptom:** on any deployment that does not set `PREVIEW_SESSION_SECRET`, any anonymous visitor
  can mint a valid `nn_preview` cookie for any `orgId` and read that org's not-yet-live
  (preview-environment) layouts and content through the public schema endpoint.
- **Evidence:** [preview/token.ts:20-26](../../../packages/server/src/domains/preview/token.ts:20) —
  `process.env.PREVIEW_SESSION_SECRET ?? process.env.AUTH_SECRET ?? "dev-preview-session-secret-do-not-use-in-production"`;
  the only consumer is `GET /api/edge/schema/:siteId`, which switches the read environment purely on
  a valid cookie ([edge/api.ts:46-51](../../../packages/server/src/domains/edge/api.ts:46)). `grep -r
  PREVIEW_SESSION_SECRET packages/` → **1 match, the read itself**; no assertion anywhere requires
  it (grep `AUTH_SECRET` → 2 matches, both `??` fallbacks). The only two modules in the server that
  contain a hardcoded signing fallback are these (`grep -rn "do-not-use-in-production" packages/server/src`
  → 2 matches: `preview/token.ts:24`, `reports/token.ts:23`), while the collab ticket modules written
  later throw instead
  ([collab-ticket.ts:20-26](../../../packages/server/src/domains/collab/collab-ticket.ts:20); see
  `SRV-CX-11`). Two policies, one repository.
- **Root cause:** RCX-2 — there is no `requireSecret(name)` primitive, so each token module invents
  its own fallback policy, and the default policy is "work anyway".
- **Impact now:** preview content is staging data, not customer PII, but it is the whole point of the
  preview environment; the deployment that forgets the variable has no way to notice.
  `static-only`: the forgery was not executed against a running instance.
- **Impact at 10×:** no growth — this is a binary configuration failure, which is why it is fixed
  rather than scheduled.
- **Fix:** new `shared/secrets.ts` exporting `requireSecret(name)` (throws `ServiceUnavailableError`,
  never a literal) and `optionalSecret(name)`; `preview/token.ts` calls `requireSecret("PREVIEW_SESSION_SECRET")`
  and the `AUTH_SECRET` fallback is deleted (two capabilities must not share a signing key);
  `POST /api/preview/sessions` returns 503 when unset instead of minting a forgeable token.
- **OSS precedent:** Hocuspocus and Jupyter both refuse to start a signed-token server without the
  configured secret — the invariant is "an unsigned deployment is an outage, not a silent downgrade".
- **Effort / risk:** S / low. **Depends on:** none. **Do not:** add the variable to `.env.example`
  and call it fixed — the code path must be unable to sign without it.

### `SRV-CX-02` — `DocumentStorage` is eight aggregates behind one 30-method port

- **Symptom:** any change to one document concept (say, adding a layout field) recompiles and retests
  the adapter that also owns content entries, assets, tenant settings, content types, collections,
  snapshots and the op log; no invariant can be stated without naming five services.
- **Evidence:** [documents/ports.ts:355-455](../../../packages/server/src/domains/documents/ports.ts:355)
  — `DocumentStorage` has exactly **30 methods** (counted over that line range), grouped:
  content-type registry **4** (`createContentType`, `findContentTypes`, `findContentTypeByName`,
  `updateContentType`) · tenant settings **4** (`getTenantSettings`, `findOrgIdByStoreSlug`,
  `findOrgIdByOAuthConnectionId`, `upsertTenantSettings`) · content entry **9** (`createDocument`,
  `listDocuments`, `listPublishedContent`, `findDocument`, `findDocumentById`, `updateDocument`,
  `publishDocument`, `archiveDocument`, `deleteDocument`) · preview snapshot **6** (`createSnapshot`,
  `getSnapshot`, `listSnapshots`, `publishToPreview`, `promoteSnapshot`, `findSnapshotDocument`) ·
  collection **2** · search/inbound refs **2** · op log **2** · asset **1** (`findAssetByHash`).
  Concepts that share the type system: [ports.ts:15-23](../../../packages/server/src/domains/documents/ports.ts:15)
  lists **8** `DocumentType`s (`"backend-logic"` has a type and no handler);
  [ports.ts:66](../../../packages/server/src/domains/documents/ports.ts:66) —
  `export type ContentEntryDTO = DocumentDTO;` (a layout, an asset and a page are the same TS type);
  [schema.ts:15-30](../../../packages/server/src/domains/documents/schema.ts:15) states the design in
  a comment: "ONE table owns every versioned JSON document".
- **Root cause:** RCX-1 — the storage row is treated as the model, so the aggregate boundary was never
  drawn; `DocumentService` ([ports.ts:612-627](../../../packages/server/src/domains/documents/ports.ts:612),
  composed at [service.ts:24-40](../../../packages/server/src/domains/documents/service.ts:24)) is a
  facade over six services that all downcast the same DTO (`as unknown as LayoutDTO` in
  [layouts.service.ts:79](../../../packages/server/src/domains/documents/services/layouts.service.ts:79)).
- **Impact now:** the domain has no vocabulary: `publishDocument` means something different for a
  layout, an asset and a page, and the adapter must encode all three.
- **Impact at 10×:** every new document type re-enters the same 30-method interface and the same
  797-line adapter — the wall is not throughput, it is that a fifth team cannot add a type without
  editing a file four other teams own.
- **Fix:** four aggregate repositories with their own ports and DTOs — `LayoutRepository`,
  `PageRepository` (pages + page_tree), `ContentEntryRepository`, `AssetRepository` — and two config
  readers moved out of `documents` entirely: `TenantSettingsRepository` (it is tenant config, not
  content) and `ContentTypeRegistry`. Each port keeps only its own invariants; `DocumentStorage` and
  `ContentEntryDTO` are deleted, and so are the `as unknown as *DTO` casts. The table may stay shared
  (it is a reasonable storage optimisation); the *interface* must not.
- **OSS precedent:** Payload CMS separates **collections** (many entries) from **globals** (one
  document, own lifecycle) and gives each its own access/hook surface; Directus models collections
  vs singletons the same way; Medusa v2 is the stricter version — one *module* per capability with
  its own service boundary and no module-to-module imports. The invariant all three buy: a new
  capability cannot widen another capability's interface.
- **Effort / risk:** L / medium (mechanical at call sites, high review surface). **Depends on:**
  `SRV-CX-03` (the version split is the reason to touch the write path anyway). **Do not:** add a
  second parallel port (`LayoutStorage`) while leaving `DocumentStorage` for everything else — that
  keeps both and doubles the adapter.

### `SRV-CX-03` — There is no draft/published separation; a "published" row is edited in place

- **Symptom:** an editor opens a published layout, changes a block, saves — the live storefront
  changes immediately with no publish step and no way to revert. The audit log records an `update`
  on the published row, so "what was live at time T" cannot be reconstructed. The same holds for
  content entries.
- **Evidence:** the live row *is* the draft row.
  [layouts.service.ts:82-143](../../../packages/server/src/domains/documents/services/layouts.service.ts:82) —
  `update()` calls `requireLayoutDocument` (which checks type, **not status**,
  [document-guards.ts:17-29](../../../packages/server/src/domains/documents/services/document-guards.ts:17))
  and then `storage.updateDocument(...)` at line 118, which is an unconditional
  `UPDATE documents SET data = ...` on that id
  ([adapters/postgres.ts:466-472](../../../packages/server/src/domains/documents/adapters/postgres.ts:466)).
  `publishDocument` only flips `status`
  ([postgres.ts:494-500](../../../packages/server/src/domains/documents/adapters/postgres.ts:494));
  `data` is never copied, so there is no published artefact to be immutable.
  `documents.version` is vestigial: the identity index is unique on
  `(org_id, type, key, segment, environment)` with no version column
  ([schema.ts:100-106](../../../packages/server/src/domains/documents/schema.ts:100)), so at most one
  row per identity can exist, so `createDocument`'s `latestVersion() + 1`
  ([postgres.ts:155-163](../../../packages/server/src/domains/documents/adapters/postgres.ts:155),
  [postgres.ts:698-721](../../../packages/server/src/domains/documents/adapters/postgres.ts:698)) can
  only return a non-null value in exactly the case where the following `INSERT` violates that index —
  `version` is therefore **1 for every row**, and `ResolvedLayout.version`
  ([layouts.service.ts:276](../../../packages/server/src/domains/documents/services/layouts.service.ts:276))
  and the `baseVersion` lineage it feeds carry no information. Two mechanisms encode the same
  invariant and both are unreachable: the sibling-archive `UPDATE`
  ([postgres.ts:479-492](../../../packages/server/src/domains/documents/adapters/postgres.ts:479)) can
  match nothing (no sibling can exist) and the partial
  `documents_published_unique` index ([schema.ts:97-99](../../../packages/server/src/domains/documents/schema.ts:97))
  can never be violated for the same reason.
- **Root cause:** RCX-1 — document identity *is* the row, so the state model has nowhere to put a
  second version; "published" had to become a column, and a column cannot be immutable.
- **Impact now:** silent live mutation of published pages; the preview snapshot feature
  (`publishToPreview` / `promoteSnapshot`,
  [postgres.ts:261-417](../../../packages/server/src/domains/documents/adapters/postgres.ts:261)) was
  built *around* the missing draft/publish split and only works for whole-snapshot publishes.
- **Impact at 10×:** "who changed the live page" is the first support question at any volume, and the
  answer requires replaying `document_ops` payloads.
- **Fix:** a `document_versions` table holding immutable bodies
  `(org_id, document_id, version, data, meta, published_at, published_by)`, unique on
  `(org_id, document_id, version)`; the `documents` row keeps identity + `published_version_id` +
  `draft_version_id`. `publish` = insert a version row then flip one pointer, in one transaction;
  `update` writes a new draft version only. `version` becomes real, `baseVersion` becomes meaningful,
  and preview stops needing its own copy (`publishToPreview` becomes "publish version V to the
  preview pointer").
- **OSS precedent:** Strapi's `draftAndPublish` keeps a draft row and a published row per entry and
  copies between them on publish; Directus keeps revisions and a separate "live" projection;
  Payload's `versions` with `_status` gives the same invariant — *the published body is written once*.
- **Effort / risk:** L / high (touches every write path in `documents`, `edge` reads, and
  `preview`). **Depends on:** `SRV-CX-02`. **Do not:** add a `published_data` column next to `data` —
  that keeps two sources of truth in one row, which is the current defect with more columns.

### `SRV-CX-04` — The storefront read path re-derives everything, per request, with no cache

- **Symptom:** every storefront page render costs ~9–13 SQL round-trips (more with personalization),
  all of them reading rows that changed minutes ago; there is no ETag, no `Cache-Control`, no
  in-process cache. Latency and DB load scale 1:1 with traffic.
- **Evidence:** one anonymous `GET /api/edge/schema/:siteId` executes, in order:
  tenant settings ([service.ts:113](../../../packages/server/src/domains/edge/service.ts:113)) ·
  `page_tree` SELECT + **a second tenant-settings SELECT** + the `page` SELECT
  ([pages.service.ts:18,25,39](../../../packages/server/src/domains/documents/services/pages.service.ts:18)) ·
  the layout SELECT ([layouts.service.ts:246-252](../../../packages/server/src/domains/documents/services/layouts.service.ts:246)) ·
  all active flags ([flags/service.ts:86](../../../packages/server/src/domains/flags/service.ts:86)) ·
  an `INSERT` of one evaluation row per flag ([flags/service.ts:90](../../../packages/server/src/domains/flags/service.ts:90)) ·
  optional shell layout ([service.ts:173](../../../packages/server/src/domains/edge/service.ts:173)) ·
  content entry by id + its content type + **a third tenant-settings SELECT**
  ([content.service.ts:181,211,212](../../../packages/server/src/domains/documents/services/content.service.ts:181),
  [shared/locale.ts:13](../../../packages/server/src/domains/documents/shared/locale.ts:13)) ·
  optional no-access fallback + its shell ([service.ts:463-472](../../../packages/server/src/domains/edge/service.ts:463)).
  When a platform-org caller asks, add an **uncached paginated gRPC call to ZITADEL** that transfers
  up to 10,000 authorization rows ([schema-permissions.ts:118](../../../packages/server/src/domains/edge/schema-permissions.ts:118)
  → [authorizations.ts:22-43](../../../packages/server/src/domains/auth/adapters/zitadel/authorizations.ts:22)).
  Caching: `grep -rn "Cache-Control" packages/server/src` → **1 match**, in `reports` only; no
  in-process or Redis cache exists on this path. Count: **0 of 1** public render endpoints sets a
  cache header.
- **Root cause:** RCX-3 — the response is a *computation* over the write model rather than a
  projection of a stored render plan, so correctness and freshness are the same knob and the only
  safe value is "read everything".
- **Impact now:** fine at current traffic; each render is O(content size) bytes of JSON re-merged and
  re-projected from scratch.
- **Impact at 10×:** DB connection saturation is the first wall; the second is that
  `flag_evaluations` grows by (active flags × page views) and is swept hourly
  ([evaluation-retention.ts:34-38](../../../packages/server/src/domains/flags/evaluation-retention.ts:34)).
- **Fix:** (a) a per-request `AsyncLocalStorage` read cache so the three `getTenantSettings` reads and
  repeated `findDocumentById` collapse — the cheapest 30% of this finding; (b) a render-plan cache
  keyed `(orgId, template, segment, locale, audienceKeysHash)` with tag-based invalidation published
  on the existing `eventBus` (layout.updated / content.published / settings.updated), which is
  already the invalidation channel used by `tenant-settings.service.ts:87-94`; (c) `ETag` +
  `Cache-Control: private, max-age=0, stale-while-revalidate` on the route so the worker/CDN can
  absorb repeats; (d) `listProjectAuthorizations` gets a short TTL cache keyed by project.
- **OSS precedent:** Next.js ISR + `revalidateTag`, and Cloudflare's Cache API/cache-tags, both
  express the same invariant: *the render is a pure function of tagged inputs, so it can be
  materialised and invalidated by tag rather than recomputed*. Commerce platforms (Shopware,
  Medusa) cache a storefront "resolve" per route for exactly this reason.
- **Effort / risk:** M / medium. **Depends on:** `SRV-CX-08` (fix the read paths before caching them).
  **Do not:** put a 30s TTL in front of the whole response — a publish that is invisible for 30s is
  the same class of bug as `SRV-CX-08`.

### `SRV-CX-05` — The storefront GET performs writes it cannot shed

- **Symptom:** reading a page writes rows. An anonymous visitor's page view inserts one
  `flag_evaluations` row per active flag, publishes one Redis message, and (for a personalized
  visitor) inserts an `audience_experience_decisions` row and runs an unbounded `DELETE` — all
  awaited inside the GET before the response is sent.
- **Evidence:** [flags/service.ts:84-93](../../../packages/server/src/domains/flags/service.ts:84) —
  `evaluate()` awaits `recordEvaluations(storage, evaluated)` on every call;
  [evaluation.ts:160-167](../../../packages/server/src/domains/flags/evaluation.ts:160) inserts **one
  row per evaluated flag** and publishes once;
  [flags/adapters/postgres.ts:88-105](../../../packages/server/src/domains/flags/adapters/postgres.ts:88).
  Personalization adds `createExperienceDecision` (INSERT at
  [audiences/service.ts:291](../../../packages/server/src/domains/audiences/service.ts:291)) plus
  the global cleanup DELETE at line 261, and [edge/service.ts:259-271](../../../packages/server/src/domains/edge/service.ts:259)
  awaits an analytics ingest before responding.
- **Root cause:** RCX-3 — telemetry shares the read path's call stack and its failure domain, so a
  GET has write semantics.
- **Impact now:** write amplification of (flags × page views); a Postgres write latency spike becomes
  a storefront latency spike; a full `flag_evaluations` disk becomes a render failure.
- **Impact at 10×:** the insert volume, not the reads, becomes the primary write load of the
  database, and it is rows nobody reads (the only reader is a debugging `listEvaluations`,
  [flags/adapters/postgres.ts:117-128](../../../packages/server/src/domains/flags/adapters/postgres.ts:117)).
- **Fix:** split evaluation into a pure `evaluateFlags(flags, ctx) → results` and an *off-path*
  recorder: buffer records in a bounded ring per process and flush them on an interval or at
  `waitUntil` (the worker already has a post-response hook), dropping rather than failing; sample by
  org/flag config; make `recordEvaluations` opt-in per call (`{ record: false }` for the edge lane,
  which has its own analytics). Same treatment for `ingestServerEvent`.
- **OSS precedent:** LaunchDarkly/Unleash separate the *evaluation* SDK path from the *event*
  pipeline — the flag read is in-process, the exposure event is fire-and-forget. That separation is
  the invariant: no telemetry write may sit between the request and the response.
- **Effort / risk:** M / medium. **Depends on:** `SRV-CX-04`. **Do not:** just stop recording
  (loses the audience/experience analytics that `SRV-CX-09` needs) — move it, do not delete it.

### `SRV-CX-06` — `cleanupExpiredExperienceDecisions` is an unbounded, org-less DELETE on the request path

- **Symptom:** every personalized page view (and every render confirmation, and every goal
  attribution) runs a `DELETE` over the whole `audience_experience_decisions` table with no org
  filter and no limit. At any real volume this is a sequential scan and a growing lock footprint on
  a table that is written on the same path.
- **Evidence:** [audiences/adapters/postgres.ts:494-499](../../../packages/server/src/domains/audiences/adapters/postgres.ts:494)
  — `db.delete(...).where(lte(expiresAt, at))`, no `.limit()`, no `orgId`; the comment above it says
  "This bounded cleanup runs on ledger reads/writes" — it is not bounded. Callers:
  [audiences/service.ts:261](../../../packages/server/src/domains/audiences/service.ts:261)`(createExperienceDecision)`,
  `:305 (markExperienceDecisionRendered)`, `:325 (attributeTrustedGoal)`. Indexes on that table are
  `(org_id, decision_id)` and `(org_id, verified_user_id, goal_event, rendered_at, expires_at)`
  ([audiences/schema.ts:122-129](../../../packages/server/src/domains/audiences/schema.ts:122)) —
  neither leads with `expires_at`, so the predicate cannot use an index. Contrast: `flags` does this
  correctly with a gated sweeper and a dedicated index
  ([evaluation-retention.ts:34-55](../../../packages/server/src/domains/flags/evaluation-retention.ts:34)).
- **Root cause:** RCX-6 — retention was attached to the operation that happens to run often, rather
  than to a clock.
- **Impact now:** works while the table is small; degrades exactly as the product succeeds.
- **Impact at 10×:** a full-table delete per personalized page view; dead tuples feed the vacuum
  pressure back into the read path.
- **Fix:** delete `cleanupExpiredExperienceDecisions` from all three call sites; register a
  `createRetentionGate` sweep for `audience_experience_decisions` in the existing sweeper set (same
  shape as `sweepFlagEvaluations`), with a per-org bounded delete (`limit 1000`, loop while full) and
  a new index `(org_id, expires_at)`.
- **OSS precedent:** every mature system with a TTL table (Stripe's event retention, Sidekiq's
  scheduled cleanup, Rails' `delete_all` in a job) runs deletion on a scheduler with a batch bound,
  never on the read path — the invariant is *request latency may not depend on table size*.
- **Effort / risk:** S / low. **Depends on:** none. **Do not:** add `LIMIT` to the same statement and
  keep calling it per request — that converts one long scan into many short ones on the hot path.

> **§3 continues in [part 2](PKG-server-03-content-experience-part2.md)** — `SRV-CX-07` … `SRV-CX-12`.

## 4. What is already right (protect it)

- **Tenant isolation is enforced in SQL, not by convention.** Every document read/write takes `orgId`
  and the adapter filters on it (`findDocumentById` at
  [postgres.ts:433-439](../../../packages/server/src/domains/documents/adapters/postgres.ts:433)), and
  the rationale is written down at
  [ports.ts:404-412](../../../packages/server/src/domains/documents/ports.ts:404). Keep this: an
  `id`-only read is the regression to watch for.
- **The live read path cannot return a preview row.** `listPublishedContent` pins
  `environment = "live"` ([postgres.ts:208-209](../../../packages/server/src/domains/documents/adapters/postgres.ts:208)),
  `findDocument` defaults to live, and `resolveDocumentRefs` refuses a preview row on a live read
  ([refs/resolve.ts:52-55](../../../packages/server/src/domains/documents/refs/resolve.ts:52)).
- **The tenant-settings cache is genuinely correct** — TTL + cross-replica invalidation + a
  generation fence that stops an in-flight fill from re-staling an eviction
  ([tenant-settings.service.ts:39-141](../../../packages/server/src/domains/documents/services/tenant-settings.service.ts:39)).
  `SRV-CX-08` is about who bypasses it, not about the cache.
- **Collab tickets fail closed** on a missing secret
  ([collab-ticket.ts:20-26](../../../packages/server/src/domains/collab/collab-ticket.ts:20)) and the
  richtext socket verifies the ticket matches the room *and* every room dimension
  ([routes.ts:274-282](../../../packages/server/src/domains/collab/routes.ts:274)). This is the
  pattern `SRV-CX-01` should copy.
- **The public content read is correctly bounded and paginated**, with a field-level `public`
  permission filter applied before serialisation
  ([storefront-content.ts:99-136](../../../packages/server/src/domains/documents/routes/storefront-content.ts:99)).
- **Forms submissions are the best-modelled table in scope:** bounded page reads
  ([forms/adapters/postgres.ts:112-118](../../../packages/server/src/domains/forms/adapters/postgres.ts:112)),
  a capped export that reports truncation instead of hiding it, a bounded purge that selects ids
  first, and a partial unique index for idempotency
  ([forms/schema.ts:51-59](../../../packages/server/src/domains/forms/schema.ts:51)).
- **`flag_evaluations` retention** is the correct shape (`SRV-CX-06` should be ported to it):
  gated, non-overlapping, index-backed ([evaluation-retention.ts:34-55](../../../packages/server/src/domains/flags/evaluation-retention.ts:34)).
- **`document_ops` versioning** has the right concurrency primitive — `max+1` with a unique index and
  a whole-body retry ([schema.ts:198-211](../../../packages/server/src/domains/documents/schema.ts:198),
  [postgres.ts:582-638](../../../packages/server/src/domains/documents/adapters/postgres.ts:582)). This
  is the pattern `SRV-CX-03` needs for versions.
- **Wire contract is one zod source** (`@noname/contracts/src/edge.ts`) inferred into both runtimes —
  do not fork types while splitting the aggregates.

## 5. Enforcement (make it stay fixed)

| # | Check | Where | Fails when |
|---|---|---|---|
| 1 | **Query-count budget** for the storefront read path: a counting fake storage/flags/audiences asserts `≤ 6` storage calls and **`0`** writes for an anonymous render, `≤ 10` with a personalized visitor | `packages/server/src/domains/edge/service.query-count.test.ts` (fake-builder already exists in `service.test.ts`) | a new per-request read or write is added to `getSchema` |
| 2 | **Published-immutability property test:** publish a layout, `update()` it, assert the published body is byte-identical and that a second row/version exists | `packages/server/src/domains/documents/services/published-immutability.test.ts` | fails today — this is the `SRV-CX-03` acceptance test, written first |
| 3 | **Adapter bound lint:** a source-scanning test over `**/adapters/postgres.ts` that requires `.limit(` in every `.select()` chain and forbids `.delete(` without `.limit(` unless the file is on a named allowlist (`purgeExpired`, retention sweeps) | `packages/server/src/domains/__tests__/adapter-bounds.test.ts` (`vitest` `include` already covers `packages/**/*.test.ts`) | a new unbounded list/delete appears (`SRV-CX-06`, `SRV-CX-12`) |
| 4 | **Adapter transaction lint:** same scanner — a function containing ≥2 `db.insert`/`db.update`/`db.delete` must contain `db.transaction`, allowlisted per function | `packages/server/src/domains/__tests__/adapter-transactions.test.ts` | a new multi-write method ships without a transaction |
| 5 | **Import-direction test:** `edge` may import other domains' `ports` and `index` only — no `adapters/`, no `routes/`, no `services/`; comma-separated allowlist in the test | `scripts/check-domain-boundaries.ts` wired into `package.json` `scripts.check` + CI, plus a vitest mirror for fast feedback | the current 5 violations (`SRV-CX-12`) are the initial failing set |
| 6 | **Fail-closed secrets test:** with `PREVIEW_SESSION_SECRET`/`AUTH_SECRET` unset, `signPreviewSession` throws and `verifyPreviewSession` returns `null` | `packages/server/src/domains/preview/token.test.ts` | the dev fallback is reintroduced (`SRV-CX-01`) |
| 7 | **Durability test:** apply a Yjs update, do not advance the 5s timer, destroy the manager, rebuild it — the update must be present | `packages/server/src/domains/collab/richtext-yjs-room.durability.test.ts` | persistence reverts to a debounce-only write (`SRV-CX-10`) |
| 8 | **Room GC test:** a fake socket that never emits `close` must still be removed by the sweep after the idle window | `packages/server/src/domains/collab/layout-room.gc.test.ts` | teardown depends on the client again (`SRV-CX-11`) |
| 9 | **Single-reader test** for settings: instrument the adapter, render one page, assert exactly **1** `getTenantSettings` call | `packages/server/src/domains/edge/tenant-settings-reads.test.ts` | a fourth direct caller appears (`SRV-CX-08`) |

`biome.json` cannot express 3–5; that is why they are tests rather than lint rules — a test in the
same suite as the code is also the version that runs locally on save.

## 6. Not verified

- **Preview token forgery was not executed** against a running server (`static-only`). One-step
  check: start the API with `PREVIEW_SESSION_SECRET` and `AUTH_SECRET` unset, mint
  `base64url({"orgId":"<org>","snapshotId":null,"exp":<future>})` + `HMAC-SHA256` with
  `"dev-preview-session-secret-do-not-use-in-production"`, set it as `nn_preview`, and request
  `/api/edge/schema/<siteId>`; if a `preview`-environment layout returns, `SRV-CX-01` is confirmed
  end-to-end.
- **The exact per-request query count** in `SRV-CX-04` (9–13) is counted statically from the call
  graph, not measured. One-step check: enable Drizzle's logger around a single
  `GET /api/edge/schema/:siteId` and count `query:` lines; enforcement check 1 turns this into a
  permanent measurement.
- **`createDocument` on an existing identity throws an untranslated unique violation.** The unique
  index makes it certain a non-null `latestVersion` is followed by a 23505, but I did not find the
  test that shows the resulting user-visible error, so the *symptom* ("creating a duplicate layout
  variant 500s") is unproven. One-step check: `POST /api/documents/layouts` twice with the same
  `templateName`/`segment` and read the response.
- **Audience broadcast truncation** at >5,000 members is read off the `Math.min(..., 5_000)` clamp
  ([audiences/adapters/postgres.ts:394](../../../packages/server/src/domains/audiences/adapters/postgres.ts:394));
  whether the caller surfaces the truncation to the operator was not traced. One-step check: grep the
  broadcast call site for a length/`hasMore` return.
- **Collab memory growth** was not observed under load. The leak path is proven statically (room
  teardown only from `onClose`, no sweep) but the rate is unknown.
- **`documents` table row count per identity in production** — the claim that `version` is always 1
  depends on no legacy rows existing outside the current unique index. One-step check:
  `SELECT count(*) FROM (SELECT org_id,type,key,segment,environment FROM documents GROUP BY 1,2,3,4,5
  HAVING count(*) > 1) t` and `SELECT max(version) FROM documents`.
- **The `flag.evaluated` event has no subscriber** (asserted at
  [evaluation.ts:120-125](../../../packages/server/src/domains/flags/evaluation.ts:120)); not
  re-verified across the whole workspace, so the Redis publish in `SRV-CX-05` may or may not be
  load-bearing.
- **`AUTH_SECRET` is not the auth signing key** — it is referenced only by `preview/token.ts` and
  `reports/token.ts` in `packages/server/src`, so the shared-key claim in `SRV-CX-01` is limited to
  those two link-token capabilities, not to session signing.
