> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# @noname/extensions — audit

> **Scope:** 18 non-test files, 3,271 lines (`packages/extensions/**` plus its consumers). **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md)

## 1. Contract — what this package is for

`@noname/extensions` is the **client-side extension bundle format**: a code-split ES module exporting a
json-render `ComponentRegistry`, a handler factory, Zod prop/action schemas and a lifecycle callback
(`packages/extensions/src/index.ts:15-28`). It ships exactly one extension, `commerce` (496-line components,
841-line orders admin, cart/order HTTP clients) plus `RichTextRenderer` (`src/shared/index.ts:1`), through three
raw-`.ts` subpath exports (`packages/extensions/package.json:7-12`). Importers: `@noname/client`
(`catalog-loader.ts:4-8`, editor schemas) and — by **relative filesystem path** — the server's eval job and
`@noname/seeding` (`server/src/domains/eval/job.ts:51-53`, `seeding/src/profiles/commerce/index.ts:741`). It must
never own server machine assets or present itself as a sandbox (EXT-09; the wording is already right in
`RFC-PACK-001:120`).

**Question 1 — where third-party code runs.** Not in a worker, `vm`, subprocess or isolate, and not
server-side. A "remote extension" is a module-federation remote whose `remoteEntry.js` the **storefront
browser** fetches from a URL copied verbatim out of the tenant manifest and evaluates inside the platform's own
page and React tree (`packages/client/src/catalog-loader.ts:96-98`, `:170-190`). Same origin, same
`sessionStorage`, same DOM → EXT-01.

## 2. Findings

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `EXT-01` | S1 | SEC/AX | Missing trust boundary (no extension host) | `catalog-loader.ts:96-98` | RC-1 |
| `EXT-02` | S1 | SEC | No artifact integrity (hash is a cache key) | `catalog-loader.ts:43-56` | RC-1 |
| `EXT-03` | S2 | SEC/AX | Declarations without enforcement (no grant) | `extensions/src/index.ts:15-21` | RC-1 |
| `EXT-04` | S2 | AX/DDD | Ambiguous ownership — two writers, one blob | `redis-manifest-store.ts:19-29` | RC-4 |
| `EXT-05` | S2 | AX/OPS | Lifecycle is a flag flip; no teardown | `catalog-loader.ts:105-117` | RC-4 |
| `EXT-06` | S2 | SCALE/SEC | Tenant source compiled in-process; timeout does not cancel | `bundler.ts:214-228` | RC-7 |
| `EXT-07` | S2 | SCALE/SM | Cart read-modify-write + broadcast amplification | `cart.ts:209-214` | RC-6 |
| `EXT-08` | S2 | AX/SM | Three hand-rolled HTTP clients; no timeout | `cart.ts:9-21` | RC-5 |
| `EXT-09` | S3 | AX/DDD | Server assets in a client package, read by path | `eval/job.ts:51-53` | RC-8 |
| `EXT-10` | S3 | SM | Last-writer-wins merge; silent handler override | `catalog-loader.ts:60-83` | RC-9 |
| `EXT-11` | S3 | SCALE/SM | Extension state has no owner or eviction | `actions.ts:33-47` | RC-6 |
| `EXT-12` | S3 | DX | 2,175 lines of TSX, zero tests | `orders-admin.tsx:1-841` | RC-10 |

**12 findings — 2 × S1, 6 × S2, 4 × S3.** RC-* are package-local root causes defined in §3; RC-1/RC-4/RC-6 are
candidates for [`02-SYSTEMIC-ROOT-CAUSES.md`](02-SYSTEMIC-ROOT-CAUSES.md).

## 3. Findings in detail

### `EXT-01` — Third-party code runs in the platform origin with the visitor's session
- **Symptom:** a manifest URL decides which JavaScript runs on the storefront *and* on admin pages; it can read
  the session, rewrite the DOM and call the API as the user. No host, no permission prompt, no isolation, no CSP.
- **Evidence:** `packages/client/src/catalog-loader.ts:96` — `registerRemotes([{ name, entry: url, shareScope }]);`
  then `:97` `loadRemote(...)`, `:98` `return mod?.registry ?? null`; marketplace/tenant remotes load from
  manifest URLs at `:170-178`, `:180-184`. That merged registry is handed to **admin panels**, the **editor**
  and the storefront alike (`packages/client/src/main.tsx:118`, `:131`, `:145-150`). The readable session is a
  `sessionStorage` Bearer token (`packages/extensions/src/commerce/cart.ts:1`, `:9-15`). `Content-Security-Policy`
  in `packages/` → **0 matches**. The repo already says this: `RFC-PACK-001:65-68`, `09-pack-trust-model.md:28-31`,
  and `RFC-PACK-001:176` names `marketplace[]` loading any URL as the thing to replace.
