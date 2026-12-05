> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/server` — content, experience, edge rendering, collaboration — audit (part 2)

> **Scope:** continuation of [part 1](PKG-server-03-content-experience.md) — findings `SRV-CX-07` … `SRV-CX-12`.
  > **Date:** 2026-11-26. **Status:** analysis only; no code changed.
  > Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md) · [part 1](PKG-server-03-content-experience.md)

## 3. Findings in detail (continued)

### `SRV-CX-07` — The port is single-row shaped, so every batch is a loop of awaits

- **Symptom:** resolving a page with three rich-text fields, or writing one content entry with a
  media list, issues one query per embedded id — up to 50 sequential round-trips on a read that a
  user is waiting for.
- **Evidence:** [refs/resolve.ts:45-46](../../../packages/server/src/domains/documents/refs/resolve.ts:45)
  — `for (const documentId of unique) { const base = await storage.findDocumentById(orgId, documentId); ... }`
  (bound `MAX_BATCH = 50` at line 21; a second query for the same row at line 72 via `getAsset`);
  reached from the edge read path through `content.resolve` →
  [richtext-field-resolve.ts:28-35](../../../packages/server/src/domains/documents/shared/richtext-field-resolve.ts:28).
  Writes: [content-write.ts:61-84](../../../packages/server/src/domains/documents/services/content-write.ts:61)
  loops schema fields and `await`s `findDocumentById` per media item (line 98) on **every** create and
  update. Other instances: [audiences/adapters/postgres.ts:60-73](../../../packages/server/src/domains/audiences/adapters/postgres.ts:60)
  (one query per definition inside `Promise.all`), [audiences/service.ts:204-212](../../../packages/server/src/domains/audiences/service.ts:204)
  (one binding query per membership), [forms/submissions.service.ts:267-278](../../../packages/server/src/domains/forms/submissions.service.ts:267)
  (one form-version lookup per distinct revision on the page — bounded by page size, but not
  batched). Count: **5** N+1 sites in scope; **2** of them (`refs/resolve.ts`, `content-write.ts`) are
  on paths a user waits for.
- **Root cause:** RCX-4 — `DocumentStorage` exposes only `findDocumentById`, never
  `findDocumentsByIds`, so batching is impossible at the call site even when the caller knows the
  whole set.
- **Impact now:** proportional to document complexity; a content type with a 12-image gallery costs
  13 queries to save.
- **Impact at 10×:** p95 latency on the storefront is dominated by the shortest query repeated N
  times; connection-pool churn from sequential round-trips.
- **Fix:** add batch reads to the ports that need them —
  `findDocumentsByIds(orgId, ids): Map<id, DocumentDTO>`, `getActiveBindingsFor(orgId, keys[])`,
  `findContentTypesByNames(orgId, names[])`, `findFormVersions(orgId, pairs)` — implemented with one
  `inArray`/`join` each, and use them at the five sites above. `getAsset` inside `resolveDocumentRefs`
  disappears (the row is already loaded).
- **OSS precedent:** Rails' `includes`/`preload` and Prisma's `findMany({ where: { id: { in } } })`
  exist because the same shape recurs; the DataLoader pattern (per-request batching + memoisation)
  is the framework-independent version of the same invariant: *a batch key must have a batched
  reader*.
- **Effort / risk:** M / low. **Depends on:** `SRV-CX-02` (the batch methods belong on the split
  ports). **Do not:** wrap the loop in `Promise.all` — that trades latency for pool exhaustion and
  keeps the query count.

### `SRV-CX-08` — Tenant settings are cached in a service, but the port is read directly by its own domain

- **Symptom:** the 30-second tenant-settings cache exists and works, yet the storefront still reads
  the same row two to three more times per render, because the domain's own services bypass the
  cached service and call the adapter.
- **Evidence:** the cache lives in `createTenantSettingsService`
  ([tenant-settings.service.ts:39,108-141](../../../packages/server/src/domains/documents/services/tenant-settings.service.ts:39)),
  which calls `storage.getTenantSettings` at line 119 — and four other call sites call the **same
  port method** directly, outside the cache:
  [pages.service.ts:25](../../../packages/server/src/domains/documents/services/pages.service.ts:25),
  [shared/locale.ts:13](../../../packages/server/src/domains/documents/shared/locale.ts:13),
  [shared/richtext-field-resolve.ts:26](../../../packages/server/src/domains/documents/shared/richtext-field-resolve.ts:26),
  [service.ts:42](../../../packages/server/src/domains/documents/service.ts:42) (the facade's own
  `resolveRefs` bypasses the sub-service it just constructed on line 25).
  Count: **4 of 5** readers of `getTenantSettings` bypass the cache; `pages.service.ts:25` is on the
  storefront route resolution path and `richtext-field-resolve.ts:26` runs once per rich-text field.
- **Root cause:** RCX-5 — the cache is a property of an object, not of the port method, so "read
  tenant settings" has two implementations and only one is safe; nothing in the type system prefers
  the cached one.
- **Impact now:** ~1–4 extra SELECTs per render (a large share of `SRV-CX-04`'s count) and a
  consistency split: after `upsert`, the cached readers see the new value immediately, the direct
  readers see whatever the database said — they can disagree within a request.
- **Impact at 10×:** the "one settings row per org" read becomes a top-5 query by volume.
- **Fix:** remove `getTenantSettings` from the public `DocumentStorage` port; keep it on a private
  `TenantSettingsReader` that only `createTenantSettingsService` receives, and inject
  `TenantSettingsService` into `pages`, `locale` helpers and `resolveRefs`. The invariant afterwards:
  *there is exactly one function that reads that row, and it caches.*
- **OSS precedent:** this is the "repository owns its cache" rule from Spring's `@Cacheable` on a
  repository method, and the reason Rails' `ActiveSupport::Cache` wraps the accessor rather than
  exposing a second raw finder. Cache-aside is only correct when the uncached path does not exist.
- **Effort / risk:** S / low. **Depends on:** none (do it before `SRV-CX-04`). **Do not:** add a
  second cache in front of the direct call sites.

### `SRV-CX-09` — Audience membership is computed on write and cannot be recomputed

- **Symptom:** activating a new audience definition version does not re-evaluate anyone; existing
  members keep the old `definition_version` until their next matching activity. There is no backfill,
  and the raw facts needed to backfill are erased once an activity is processed.
- **Evidence:** membership *is* write-computed (the good half): `processActivity` evaluates the active
  versions and writes assignments in one transaction
  ([audiences/service.ts:129-191](../../../packages/server/src/domains/audiences/service.ts:129),
  [adapters/postgres.ts:302-380](../../../packages/server/src/domains/audiences/adapters/postgres.ts:302)).
  But `activateVersion` only flips statuses — it never touches `audience_assignments`
  ([audiences/service.ts:80-86](../../../packages/server/src/domains/audiences/service.ts:80)
  → [adapters/postgres.ts:91-144](../../../packages/server/src/domains/audiences/adapters/postgres.ts:91)),
  and the receipt that would let you replay is destroyed on completion:
  [adapters/postgres.ts:370-378](../../../packages/server/src/domains/audiences/adapters/postgres.ts:370)
  sets `subjectUserId: null, facts: {}` — the activity log keeps the id and drops the payload.
  `grep -rn "backfill\|recompute" packages/server/src/domains/audiences` → **0 matches**. Read-side
  cardinality: `getActiveMemberships` is per (org, user) and unbounded
  ([adapters/postgres.ts:398-421](../../../packages/server/src/domains/audiences/adapters/postgres.ts:398)),
  `listActiveMemberUserIds` silently caps at 500 by default / 5,000 max
  ([adapters/postgres.ts:381-396](../../../packages/server/src/domains/audiences/adapters/postgres.ts:381)),
  so a broadcast to a 20,000-member audience silently reaches 5,000. Tables that grow as
  (org × user × audience): `audience_assignments` ([schema.ts:184-211](../../../packages/server/src/domains/audiences/schema.ts:184)),
  (org × activity): `audience_assignment_history` (213-240), and (org × user × session × page)
  `audience_experience_decisions` (95-131).
- **Root cause:** RCX-6 — a derived fact was stored without the log that would let it be re-derived;
  the receipt is a dedupe key that was asked to be an event log and then had its payload deleted.
- **Impact now:** a targeter fixes a rule, activates it, and the audience "does not change" — the
  most common support ticket this feature will generate; membership counts and broadcast reach
  disagree past 5,000 members.
- **Impact at 10×:** assignments are the growth table (users × audiences), and the missing replay
  means the only remediation is "wait for users to act again".
- **Fix:** (a) keep the processed receipt's `facts` (it is already bounded by the retention gate) or
  write the activity to an append-only `audience_activities` table; (b) a `recomputeAudience(orgId,
  audienceKey, version)` command that replays the retained window into assignments inside one
  transaction, invoked on activation and exposed for manual re-run; (c) make
  `listActiveMemberUserIds` return a cursor and log when it truncates, instead of a silent cap.
- **OSS precedent:** Segment/Unleash compute audience membership from an event stream that is
  retained precisely so a definition change can be replayed; the invariant is *a derived set must
  declare the log it is derived from*. Amplitude/Mixpanel cohorts keep the source events for the
  cohort's lifetime for the same reason.
- **Effort / risk:** M / medium. **Depends on:** `SRV-CX-06` (shared retention gate).
  **Do not:** recompute synchronously inside `activateVersion` over the whole tenant — that turns an
  admin click into an unbounded job.

### `SRV-CX-10` — Rich-text collaboration persists by debounce and silently skips published documents

- **Symptom:** a rich-text edit lives only in one process's Y.Doc until a 5-second debounce writes the
  whole field; if the process dies first, the keystrokes are gone with no error. If the content entry
  is not `draft`, the persist is a silent no-op — the editor shows "saved" and nothing is written.
  Cross-replica, an update published to Redis for a room this replica does not host is dropped.
- **Evidence:** [richtext-yjs-room.ts:144-172](../../../packages/server/src/domains/collab/richtext-yjs-room.ts:144) —
  `persistRoom` reads the row and `if (!row || row.orgId !== ... || row.status !== "draft") return;`
  (line 149) with **no log**; the only durable write is a full-field re-serialisation through
  `content.updateById` (line 158), scheduled by a 5s timer (lines 16, 136-142). The Y.Doc itself is
  never stored — contrast the layout room, which has a real chunk store
  ([layout-room.ts:298-302](../../../packages/server/src/domains/collab/layout-room.ts:298),
  [postgres-automerge-storage.ts:16-18](../../../packages/server/src/domains/collab/postgres-automerge-storage.ts:16)).
  Relay: [richtext-yjs-room.ts:227-231](../../../packages/server/src/domains/collab/richtext-yjs-room.ts:227) —
  `if (!room) return;` discards the update for a room with no local instance, with a comment
  explaining that the *other* replica "will persist it on its own" — true only if that replica is
  still alive. Layout rooms additionally re-publish a **full `Automerge.save()` snapshot** on every
  change ([layout-room.ts:337-343](../../../packages/server/src/domains/collab/layout-room.ts:337)),
  so a 200 KB spec is serialised and broadcast per keystroke.
- **Root cause:** RCX-6 — the CRDT was treated as a cache of a JSON column rather than as the
  durable state, so persistence is a timer racing the process.
- **Impact now:** up to 5s of lost typing per crash/deploy (the shutdown flush at
  [richtext-yjs-room.ts:302-329](../../../packages/server/src/domains/collab/richtext-yjs-room.ts:302)
  covers graceful shutdown only); a published entry's edits are discarded without a trace.
- **Impact at 10×:** with N replicas, the probability that a debounce window contains a deploy
  restart grows with N, and every lost edit is unprovable after the fact.
- **Fix:** persist the Yjs update stream, not the flattened field — one row per
  `(org, document, fieldKey, locale, updateSeq)` (or the existing chunk-store interface, which is
  already generic over `layoutDocumentId`); load state on room creation; keep the 5s write of the
  derived JSON only as a read-model projection; make the relay apply-or-persist (never drop); replace
  the silent `status !== "draft"` return with a `ConflictError` surfaced to the socket; publish Yjs
  update deltas over Redis rather than whole Automerge snapshots.
- **OSS precedent:** Hocuspocus has a pluggable `Database` extension that persists Yjs updates on
  every transaction (debounced but durable and replayed on load), and deletes awareness state on
  disconnect; y-redis/y-websocket's canonical pattern is "persist the update, broadcast the update".
  tldraw GCs rooms only after the document is flushed, never on a pure timer.
- **Effort / risk:** M / medium. **Depends on:** `SRV-CX-11` (same room lifecycle). **Do not:** lower
  the debounce — that multiplies full-field writes without making them durable.

### `SRV-CX-11` — A 60-second ticket authorizes an unbounded socket, and a missed close leaks the room

- **Symptom:** a user removed from a project keeps editing until they disconnect; a ticket is valid
  for 60 seconds and is checked exactly once, at `onOpen`. Room teardown depends on that same close
  event arriving: if it does not, the room, its Automerge repo and its peer map stay in memory
  forever.
- **Evidence:** tickets are minted with `TICKET_TTL_SEC = 60`
  ([collab-ticket.ts:4](../../../packages/server/src/domains/collab/collab-ticket.ts:4),
  [richtext-collab-ticket.ts:4](../../../packages/server/src/domains/collab/richtext-collab-ticket.ts:4))
  and verified only in `onOpen`
  ([collab/routes.ts:173-177](../../../packages/server/src/domains/collab/routes.ts:173),
  [:269-282](../../../packages/server/src/domains/collab/routes.ts:269)); after the upgrade there is no
  timer, no re-check against `deps.authorization`, and no idle timeout. Teardown:
  [layout-room.ts:514-528](../../../packages/server/src/domains/collab/layout-room.ts:514) deletes the
  room only from `leavePeer`, which is only called from `onClose`
  ([routes.ts:231-238](../../../packages/server/src/domains/collab/routes.ts:231)); dead peers are
  pruned only as a side effect of *other* peers' presence messages
  ([layout-room.ts:49-58](../../../packages/server/src/domains/collab/layout-room.ts:49)) — one peer,
  one silent disconnect, no room teardown. `rooms`/`roomLoads` are plain process-local `Map`s
  ([layout-room.ts:111-112](../../../packages/server/src/domains/collab/layout-room.ts:111),
  [richtext-yjs-room.ts:134](../../../packages/server/src/domains/collab/richtext-yjs-room.ts:134)).
  Count: **2 of 2** room managers have no eviction independent of an explicit leave.
- **Root cause:** RCX-7 — authorization is modelled as a bearer token for the socket's lifetime
  instead of a session re-derived from the authorization port, and lifecycle is owned by the client's
  close event rather than by the server's clock.
- **Impact now:** a revoked editor keeps write access for as long as their browser holds the socket;
  a leaked room is a slow memory leak plus a stale in-memory document that will later overwrite
  Postgres on the next join.
- **Impact at 10×:** with replicas × documents × abandoned tabs, the leak is unbounded; the
  stale-room overwrite becomes the dominant data-loss path (it is already guarded by the
  `baselineSpec` comparison at [layout-room.ts:150-164](../../../packages/server/src/domains/collab/layout-room.ts:150),
  which is a workaround for exactly this).
- **Fix:** a periodic room sweep (every 60s): for each room, if every socket is closed or has been
  idle > 10 min, persist, `repo.shutdown()`, delete. Re-derive authorization on a heartbeat
  (`canEditLayoutDocument` already exists as a reusable port call,
  [layout-access.ts](../../../packages/server/src/domains/collab/layout-access.ts)) and close with
  4403 when it fails; treat the ticket as *bootstrap*, not as *authority*, and never re-mint past its
  TTL without a fresh permission check.
- **OSS precedent:** Hocuspocus runs `onDisconnect` plus a configurable `unloadImmediately`/timeout
  extension to destroy empty documents, and its `onAuthenticate` is re-run for reconnects — the
  invariant is *a room's lifetime is owned by the server and re-authorized, not by the client's
  socket*. tldraw's room GC uses an explicit idle timer for the same reason.
- **Effort / risk:** M / medium. **Depends on:** none. **Do not:** shorten the TTL — the expiry is
  never consulted after the upgrade, so the TTL does not bound anything.

### `SRV-CX-12` — Optional bounds and cross-domain imports hide truncation and layering breaks

- **Symptom:** three admin list endpoints return a silently truncated set with no way to ask for the
  next page; and `edge` reaches into three auth adapters, two auth implementation modules, one
  documents *service implementation* and one other domain's routes module.
- **Evidence:** `GET /api/documents/content/:type` takes no pagination parameters
  ([routes/content.ts:45-50](../../../packages/server/src/domains/documents/routes/content.ts:45)) →
  `findByType` passes no limit
  ([content.service.ts:67-70](../../../packages/server/src/domains/documents/services/content.service.ts:67))
  → the adapter defaults to 200 and caps at 500
  ([adapters/postgres.ts:193](../../../packages/server/src/domains/documents/adapters/postgres.ts:193)).
  Same shape for assets ([assets.service.ts:61-64](../../../packages/server/src/domains/documents/services/assets.service.ts:61))
  and layouts ([layouts.service.ts:193-201](../../../packages/server/src/domains/documents/services/layouts.service.ts:193)).
  `flags` is worse: `list` has **no** limit at all
  ([flags/adapters/postgres.ts:55-59](../../../packages/server/src/domains/flags/adapters/postgres.ts:55))
  and `listEvaluations` returns every matching row
  ([flags/adapters/postgres.ts:117-128](../../../packages/server/src/domains/flags/adapters/postgres.ts:117)).
  Layering, counted over the non-test `edge/*.ts` files (`from "../<domain>/…"`): **20** import
  statements, **13** distinct targets. Of the 13 targets, **5** are `ports`/service-interface modules
  (`analytics/ports`, `audiences/experience-attribution`, `audiences/membership`, `documents/ports`,
  `flags/ports`) and **1** is a pure helper (`audiences/audience-key`); the other **7** are
  implementation modules — **3** auth *adapters*
  (`../auth/adapters/zitadel/{authorizations,issuer,project-id}` at
  [schema-permissions.ts:8-10](../../../packages/server/src/domains/edge/schema-permissions.ts:8)),
  `auth/guards` and `auth/edge-assertion`, one documents *service implementation* for one string
  helper ([service.ts:19](../../../packages/server/src/domains/edge/service.ts:19)), and another
  domain's *routes* module ([api.ts:8](../../../packages/server/src/domains/edge/api.ts:8)). So
  **7 of 13** cross-domain targets bypass a port (7 of the 20 statements). The three "fine?" answers:
  importing `documents/ports`, `audiences/membership` and `flags/ports` is fine — they are
  interfaces. Importing `auth/adapters/*` is not: it pins `edge` to ZITADEL and makes the permission
  projection untestable without it.
- **Root cause:** RCX-4 — list bounds are optional in the type system, so "no limit" is expressible
  and the default silently wins; and the domain layout has no enforced import direction, so a helper
  is cheaper to import than to move.
- **Impact now:** a tenant with >200 entries of a type sees a list that silently omits the rest — the
  same class of failure as a lost write, with no error. Layering drift means an auth-provider change
  edits `edge`.
- **Impact at 10×:** truncation arrives earlier for the customers who matter most (largest catalogs);
  the adapter coupling blocks any second IdP.
- **Fix:** (a) a `Page` value object (`{ limit: number; cursor?: string }`) as a **required**
  parameter on every list method, with `limit` non-optional in the port types, and the routes accept
  `limit`/`cursor`; (b) `resolveSchemaPermissions` gets the caller's project roles from
  `AuthorizationPort` ([authorization-port.ts:43-52](../../../packages/server/src/domains/auth/authorization-port.ts:43)),
  which today exposes only six Keto tuple operations (`check`/`grant`/`revoke`/`list*`) and so needs
  one added `resolveProjectRoles(subjectId, projectId)` method, instead of importing the ZITADEL
  adapters directly; (c) `normalizeRoutePath` moves to `shared/`, and `readPreviewSession` moves
  behind an `EdgeSessionReader` port instead of importing `preview/routes`.
- **OSS precedent:** Medusa v2's rule "no module imports another module's implementation" (a module
  publishes a service interface; everything else is a workflow) is the enforced version of (b); the
  cursor-required list is what Stripe's and GitHub's APIs settled on after shipping offset pagination.
- **Effort / risk:** S (a) / M (b,c), risk low. **Depends on:** `SRV-CX-02` for the ports.
  **Do not:** raise `MAX_LIMIT` — a bigger silent truncation is still a silent truncation.

