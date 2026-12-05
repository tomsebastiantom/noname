# G1 — site domain admin surface, and the edge slug-cache purge

**Date:** 2026-12-05 · **Lane:** L9 `tenant-domain` · **Base:** `13b0ca44` · **Scope:** RFC-BACKLOG-VERIFIED G1 only
**Ledger:** [../progress/L9.md](../progress/L9.md) · **Related:** [../2026-11-28/BOOTSTRAP-AND-MANIFEST.md](../2026-11-28/BOOTSTRAP-AND-MANIFEST.md),
[../2026-07-25/PHASE-3-STORE-SLUG.md](../2026-07-25/PHASE-3-STORE-SLUG.md)

---

## 1. Root cause — why the backlog says "no domain route" and why it matters

The slug is `tenant_settings.slug`, and the only writer was `PUT /api/documents/tenant_settings/default`,
which wrote it inline next to locales and branding (`domains/documents/http/routes/tenant-settings.ts`
before this round). Three consequences followed from that one shape, and no admin route existed to
change it:

1. **A rename left the old site serving.** The edge resolves `Host → slug → org` through KV
   (`packages/workers/src/resolve-slug.ts`): a hit is cached as `slug:<slug>` for **300 s**, a
   definitive 404 is cached as a negative entry for **60 s**. Nothing purged either key. After a
   rename, `old-site.host` kept resolving to the renamed org until the TTL expired.
2. **A newly claimed slug could be unreachable.** The negative entry is the mirror image: if someone
   visited `new-site.host` before the tenant claimed it, the 404 was cached and the tenant that just
   renamed into it stayed invisible for the miss window.
3. **A bad slug was a 500.** `assertValidStoreSlug` throws a plain `Error`; the kernel maps only
   `DomainError` to a status, so a reserved or malformed slug answered 500 instead of 400. The same
   path accepted `slug: null`, which releases a hostname without a replacement to purge.

`platform` was not claimable *by the provisioning route* (`tenant-registry/provisioning/http/api.ts`
refines it away) but **was** claimable through a settings write, because the shared reserved set cannot
contain it: `storeSlugFromHost` uses that same set, and the platform console must keep resolving
`platform.localhost` to `PLATFORM_ORG_ID`.

## 2. The shape

**One writer, at the store too.** `domains/tenant/site-domain.ts` owns a slug change: read fresh →
normalize → policy check (`platform`) → one settings write (validation and uniqueness live in that
write) → audit → purge both slugs → directory sync. "One writer" is enforced by the port, not by
convention: `TenantSettingsUpsert.slug` is **optional**, and the store preserves the stored slug when
it is omitted. Every other writer — auth config, provider publish, integrations (three sites),
publishable-key rotation, the legacy settings PUT — omits it. Before that, a branding write that had
read the document before a rename landed `slug:old` afterwards, with no audit and no purge.

| Surface | Route | Authority |
|---|---|---|
| tenant admin | `GET/PUT /api/tenants/domain` | `TENANT_MANAGE` on both; target org is the authenticated org, only |
| platform override | `GET/PUT /api/platform/tenants/:orgId/domain` | platform operator + `releases:platform_read/write`; an unknown or soft-deleted tenant is **404** |
| legacy settings write | `PUT /api/documents/tenant_settings/default` | delegates the **whole write** (slug + patch) to the same service; refuses `null` |

**Cross-tenant is refused, not stripped.** The tenant route derives `orgId` from the edge-signed
request; a body carrying `orgId` answers **403**, and the contract change schema is `.strict()` so the
field cannot be silently dropped. The service repeats the check for `via: "tenant"` so a future caller
that skips the route cannot bypass it. Renaming another tenant is only possible through the platform
route, which is the one place cross-tenant authority exists (`platform/site-id.ts`).

**The cache owner owns the key.** The API does not delete KV keys. It posts **slugs** to the edge's
`POST /internal/cache/slug-invalidate`, and the edge derives `slug:<slug>` with the same
`slugCacheKey` its resolver writes with, deletes KV, and forgets the isolate's memory entry (a KV
delete alone leaves the isolate answering from `memCache`). The call is signed with the shared
`WORKER_SERVER_SECRET` under a **distinct service identity** (`internal`/`api`), and the identity's
`role` is the SHA-256 of the request body — so a captured edge→origin user signature is refused, and a
captured purge signature cannot be replayed with a different slug list. Same-list replay inside the
300 s issue window is idempotent by construction. The API also refuses a 200 that does not report a
key for every requested slug (`{purged: []}` is a failed invalidation, not a success to audit).