- **Root cause:** RC-1 — no extension **host**: an extension is a module the page imports, so the boundary is the page.
- **Impact now:** one `PUT /api/tenants/:slug/catalog` carrying `marketplace[].url` (gated by `TENANT_MANAGE`
  only — `tenant/routes/catalog.ts:39-49`) makes every visitor **and** every admin of that store execute it.
  Precise blast radius: full session takeover (Bearer in `sessionStorage`), keystroke/form capture on login and
  checkout, fake-checkout redirect (the Oct-2026 Shopify pattern this RFC cites), service-worker persistence.
  Cross-org data theft is *not* the vector; per-tenant authority over a third party (the visitor) is.
- **Impact at 10×:** `marketplace[]` is in the type (`tenant/ports.ts:13`), so one bad update reaches every tenant's visitors at once.
- **Fix:** delete the load-any-URL path. `@noname/extensions` gains a **host module** (`host.ts`) injected by the
  loader: `{ capability(name, input), content(type, query), navigate, telemetry }`, each call checked against a
  server-verified grant. Remote code, if kept, runs only in an iframe (`sandbox="allow-scripts"`, opaque origin)
  over a versioned `postMessage` protocol (RFC-PACK-001 T2); manifest URLs become registry ids resolved
  server-side to signed artifacts. Invariant: **no string from a manifest is ever evaluated in the platform
  origin** — provable by removing `registerRemotes` from the storefront bundle.
- **OSS precedent:** VS Code — extension host is a separate process with an explicit API object, and the docs
  state the host has VS Code's own permissions (a *trust* model, owned explicitly). Cloudflare Workers-for-
  Platforms — untrusted mode is the default, "trusted" a named opt-in. Figma — plugin code in a minimal JS
  environment (null-origin iframe → QuickJS-in-Wasm) behind a message API. All separate *where code runs* from
  *what the platform ships*.
- **Effort / risk:** L / high; **Depends on:** EXT-02, EXT-03.
- **Do not:** extend the five-regex denylist (`tenant/adapters/bundler.ts:11-17`) — `fetch` and `document.cookie`
  need neither `eval` nor `Function`.

### `EXT-02` — Pack integrity is never verified; `@noname/signing` is not used for packs
- **Symptom:** every remote carries a `hash` in the manifest, and the client never compares it with anything it
  downloaded. There is no signature. Whatever the URL serves is executed, and revocation leaves the artifact live.
- **Evidence:** `catalog-loader.ts:43-56` — `hash` appears only inside `manifestCacheKey` (`:49`, `:53`);
  `loadRemoteRegistry` (`:90-103`) receives `url` only and never sees a hash. The uploader stores a
  **16-hex-char** sha256 of source+scope (`bundler.ts:79-84`) as the manifest hash (`tenant/worker.ts:58-63`),
  on a public unauthenticated base URL (`tenant/adapters/r2.ts:37-53`). Signing exists but for other artifacts
  only: `packages/auth/src/edge-assertion.ts:11` and `packages/server/src/domains/attestation/signing.ts:10` are
  the only importers of `@noname/signing`. Deleting a component clears `manifest.private`
  (`manifest-store.ts:57-63`); the published object stays fetchable at its known URL, with no per-version
  disable and no publish audit row.
- **Root cause:** RC-1 — the artifact is referenced by **URL**, so there is no identity to verify; a cache-key hash is not a control (`09-pack-trust-model.md:291`).
- **Impact now:** control of the registry, of a `TENANT_MANAGE` token, or of the bucket yields arbitrary
  JavaScript that passes every check the platform has — and "disable" does not revoke it.
- **Impact at 10×:** the only control between "a pack update" and a fleet incident; prerequisite to every RFC-PACK-001 tier (§4 R6).
- **Fix:** sign the pack manifest, not the URL — Ed25519 detached signature over
  `(name, version, contentHash, catalogVersion)` by the build service, served inside the manifest; the loader
  verifies against a pinned public key **before** `registerRemotes`, refuses on mismatch, emits
  `pack.integrity_failed` (RFC-PACK-001 R6). Private bucket + short-TTL signed URL so revocation is real.
  Invariant: *a pack not signed by a trusted key cannot be registered.*
