> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# @noname/server — identity, tenancy & access control (`domains/auth`, `domains/tenant`, `domains/tenant-registry`)

> **Scope:** 80 non-test files, 6,706 lines in `domains/auth/**` + `domains/tenant/**` + `domains/tenant-registry/**`
> (20 test files alongside), plus the `domains/secrets` port surface only where an identity credential crosses it.
> **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md)
>
> `02-SYSTEMIC-ROOT-CAUSES.md` does not exist yet, so root causes carry stable local ids `RC-ID-1…11` for the lead to
> promote. Everything asserted was read in this checkout; dynamic behaviour was not exercised, so security claims are
> labelled `static-only` with the one-step check that would settle them.

## 1. Contract — what this package is for

**Intended (per the four context docs, measured against code):** ZITADEL owns identity, orgs, roles, MFA
(`docs/2026-07-25/AUTH-IDENTITY.md:15-23`); the server owns business data keyed by `org_id`; the edge validates JWTs and
forwards `x-org-id`/`x-user-id`/`x-role` + HMAC; Keto owns document/tag/team relations
(`docs/2026-08-03/ROLES-AND-SCOPE-v2.md:19-30`); `tenant` is the data plane (visitor/storefront resolution) and
`tenant-registry` the control plane (`docs/2026-11-14/DOMAIN-BOUNDARIES.md:56`).

**Measured surface.** `domains/auth/index.ts:18-78` returns `{service, routes, scope, onAuthProviderPublished}` and
re-exports guards, the authorization port and `createAuthorization`. It is imported by **53 non-test files across 21
domains** (§3.5) — plus 77 files import the `@noname/auth` contract. In practice it is the access-control utility
library for the whole server, not one bounded context.

**What it must never do:** decide authorization from anything the caller wrote (`x-*` header, path segment, body)
without an independent derivation from a verified token, and never let a permission granted in one tenant act on
another tenant's rows. §3.1–3.3 show it does both.

## 2. Findings

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `SRV-ID-01` | S1 | SEC | Missing invariant (no shared "acting org" guard) | `shared/site-id.ts:16`; 51 call sites; `release/platform-guard.ts:25` is the only route-org check | RC-ID-1 |
| `SRV-ID-02` | S1 | SEC | Primitive obsession — tuple identity is a tenant-local slug | `auth/scope/helpers.ts:20-29`; `auth/scope/teams.ts:57` | RC-ID-2 |
| `SRV-ID-03` | S1 | SEC | Duplicated source of truth for caller identity + fail-open default | `shared/org.ts:70-76`; `auth/guards.ts:60` | RC-ID-3 |
| `SRV-ID-04` | S2 | SEC | Inappropriate intimacy — identity credential inside a content aggregate | `documents/content-types/auth-provider/content.ts:73`; `documents/routes/content.ts:45-49` | RC-ID-4 |
| `SRV-ID-05` | S2 | AX/DDD | Ambiguous ownership — auth is a utility library *and* adapter hub | 5 files / 11 imports; 53 importers | RC-ID-5 |
| `SRV-ID-06` | S2 | DDD | Two writers for tenant lifecycle; `ready` is the default | `tenant-registry/adapters/postgres.ts:53`; `bootstrap.ts:886-889` | RC-ID-6 |
| `SRV-ID-07` | S2 | OPS | Purge removes the control plane and leaves the data plane serving | `bootstrap.ts:566-596` vs `tenant/routes/resolve.ts:21-23` | RC-ID-7 |
| `SRV-ID-08` | S2 | OPS | Transaction script with no compensation envelope for an external aggregate | `provisioning/service.ts:255-273`; `provisioning/adapters/zitadel.ts:77-84` | RC-ID-8 |
| `SRV-ID-09` | S2 | SM/SEC | Upstream IdP error text becomes the client-facing error | `adapters/zitadel/client.ts:97,123`; `shared/error-handler.ts:8` | RC-ID-9 |
| `SRV-ID-10` | S3 | SCALE | Identity resolution has no cache; several reads are capped truncations | `guards.ts:196-210`; `adapters/zitadel/users.ts:125`; `auth/service.ts:303` | RC-ID-10 |
| `SRV-ID-11` | S3 | SCALE/AX | Key-set + credential plumbing duplicated per adapter, with unequal safety | `adapters/zitadel/jwks.ts:118-126` vs `edge-assertion.ts:164`; 3 secrets / 4 loaders | RC-ID-11 |

## 3. Findings in detail

### `SRV-ID-01` — A permission is platform-wide, the target org comes from the URL; nothing joins them
- **Symptom:** staff of tenant A can read and write tenant B's teams, collections, document shares, login config and
  staff roles by changing one path segment. The check passes because it never asks *which tenant* the caller is
  acting for.