**Order: write → audit → purge → directory.** The audit comes before the purge so a committed rename
has a row even when the edge call fails, and a retry can recover `previousSlug` from it. The directory
sync comes last, so its failure cannot sit between the write and the purge. `assertReady()` is called
**before any state change**: a deployment without `EDGE_ORIGIN` refuses the rename instead of
discovering it after the write.

Every post-write failure is recorded and loud:

| Failure | Audit | Answer |
|---|---|---|
| purge fails | the change row, plus `tenant.slug.change_incomplete` with `edgeInvalidation: "failed"`, `directorySync: "pending"` | 503 naming both `slug:` keys |
| directory sync fails (after a successful purge) | `tenant.slug.change_incomplete` with `edgeInvalidation: "purged"`, `directorySync: "failed"` | 503 |
| audit fails | nothing to record | the write stands and the error surfaces |

A retry of the same slug is the **repair path**: the no-op branch re-purges the current slug, and if a
`change_incomplete` row says a purge failed, it also re-purges the `previousSlug` recovered from that
row. A repair that fails is recorded the same way (`change_incomplete`, `edgeInvalidation: "failed"`)
and answers 503 — the patch it carries may already be written, so it must not be a bare error. (If the
*change audit* itself failed, only the new slug is known on retry; the old key is then TTL-bounded.)
**Recovery bound:** `listAudit` returns the newest audit page for the org (200 rows). If enough audit
rows accumulated after the failure that the `change_incomplete` row falls outside that page, the repair
cannot recover `previousSlug` and purges the new slug only — the old key is then TTL-bounded. A
successful repair leaves the failure row in the stream, so later saves of the same slug re-purge the
old key idempotently.

Every 503 from the write path carries the same context — `previousSlug`, `slug`, the `slug:` keys and
the underlying reason — including a purge failure, where the port's own context-free error is wrapped
rather than rethrown. The message always says the rename **committed**; the answer must not be
confused with a pre-write refusal.

**The directory is a projection.** `tenant_directory.slug` is kept equal to the current public slug.
Its unique index is what actually frees the old slug: leaving the stale value would let one rename burn
a hostname forever (tenant B could never be provisioned with it). The sync is required in the service's
dependencies — silently skipping it would reintroduce exactly that. The purge saga deletes the IdP org
by `orgId`, not by slug, so nothing depends on the historical value.

**Validation has one owner.** `TenantSettingsService.upsert` validates the slug (pattern, length,
reserved) and enforces uniqueness; a duplicate is `CONFLICT` (409), the same code the unique index
produces, and a reserved/malformed value is `VALIDATION_ERROR` (400). `assertValidStoreSlug` throws a
typed `InvalidStoreSlugError` instead of a bare `Error` (which used to surface as a 500), and the
pattern has one spelling: `isValidStoreSlug` in `@noname/shared`. The **reservation** is shared too —
`isReservedStoreSlug` — so the provisioning route applies shape **and** claimability instead of
creating a tenant with `admin`, a slug the settings write would then refuse. (`platform` stays a
separate check because the resolver must keep answering `platform.localhost`.)

## 3. Options and precedents