- **OSS precedent:** VS Code signs publisher identity and verifies package integrity at install; SRI and npm
  provenance bind content to a hash the **consumer** checks. The transferable point: verification happens on the
  consumer side, against a value the producer cannot rewrite in the same channel.
- **Effort / risk:** M / med; **Depends on:** none (ships before EXT-01).
- **Do not:** rely on module-federation chunk names or `contenthash` as integrity — they are cache keys.

### `EXT-03` — An extension declares UI, never authority; enforcement is only at the capability boundary
- **Symptom:** the module contract has no permission field. What an extension "may do" is whatever its code
  does; its action schemas are advisory, and the action→capability map is eval-only documentation.
- **Evidence:** `extensions/src/index.ts:15-21` — `ExtensionModule` is `{ registry, handlers?, componentSchemas?,
  actionSchemas?, lifecycle? }`: no grant, no version, no namespace. Declared actions are **5**
  (`packages/catalog/src/commerce.ts:257-300`) while **10** handlers are exported
  (`extensions/src/commerce/actions.ts:59-157`) — the five order mutations are reachable from component code with
  no declaration. Server enforcement *is* call-boundary-based: permission → public-actor/extension gate →
  `authorize` (`capabilities/routes.ts:56-98`), but `extension` there is a **boolean install gate**, not a grant
  (`capabilities/registry.ts:15-24`), and the client bypasses the action layer with a raw `fetch` to
  `/api/capabilities/commerce.checkout` (`cart.ts:157-176`). `packages/catalog/src/action-contracts.ts:12-22`
  encodes action→capability→permission but is consumed by **eval only**.
- **Root cause:** RC-1 (load-time half): no declared capability set — nothing to enforce, nothing to diff on upgrade.
- **Impact now:** bounded only because the sole extension is platform-authored. "What does this extension need?"
  has no answer in code.
- **Impact at 10×:** each new extension re-derives its own authority; the registry stays correct, the statement does not.
- **Fix:** add `permissions: readonly CapabilityName[]` and `hostApiVersion` to the manifest and module contract;
  the host (EXT-01) refuses calls outside the set at the **call boundary**, and the capability route checks a
  per-extension grant object rather than array membership. Derive `actionContracts` from the same declaration.
  Invariant: *declared permissions equal the set of host APIs reachable.*
- **OSS precedent:** VS Code `contributes` + activation events (APIs outside contributions are unavailable);
  Figma manifest `permissions`/`networkAccess` enforced by the sandbox; Deno `--allow-net=host` (runtime, not
  author, decides). All put the declaration in the artifact and the enforcement in the host.
- **Effort / risk:** M / med; **Depends on:** EXT-01.
- **Do not:** treat the Zod action schema as a permission boundary — it validates shape for the editor; any
  component can call the handler directly.

### `EXT-04` — Install state is a mutable JSON blob with two writers and no concurrency control
- **Symptom:** "installed extensions" is a string array inside one Redis value written by whole-document
  replacement from two places. A build finishing at the wrong moment silently reverts an enable/disable. No
  per-install record, version, config or audit.
- **Evidence:** `redis-manifest-store.ts:19-21` (`set` = whole-document `JSON.stringify`, no CAS/WATCH) and
  `:22-29` (`addComponent` = read → mutate `private` → write). Second writer: `tenant/routes/catalog.ts:43-49`
  takes the raw body; only `platform.version`/`hash` are validated (`:45-47`) — `extensions[]` is not checked
  against `KNOWN_EXTENSIONS` (`extensions/src/index.ts:30`, an export with **zero** consumers) and
  `marketplace[]` is not validated at all. The build worker writes the same key from another process
  (`tenant/worker.ts:58-63`). The read path is `bootstrap.ts:891-898`.
- **Root cause:** RC-4 — install state is a **document**, not an aggregate: no identity, no revision, no single writer.
- **Impact now:** `enable → (build completes) → disable` can end enabled; a concurrent rebuild can drop
  `extensions[]`, turning every commerce capability into a 403 — silently, with no audit trail.
- **Impact at 10×:** per-tenant install metadata is already promised (`EXTENSION-BACKENDS.md:31`) and cannot live in a last-write-wins blob.
- **Fix:** `extension_install(org_id, name, version, enabled, config jsonb, revision, installed_at, updated_by)`
  with `UNIQUE(org_id, name)` and optimistic concurrency on `revision`; the manifest becomes a **read
  projection**; `PUT /catalog` stops accepting `extensions[]` and gains
  `POST /extensions/:name/enable|disable` with audit rows. Invariant: *one writer per install, and a write states
  the revision it expects.*
