> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/client` — audit

> **Scope:** 291 non-test files, 34,511 lines under `packages/client/src`, plus `rspack.config.mjs`,
> `package.json`, `index.html`, `public/` and the four consumers that define its seams
> (`@noname/contracts`, `@noname/documents`, `@noname/layout-defaults`, the server edge handler).
> **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md)

## 1. Contract — what this package is for

`@noname/client` is the **only browser runtime** in the workspace: it is not imported by any package, it is
served as `/_assets/` and booted from `index.html:10`. It owns four things and no others: (1) URL → surface
selection, (2) the fetch of the layout spec that describes a surface, (3) the json-render registry that maps
spec component names to React, (4) the browser-side session token. It must never own authorization rules
(the server projects layouts per session — [`admin-routes.ts:6-8`](../../../packages/client/src/auth/admin-routes.ts:6))
and it must never become the source of a page's composition.

**Composition graph (entry → routes → surfaces), as built:**

```
index.html:10  #root
└─ main.tsx:207  pathname === "/auth/callback" ─► auth/callback-page      (dynamic, no loader)
└─ main.tsx:213  <App>
   ├─ useAppRoute            hostname → storeSlug; pathname → ROUTE_TABLE   use-app-route.ts:16-24
   ├─ useAppPageLoader       GET /api/edge/schema/:slug?template|url        use-app-page-loader.ts:237
   │   ├─ GET /api/tenants/:slug/catalog                                    use-app-page-loader.ts:50
   │   ├─ loadCatalogs()     platformRegistry ⊕ extensionLoaders ⊕ MF remotes  catalog-loader.ts:146
   │   └─ renderAs switch    "editor" | "panel" | "standalone"              use-app-page-loader.ts:278/294/324
   └─ main.tsx:110-153 if/else
      ├─ "panel"      ─► AdminPlatformView ─► AdminShell(spec props) + CatalogUiShell(panel spec)
      ├─ "editor"     ─► <Suspense> EditPageView — own catalog, own registry, own hooks (editor/)
      └─ "standalone" ─► CatalogUiShell(spec) ─► <Renderer>                catalog-ui-shell.tsx:96