| Option | Why it lost |
|---|---|
| **A. API calls the Cloudflare KV REST API** | Needs a second credential (account id + token + namespace id) in every deployment, has no local/dev or test path (wrangler's KV is not the REST surface), and makes the API the second owner of the key format. |
| **B. The edge purges on the proxied response** | The edge would have to parse an origin response header for `old`/`new`, which only works for requests whose Host is the tenant and makes the proxy know the domain model. A platform-console rename has no tenant host. |
| **C. Purge before the write** | Clean retry, but a request between purge and write re-populates `slug:<old>`, and that stale key outlives the write silently. |
| **D. Authenticated edge endpoint; caller names slugs (chosen)** | The cache owner keeps the key namespace; the caller states intent; one endpoint serves any future cache consumer. Precedent: Cloudflare's cache-purge API (callers name URLs/tags, never storage keys), Next.js `revalidateTag`, Varnish `BAN`, Fastly `PURGE`. |

Rejected smaller shapes: keeping the settings write inline and adding audit/purge at the route (two
writers, and the seeding path bypasses it); purging by enumerating possible keys (unbounded, and wrong
for hashed keys such as `bot-schema:*`).

## 4. What this deliberately does not do

- **Custom domains** (`shop.example.com`) remain out of scope — the slug is the identity; the backlog
  row is about the slug.
- **`bot-schema:` entries** are keyed by `siteId + path` digests, so they cannot be purged by slug
  without enumerating paths. A crawler may see the old tenant's HTML for up to 330 s after a rename.
  Named as a residual; it is a staleness window, not a wrong-tenant resolution.
- **The platform console control** for the override needs a catalogue entry + registry line, which are
  integrator-owned hot files; the route and the component are delivered, the wiring is the handoff.
- **An automatic purge retry/outbox** is not built. A failed purge is 503 + audit; the TTL is the
  bound. If renames become frequent, the durable retry belongs in the same place as the audit stream.
- **Repair is bounded by the audit page.** `pendingPreviousSlug` reads the newest 200 audit rows for
  the org; if the `change_incomplete` row is older than that, a retry can only purge the new slug. The
  old key is then TTL-bounded. A dedicated "pending repairs" index would remove the bound; it is not
  worth a table for a failure this rare.

## 4a. The real convergence bound

`slug:<slug>` is cached for 300 s with up to 10 % jitter (**≤330 s**), and a negative miss for 60 s
(**≤66 s**). A purge deletes the key in the edge's KV and forgets the entry in the serving isolate's
memory: that isolate is correct immediately. **Other isolates and other PoPs converge asynchronously**
(KV propagation is not instantaneous), so "the old host stops resolving" is bounded by the TTL above,
not by the response. Two consequences are stated rather than implied:

- the live walk proves the delete was issued and the new host resolves; it does not prove every PoP has
  converged (the workspace has one isolate);
- a visitor routed to an isolate that already has the old entry in memory keeps the old mapping until
  that isolate's memory TTL expires — the same ≤330 s bound.

## 5. Verification

- `packages/server/src/domains/tenant/site-domain.test.ts` — the post-write chain in order
  (write → audit → purge → directory); both keys purged; **a directory failure still purges and audits**
  with `directorySync: "failed"`; **a retry after a failed purge re-purges the recovered old slug**;
  **a failed repair purge is recorded, not a bare 503**; `assertReady` fails before any read/write;
  audit-before-purge; fresh read of `previousSlug`; one-write patch; cross-tenant 403; reserved
  `platform` 400; and every committed-change 503 names the keys and the reason.
- `packages/server/src/domains/tenant-registry/provisioning/http/api.test.ts` — creation refuses a
  reserved label (`admin`, `www`), a non-shape slug (`a--b`) and `platform`, and still creates an
  ordinary tenant.
- `packages/server/src/domains/documents/adapters/postgres-settings-merge.test.ts` — **the one-writer
  invariant**: read → rename → branding write does not revert the slug.
- `packages/server/src/domains/documents/services/tenant-settings.service.test.ts` — 400 for a
  reserved/malformed slug (typed error), 409 for a duplicate, `getFresh` bypasses the cache.
- `packages/server/src/domains/tenant/http/routes/site-domain.test.ts` — the tenant route refuses a
  body `orgId` (403), needs `TENANT_MANAGE` for the read, and never reaches the service on refusal.
- `packages/server/src/domains/tenant-registry/http/domain.test.ts` — the platform override, the
  permission split, and **404 for an unknown or soft-deleted tenant**.
- `packages/workers/src/routes/cache-purge.test.ts` — **the two keys**: `slug:<old>` and `slug:<new>`
  are deleted from KV and from isolate memory; unsigned, user-signed, wrong-secret and **wrong-body**
  requests are refused; a 200 that purges nothing and a KV failure are failures, not success.
- `packages/server/src/domains/edge/slug-cache.test.ts` — the API posts slugs (never keys), signs the
  service identity with the body digest, refuses `{purged: []}`, and fails closed when
  `EDGE_ORIGIN`/`WORKER_SERVER_SECRET` are unset.
- `packages/client/src/admin/components/settings/site-domain-client.test.ts` — every answer parsed at
  the wire, the strict body, a 409 surfaced with its code, and a post-commit 503 recognised so the
  panel re-reads the slug.
- `packages/contracts/src/tenant.test.ts` — the route/table shapes, the strict change body, the purge
  route and the service identity.
- `packages/shared/src/store-slug.test.ts` — `isValidStoreSlug` as the one shape rule and the typed
  `InvalidStoreSlugError`.

Operational requirement: `EDGE_ORIGIN` (dev: `http://127.0.0.1:8787`) and the existing
`WORKER_SERVER_SECRET` must be present in the API environment. Without them a slug change fails with a
named 503 — by design, because the alternative is a rename that cannot invalidate the edge.