- **OSS precedent:** Shopify app installations are rows with scopes, not a flag on the shop; VS Code keeps
  `extensions.json` + a lockfile of resolved versions; WordPress routes every activation through one API that
  also runs the activation hook.
- **Effort / risk:** M / med; **Depends on:** EXT-05.
- **Do not:** add a Redis `WATCH` and stop — the missing aggregate is the defect, the race is the symptom.

### `EXT-05` — Lifecycle is a flag flip: no install transaction, no teardown, no retry contract
- **Symptom:** enabling does not install what the extension needs; disabling does not stop it; the only hook is
  `onLogin`, and its failure is swallowed.
- **Evidence:** seven assets define an extension (`EXTENSION-LIFECYCLE.md:17-25`), but enabling is one array
  membership write (`tenant/routes/catalog.ts:49`) and machine definitions are registered out of band per org
  (`packages/seeding/src/profiles/commerce/index.ts:739-746`; the doc calls this still-open at
  `EXTENSION-LIFECYCLE.md:148-149`, `:295`). Since `machine_definitions` is keyed `(org_id, name)`
  (`machines/schema.ts:36`, `:45`; `routes/definitions.ts:22-27`), a newly enabled org gets UI + capability gate
  but **no cart machine** → `POST /api/machines/cart/start` 404s. Teardown: `ExtensionLifecycle` has one hook
  (`extensions/src/index.ts:10-13`), wired via `window.addEventListener(LOGIN_EVENT, …)` behind a `Set` that is
  never cleared (`catalog-loader.ts:105-117`); there is **1** `addEventListener(LOGIN_EVENT)` and **0**
  `removeEventListener`. Retry: `lifecycle.ts:6` — `onLogin: () => void mergeGuestCartOnLogin()` discards the
  promise, so a rejection is unhandled and the merge is retried only if the user later touches a cart
  (`cart.ts:122-142` clears the guest flag only after success — right in itself, unscheduled in practice).
- **Root cause:** RC-4 — no lifecycle machine (installed → enabled → disabled → uninstalled), no idempotent hooks.
- **Impact now:** partial failure is the normal result of a fresh enable; a disabled extension keeps executing
  until reload; a failed merge surfaces as a console error, not a signal.
- **Impact at 10×:** every extension re-invents activation by hand, as commerce did with the seed script.
- **Fix:** an `ExtensionLifecycleRegistry` with install/enable/disable/uninstall transitions, each idempotent,
  each running server-side hooks (register machine definitions, subscribe events) in the same transaction/outbox
  as the state change, with retry + dead-letter; client hooks `onEnable`/`onDisable`/`onLogin` plus a disposer per
  extension. Invariant: *enabling is a transaction that fully installs or changes nothing.*
- **OSS precedent:** WordPress activation/deactivation hooks (one API call, also runs install); VS Code
  `ExtensionContext.subscriptions` disposed by the host on deactivate.
- **Effort / risk:** M / med; **Depends on:** EXT-04.
- **Do not:** register machines from the client loader — install must not need a browser.

### `EXT-06` — Tenant source is compiled inside a platform process, and the timeout does not cancel
- **Symptom:** arbitrary tenant TypeScript goes to rspack in the platform's own process; the "120 s timeout"
  records failure while compilation keeps running, pinning the event loop shared with other tenants' jobs.
- **Evidence:** the worker calls `bundleCatalog({ scope, source })` with tenant `source` (`tenant/worker.ts:38-42`);
  the only content check is five regexes plus 100 KB / 120 s caps (`bundler.ts:9-17`); `withBuildTimeout` is a
  `Promise.race` that rejects without touching the compiler (`:214-228`) and `runBuild` never calls
  `compiler.close()` (`:158-203`), so cleanup waits for rspack. The worker starts as a side effect of domain
  construction (`tenant/index.ts:19`) and `workersEnabled()` defaults **true** (`shared/worker-runtime.ts:21-23`)
  — so local dev / compose compile in the **API** process; the deployed manifests split it
  (`deploy/base/app/api.yaml:66` `false`, `:123` `true`), where it starves the worker process that also runs
  agent/notification/webhook/analytics queues. `09-pack-trust-model.md:191-192` already names this.
- **Root cause:** RC-7 — tenant compute runs on a shared uncapped worker; a timeout is a rejection, not a kill.
- **Impact now:** `POST /api/tenants/:id/components` needs only `TENANT_MANAGE` (`tenant/routes/components.ts:12`),
  not a publish permission; two builds (`CATALOG_WORKER_CONCURRENCY` default 2, `worker.ts:85`) can each hold the
  loop for minutes.
