# Bootstrap replaces the stored catalog manifest — 2026-11-28

> **Date:** 2026-11-28 · **Status:** adopted, implemented in the same change
> **Replaces:** `GET/PUT /api/tenants/:id/catalog` and the Redis-backed manifest store
> **Related:** [CONTEXT.md](../../CONTEXT.md) (vocabulary), [MULTI_TENANT_CATALOG](../2026-07-11/MULTI_TENANT_CATALOG.md) (original design), [PUBLIC-ACCESS-MODEL](../2026-09-07/PUBLIC-ACCESS-MODEL.md) (publishable key)

---

## 1. What the "catalog manifest" was

The client is one bundle serving many tenants. At boot it needs to know three things:

- which **platform build** it is talking to,
- which **first-party extensions** to mount (`commerce`),
- which **remote** Module-Federation entries to load (the tenant's own bundle).

That answer was called the catalog manifest and served from `GET /api/tenants/:id/catalog`.
It was stored as one JSON value at `tenant:manifest:<orgId>` in Redis and written by
`PUT /api/tenants/:id/catalog` (permission `TENANT_MANAGE`).

The response also carried `publishableKey`, merged in from tenant settings, and an unused
`marketplace` array.

## 2. What was wrong

1. **Redis was the only copy.** The July design said *Postgres holds the tenant catalog config, a cache
   serves it* ([§How It Gets Served](../2026-07-11/MULTI_TENANT_CATALOG.md)). The Postgres half was never
   built: the store went from an in-memory `Map` to Redis in `a8b56c2` and stopped. There is no manifest
   row anywhere — `documents` holds forms, layouts, pages, settings; zero manifest rows were measured.
   Observed consequence: after a Dragonfly pod was recreated during the B2 work, the demo manifest
   disappeared and the API **silently served `hash: "init"`, `extensions: []` with 200 OK**.
2. **The stored document mixed three kinds of data** — a build identity, an enablement decision and a
   credential (`publishableKey`), which is exactly why it had no natural durable home.
3. **`marketplace` was never written by anything** — a design field with no install flow behind it.
4. **The client cached the key indefinitely and treated 401 as "log in".** `sessionStorage` held the key
   for the whole tab; `apiFetch` calls `redirectToLoginAfterUnauthorized()` on any 401. Rotating the key
   therefore bounced anonymous visitors (mid-form-submission) to `/login` and cleared their session.

## 3. Decision

**The manifest becomes a computed view, not a stored document.**

```
GET /api/tenants/:id/bootstrap
→ { platform, extensions, private, publishableKey }

platform   ← release pointer (release.platformVersion + client_bundle digest), else { "1", "init" }
extensions ← tenant_settings.extensions            (Postgres, authoritative)
private    ← release pointer's client_bundle artifact (null when no release)
publishableKey ← tenant_settings.publishableKey    (Postgres, injected at read time)

Headers: Cache-Control: no-store
```

`PUT /catalog` is **deleted**. Enabling an extension is a tenant setting; assigning a bundle is a
release/pointer operation. Nothing remains that would deserve a public "replace the whole document" write.

### Where `extensions` lives and why

`tenant_settings.extensions: string[]`, in the existing `documents` row (`type=tenant_settings`,
`key=default`). It is tenant configuration with the same lifecycle as `auth`, `branding` and
`publishableKey`, and it inherits a write path that is already correct:

- the PUT route reads the current settings and merges field by field (`body.x ?? current.x`),
- the adapter merges again on write (`data.x ?? existingData.x`), which is how `publishableKey` survives
  unrelated writes,
- the read path is cached in-process for 30 s with event-bus invalidation and a generation fence.

No migration: `documents.data` is jsonb.

### Why the endpoint is renamed

"Catalog" already means the component registry (`packages/catalog`, `catalog-loader`). The endpoint
returns *which* catalogs to load, plus a public key — a boot document. `bootstrap` describes the
lifecycle (fetched once when the client boots), not the storage.

## 4. Publishable-key rotation: no grace period, client retries

Rotation (`POST /api/tenants/:id/publishable-key/rotate`) replaces the key immediately; only the new key
is stored. That is correct for a **public** credential and matches how public keys are treated elsewhere:
Stripe returns an authentication error for an expired key; a grace window that never closes is a known
anti-pattern. The JWKS-style overlap window is the right pattern for *signing* keys, because tokens issued
before the rotation must remain verifiable — a publishable key has no such obligation.

The stale-client problem is therefore fixed on the client, not on the server:

- **(a)** The key is read from the bootstrap document, which the client already fetches at boot. The
  separate `/catalog` fetch inside `forms-api` and the `sessionStorage` cache are removed.
- **(c)** An anonymous call that fails with **401 while a key was sent** triggers one forced bootstrap
  refetch (single-flight) and one retry. A second 401 is surfaced to the caller.
- Public calls stop using the auth-redirecting `apiFetch`: a 401 from a stale key must not navigate the
  visitor to `/login` or clear a signed-in session.

No schema change, no second key, no grace window. The cost is one failed request per tab that lived
across a rotation.

## 5. What is dropped, and why it is safe

| Dropped | Why |
|---|---|
| `tenant:manifest:<orgId>` reads/writes and `redis-manifest-store.ts` | No durable copy ever existed; the value is now derived. The build-status half (`tenant:build:<id>`) stays — it is genuinely transient. |
| `PUT /catalog` | Replaced by settings (`extensions`) and the release pointer (`private`). It was the only way to write a document that no longer exists. |
| `marketplace` in the response | Nothing ever wrote it. Restoring it requires an install flow; when that exists, its pin belongs in a release `config` artifact. |
| `publishableKey` on the stored manifest type | It was never stored by any writer; keeping it on the write type invited storing a credential in a public document. It is now response-only. |
| Client `sessionStorage` key cache | It made rotation invisible to open tabs; the key now arrives with the boot document. |

**Not dropped:** the `tenant:build:<id>` status store, the release/pointer model, `publishableKey` itself,
and the `private` remote entry (now sourced from releases).

## 6. Consequences and limits

- The demo tenant's previously stored manifest is ignored. Re-running `pnpm seed:demo` (or
  `seed:demo:commerce`) now writes `extensions` through tenant settings.
