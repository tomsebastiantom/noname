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

**One writer.** `domains/tenant/site-domain.ts` owns a slug change: normalize → validate (pattern,
length, reserved, `platform`) → uniqueness (`resolveStoreSlug`) → write the settings document → sync
the directory projection → audit → purge both slugs at the edge. Both HTTP surfaces call it:

| Surface | Route | Authority |
|---|---|---|
| tenant admin | `GET/PUT /api/tenants/domain` | `TENANT_MANAGE`; target org is the authenticated org, only |
| platform override | `GET/PUT /api/platform/tenants/:orgId/domain` | platform operator + `releases:platform_read/write` |
| legacy settings write | `PUT /api/documents/tenant_settings/default` | delegates any `slug` to the same service; refuses `null` |

**Cross-tenant is refused, not stripped.** The tenant route derives `orgId` from the edge-signed
request; a body carrying `orgId` answers **403**, and the contract change schema is `.strict()` so the
field cannot be silently dropped. The service repeats the check for `via: "tenant"` so a future caller
that skips the route cannot bypass it. Renaming another tenant is only possible through the platform
route, which is the one place cross-tenant authority exists (`platform/site-id.ts`).

**The cache owner owns the key.** The API does not delete KV keys. It posts **slugs** to the edge's
`POST /internal/cache/slug-invalidate`, and the edge derives `slug:<slug>` with the same
`slugCacheKey` its resolver writes with, deletes KV, and forgets the isolate's memory entry (a KV
delete alone leaves the isolate answering from `memCache`). The call is authenticated with the shared
`WORKER_SERVER_SECRET` as the API's **system identity** (empty org/user/role); the edge refuses any
signed identity that names a user, so a captured edge→origin signature cannot be replayed into a purge.
The request carries HMAC + issue time, so replay is bounded to the existing 300 s window.

**Order: write → audit → purge.** The reverse order (purge then write) opens a window in which a
request re-caches the old mapping *after* the authoritative write — a silent stale key with no error.
With this order a purge failure is loud: the audit row records `edgeInvalidation: "failed"` and the
route answers **503** naming `slug:<old>` and `slug:<new>`. The rename has committed at that point, so
the audit must exist; the 300 s TTL is the backstop, and the operator's fix is a re-purge, not a second
rename.

**The directory is a projection.** `tenant_directory.slug` is kept equal to the current public slug.
Its unique index is what actually frees the old slug: leaving the stale value would let one rename burn
a hostname forever (tenant B could never be provisioned with it). The purge saga deletes the IdP org by
`orgId`, not by slug, so nothing depends on the historical value.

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
  without enumerating paths. A crawler may see the old tenant's HTML for up to 300 s after a rename.
  Named as a residual; it is a staleness window, not a wrong-tenant resolution.
- **The platform console control** for the override needs a catalogue entry + registry line, which are
  integrator-owned hot files; the route and the component are delivered, the wiring is the handoff.
- **An automatic purge retry/outbox** is not built. A failed purge is 503 + audit; the TTL is the
  bound. If renames become frequent, the durable retry belongs in the same place as the audit stream.

## 5. Verification

- `packages/server/src/domains/tenant/site-domain.test.ts` — one writer, both keys purged, audit
  written (including on purge failure), cross-tenant 403, reserved/invalid 400, uniqueness 409, no-op
  repairs the projection.
- `packages/server/src/domains/tenant/http/routes/site-domain.test.ts` — the tenant route refuses a
  body `orgId` (403) and never reaches the service.
- `packages/server/src/domains/tenant-registry/http/domain.test.ts` — the platform override, and the
  permission split between read and write.
- `packages/workers/src/routes/cache-purge.test.ts` — **the two keys**: `slug:<old>` and `slug:<new>`
  are deleted from KV and from isolate memory; unsigned, user-signed and wrong-secret requests are
  refused; a KV failure is a 502, not a silent success.
- `packages/server/src/domains/edge/slug-cache.test.ts` — the API posts slugs (never keys), signs the
  system identity, and fails closed when `EDGE_ORIGIN`/`WORKER_SERVER_SECRET` are unset.
- `packages/client/src/admin/components/settings/site-domain-client.test.ts` — every answer parsed at
  the wire, the strict body, a 409 surfaced with its code.
- `packages/contracts/src/tenant.test.ts` — the route/table shapes and the strict change body.

Operational requirement: `EDGE_ORIGIN` (dev: `http://127.0.0.1:8787`) and the existing
`WORKER_SERVER_SECRET` must be present in the API environment. Without them a slug change fails with a
named 503 — by design, because the alternative is a rename that cannot invalidate the edge.