- **Impact at 10×:** build capacity is one shared pool with no per-tenant quota — the noisy neighbour the RFC gates against.
- **Fix:** a dedicated build job in a disposable container (or separate deployment) with CPU/memory/time limits
  and a hard kill; `compiler.close()` in `finally`; per-tenant quota and priority queue; split `catalog:publish`
  from `tenant:manage`. Invariant: *no tenant-controlled string is compiled by a process that serves or schedules
  other tenants' work.*
- **OSS precedent:** Shopify Functions compile partner logic into a platform-controlled Wasm sandbox, never in
  the commerce platform's process; Cloudflare runs customer code in an isolate with its own limits.
- **Effort / risk:** M / med; **Depends on:** EXT-02.
- **Do not:** raise the timeout or concurrency — both widen the starvation window.

### `EXT-07` — Cart writes are read-modify-write on the whole item list, and one event fans out to N readers
- **Symptom:** two tabs (or a double click) lose cart changes; each mutation triggers one full cart `GET` per
  mounted cart component.
- **Evidence:** `extensions/src/commerce/cart.ts:178-190` posts the **entire** item array built from a prior
  `getCart()`; `:209-214` and `:217-226` compute the new list client-side and send no revision, so the server
  applies it to whatever it holds. Broadcast: `CART_UPDATED_EVENT` (`cart.ts:7`) is dispatched from **5** sites
  (`components.tsx:95`, `:202`, `:341`; `storefront-components.tsx:79`, `:401`) and consumed by **2** listeners
  that each call `getCart()` (`components.tsx:333-334`; `storefront-components.tsx:60-65`). A page with both
  `CartSummary` and `CartDrawer` issues 2 `GET /api/machines/cart/:id` (+merge check) per click, uncoalesced.
- **Root cause:** RC-6 — state is mutated by shipping a snapshot; the only fan-out primitive is a window event.
- **Impact now:** lost updates are silent; the UI totals from a possibly stale cached price
  (`components.tsx:360-365`).
- **Impact at 10×:** a cart widget per page makes reads `2 × clicks × pageviews` — traffic growing faster than actions.
- **Fix:** a delta operation with optimistic concurrency
  (`PATCH /api/machines/cart/:id/items {productId, quantity, expectedRevision}`), and replace the window event
  with one host-owned cart store (subscribe-once, one in-flight request, deduped refetch). Invariant: *a mutation
  carries the revision it was computed from, and the host issues at most one cart read per committed change.*
- **OSS precedent:** Medusa/Shopify cart line-item endpoints take `lineId + quantity`, not a cart snapshot;
  TanStack Query/SWR dedupe and coalesce refetches behind a shared key.
- **Effort / risk:** M / med; **Depends on:** EXT-08.
- **Do not:** add a client-side lock — it cannot see another tab.

### `EXT-08` — Three hand-rolled HTTP clients inside one package, none with a timeout
- **Symptom:** three ways to call the API, three error taxonomies, three auth spellings, and no request can be
  aborted or time out — a hung API leaves a button disabled forever.
- **Evidence:** `cart.ts:9-21` (`authHeaders`: Bearer-or-publishable-key) with raw `fetch` at `:96`, `:129`,
  `:146`, `:160`, `:183` and `parseJson`/`CartRequestError` (`:55-73`); `orders-admin-api.ts:147-179`
  (`callCommerceCapability`: own headers, own idempotency key `:156`, `CommerceOrdersHttpError` `:75-83`,
  status mapping `:163-165`, own error reader `:188-201`); `product-content-api.ts:36-44` (raw `fetch`, bare
  `Error`). `AbortSignal`/timeout in `packages/extensions/src` → **0 matches**. The duplication is forced by the
  documented rule that extensions may not import client code (`SCOPED-PUBLIC-ENDPOINTS.md:43`), so the missing
  piece is a *host-provided* transport.
- **Root cause:** RC-5 — no host API object, so each extension re-implements session access and error mapping.
- **Impact now:** inconsistent failure behaviour per call path; `loadPublishedContent` writes `err.message`
  straight into storefront UI state (`actions.ts:140`).