- **Evidence:** `packages/auth/src/permissions.ts:16` states the design plainly:
  `/** Platform-wide permission keys — same for every store (org). */`, so `hasPermission()` has no org dimension. Route
  org is derived from the path: `shared/site-id.ts:16-22` `resolveRouteOrgId(tenantSettings, siteId)` →
  `tenantSettings.resolveStoreSlug(slug)`, and `shared/site-id.ts:20` falls back to `siteId.trim()` — the raw path segment
  becomes the org id when no settings service is wired. Guard used by those routes: `auth/routes/deps.ts:36-42` →
  `requirePermission(c, SCOPE_MANAGE)`, which only reads the token's permission set (`auth/guards.ts:220-230`). Nothing
  compares the resolved org to `getOrgId(c)` or to the token. Count: `resolveRouteOrgId|resolveSiteIdToOrgId` =
  **54 call sites**, 51 excluding the 3 in `shared/site-id.ts`; **38** of them inside `domains/auth/routes/*`
  (`scope.ts` alone = 24), and **0 of 51** compare the resolved org to the authenticated org. The counter-example that
  proves the pattern exists is `domains/release/platform-guard.ts:25` `if (getOrgId(c) !== platformOrg) return 403`.
  `auth/routes/config.ts:18-20` (`PUT /:orgId/config`, `auth:manage`) and `auth/routes/team.ts:21-38` (invite + role
  change) are the highest-consequence cases: tenant A's admin can point tenant B's login at an IdP A controls. The edge
  is not a compensating control — it *prefers* the path: `packages/workers/src/routes/resolve-proxy-org.ts:5`
  `/** Tenant org for edge → API proxy. Host/path slug beats JWT org (ZITADEL claim ≠ app tenant). */`, and
  `packages/workers/src/routes/site-id-from-path.ts:10-12` treats `/api/auth/{slug}/**` as the org.
  `static-only`: not exercised. **Check:** mint a token for org A holding `scope:manage`, then
  `POST /api/auth/{B-slug}/scope/teams {"slug":"x"}`; expected 403, currently the handler reaches
  `scope.createTeam(orgB, …)` (`auth/routes/scope.ts:50-58`).
- **Root cause:** RC-ID-1 — permissions are org-agnostic and the "acting tenant" is re-derived per handler from
  request input, so there is no single place that can enforce `caller.org ∈ {target.org}`. The missing primitive is a
  `resolveActingOrg(c, siteId)` that *returns a 403* on mismatch; every route grew its own half of that check instead.
- **Impact now:** a cross-tenant authorization hole on ~38 authenticated routes in the identity surface, plus 13 across
  tenant/integrations/edge. Blast radius of a fix: every route that used `resolveRouteOrgId` must adopt the primitive, and
  the edge must stop letting the path override the token org for authenticated tenant routes.
- **Impact at 10×:** with 10× tenants, any one compromised tenant staff account is 10× the reachable surface — a
  single low-value trial tenant becomes a skeleton key. This is the finding that caps the multi-tenant story.
- **Fix:** one guard module `domains/auth/acting-org.ts` exporting `requireActingOrg(c, siteId, permission)`:
  (1) resolve `siteId` → org (404 if unknown), (2) require `getOrgId(c)` (edge-HMAC org) to equal it, (3) then
  `requireActorPermission`. Delete the 51 `resolveRouteOrgId` + separate guard pairs and make it the only way to get
  an org inside a route. Requires `authorization-port`-independent work: the invariant is "a route handler may not
  obtain an org except from `requireActingOrg`".
- **OSS precedent:** Medusa v2 scopes every store-level command through a `sales channel`/tenant context resolved by
  middleware, not per handler; Ory Kratos/Hydra split "who is the subject" from "which tenant context" and require the
  latter explicitly on every admin call. The transferable invariant: *the tenant key is part of the authorization
  request, not of the URL contract.*
- **Effort / risk:** M / high (touches many routes; wrong default would break the storefront). **Depends on:** RC-ID-3.
- **Do not:** "just check the org in the frontend" or add the comparison to `scope.ts` only — 13 other files carry the
  same hole.

### `SRV-ID-02` — Keto tuples are keyed by a slug that is unique only inside one tenant
- **Symptom:** tenant A's team gains edit rights on tenant B's collection of the same name, and deleting a team or
  collection in B silently revokes A's bindings.
- **Evidence:** `auth/scope/bindings.ts:104-121` grants
  `tupleWriter.grant({ namespace: "Collection", objectId: collectionSlug, relation: "editors", subject: { type: "Team", id: teamSlug } })`
  — no `orgId` anywhere in the tuple. Reads have the same shape (`auth/scope/helpers.ts:20-29`
  `revokeAllCollectionTuples(…, collectionSlug)`; `helpers.ts:46` lists `namespace: "Collection", objectId: collectionSlug`).
  Slug uniqueness is per-org only: `documents/schema.ts:144`
  `uniqueIndex("content_collections_org_slug").on(t.orgId, t.slug)` (and `:158` for teams), and `createCollection`
  upserts on `target: [contentCollections.orgId, contentCollections.slug]` (`auth/scope/collections.ts:57-64`). That the
  org is *not* part of the identity is admitted in the signature: `auth/scope/teams.ts:57`
  `async revokeTeamEditor(_orgId: string, team: string, userId: string)` and `:78` the same for publishers.
  `Document`-namespace tuples are safe (object id is a UUID); `Team` and `Collection` are not. `static-only`.
- **Root cause:** RC-ID-2 — the relation-tuple object id is the human slug (`@noname/auth` `AuthNamespace` +
  `RelationTuple.objectId` are plain strings, `authorization-port.ts:29-34`), so a tenant-scoped identifier is used as a
  globally-scoped key. The missing value object is `TenantObjectId = orgId + slug` with one constructor.
- **Impact now:** cross-tenant grants whenever two tenants pick the same team/collection slug — likely, because the
  demo seeds and docs use names like `marketing`/`marketing-team` (`ROLES-AND-SCOPE-v2.md:166-171`).
- **Impact at 10×:** collisions become certain; a `DELETE /scope/teams/:slug` in any tenant revokes another tenant's
  grants, so authorization decays non-deterministically with tenant count.
- **Fix:** introduce `tenantObjectId(orgId, slug)` (e.g. `"{orgId}:{slug}"`) as the only way to build
  `RelationTuple.objectId` for `Team`/`Collection`, add the org to `listRelationTuples` filters, and migrate existing
  tuples with a dual-read window. Invariant afterwards: "no Keto object id is derivable from user-supplied input without
  the tenant prefix"; also make `_orgId` in `teams.ts` participate.