```

| Surface | files / lines | component vocabulary | data access | "is the page ready" signal |
|---|---|---|---|---|
| storefront + login + `/f/*` | shared with core | platform `defineRegistry` | spec prop-frozen per load | `loading`/`navigating` in the loader |
| admin (`/admin*`, `/account*`) | 81 / 11,934 | platform `defineRegistry` + `admin/registry.ts` (29 entries) | `core/actions` → `admin/*.ts` `apiFetch` → json-render `$state` | loader + `useDeferredValue` + per-panel `$state.loading` |
| editor (`?edit=true` / `renderAs:"editor"`) | 87 / 10,047 | `editor/registry.ts:26` own `defineCatalog` | `editor-prefs-api.ts`, `collab-api.ts`, Automerge, Yjs | Automerge doc + own persistence hooks |

The three surfaces are assembled by **one `if/else` in `main.tsx`**, not by a router; there is no route object
with a layout, a guard, a data dependency and an error element — the route is a `template` string
([`platform-routes.ts:221`](../../../packages/client/src/platform-routes.ts:221)).

## 2. Findings

Local root causes (`LRC-CLI-n`) are stated once below and reused; each is a candidate for
`02-SYSTEMIC-ROOT-CAUSES.md` if another package shows the same mechanism.

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `CLI-01` | S2 | AX | Duplicated source of truth — the route table is the real composition root | `platform-routes.ts:35` (29 entries), `layout-catalogue.test.ts:6` | LRC-CLI-1 |
| `CLI-02` | S2 | AX | Ambiguous ownership of authorization metadata (route vs component) | 29 routes × 1 boolean; 21 components × 22 `useAdminRouteAccess` sites | LRC-CLI-1 |
| `CLI-03` | S1 | SEC | Trust boundary not stated: remote component code runs in the origin with no integrity check | `catalog-loader.ts:96-97`; `mf-init.ts:40` vs `package.json:19` | LRC-CLI-5 |
| `CLI-04` | S2 | AX | Cyclic dependency `core ⇄ admin`; no data-access layer | 106 admin→core import lines (36 files) vs 12 core→admin (8 files) | LRC-CLI-2 |
| `CLI-05` | S2 | AX | Loose layering: `platform/` is both bottom layer and top; storefront ships admin | `platform/registry.ts:3,10`; `rspack.config.mjs:117-120` | LRC-CLI-3 |
| `CLI-06` | S2 | AX | Ambiguous ownership: 7 state mechanisms, 6 truths with two writers | 19 module `let`s; `browser-observability.ts:12` vs `catalog-ui-shell.tsx:79` | LRC-CLI-4 |
| `CLI-07` | S2 | DX | The test gate cannot see this package | `vitest.config.ts:7,18`; 0 tests in `core/`, `auth/`, `platform/` | LRC-CLI-3 |
| `CLI-08` | S2 | AX | Error containment implemented once, for one surface | 1 boundary in 291 files (`editor-gate.tsx:12`) | LRC-CLI-6 |
| `CLI-09` | S2 | DX | Duplicated source of truth: 170 fetch sites re-declare server payloads | 1 imported contract vs 31 hand-declared payload types; 7 of 14 sampled exist in server | LRC-CLI-2 |
| `CLI-10` | S3 | AX | One admin screen mounts two independent json-render stores | `admin-platform-view.tsx:71` + `:43-48`; `admin-layout.ts:49-61` | LRC-CLI-6 |

**LRC-CLI-1 — The route is a client string lookup, not a value the platform publishes.** `LAYOUT_CATALOGUE`
owns a layout's `key`, `owner`, `renderAs`, `shellRef` and `surfaces`
([`layout-defaults/src/index.ts:47-54`](../../../packages/layout-defaults/src/index.ts:47)) but not its URL; the
URL→key mapping lives only in the client, so "adding a page" is a client code change by construction.

**LRC-CLI-2 — No data-access layer between the view packages and the API.** Fetch functions and the row types
they return are colocated with the screens that use them, so `core/actions` must reach *up* into `admin/` for
data, and every surface re-declares the shapes the server already has.

**LRC-CLI-3 — The surface boundary is an import graph, not a runtime contract.** Nothing declares "this code
belongs to admin"; membership is decided by which module imports which, so `platform/` must import every
surface to register it, and every tool that reads the graph (bundler, test runner, coverage) inherits that.

**LRC-CLI-4 — State has no declared owner.** Reads and writes are distributed across React state, module
caches and JSON paths with no table saying which is authoritative, so each new feature picks the nearest one.

**LRC-CLI-5 — The remote bundle is trusted because the manifest is.** The origin that executes third-party
component code performs no integrity check of its own.

**LRC-CLI-6 — Containment was built per surface, not as a route primitive.** There is one error boundary and
one Suspense owner, both introduced for the editor, so every other surface inherits React's unmount-on-throw.

## 3. Findings in detail

### `CLI-01` — "Spec drives the UI" is true for a page's *content* and false for its *existence*
- **Symptom:** an admin can create a storefront page and it appears at its URL with no deploy; but a new
  admin/account/platform surface cannot appear at any URL without a client release. Panel layouts exist in the
  shared catalogue that no URL reaches, and route/template names have already drifted.
- **Evidence:** the composition root is a hand-written literal table — 29 entries, 25 distinct `template`
  values, three separate entries for one route (`/admin`, `/admin/`, and a `prefix` `/admin`), 11 `prefix` entries
  ([`platform-routes.ts:35-198`](../../../packages/client/src/platform-routes.ts:35)); its own header says
  *"Fixed platform URLs — not merchant page_tree"* ([`:1`](../../../packages/client/src/platform-routes.ts:1))
  and *"Single route table … replacing the four hand-maintained prefix chains that drifted apart"* (`:29-34`).
  The page tree is used **only** on the storefront branch: `if (platformRoute) schemaParams.set("template",
  template); else schemaParams.set("url", pathname)` ([`use-app-page-loader.ts:222-224`](../../../packages/client/src/platform/use-app-page-loader.ts:222)),
  and the server accepts both knobs ([`edge/api.ts:36-37`](../../../packages/server/src/domains/edge/api.ts:36)).
  So the server can render any layout *key* it is asked for, and only the client decides which key a URL means.
  The link between the two tables is **a test, not a type**:
  `[...new Set(ROUTE_TABLE.map((r) => r.template))].filter((t) => !layoutEntry(t))`
  ([`layout-catalogue.test.ts:6-11`](../../../packages/client/src/layout-catalogue.test.ts:6)) — it asserts
  one direction and cannot notice a layout with no route. Verified drift: `admin_traces` is a route
  (`adminRouteId: "traces"`, [`platform-routes.ts:176-181`](../../../packages/client/src/platform-routes.ts:176)),
  a catalogue key, a panel and a permission rule — but the only nav source
  ([`layout-defaults/src/labels.ts:5-31`](../../../packages/layout-defaults/src/labels.ts:5)) lists 16 items
  and **omits `traces`**, so the panel is unreachable by click in a default org. Second drift: the auth
  settings route resolves to the template `admin_dashboard`
  ([`platform-routes.ts:122-127`](../../../packages/client/src/platform-routes.ts:122)) — path says `auth`,
  layout key says `dashboard`.
- **Root cause:** LRC-CLI-1.
- **Impact now:** adding a panel means 5–6 edits across 3 packages + a re-seed (route entry,
  `AdminRouteId` union at
  [`admin-routes.ts:12-30`](../../../packages/client/src/auth/admin-routes.ts:12), `ADMIN_ROUTE_PERMISSIONS` at
  [`capabilities.ts:108`](../../../packages/auth/src/capabilities.ts:108), `LAYOUT_CATALOGUE` + nav config,
  registry). One registered panel (`TracesAdmin`) is already unreachable by navigation.
- **Impact at 10×:** tenant-specific panels and verticals each need a fork of a client-resident table; the
  catalogue's promise ("a key not listed resolves from the org's documents",
  [`layout-defaults/src/index.ts:7-8`](../../../packages/layout-defaults/src/index.ts:7)) stays true for
  content and false for navigation, so every new vertical re-opens the client.
- **Fix:** move the URL into the published catalogue — add `paths?: string[]`, `nav?: {id, group, order}` to
  `LayoutDefault`, expose the catalogue's route subset from a read-only endpoint (the server already resolves
  every layout from it, `layouts.service.ts:1`), and derive `ROUTE_TABLE` at boot: `matchRoute` scans the
  catalogue, `ADMIN_ROUTE_PATHS`/nav config fall out of the same entries, and `layout-catalogue.test.ts`
  becomes a type-level check instead of a runtime one. Delete nothing else: `main.tsx`'s 3-way branch survives,
  keyed by `renderAs`.
- **OSS precedent:** Next.js App Router and Astro route from a filesystem/collection manifest and never from a
  hand-maintained path array; Payload CMS derives admin nav from the collection registry. The invariant is
  "one registration produces URL + nav + layout + permission"; here the registration exists
  (`LAYOUT_CATALOGUE`) and is missing exactly one field.
- **Effort / risk:** M / med; **Depends on:** —
- **Do not:** adopt a router library. There is one route parameter and no nesting; a router would replace the
  seam without moving the truth, which is the actual problem.

### `CLI-02` — Routes carry one boolean; authorization is re-stated by 21 components naming their own route id
- **Symptom:** a route cannot say what it needs. A component cannot say where it is. When the server projects a
  panel into a different shell (which the architecture advertises as a spec-only change), the affordance check
  silently evaluates the wrong rule.
- **Evidence:** `PlatformRouteEntry` has exactly `path`, `prefix`, `template`, `requiresAuth: boolean`,
  `adminRouteId?`, `accountRouteId?`, `navId?`
  ([`platform-routes.ts:17-27`](../../../packages/client/src/platform-routes.ts:17)) — no permission, no mode
  (`editMode` is read from `?edit=true` in [`use-app-route.ts:22`](../../../packages/client/src/platform/use-app-route.ts:22)).
  29 of 29 routes carry the boolean, 21 carry an `adminRouteId`, 5 carry neither id; 3 routes are public.
  Authorization is then performed *inside* components: **21 components / 22 call sites** of
  `useAdminRouteAccess("<literal id>")`, e.g.
  [`FeatureFlagsAdmin.tsx:62`](../../../packages/client/src/admin/components/flags/FeatureFlagsAdmin.tsx:62)
  (`useAdminRouteAccess("flags")`), `AudiencesAdmin.tsx:132-133` calling it twice with different ids. The hook
  itself is a clean primitive (`null` while loading, [`admin-access.ts:84-91`](../../../packages/client/src/auth/admin-access.ts:84))
  and the server is the authority (projection + API guard), so this is metadata placement, not a bypass.
  The route-identity model is half-wired: `OBSERVABILITY_ROUTE_IDS` is defined and exported
  ([`admin-routes.ts:44-49`](../../../packages/client/src/auth/admin-routes.ts:44)) and has **0 consumers**
  (grep: 3 hits, all within the two files that define it); `isAdminTemplate` likewise has 0 callers outside
  its own module.
- **Root cause:** LRC-CLI-1 — the route value stops at `template`/`requiresAuth`, so capability has to be
  re-attached at the component.
- **Impact now:** 21 components know their own route id; that knowledge is invisible to the route table, so
  neither the table nor the compiler can answer "what may see this panel".
- **Impact at 10×:** every vertical pack and every tenant-authored layout that reuses a panel gets the wrong
  affordance the day it moves; the single source of truth (capability table in `@noname/auth`) is consulted
  from an unverifiable position.
- **Fix:** put the capability on the registration, not the component: `ROUTE_TABLE`/`LAYOUT_CATALOGUE` entry
  gains `requires: PermissionRule` (the same object that is in `ADMIN_ROUTE_PERMISSIONS`), the loader resolves
  it once per navigation into `{canWrite: boolean}`, and that value reaches the panel through the spec's
  render context (json-render props/`$state`), deleting the 22 literal calls. `useAdminRouteAccess` keeps one
  caller: the loader.
- **OSS precedent:** Remix/React Router `handle` metadata consumed via `useMatches` — the route declares, the
  component reads; Django's `permission_required` decorator on the view, never in the template.
- **Effort / risk:** M / med (touches 21 files, but each is a one-line deletion + prop read); **Depends on:**
  CLI-01 (same table).
- **Do not:** keep the id literal and add a lint allowlist. That preserves the placement error and only hides
  it.

### `CLI-03` — Third-party component code executes in the origin with no integrity check, and its shared-scope versions are already wrong
- **Symptom:** the storefront origin runs JavaScript fetched from whatever URL the catalog manifest names, with
  no signature/SRI/CSP, holding the caller's bearer token in JS-readable storage. Separately, the host
  advertises shared-library versions that are not the installed ones, so a remote's peer range can resolve
  against a different major/minor than it was built for.
- **Evidence:** `registerRemotes([{ name, entry: url, shareScope }]); await loadRemote(...)`
  ([`catalog-loader.ts:96-97`](../../../packages/client/src/catalog-loader.ts:96)) — `url` comes straight from
  the manifest; the wire type has `name`, `url`, `hash`, `version` and **no signature/key**
  ([`documents/src/manifest.ts:4-11`](../../../packages/documents/src/manifest.ts:4)), and the client never
  compares `hash` to the loaded artifact (it is only a cache key,
  [`catalog-loader.ts:43-56`](../../../packages/client/src/catalog-loader.ts:43)). No CSP exists to narrow the
  blast radius: `index.html` is 12 lines with no `Content-Security-Policy`, and grep for it in
  `packages/workers/src` and `packages/server/src` returns 0 hits. The token the executed code can read is in
  `sessionStorage` ([`session.ts:21`](../../../packages/client/src/auth/session.ts:21)); `isLoggedIn()` is
  presence-only ([`:117-120`](../../../packages/client/src/auth/session.ts:117)). Version drift, three
  hand-copied tables: host `mf-init.ts` declares `"@json-render/core": { version: "0.19.0" }`
  ([`:39-45`](../../../packages/client/src/mf-init.ts:39)) and `requiredVersion: "^0.19.0"`, the remote builder
  uses the same range ([`bundler.ts:53-60`](../../../packages/server/src/domains/tenant/adapters/bundler.ts:53)),
  while the installed package is `^0.20.0`
  ([`package.json:19-20`](../../../packages/client/package.json:19)) — `react` is pinned identically in two
  places (`mf-init.ts:16`, `package.json:51`) and by hand.
- **Root cause:** LRC-CLI-5. The only control on this path is a **server-side regex deny-list at publish time**
  (`node:fs`, `eval`, `Function`, [`bundler.ts:11-31`](../../../packages/server/src/domains/tenant/adapters/bundler.ts:11));
  the origin that executes the code has none, and `@noname/signing` (a signature module,
  `packages/signing/src/ed25519.ts`) is not used on this boundary.
- **Impact now:** a manifest URL pointing at a compromised/malicious bundle yields script execution in the
  shopper's origin with the session token, the publishable key and all spec API access. The version lie can
  break a marketplace catalog silently. **`static-only`** — not exercised; see §6.
- **Impact at 10×:** a marketplace of third-party catalogs (the stated direction) makes this the primary
  supply-chain edge of the whole platform.
- **Fix:** (a) one shared version table exported from `@noname/shared` and imported by `mf-init.ts` **and**
  generated into `bundler.ts`'s `sharedDeps`, so drift is impossible; (b) sign the manifest entry with the
  existing `@noname/signing` key set and verify before `registerRemotes`, dropping the remote on failure
  (the loader already tolerates a missing remote — `loadRemoteRegistry` returns `null`); (c) a CSP on the
  document with `script-src` limited to self + the manifest's declared remote origins, making "load any URL"
  impossible in the browser even if verification is forgotten.
- **OSS precedent:** VS Code verifies extension signatures before activation but still runs them in a separate
  process (defence in depth); Chrome's extension model pairs a signed manifest with a CSP for extension pages.
  The transferable invariant: *the loader that executes remote code is also the verifier, and the document
  policy bounds what verification can be bypassed.*
- **Effort / risk:** S (versions) + M (signature) / med; **Depends on:** —
- **Do not:** treat the server deny-list as the boundary. It runs at publish time, in another process, over
  source that the browser never re-checks.

### `CLI-04` — `core/` and `admin/` import each other: the data layer lives inside the screen package
- **Symptom:** the action layer (which everything shares) cannot be tested, bundled or reasoned about without
  the admin screens, because 8 of its 21 files import their data functions from `admin/`.
- **Evidence:** direction counts (import lines, non-test):
  `admin → core` **106 lines in 36 files** (23 `ADMIN_STATE`, 29 `ComponentCtx`, 15 `useMountAction`,
  19 `useCatalogSubmit`); `core → admin` **12 lines in 8 files**, all in `core/actions/`, e.g.
  `import { fetchAnalyticsAggregations, fetchAnalyticsEvents } from "../../admin/analytics"`
  ([`core/actions/analytics.ts:1`](../../../packages/client/src/core/actions/analytics.ts:1)),
  `import { listFlags, setBooleanFlagValue } from "../../admin/flags"`
  ([`core/actions/flags.ts:1`](../../../packages/client/src/core/actions/flags.ts:1)),
  `core/actions/{audiences,content,layout,replay,routing,traces}.ts` likewise. `admin` and `editor` are the
  only pair with **0** imports each way, so the cycle is specifically `core ⇄ admin`. The fetch itself lives in
  the screen package (`admin/{analytics,audiences,flags,login-branding,routing-entries,session-replay,traces}.ts`,
  170 `apiFetch*` call sites over 32 files).
- **Root cause:** LRC-CLI-2.
- **Impact now:** `core/actions/*` (2,491 lines, 153 handler keys, 36 of them `load*`) is not unit-testable in
  isolation — importing it pulls admin TSX graphs; and the authoritative direction (view → action → data) is
  inverted in exactly the 8 files that do the fetching.
- **Impact at 10×:** a second consumer of the same data (an extension, a CLI, a vertical pack) must import
  `admin/` to reach a fetch function; the cycle hardens into "the admin package is the API client".
- **Fix:** create `packages/client/src/data/` (or better, move the row types + fetchers to `@noname/documents`
  where `content-entries.ts` already lives) holding one module per domain, exporting
  `listFlags(): Promise<FlagRow>` etc. with no React and no json-render import. `core/actions/*` imports
  `data/`; `admin/*` imports nothing from `core/` except types already exported there. The 12 `core→admin`
  imports become `core→data`; the 106 `admin→core` imports are unaffected. Invariant afterwards: *dependencies
  point one way, `editor | admin → core → data → lib`*, checkable as a file-content test.
- **OSS precedent:** Medusa v2's rule "no module imports another module's implementation, cross-module work goes
  through a workflow" is the same shape at a bigger scale; the transferable part is that the *data* module is
  a package boundary, not a folder inside the UI package.
- **Effort / risk:** M / low (mechanical moves, typecheck is the net); **Depends on:** CLI-09 (same move can
  carry the contracts).
- **Do not:** put the fetchers in `core/`. That moves the cycle instead of removing it — `admin/` would then
  depend on `core/` for both UI primitives and data, and `core/` would keep growing.

### `CLI-05` — `platform/` is simultaneously the lowest layer and the composition root, so the storefront ships the admin panel
- **Symptom:** a public storefront visitor downloads the entire admin surface (81 files, 11,934 lines) plus
  every action handler; only the editor is code-split. Production also ships full source maps.
- **Evidence:** the registry is static: `import { adminComponents } from "../admin/registry"` and
  `components: { ...shadcnComponents, ...coreComponents, ...adminComponents }`
  ([`platform/registry.ts:3,10`](../../../packages/client/src/platform/registry.ts:3)); `main.tsx` statically
  imports `AdminPlatformView` ([`:5`](../../../packages/client/src/main.tsx:5)) which statically imports
  `AdminShell` ([`admin-platform-view.tsx:10`](../../../packages/client/src/platform/admin-platform-view.tsx:10)).
  Chunking knows only one surface: `cacheGroups.editor` tests `/[\\/]src[\\/]editor[\\/]/` and
  `editorVendor` carves `@tiptap|@automerge|yjs|…`, while `vendor` is `chunks: "initial"`
  ([`rspack.config.mjs:113-138`](../../../packages/client/rspack.config.mjs:113)) — there is no `admin` group
  and nothing marks admin as async. Whole package has **6 dynamic-import sites**
  (`main.tsx:42`, `main.tsx:208`, `loader:386`, `RichTextFieldInput.tsx:4`, `ReplayPlayer.tsx:19-20`), none of
  which loads admin. Resulting initial graph ≈ **195 files / ≈23k lines** (34,511 − editor 10,047 − rich-text
  1,136 − callback 53; **static-only**, file-set arithmetic, not a build). `devtool: "source-map"` is
  unconditional for production ([`rspack.config.mjs:20`](../../../packages/client/rspack.config.mjs:20)) and
  the output is served from `/_assets/` (`:15`). The directory is also imported by everything: 10 import lines
  from `admin/` (3 files), `editor/` (3), `core/` (1), `auth/` (2) — and it imports `admin/` back
  (`registry.ts:3`, `catalog.ts:4`, `admin-platform-view.tsx:10`), a cycle at directory level.
- **Root cause:** LRC-CLI-3.
- **Impact now:** first paint cost and parse time for every anonymous visitor include a UI they can never see;
  the admin permission *affordance* logic ships to anonymous users; `source-map` publishes the whole admin
  source. No secret is exposed (0 `process.env` occurrences in `packages/client/src`, measured).
- **Impact at 10×:** this is the CDN bill and the LCP of the storefront, on the one surface that has traffic
  proportional to customers rather than staff.
- **Fix:** make `admin/registry.ts` an async boundary: `platform/registry.ts` exports a baseline registry and a
  `loadSurfaceRegistry("admin")` that `import()`s it; `AdminPlatformView` is `lazy()`-loaded on
  `composeMode === "panel"` (the loader already computes that value before render,
  [`use-app-page-loader.ts:294-323`](../../../packages/client/src/platform/use-app-page-loader.ts:294)).
  Add `cacheGroups.admin` mirroring the editor group. Set `devtool: isDev ? "source-map" : false` (or upload
  maps out-of-band). The invariant: *no module under `src/admin/` may be in a static import chain from
  `src/main.tsx`* — expressible as one test.
- **OSS precedent:** Shopify's admin-app model ships the admin UI as its own entry from its own host; any
  Next.js app with `dynamic(() => import(...), {ssr:false})` per surface has the same property. The transferable
  invariant is that a surface is a *chunk boundary*, not a folder.
- **Effort / risk:** M / med (registry timing: the panel needs its registry before first render, which is why
  the loader must await it); **Depends on:** CLI-01 (registry keyed from the catalogue makes lazy loading easy).
- **Do not:** split by route with `React.lazy` alone — `platform/registry.ts` would still statically import
  `adminComponents` and the tree-shaker would keep it.

### `CLI-06` — Seven state mechanisms, no ownership table, six truths with two writers
- **Symptom:** the same value can be written from two places with no rule about which wins; one surface bridges
  an SDK store into the spec store and the other does not, so `$state`-driven visibility works on the
  storefront and silently does not in admin.
- **Evidence, mechanisms in use:** json-render `$state` (3 `createStateStore` sites — one of them a **module-level
  singleton**, `export const editorShellStore = createStateStore({})` at
  [`use-editor-session-data.ts:16`](../../../packages/client/src/editor/hooks/use-editor-session-data.ts:16);
  the other two are per-mount at
  [`catalog-ui-shell.tsx:41`](../../../packages/client/src/platform/catalog-ui-shell.tsx:41) and
  [`admin-platform-view.tsx:71`](../../../packages/client/src/platform/admin-platform-view.tsx:71); read by
  **115 `useStateValue` in 27 files**); React `useState` (**248 occurrences in 56 files**) + `useRef` (66/21),
  `useReducer` **0**; React context (2 files, editor only —
  [`editor-session.tsx:74-75`](../../../packages/client/src/editor/hooks/editor-session.tsx:74));
  `useSyncExternalStore` over module singletons (3 sites); **19 module-level `let` singletons** + 2 module
  `Map` caches; `sessionStorage` (32 sites / 7 files) and one cookie
  ([`session.ts:21-22`](../../../packages/client/src/auth/session.ts:21)); `localStorage` only as a legacy
  migration ([`editor-prefs-api.ts:77-106`](../../../packages/client/src/editor/editor-prefs-api.ts:77));
  IndexedDB ×2 (y-indexeddb for rich text, Automerge repo); Automerge as the editor's document truth; and the
  URL (`window.location.search` read at 15 sites in 11 files).
- **Two writers, six cases:** (1) catalog registry — module cache `catalogCache`
  ([`catalog-loader.ts:31`](../../../packages/client/src/catalog-loader.ts:31)) vs React state `registry`
  ([`use-app-page-loader.ts:118`](../../../packages/client/src/platform/use-app-page-loader.ts:118)); (2) admin
  panel spec — `panelCache` Map ([`admin-panel-prefetch.ts:14`](../../../packages/client/src/platform/admin-panel-prefetch.ts:14)),
  React state, and `contentRef`; (3) feature flags — `flagsSnapshot` module var
  ([`browser-observability.ts:12`](../../../packages/client/src/platform/browser-observability.ts:12)) mirrored
  into `$state["/flags/*"]` by `catalog-ui-shell.tsx:79-87`, **but `AdminPlatformView` never mirrors them**
  ([`:88-93`](../../../packages/client/src/platform/admin-platform-view.tsx:88) passes no flags), so a spec
  `visible: {$state:"/flags/x"}` is live on the storefront and dead in admin; (4) session token —
  `sessionStorage` + cookie + re-decoded JWT per call, presence-only validity
  ([`session.ts:117-120`](../../../packages/client/src/auth/session.ts:117)); (5) active nav — URL vs spec prop,
  URL always wins: `adminActiveNavFromPath(pathname) || activeNavProp`
  ([`AdminShell.tsx:57`](../../../packages/client/src/admin/components/shell/AdminShell.tsx:57)); (6) "am I in
  edit mode" — `?edit=true` client-side ([`use-app-route.ts:22`](../../../packages/client/src/platform/use-app-route.ts:22))
  vs server `renderAs` ([`use-app-page-loader.ts:272`](../../../packages/client/src/platform/use-app-page-loader.ts:272)).
  (A seventh, preview URL-param vs server `previewMode`, is already analysed in
  [ANALYSIS-APP-PAGE-LOADER.md §6.4](../ANALYSIS-APP-PAGE-LOADER.md) — not re-derived.)
- **Root cause:** LRC-CLI-4.
- **Impact now:** the flags asymmetry is a real, silent divergence between surfaces; the registry/panel caches
  mean "what is on screen" is a function of mount history (`contentRef` is never cleared — loader analysis
  invariant 5), and there is no document to consult before adding a piece of state.
- **Impact at 10×:** every new cross-cutting value (locale, entitlement, preview, experiment) lands in 2–3 of
  these mechanisms, and the reconciliation rule is rediscovered each time.
- **Fix:** one **state ownership table** in `docs/2026-11-26/` plus three mechanical consequences: (a) module
  caches become the only cache and are read through `useSyncExternalStore`, deleting the mirrored React state
  (`registry`, `adminPanelSpec`); (b) one `bridgeFlags(store)` used by *both* shell providers, so the flags
  path has one writer; (c) the session becomes one object (`{token, userId, email}` in one storage) with
  `isLoggedIn` replaced by an expiring check. No rewrite, no state library.
- **OSS precedent:** TanStack Query's rule — server state has exactly one cache and components subscribe to it;
  Redux's "single source of truth" is the same invariant stated as a discipline. The transferable part is that
  the *table* is the artifact, and each row says "one writer".
- **Effort / risk:** S (table) + M (the three deletions) / low–med; **Depends on:** CLI-05 for the flags bridge.
- **Do not:** introduce a state library. It would add a seventh mechanism and leave the mirrored caches in place.

> Findings `CLI-07` to `CLI-10`, section 4 (what to protect), section 5 (enforcement), section 6 (not verified)
> and the adopted C1-C5 index are in [PKG-client-part2.md](PKG-client-part2.md).