- **Impact at 10×:** each new extension copies one of the three, and retry/timeout policy cannot change centrally.
- **Fix:** `host.ts` exports `request(path, {method, body, idempotencyKey, signal})` with a default timeout,
  envelope decoding, one error class `{status, code, message}` and the auth header applied by the host;
  extensions never touch `sessionStorage`. Delete the three clients' header/envelope code. Invariant:
  *extensions contain no `fetch` and no token access.*
- **OSS precedent:** the `vscode` API object and Figma's plugin API expose one typed surface for host/network
  calls so extensions never hold credentials; both are enforceable by an import allowlist.
- **Effort / risk:** S / low; **Depends on:** EXT-01.
- **Do not:** export a client from `@noname/client` into the extension package — that inverts the dependency the
  docs deliberately avoid.

### `EXT-09` — Server state-machine assets live in the client package and are read by filesystem path
- **Symptom:** the server's cart state machine is a JSON file inside `packages/extensions`, reached by counting
  `../` from the server's own compiled location.
- **Evidence:** `packages/server/src/domains/eval/job.ts:51-53` —
  `new URL("../../../../../extensions/src/commerce/machines", import.meta.url)`; `@noname/seeding` reads
  `packages/extensions/src/commerce/machines/${file}` (`seeding/src/profiles/commerce/index.ts:741`, list at
  `:484`). Both resolve a **source** path, so they break from `dist/` or after a move. Secondary defect:
  `extensions/src/commerce/machines/inventory.json:11-27` declares final states `released`/`expired` while every
  transition from `reserved` targets `available` (`:14`, `:16`) — both states are unreachable.
- **Root cause:** RC-8 — no package owns "extension definitions consumed by both runtimes", so the server
  imports another package's source tree by path instead of importing a module.
- **Impact now:** a move or compiled deployment silently breaks eval jobs and seeding; the phantom final states
  make the inventory machine look richer than it executes.
- **Impact at 10×:** each extension's server assets accumulate in the client package as an untreeshakeable server half.
- **Fix:** move machine definitions to `@noname/verticals` (server-owned, where the guards already live —
  `packages/verticals/src/commerce/capabilities.ts:682`) and export them as typed imports; eval and seeding
  `import` them; delete the `import.meta.url` traversal; fix or delete the unreachable states. Invariant: *no
  package reads another package's filesystem paths.*
- **OSS precedent:** Medusa keeps module definitions inside the module package and imports them; Saleor keeps
  checkout flow definitions in the service package, not the storefront. The runtime that executes a definition
  owns it.
- **Effort / risk:** S / low; **Depends on:** none.
- **Do not:** add `tsconfig` paths or copy the JSON into both packages — that recreates the duplicated truth.

### `EXT-10` — Registry merge is last-writer-wins; extension handlers silently override platform actions
- **Symptom:** components and handlers merge by name; a later source replaces an earlier one. Components get a
  `console.warn`; handlers get nothing. Precedence depends on manifest array order.
- **Evidence:** `catalog-loader.ts:60-83` — `merged[key] = registry[key]` with a warn at `:74` and a hardcoded
  `Pagination` exception at `:71-73`; order is platform → built-ins → marketplace → private (`:165-190`), so the
  least trusted source has the last word. Handlers: `platform/catalog-ui-shell.tsx:71-73` —
  `Object.assign(handlers, createExtensionHandlers(...))` runs **after** platform handlers, and that set includes
  `login` (`core/actions/auth.ts:132`), `logout` (`:211`) and `navigate` (`core/actions/navigation.ts:5`)
  assembled at `core/actions/index.ts:22-43`.
- **Root cause:** RC-9 — one flat global namespace with precedence by iteration order instead of namespaced
  contribution ids and a declared precedence.
- **Impact now:** a remote component named like an admin component renders in admin pages (the merged registry is
  passed to admin panels, `main.tsx:118`) with at most a console line to show for it.
- **Impact at 10×:** with several extensions the namespace is contested and the winner varies with manifest order.
- **Fix:** namespace contributions by extension id (`commerce:ProductCard`) with an explicit short alias for
  saved specs; a duplicate name is an **error**, not a warn; precedence is declared in the manifest
  (`overrides: ["Pagination"]`). Invariant: *no contribution can take a name it did not declare.*
- **OSS precedent:** VS Code contribution points are namespaced by extension id with logged, resolvable
  conflicts; webpack module federation's `shared` block makes precedence explicit rather than order-dependent.
- **Effort / risk:** M / med; **Depends on:** EXT-01.
- **Do not:** keep the hardcoded `Pagination` exception — it is the shape of the problem, not a fix.