- **OSS precedent:** Ory Keto/SpiceDB model tenant isolation by putting the tenant in the object id or namespace
  (`tenant/…`), because tuple stores are global; Supabase's RLS does the same by making `tenant_id` part of every
  policy predicate.
- **Effort / risk:** M / high (data migration + dual read). **Depends on:** nothing; blocks safe scale.
- **Do not:** put the org in a Keto *relation name* (`orgA_editors`) — that multiplies the relation set per tenant and
  breaks the OPL.

### `SRV-ID-03` — Two identities per request, and the weaker one is preferred
- **Symptom:** when `WORKER_SERVER_SECRET` is unset, every `x-org-id`/`x-user-id` header is believed verbatim; even
  with it set, `x-user-id` outranks the verified token's `sub`.
- **Evidence:** `shared/org.ts:64-76`:
  `const userId = c.req.header("x-user-id") || "";` … `if (hmac) { if (!verifyHmac(...)) return 401 } else if (configuredSecret) { return 401 }`
  — i.e. **no HMAC and no configured secret ⇒ accepted**. `shared/org.ts:29` captures the secret at module scope and
  `load-env.ts:18-20` documents that ordering dependency as a known hazard. The same env var is fail-closed everywhere
  else: `notifications/stream-ticket.ts:13-15`, `collab/collab-ticket.ts:21-23`, `eval/job.ts:65-66`,
  `notifications/unsubscribe-token.ts:24-27` all throw `ServiceUnavailableError` when it is missing. Four sites fail
  closed; the site that guards *every* request fails open. Identity precedence: `auth/guards.ts:59-60`
  `const sub = payload.sub…; const userId = getUserId(c) || sub;` — the header wins over the signature-verified claim. The
  test file certifies the open path: `shared/org.test.ts:42` `delete process.env.WORKER_SERVER_SECRET;` + `:106-112`
  `it("still serves a request with no assertion (rolling deploy, local dev)")` expecting 200. `static-only` for the
  deployment precondition.
- **Root cause:** RC-ID-3 — the trust boundary is a *middleware with a soft mode* rather than a capability that either
  exists or the process refuses to start. Because header and token are both "identity", precedence was chosen by
  convenience (`getUserId(c) || sub`) instead of by strength.
- **Impact now:** a misconfigured or locally-run deployment is an impersonation service: any valid token plus
  `x-user-id: <victim>` acts as the victim (`guards.ts:60`), and with the secret unset no token is needed for the many
  handlers that read `getUserId(c)` directly (e.g. `domains/edge/api.ts:40,58`).
- **Impact at 10×:** every new replica/region is another chance to omit the secret; the failure is silent and looks like
  success, so it survives review.