- Tenants with no settings row get `extensions: []` and `platform { "1", "init" }` — the same default as
  before, but now an intentional one.
- `platform.hash` is no longer a seed marker. Without a release it is `"init"`; with a release it is the
  client bundle digest and `platform.version` is the release's `platformVersion`.
- The boot sequence still makes three requests (tenant resolve, bootstrap, edge schema). Consolidating
  them is a separate optimisation; `bootstrap` is the name that would absorb them.
- Domain/site edits remain in `tenant_settings.slug`; an admin surface and an edge-KV purge on change are
  still to be built (documented in CONTEXT.md).

## 7. Verification

- `GET /bootstrap` returns settings extensions + release-projected private + key, with `no-store`.
- A partial tenant-settings PUT (branding only) does not clear `extensions`.
- After a simulated Redis wipe the storefront still reports its extensions (the regression that started
  this work).
- A stale key on an anonymous call produces exactly one refetch and one retry, and never a login redirect.
- Full workspace typecheck, the full test suite, and the five-path UI gate stay green.

## 8. Alternatives considered

| Alternative | Why not |
|---|---|
| Keep a `tenant_manifests` table and store the payload | Duplicates facts that already live in settings and releases; drift is the failure mode. Only right if the exact published payload must be preserved as an audit record. |
| Grace period on rotation (`publishableKeyPrevious` + `rotatedAt`) | Unnecessary for a public key when the client can refetch; adds state and a security-window argument. Revisit if a client appears that cannot reload (kiosk/embedded). |
| Keep `GET /catalog` as an alias | Nothing outside the monorepo calls it; an alias preserves two names for one concept. Re-add only if an external consumer is found. |