### `EXT-11` — Extension state and caches have no owner, no bound and no request identity
- **Symptom:** listing results live in a renderer state map that only grows; the product cache is a module-level
  `Map` never evicted; two in-flight searches can land out of order, so the older response wins.
- **Evidence:** `extensions/src/commerce/actions.ts:33-47` adds a key per `listingKey` and never removes one;
  `:83-146` writes results with no request sequence, and the catch at `:134-146` even sets `items: []`.
  `product-catalog.ts:1-18` is a module `Map` with `set`/`get`; `products.(clear|delete)` → **0 matches**; it is
  written during render (`components.tsx:77-83`, `:186-192`) — a side effect in the render body. Mount-time
  loading is unkeyed too (`storefront-components.tsx:316-328`).
- **Root cause:** RC-6 — the renderer's `$state` doubles as the cache and has no owner, so nothing evicts,
  invalidates, or distinguishes stale from fresh.
- **Impact now:** stale listing data on rapid pagination/search; per-tab memory linear in browsing.
- **Impact at 10×:** the storefront is the highest-pageview surface; growth is per page view, not per page size.
- **Fix:** a host-owned `ContentCache` (LRU + TTL) the extension queries, plus a per-listing request sequence so
  a late response is dropped (`if (seq !== latest) return`); keep display totals out of `$state`. Invariant:
  *every cache has an owner, a bound, and a key that includes its request identity.*
- **OSS precedent:** TanStack Query gives every entry a key, stale time and GC time and ignores superseded
  requests; Apollo `fetchPolicy` does the same. Cache lifetime is a property of the entry, not the component tree.
- **Effort / risk:** S / low; **Depends on:** EXT-08.
- **Do not:** wrap the module `Map` in `useMemo` — it is shared across instances and outlives them.

### `EXT-12` — Tests prove the parse layer only; the 2,175 lines of UI are unproven
- **Symptom:** rendering, order actions, checkout, lifecycle wiring and manifest handling have no test. What is
  tested is schema defaults and mocked fetch calls.
- **Evidence:** **3** test files — `commerce/actions.test.ts` (257 lines; mocks `product-content-api` and
  `fetch`), `commerce/cart.test.ts` (81; two happy paths + one guard), `commerce/catalog-schemas.test.ts` (203;
  Zod defaults and formatters). Untested: `orders-admin.tsx` **841**, `storefront-components.tsx` **553**,
  `components.tsx` **496**, `RichTextRenderer.tsx` **285** — 2,175 lines, zero rendering tests. No test drives
  `loadCatalogs`, so EXT-01/EXT-02/EXT-05 behaviour (remote load, hash ignored, lifecycle wiring) is entirely
  unproven; the only client loader test file is `packages/client/src/layout-catalogue.test.ts`.
- **Root cause:** RC-10 — no seam: no host object, no loader contract, UI talks to `fetch`/`window` directly.
- **Impact now:** `docs/2026-08-07/MAINTAINABILITY.md:26` recorded 0%; the gap became "tests that cannot fail on
  a regression in the risky path".
- **Impact at 10×:** a security boundary without a test (EXT-01/02) is a boundary the next refactor removes.
- **Fix:** once EXT-01/EXT-08 introduce the host object, add (a) a loader contract test against a fake host,
  (b) one rendering test per component family against a spec fixture, (c) the §5 enforcement tests. Invariant:
  *the host boundary and manifest contract have tests that fail if either is bypassed.*
- **OSS precedent:** VS Code tests the extension-host API through a fake host; Deno tests that a denied
  permission throws. Security-shaped seams get contract tests, not snapshots.
- **Effort / risk:** M / med; **Depends on:** EXT-01, EXT-08.
- **Do not:** raise coverage with a snapshot of the admin table — it passes while the boundary is gone.

## 4. What is already right (protect it)