- **Fix:** make the secret mandatory at boot (`createApp()` throws, like `DATABASE_URL` at `bootstrap.ts:229-234`) and
  delete the `else if (configuredSecret)` branch so a request without HMAC is always 401. Then derive `userId` *only* from
  the verified payload (or the verified assertion's `sub`), deleting the `getUserId(c) || sub` precedence; keep
  `getUserId` for logging. `role` is already dead (`getRole` has no production caller). Invariant: "identity has exactly
  one derivation, and the process cannot start without it".
- **OSS precedent:** Ory Hydra and Keycloak both fail startup when signing/verification key material is absent rather than
  degrading to `none` — the "fail closed on config, not per request" rule.
- **Effort / risk:** S / low. **Depends on:** deployment must set the secret first (one env change).
- **Do not:** add a `NODE_ENV === "production"` check — that leaves every non-production environment impersonable and is
  the same soft mode with a new name.

### `SRV-ID-04` — An OAuth client secret lives inside a content document and is returned by the content API
- **Symptom:** any staff member with `content:draft_write` (role `editor`) can read the tenant's IdP client secret by
  listing the `auth_provider` documents, although `editor` is explicitly the role that may *not* manage auth.
- **Evidence:** the secret is a field of the stored document, not of Vault: `documents/content-types/auth-provider/content.ts:73`
  `const clientSecret = coerceScalarString(data.client_secret).trim();`, typed at `:15`, required at `:85-86`, echoed to
  ZITADEL at `:115-126`. Read path: `documents/routes/content.ts:45-49`
  `requireActorPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE)` → `content.findByType(orgId, type)` → `ok(c, …)` with no
  redaction anywhere in the domain (**0** matches for `redact|stripSecret|omitSecret|sanitiz` over `domains/documents/**`,
  excluding the `sanitizeName` file helper); the same push happens on publish (`auth/providers/publish.ts:37-45`). This
  contradicts the boundary record, `docs/2026-11-14/DOMAIN-BOUNDARIES.md:43-48`: "a value lives in Vault … the choice of
  provider lives in integrations" — and `domains/secrets/ports.ts:38` already offers `getPlatformSecret` for this class.
  `static-only` for the live Keto state (an `editor` holds `content:draft_write` per `permissions.ts:119`, and the route
  performs no document-level check, so the read is unconditional within the org).
- **Root cause:** RC-ID-4 — the "auth provider" content type was modelled as a **document** (a thing editors author) and
  the credential as one of its fields, so credential storage inherited the document store's access model. The missing
  separation is a credential record whose *reference* is in the document and whose *value* is in `secrets`.
- **Impact now:** privilege escalation from content editor to IdP-application compromise inside a tenant; the secret is
  also in every `documents` backup and any content export, and detection is impossible — reads are ordinary.
- **Impact at 10×:** 10× the editors, 10× the copies; rotating a leaked secret requires re-publishing a document.
- **Fix:** store `client_secret` (and the Apple private key) through `secrets.putOrgSecret({kind:"idp"})`, keep only
  `secretRef` in `documents.data`, and make `parseAuthProviderEntryData` reject a plaintext `client_secret`. Add a
  `toDisplay()` projection that drops credential fields and use it in every documents read route.
- **OSS precedent:** Strapi and Ghost keep provider credentials in config/secret storage and expose only a masked
  "configured: true" through the content API; `@noname`'s own `secrets` port is the same pattern, unimplemented here.
- **Effort / risk:** S–M / low (migration is a one-off backfill). **Depends on:** the secrets auditor's storage work.
- **Do not:** "only return `client_secret` to admins" — the value should not be in the row at all.

### `SRV-ID-05` — `auth` is simultaneously a bounded context, a utility library and the IdP adapter hub
- **Symptom:** neighbours cannot use an identity capability without importing `domains/auth/adapters/**`; five production
  files and five test files do exactly that, and the five tests exist only to stub the adapter.
- **Evidence:** outside `domains/auth/**`, **5 non-test files / 11 import statements** reach the adapters —
  `bootstrap.ts:29-30`, `seed.ts:3-5`, `domains/agent/index.ts:3-4`, `domains/edge/schema-permissions.ts:8-10`,
  `domains/release/platform-guard.ts:4` (§5 command). Stubbing pressure shows as **5 test files / 6 statements** mocking
  those paths (`analytics/read-auth.test.ts:12`, `capabilities/routes.test.ts:9`, `documents/api-permissions.test.ts:11`,
  `release/api.test.ts:16`, `release/platform-guard.test.ts:8,12`). The reverse direction is as leaky: `auth/service.ts:3-18`
  imports `../documents/contracts`, `../documents/ports`, `../notifications/contacts`, `../notifications/ports`, and
  `auth/index.ts:1-9` requires the caller to pass `db`, `tenantSettings`, `assets`, `content`, `storage`, `notifications`,
  `contacts`. 53 non-test files across 21 domains import `domains/auth/*`.
- **Root cause:** RC-ID-5 — there is no `identity` application port. What other domains need ("is this caller allowed, and
  under which tenant?", "what is this org's issuer/project?") was never extracted, so each consumer imports the ZITADEL
  adapter or the auth barrel, and `auth` compensates by importing its neighbours' internals. Bounded context and shared
  kernel are the same folder.
- **Impact now:** every ZITADEL change is a multi-domain edit; a ZITADEL outage is not mockable without `vi.mock` on
  another domain's file path.
- **Impact at 10×:** the adapter import count grows with every consumer that needs one ZITADEL read; the folder becomes a
  hub with fan-out 21.
- **Fix:** split into (a) `domains/identity` — the context: users, sessions, MFA, providers, `IdentityProviderPort`
  implemented by `adapters/zitadel/**`; (b) `domains/authorization` — `AuthorizationPort` + the acting-org guard from
  SRV-ID-01, consumed by everyone; (c) a thin `shared/identity-context.ts` exporting `issuer()`, `projectId()`,
  `permissionsOf(payload)`. Delete the adapter re-exports from `auth/index.ts` (`:55,63-76`) and replace the five
  consumers with the port. Invariant: *no file outside `domains/identity/adapters/**` names `zitadel*`*.
- **OSS precedent:** Medusa v2 modules expose a `service` interface and communicate through workflows, with the rule
  "no module imports another module's implementation"; NestJS's `@nestjs/cqrs` + provider tokens achieve the same by
  binding the adapter behind an injection token.
- **Effort / risk:** M / low (mechanical, compiler-checked). **Depends on:** `SRV-ID-11` (one credential loader to move).
- **Do not:** move the ZITADEL adapter into `shared/` — that spreads one context's implementation over the kernel.

### `SRV-ID-06` — "Tenant exists and is active" has three writers and two tables, and `ready` is the default
- **Symptom:** a tenant created through the directory API is wave-eligible before any provisioning ran; the same URL
  prefix is served by two independent routers whose behaviour depends on registration order.
- **Evidence:** the lifecycle is split across `tenant_directory.status` (`tenant-registry/schema.ts:24`, `TENANT_STATUSES`
  at `:50`), `tenant_directory.provisioning_state` (`:29`), and `tenant_provisioning.state`
  (`provisioning/schema.ts:55`), plus the `tenant_settings` document as the *de facto* "does this org exist" record
  (`auth/adapters/postgres.ts:26` backfills from it). Writers: (1) `tenant-registry/adapters/postgres.ts:53`
  `provisioningState: input.provisioningState ?? "ready"` — the insert path of `directory.upsert`, so a plain
  `PUT /api/platform/tenants/:orgId` with no `provisioningState` marks a tenant ready; (2) `provisioning/service.ts:340-344`
  sets it; (3) `provisioning/service.ts:140-146` sets `status` to `offboarding`; (4) `bootstrap.ts:603-615` sets
  `deleted`; (5) `bootstrap.ts:732-743` passes both through. Two routers share one prefix: `bootstrap.ts:886-889` mounts
  `tenantProvisioning.routes` *and* `tenantDirectory.routes` at `/api/platform/tenants`, with the comment "POST first:
  creation lives on the same prefix as the inventory, different verbs" — the resolution rule is Hono registration
  order, not the URL.
- **Root cause:** RC-ID-6 — tenant lifecycle was never made an aggregate: `status` (commercial) and `provisioning_state`
  (operational) are two columns written by different services, and the only cross-cutting rule (`selectability`,
  `tenant-registry/service.ts:16-33`) is a read-time projection rather than an invariant. Because no writer owns the
  pair, each new surface writes the column it happens to know about.
- **Impact now:** a tenant can be `active` + `ready` + unprovisioned — exactly the state `selectability` exists to
  prevent; the two-router mount produces "route not found" for routes added later to the losing app.
- **Impact at 10×:** wave releases will include half-built tenants; a support workflow will eventually "fix" the flag
  by hand, adding a fourth writer.
- **Fix:** one `Tenant` aggregate in `tenant-registry` owning `{status, provisioningState}` behind `transition(command)`
  with an explicit state chart (pending → provisioning → ready | failed; ready → offboarding → deleted) that rejects
  `ready` unless every recorded step is `done`; make `provisioningState` derived, never defaulted. Mount provisioning
  commands under `/api/platform/tenants/provisioning/**` so one router owns the prefix.
- **OSS precedent:** Stripe Connect's account object carries one `requirements` + `status` pair mutated only through
  the account API; Medusa's `fulfillment`/`order` state machines reject out-of-order transitions in one place.
- **Effort / risk:** M / medium. **Depends on:** `SRV-ID-08`.
- **Do not:** add a CHECK constraint only — the writers would still be three.

### `SRV-ID-07` — Purge deletes the control plane, the data plane keeps serving the tenant
- **Symptom:** after a "purged" tenant, `GET /api/tenants/resolve/:slug` still returns an `orgId` and the storefront
  still renders — the IdP org is gone but the store is not.
- **Evidence:** `bootstrap.ts:566-596` (`purgeTenant`) deletes `tenantProvisioningTable` (`:579`), `tenantDirectoryTable`
  (`:580`) and the ZITADEL org (`:577` → `deleteZitadelOrg`, `:129-140`). It does **not** touch `documents` (so the
  `tenant_settings` row with `slug`/`publishableKey` survives) nor the Redis catalog manifest
  (`tenant/adapters/redis-manifest-store.ts:6` key prefix, written at `:20`/`:28` with no expiry). Resolution reads the
  surviving row: `tenant/routes/resolve.ts:21-23` → `tenantSettings.resolveStoreSlug(slug)` →
  `documents/services/tenant-settings.service.ts:164` → `storage.findOrgIdByStoreSlug`. It also deletes rows *after* an
  irreversible external call with no transaction and no retry record — an error between `:577` and `:580` leaves the IdP
  deleted and the rows present.
- **Root cause:** RC-ID-7 — "tenant exists" has no single owner (see `SRV-ID-06`), so destruction is written as a list of
  tables next to the operation rather than as a domain deletion that enumerates the tenant's owned data. The list went
  stale the moment `tenant_settings` and the manifest store were introduced.
- **Impact now:** a purged tenant is not purged: storefront, publishable key and manifest stay live — a data-retention and
  compliance failure, not just a bug. `purgeTenant` is also the retention sweep handler (`bootstrap.ts:803-819`), so
  this fires automatically 30 days after delete.
- **Impact at 10×:** every "deleted" tenant remains an anonymously-publishable storefront; the erasure guarantee the
  retention schedule asserts is false at scale.
- **Fix:** a `TenantDeletion` use case owning a checklist (`idp`, `documents`, `directory`, `provisioning`, `manifest`,
  `secrets`) executed as a recorded saga: each item idempotent, each marked done, resumable after a crash, reporting
  success only when every item is done. Invariant: "delete is complete or visibly partial".
- **OSS precedent:** Stripe's Connect account deletion and Discourse's `UserDestroyer` both run a resumable,
  itemised deletion with per-item completion records, precisely because the external system cannot be rolled back.
- **Effort / risk:** M / medium. **Depends on:** `SRV-ID-06`.
- **Do not:** delete the ZITADEL org last "for safety" — the current order is right (IdP first); the missing part is
  the record and the completeness list.

### `SRV-ID-08` — Provisioning is a transaction script over an external aggregate, without compensation
- **Symptom:** a re-run of provisioning creates a *second* ZITADEL org and grants the eval role to the wrong org; a
  failure halfway leaves a live IdP org with no inventory row, and the row reports `failed` while the org exists.
- **Evidence:** `provisioning/service.ts:255-263`:
  `const org = await provisioner.ensureOrg(slugFromRecord(record)); await provisioner.ensureProjectGrant(org.orgId, ["eval_reader"]);`
  — `org.orgId` is used for the grant, but `record.orgId` is used for everything else (`:277`, `:313`). When the caller
  supplied an `orgId` (`start()`, `:104-110`), `ensureOrg` still creates/looks up an org **by slug** and the returned id
  is discarded for later steps, so the grant can land on an org that is not the tenant. Idempotency of `ensureOrg` depends
  on a truncated search: `provisioning/adapters/zitadel.ts:77-84` posts `/v2/organizations/_search` with
  `{ queries: [], limit: 100 }` then `.find(org => org.name === name)` — after 100 orgs the lookup misses and a duplicate
  is created. Retry classification is by **error text**: `:107-109`, `:119`, `:150-152`, `:190-192`, `:258-263` all match
  `/already exists|409|Conflict/i`, and `:263` matches `/Project Grant not found/i` with a 5×800 ms sleep. No port method
  deletes an org, which is why `bootstrap.ts:129-140` grew its own `fetch` (see `SRV-ID-11`).
- **Root cause:** RC-ID-8 — the aggregate being created lives in another system and no envelope records "which external
  effects have I already performed for this tenant?", so each step re-derives idempotency from whatever the adapter can
  find, and error handling is string-matching because the adapter cannot express a typed outcome.
- **Impact now:** duplicate orgs / grants on retry after 100 orgs; a `failed` row that does not describe reality;
  `ready` can be recorded while the eval credential has no grant.
- **Impact at 10×:** the 100-row search window is exceeded by the *first* year of tenants; retries (3 attempts,
  `provisioning/queue.ts:31-32`) start producing orphan orgs every time an IdP call times out.
- **Fix:** (1) `ProvisionerPort.ensureOrg(idempotencyKey, name)` returns the created-or-existing id **and** the caller
  stores it (`externalOrgId`) — never re-create by name; add `deleteOrg(orgId)` so purge goes through the port;
  (2) make each step write `{step, externalId}` into `steps` *before* the next call so re-runs resume rather than
  re-derive; (3) map adapter failures to `AlreadyExists | Retryable | Fatal` in the adapter and delete the regexes.
- **OSS precedent:** Temporal/Cadence workflows persist command results so a retry resumes from the recorded effect
  instead of repeating it; the same idea is Stripe's idempotency-key storage for external writes.
- **Effort / risk:** M / medium. **Depends on:** `SRV-ID-06` (needs the aggregate).
- **Do not:** raise `limit` on the org search from 100 to 1000 — the window moves, the bug does not.

### `SRV-ID-09` — ZITADEL's error body is the API's error body, in a codebase that knows better
- **Symptom:** login failures and password-reset failures are distinguishable by message, and upstream responses leak
  through to the client.
- **Evidence:** `adapters/zitadel/client.ts:96-98` and `:122-124`
  `throw new UnauthorizedError(body.message ?? "Invalid email or password")` — `body.message` is ZITADEL's text, so "user
  not found" and "wrong password" arrive as different strings. Development paths leak more: `client.ts:79-81`
  `Failed to start OIDC auth request (${location})` puts the redirect target in the message, and
  `adapters/keto/authorization.ts:131,158,176,188,206` embed `await res.text()` from Keto in a 503. All of it reaches the
  client because `shared/error-handler.ts:5-12` returns `{error: err.message, …}` verbatim. Compare the deliberate silence
  three functions away — `auth/service.ts:164` `// Always succeed — do not reveal whether the email exists.` — the rule is
  stated in the file that breaks it elsewhere. Staff-invite discloses membership outright: `adapters/zitadel/users.ts:167`
  `throw new ConflictError("A user with this email already exists in this organization", …)` — an account-existence oracle
  for any `scope:manage` holder. `static-only` (the *shape* of ZITADEL's messages is unverified here; the pass-through is).
- **Root cause:** RC-ID-9 — there is no error taxonomy at the identity boundary: the adapter exposes the upstream message
  through the one exception type the HTTP layer renders directly, so upstream verbosity becomes the API's. Login is where
  "don't tell the caller which half was wrong" must be enforced, and the enforcement point (the adapter) knows least
  about the caller.
- **Impact now:** account enumeration + internal-topology disclosure from unauthenticated routes. Blast radius: the
  fix changes only the adapter's throw sites and adds one mapping function.
- **Impact at 10×:** enumeration scales linearly with tenants and is the first step of credential stuffing.
- **Fix:** `adapters/zitadel/errors.ts` mapping `{notFound, invalidCredentials, mfaRequired, unavailable}` →
  our own `UnauthorizedError("Invalid email or password")` / `ServiceUnavailableError("Authentication service
  unavailable")`; the raw body goes to the log with the request id, never into `err.message`. Make the invite conflict
  generic and return the "already a member" detail only to `auth:manage`.
- **OSS precedent:** Keycloak and Auth0 both document and implement a single `invalid_grant`-style response for all
  credential failures; OWASP ASVS 2.2.1 is the invariant to test.
- **Effort / risk:** S / low. **Depends on:** nothing.
- **Do not:** catch in the route — every route would have to remember.

### `SRV-ID-10` — Identity resolution cost per request, and reads that silently truncate
- **Symptom:** requests that need roles may make a userinfo round trip to ZITADEL; machine tokens page the whole
  authorization list; the team-user screen issues one MFA call per user and hides users beyond 100.
- **Evidence:** role resolution has no cache and falls back to the IdP inside the request path:
  `packages/auth/src/oidc/resolve-auth-context.ts:49-58` — if the token carries no project-role claim,
  `rolesFromUserinfo(accessToken, issuer, …)` (`packages/auth/src/oidc/userinfo.ts:40-49`) calls
  `fetchWithTimeout(`${issuer}/oidc/v1/userinfo`)` on **every** call; `auth/guards.ts:183-187` does this per request. For
  service accounts the token never carries roles (`auth/guards.ts:189-195`), so `auth/guards.ts:196-210` calls
  `listProjectAuthorizations(orgId, grantProjectId)` — up to 10 × 1000 rows (`adapters/zitadel/authorizations.ts:29-41`) —
  on **every** machine-token request; the same full scan runs for each team-slot grant (`auth/index.ts:42-45` →
  `teamRoleAssignments`). `listOrgUsers` is a single page: `adapters/zitadel/users.ts:122-127`
  `queries: [], limit: 100, offset: 0` — the team list silently shows the first 100 users. `listTeamUsers` then fans out one
  MFA call per user, bounded at 10 (`auth/service.ts:303-307` `mapWithConcurrency(teamUsers, 10, …)`).
- **Root cause:** RC-ID-10 — ZITADEL is treated as the live query engine for every authorization decision instead of a
  source projected once and cached; the missing mechanism is a short-TTL per-actor permission/role projection with
  explicit invalidation (which this codebase already built for tenant settings).
- **Impact now:** latency and IdP rate-limit coupling on the hot path; a truncated user list that reads as complete;
  100 users × 1 IdP call = 100 calls per admin page view.
- **Impact at 10×:** 10× authorization-list pages per machine request; the team page becomes 1,000 IdP calls and will
  trip ZITADEL's per-org limits (which `auth/service.ts:299-302` already anticipates).
- **Fix:** a `PermissionProjection` cache keyed `(orgId, userId)` with TTL ≈ token lifetime and invalidation on role-grant
  writes (mirror `documents/services/tenant-settings.service.ts:39-167`: fence + single-flight + TTL); a `listOrgUsers`
  pagination loop; replace the MFA fan-out with one `authentication_factors/_search` over agent ids or a stored projection.
- **OSS precedent:** Keycloak's `Authorization` cache and Ory Keto's check cache both project the tuple store with a
  short TTL + invalidation instead of checking the source per request.
- **Effort / risk:** M / medium. **Depends on:** `SRV-ID-05` (needs the port before there is one place to cache).
- **Do not:** cache negative results without a TTL ceiling — a revoked user would keep acting.

### `SRV-ID-11` — Key-set refresh and IdP credentials are re-implemented per adapter, with unequal safety
- **Symptom:** an unauthenticated attacker can turn unknown `kid`s into an unbounded stream of outbound JWKS/discovery
  fetches; and three ZITADEL secrets are loaded by four unrelated code paths, one of which reads a file from disk.
- **Evidence:** `domains/auth/edge-assertion.ts` is the mature version — staleness bound (`:40-42`,
  `maxStaleMs` at `:196-202`), a fetch floor (`:163-164` `if (now - lastFetchAttemptAt < config.minFetchIntervalMs) return cached;`),
  single flight (`:161`), redirect refusal (`:112`), algorithm allowlist (`:129-130`). The ZITADEL cache has neither a
  floor nor a staleness bound: `adapters/zitadel/jwks.ts:118-127`
  `const cached = await loadJwks(issuer, false); … const refreshed = await loadJwks(issuer, true);` — an unknown `kid`
  forces a discovery + JWKS fetch with no rate limit (contrast `edge-assertion.ts:42`). Every one of those goes through
  `shared/org.ts` first, which is the only gate — and `SRV-ID-03` shows it can be absent. Credentials:
  `adapters/zitadel/management.ts:18-38` (`ZITADEL_MACHINE_KEY_JSON` or a file at one of two guessed paths),
  `adapters/zitadel/client.ts:34-51` (`ZITADEL_LOGIN_CLIENT_PAT` or `zitadel_keys/login-client.pat` under cwd or `../../`),
  `tenant-registry/provisioning/adapters/zitadel.ts:37-48` (`ZITADEL_ADMIN_PAT`), and `bootstrap.ts:129-136` (the same PAT,
  its own `fetch`). `secrets/ports.ts:38` already declares `getPlatformSecret(name: string)` and **no identity adapter
  calls it** (0 production call sites). `static-only`.
- **Root cause:** RC-ID-11 — there is no single `IdentityProviderClient` (base URL + credential + timeout + retry policy)
  and no single key-set cache policy, so each adapter re-solves both; the platform-secret port exists but was never made
  the way in, so "how do I authenticate to ZITADEL" has four answers.
- **Impact now:** one DoS amplification path, four credential mechanisms to rotate, and a purge path (`bootstrap.ts`)
  that bypasses the adapter layer entirely.
- **Impact at 10×:** rotation is a multi-file deploy; a leaked PAT has four copies to find.
- **Fix:** one `domains/identity/adapters/zitadel/client.ts` owning base URL, credential from `secrets.getPlatformSecret`,
  timeout and the `{status, body}` → typed-error mapping; one `JwksCache` with `{ttlMs, maxStaleMs, minFetchIntervalMs,
  singleFlight}` reused by both the ZITADEL and edge-assertion paths (the edge one already has the right shape — extract
  it, don't rewrite it). Move `deleteZitadelOrg` behind `ProvisionerPort.deleteOrg`.
- **OSS precedent:** `jose`'s `createRemoteJWKSet` exposes exactly `{cacheMaxAge, cooldownDuration}` and is used by
  every consumer instead of a per-service JWKS fetch — one policy, one implementation.
- **Effort / risk:** M / low. **Depends on:** nothing.
- **Do not:** copy `edge-assertion.ts` into a second file — extract the cache, keep one test suite.

## 4. What is already right (protect it)

- **One origin-side verifier.** `domains/auth/verified-token.ts:53-82` is the only place a bearer token is verified and
  it caches per request; `packages/auth/src/jwt/verify.ts:185-200` always checks `iss`, `exp` and `nbf`, rejects
  `alg: none`, and accepts only RS\*/ES\*. Keep this the *only* verification site (`SRV-ID-03`/`11` must not add a second).
- **The edge assertion design** (`domains/auth/edge-assertion.ts`): HTTPS-only with a loopback exception, no redirect
  following, 100 KB body cap, Ed25519-only, staleness bound, fetch floor, single flight, "empty key set is
  authoritative". This is the reference implementation for `SRV-ID-11`.
- **Tenant settings cache** (`documents/services/tenant-settings.service.ts:39-167`): TTL + per-org generation fence +
  single-flight + cross-replica invalidation, with the fence rationale written down — the model for `SRV-ID-10`. (One
  latent issue: entries leave the `Map` only on read or invalidate, so it has no size bound. Follow-up, not a finding.)
- **Cross-tenant checks that DO exist** and must survive any refactor: `documents/services/content.service.ts:83,183`
  (`found.orgId !== orgId`), `documents/routes/document-write-guard.ts:21,48`, `forms/service.ts:75`,
  `collab/layout-access.ts:19`, `release/platform-guard.ts:25`, `release/api.ts:149`. The identity surface is the
  exception, not the rule.
- **`listProjectAuthorizations` paginates on purpose** (`adapters/zitadel/authorizations.ts:26-27`): "a truncated list
  would make a role look absent and silently weaken every downstream permission decision". Keep that when adding the
  cache in `SRV-ID-10`.
- **Deliberate non-disclosure in password reset** (`auth/service.ts:161-165`) and **the bounded MFA fan-out**
  (`auth/service.ts:299-307`, reasoning inline). Extend these, don't regress them.
- **`platform-access` reconciliation** (`domains/auth/platform-access/service.ts:34-66`): reports drift in both
  directions and refuses to call one-sided data "clean" — the seed of the answer to question 8, not a problem.
- **`resolveProxyOrgId` order is deliberate and documented** (`packages/workers/src/routes/resolve-proxy-org.ts:5`) — changing it is a product decision, so the fix belongs on the origin (`SRV-ID-01`).

## 5. Enforcement (make it stay fixed)

1. **Architecture test — no adapter imports across contexts.** `packages/server/test/architecture/bounded-contexts.test.ts`:
   walk `packages/server/src/**/*.ts`, parse import specifiers, fail if a file outside `domains/identity/` (today
   `domains/auth/`) matches `/domains\/auth\/adapters\//`. Baseline the 5 current offenders in one
   `EXPECTED_VIOLATIONS` array that may only shrink. Same file enforces the reverse rule: no file under
   `domains/identity/**` imports `domains/(documents|notifications)/**` (4 such imports today, `auth/service.ts:3-18`).
2. **Route-level tenant-binding test (catches `SRV-ID-01` and keeps it caught).**
   `packages/server/src/domains/auth/tenant-binding.test.ts`: table-driven from the mounted Hono app (`app.routes`, so a
   new route is covered automatically) — for every non-public template containing `:orgId`/`:id`, call it with a token
   minted for org A and the slug of org B; assert 403/404 **and** that the spy-wrapped service method was not called.
   Fail when a newly mounted route has no entry in `PUBLIC_ROUTES`/`TENANT_SCOPED` — the "new route must be classified"
   gate.
3. **Trust-boundary unit test.** Extend `shared/org.test.ts`: replace `"still serves a request with no assertion"` with
   `"refuses when WORKER_SERVER_SECRET is unset"` (401), and add `"x-user-id never overrides the verified sub"`
   (token `sub=u1`, header `x-user-id=u2`, handler must see `u1`).
4. **Lifecycle invariant test.** `tenant-registry/provisioning/service.test.ts`: a fake provisioner whose
   `ensureProjectGrant` throws must leave `state !== "ready"` and `directory.provisioningState !== "ready"`; a second
   `start()` with the same idempotency key must call `ensureOrg` exactly once (`SRV-ID-08`); a `directory.upsert`
   without `provisioningState` must **not** produce `ready` (`SRV-ID-06`).
5. **Tuple-isolation test.** `auth/scope/bindings.test.ts`: grant `Collection:marketing → Team:marketing-team` for org A,
   list bindings for org B and assert empty; delete the collection in B and assert A's tuple survives. Fails today on
   both assertions; defines `SRV-ID-02`.
6. **Leak test.** `auth/routes/login.test.ts`: unknown-email and wrong-password responses byte-identical (status, body),
   neither containing a ZITADEL message; plus one grep-style test that no file under `domains/auth/adapters/**` passes a
   raw `res.text()`/`body.message` into a `DomainError`.
7. **CI wiring:** all six are `vitest` tests in existing suites — no new pipeline. The architecture test needs
   `test/architecture` added to the root `vitest` include (one line); confirm with the lead before writing it.

## 6. Not verified

| Claim that looked true | Why it stays unproven | One-step check |
|---|---|---|
| A real org-A token is accepted by the **edge** for `/api/auth/{B}/…` | The path-derived org in `resolve-proxy-org.ts` and the org-agnostic permission set make it so by construction, but no request was sent. `static-only` | Mint an A token, `curl -H "Authorization: Bearer <A>" -X POST /api/auth/{B}/scope/teams -d '{"slug":"x"}'`, observe 201 vs 403 |
| ZITADEL puts a role on the shared project with no org qualifier | Read from our code (`packages/auth/src/jwt/roles.ts:16-19,50-56` only trusts `urn:zitadel:iam:org:project:{id}:roles`); ZITADEL's claim emission was not observed | Decode a live token from a user granted `access_manager` via a project grant; inspect claim keys |
| Production sets `WORKER_SERVER_SECRET` | Not in this checkout (only `.env.example`-style docs) | Inspect the deploy manifest / `printenv` in one replica |
| A tenant `editor` can read the `auth_provider` documents today | The route checks only `content:draft_write`; whether a live Keto/collection tuple narrows it was not exercised | Sign in as an editor, `GET /api/documents/auth_provider`, look for `client_secret` |
| `_search` returns >100 orgs in an order that hides the match | The truncation is certain from the code; the ordering/total is runtime | `POST /v2/organizations/_search` with `{queries:[],limit:100}` on a seeded instance, compare with the total |
| ZITADEL's login error text distinguishes "not found" from "bad password" | Only the pass-through is proven; the message contents are provider behaviour | `POST /api/auth/{slug}/login` twice (unknown email, wrong password) and diff `error` |
| The two `/api/platform/tenants` mounts resolve as registration order implies | Read from `bootstrap.ts:886-889`; Hono's fallthrough for unmatched routes was not executed | `GET /api/platform/tenants/{id}` and `…/{id}/provisioning` against a running replica |
| `Store`/`Agent` tuple namespaces are used by the identity surface | Declared in `AuthNamespace`; only `Document`/`Team`/`Collection` were seen in `scope/**` | `grep -rn 'namespace: "Store"' packages/server/src` (returns 0 today) |