- **Org identity is host-injected on the server and never read from input.** `orgId` comes from the edge-signed
  header (`server/src/shared/org.ts:101-109`) into `CapabilityContext` (`capabilities/routes.ts:40`, `:83-89`);
  commerce uses `context.orgId` **28** times and `input.orgId` **0** times
  (`packages/verticals/src/commerce/capabilities.ts`). Question 7: an extension **cannot** reach another org's
  data through a capability today (EXT-01's raw page authority is the separate, real exposure).
- **Capability enforcement is at the call boundary:** permission → public-actor/publishable-key branch →
  `extension` install gate → resource `authorize`, with a throwing `authorize` denying closed
  (`capabilities/routes.ts:56-98`). **Commands have durable idempotency** (claim/replay/conflict/in-progress plus
  retention: `:100-114`, `capabilities/idempotency.ts:17-46`).
- **Outbound extension webhooks are already bounded:** HMAC-signed, delivery key, 30 s timeout, 5 exponential
  attempts, queue concurrency, and a production secret that refuses the dev fallback
  (`integrations/extension-dispatcher.ts:33-44`, `:64-73`, `:122-152`); the per-event install check makes
  install/uninstall immediate (`:110`), and the tenant domain is injected, not imported (`bootstrap.ts:891-904`).
- **One extension's failure cannot break the page** (`catalog-loader.ts:95-102`, `:131-140`), and **lifecycle
  wiring is platform-owned** — no `window` code in extension modules (`EXTENSION-LIFECYCLE-HOOKS.md:19`;
  `catalog-loader.ts:105-117`).
- **Old persisted specs still render:** catalog defaults (`catalog-schemas.test.ts:175-202`,
  `orders-admin.tsx:100-102`) and the explicit commerce `Pagination` precedence (`catalog-loader.ts:69-73`).

## 5. Enforcement (make it stay fixed)

1. **Foreign-org refusal at the host boundary** — `packages/extensions/src/host.test.ts`:
   `expect(() => host.capability("commerce.orders.get", { orgId: "org-2", orderId: "x" })).toThrow()`, and with a
   `fetch` spy the outgoing body carries **no** `orgId` and the org header equals the injected one. Verifiable
   today: `capabilities/routes.test.ts` — post `{input:{orgId:"org-2"}}` to `commerce.orders.search` as
   `org-1`; assert the store was queried with `org-1` only.
2. **Load-time manifest validation** — `packages/client/src/catalog-loader.test.ts`:
   `loadCatalogs({extensions:["commerce","nope"], marketplace:[{name:"x",url:"https://evil.example/e.js"}]})`
   must reject (not warn) and `registerRemotes` must not be called. Fails today: unknown names `continue`
   silently (`:129-130`), any URL is registered (`:96`).
3. **Integrity before registration** — same file: bytes that do not match the signed manifest hash never reach
   `loadRemote`; assert zero calls and one `pack.integrity_failed` event. Fails today (`:43-56`).
4. **Lifecycle is a transaction with teardown** — `server/src/domains/tenant/lifecycle.test.ts`: enabling
   `commerce` for a fresh org creates both machine definitions in one commit, and a failure in either leaves
   `enabled=false`; after a manifest that drops `commerce`, `removeEventListener` is called once and the module is
   not re-invoked. Fails today (no hooks; `:105-117` never unwires).
5. **Bounded build** — `tenant/adapters/bundler.test.ts`: exceeding the limit must reject **and** call
   `compiler.close()` (compiler spy) and remove the temp dir. Fails today (`:214-228` rejects only).
6. **No ambient HTTP in extensions** — Biome/CI rule over `packages/extensions/src/**`: no `fetch(`, no
   `sessionStorage`, no `localStorage` outside `host.ts`. Fails today in 3 files (`cart.ts:9-21`,
   `orders-admin-api.ts:147-179`, `product-content-api.ts:36-44`).

## 6. Not verified

- **Whether a `javascript:` URI in rich text executes.** `RichTextRenderer.tsx:55-61` passes `node.data.uri`
  straight to `href` with no scheme allowlist (the `@noname/documents` HTML renderer escapes but also does not
  filter schemes). React 19's handling was **not** exercised. Check: render
  `{nodeType:"hyperlink",data:{uri:"javascript:alert(1)"}}` and click it in the running client.
- **Which roles hold `TENANT_MANAGE`, and whether any UI writes `marketplace[]`.** EXT-01/EXT-06 assume a tenant
  admin can write it and publish components; the permission check exists (`tenant/routes/catalog.ts:39`,
  `components.ts:12`) but the role→permission projection was not read, and only `PUT /api/tenants/:id/catalog`
  (`catalog.ts:38-51`) plus seed scripts write `marketplace[]` (`grep 'marketplace' packages/client/src` → loader
  only). If no UI writes it, EXT-01 needs a token rather than a click — severity unchanged, likelihood lower.
- **Whether the R2 bucket is public-read by policy.** `r2.ts:37-53` builds a public base URL and no signed-URL
  path exists in the adapter; the bucket policy is infra, not in this checkout.
- **Runtime behaviour of the merge with a live remote.** EXT-01/EXT-02/EXT-10 are `static-only`: no remote was
  loaded, no manifest served, no browser driven.
