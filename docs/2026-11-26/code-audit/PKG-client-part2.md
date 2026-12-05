> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/client` — audit, part 2 (findings CLI-07 to CLI-10, remediation)

> Continued from [PKG-client.md](PKG-client.md). **Scope:** the same 291 non-test files, 34,511 lines under
> `packages/client/src`. **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md)

## 3. Findings in detail (continued)

### `CLI-07` — The test gate cannot see this package: no client coverage, no `.tsx` tests, no CI
- **Symptom:** the three areas that decide routing, gating and page composition have zero tests, and nothing in
  the repo would fail if they broke.
- **Evidence:** `include: ["./packages/**/*.test.ts"]` — **`.tsx` is not matched**, so a component test could
  never run ([`vitest.config.ts:7`](../../../vitest.config.ts:7)); coverage `include:
  ["./packages/server/src/**/*.ts"]` — the client is outside the coverage gate entirely
  ([`:18`](../../../vitest.config.ts:18)). No `.github/` directory exists (`Test-Path .github` → False), so
  the only gate is the `verify` script (`pnpm check && pnpm -r typecheck && pnpm test`,
  `package.json:20`). Tests present: **21 files / 1,262 lines**, all pure-module or structural —
  `lib/` 3, `documents/` 2, `components/rich-text/` 1, `admin/` 4, `editor/` 9, `platform/` 1
  (`block-markers.test.ts`), root 1 (`layout-catalogue.test.ts`). Against that: `core/` **5,732 lines → 0
  tests**, `auth/` **1,912 → 0**, `platform/use-app-page-loader.ts` 419 lines → 0, `admin/` 11,934 → 4,
  `editor/` 10,047 → 9.
- **Root cause:** LRC-CLI-3 — membership is an import graph, so the test runner's `include`/`coverage` globs
  were written for the server and the client was never added to them.
- **Impact now:** the only structural assertion over the composition is
  [`layout-catalogue.test.ts`](../../../packages/client/src/layout-catalogue.test.ts) (5 assertions, 41 lines);
  it is also proof that the technique works without a DOM.
- **Impact at 10×:** every remediation in this document is unenforceable until this is fixed; the client will
  re-accumulate the same shapes after each cleanup.
- **Fix:** `include: ["./packages/**/*.test.ts", "./packages/**/*.test.tsx"]`, coverage `include` gains
  `./packages/client/src/**/*.{ts,tsx}` with `exclude` for `index.css`-adjacent and generated files, and a CI
  workflow (`.github/workflows/verify.yml`) that runs `pnpm verify`. Then add the one file this audit needs:
  `packages/client/src/client-architecture.test.ts` (§5).
- **OSS precedent:** every Nx/Turborepo monorepo that runs `affected` tests per package has the same shape;
  the transferable part is that the glob is the boundary, and a package that is not in the glob has no gate.
- **Effort / risk:** S / low; **Depends on:** —
- **Do not:** start with jsdom component tests. The valuable ones here are file-content assertions (§5) and
  pure modules; a DOM harness buys less per minute and re-opens every convention.

### `CLI-08` — One error boundary in 291 files, and it guards the editor content only
- **Symptom:** any render error from a spec-driven component — and specs are server data — unmounts the whole
  application, including the admin chrome and the "back to site" affordance. The user sees a blank document.
- **Evidence:** exactly **1** class boundary exists, `EditorGate`
  ([`editor-gate.tsx:12-21`](../../../packages/client/src/platform/editor-gate.tsx:12)), used at
  [`EditPageView.tsx:95`](../../../packages/client/src/editor/components/shell/EditPageView.tsx:95) — i.e. it
  wraps *content inside* the editor, and does not cover `main.tsx`'s tree, `CatalogUiShell`'s `<Renderer>`
  ([`catalog-ui-shell.tsx:96`](../../../packages/client/src/platform/catalog-ui-shell.tsx:96)), or
  `AdminPlatformView`. `main.tsx` renders three surfaces with no boundary between them; its only recovery path
  is the request-error banner ([`main.tsx:186-190`](../../../packages/client/src/main.tsx:186)), which handles
  `error` from the loader, not a thrown component. Suspense: **3** owners (`main.tsx:125`, `editor-gate.tsx:36`,
  `RichTextFieldInput.tsx:44`) — the storefront path has none, so it has no fallback while the spec loads
  (it uses the `loading` boolean instead).
- **Root cause:** LRC-CLI-6.
- **Impact now:** a single bad block in a published layout, or one marketplace component throwing, takes the
  admin down with it — and the admin is where the layout would be fixed.
- **Impact at 10×:** with tenant-authored layouts and third-party catalogs, one invalid spec per tenant is a
  certainty rather than a risk; without containment each is a page-blanking outage.
- **Fix:** two boundaries, placed once: (a) `<RouteBoundary>` in `main.tsx` around `mainContent`, keyed by
  `shellRouteKey`, doing what `EditorGate` already does (message + "reload without ?edit" hint) but keeping
  the shell; (b) `<Renderer>` wrapped inside `CatalogUiShell` so a failing *block* degrades to a block-sized
  fallback while the shell, nav and error report stay alive. Both are ~30 lines; `EditorGate` becomes a thin
  configuration of (a).
- **OSS precedent:** Remix/React Router `ErrorBoundary` per route, and Next.js `error.tsx` per segment — the
  invariant is *a render failure is scoped to the smallest route/segment that can still show a recovery UI*.
- **Effort / risk:** S / low; **Depends on:** —
- **Do not:** add `window.onerror` reporting instead. It observes the failure without containing it.

### `CLI-09` — 170 fetch sites re-declare payloads the server already typed; one contract is imported
- **Symptom:** an API field rename compiles cleanly on both sides; the client's type is a local belief, not a
  contract. Exactly one cross-runtime wire type exists today.
- **Evidence:** `@noname/contracts` is imported at **one** site —
  [`use-app-page-loader.ts:39`](../../../packages/client/src/platform/use-app-page-loader.ts:39)
  (`EdgeSchemaResponse`), whose own comment records the history: *"this module no longer keeps its own copy (it
  used to, and the copy lagged the server)"* (`:35-37`). Everywhere else, fetches are typed inline or by local
  interfaces: **170 `apiFetch*` call sites in 32 files**, 165 `/api/` literals in 35 files, **31 hand-declared
  payload types** (`rg -n "^export (interface|type) \w+(Row|Summary|Entry|Record|Item|Response|Payload|OpRow)"
  packages/client/src` → 35 hits, minus 4 view/route types) — e.g.
  `FlagRow` [`admin/flags.ts:3`](../../../packages/client/src/admin/flags.ts:3), `TraceSummaryRow` /
  `TraceSpanRow` [`admin/traces.ts:3-12`](../../../packages/client/src/admin/traces.ts:3), `AgentStepRecord`
  [`auth/agents.ts:28`](../../../packages/client/src/auth/agents.ts:28), `CommsDeliveryRow`
  [`auth/notifications-settings.ts:59`](../../../packages/client/src/auth/notifications-settings.ts:59),
  `WebhookSubscriptionRow` [`auth/webhooks-settings.ts:3`](../../../packages/client/src/auth/webhooks-settings.ts:3),
  `ContentEntryRow` [`documents/content-entries.ts:20`](../../../packages/client/src/documents/content-entries.ts:20).
  Sampled 14 of those names against `packages/server/src`: **7 exist verbatim in the server** with the same
  concept — `TraceSummaryRow` (5 hits), `TraceSpanRow` (3), `ReplaySessionSummary` (5), `AgentStepRecord` (11),
  `TaskAuditRecord` (13), `WebhookSubscriptionRow` (10), `CommsDeliveryRow` (12); 7 have no server counterpart
  (`FlagRow`, `AnalyticsEventRow`, `AudiencePerformanceSummary`, `PageTreeEntry`, `FolderCatalogEntry`,
  `LayoutSummary`, `FormAdminRow`). Also duplicated in-client: `EdgeSchemaResponse` is hand-written again in
  [`admin-panel-prefetch.ts:9-12`](../../../packages/client/src/platform/admin-panel-prefetch.ts:9).
- **Root cause:** LRC-CLI-2. `@noname/contracts` covers the edge envelope only (`contracts/src/index.ts:7-17`);
  there is no home for a domain response, so each screen declares one.
- **Impact now:** the client is the only place where a drift is not caught — the server compiles against its own
  DTOs and `@noname/documents` covers only content (`ContentTypeSchema`, `CatalogManifestRemote`).
- **Impact at 10×:** 170 call sites × domain churn; the one documented drift class (`EdgeSchemaResponse`
  lagging) is the template for all of them.
- **Fix:** extend `@noname/contracts` with one zod schema per **response envelope** for the 8 domains that the
  client reads (flags, traces, replay, agents, notifications/comms, webhooks, audiences, analytics), infer the
  types, and delete the local interfaces; the client keeps `apiFetchData<T>` with `T` from contracts. Rule to
  enforce: a `apiFetch*<…>` type argument must resolve to a type imported from `@noname/contracts` or
  `@noname/documents`.
- **OSS precedent:** tRPC/OpenAPI codegen and Cal.com's shared `packages/types`; the invariant is one schema
  per wire shape, both sides infer. Here the mechanism exists (`z.infer`) — it is applied to 1 of 9 wire
  families (the edge envelope; 8 domain families are hand-declared).
- **Effort / risk:** M / low (mechanical, compiler-guided); **Depends on:** CLI-04 (same files).
- **Do not:** put the schemas in `@noname/shared` — it explicitly excludes DTOs, and both runtimes already
  agree that this is `@noname/contracts`' job.

### `CLI-10` — One admin screen mounts two json-render stores, and the panel's title is copied up into the shell
- **Symptom:** the shell and the panel are two documents with two stores, two handler sets and two registries;
  shell state cannot be written by a panel, and the page title exists twice (panel spec → copied into shell
  props), so nothing owns it.
- **Evidence:** `AdminPlatformView` creates `shellStore` (`createStateStore({})`,
  [`admin-platform-view.tsx:71`](../../../packages/client/src/platform/admin-platform-view.tsx:71)), supplies
  its own handlers (`:72-79`) and a `JSONUIProvider` (`:88-93`); its child then mounts `CatalogUiShell`, which
  creates **another** store and another handler map
  ([`catalog-ui-shell.tsx:41,53-75`](../../../packages/client/src/platform/catalog-ui-shell.tsx:41)). The
  duplication is acknowledged by a copy step: `mergeAdminShellWithPanelChrome(baseShellProps, deferredPanelSpec)`
  ([`:82-85`](../../../packages/client/src/platform/admin-platform-view.tsx:82)) reads `title`/`description`
  out of the panel spec and overwrites the shell props
  ([`admin-layout.ts:49-61`](../../../packages/client/src/platform/admin-layout.ts:49)). The shell spec is
  itself a spec (`admin_shell`, `renderAs: "shell"`) parsed by `adminShellPropsFromSpec`
  ([`admin-layout.ts:8-12`](../../../packages/client/src/platform/admin-layout.ts:8)) and validated against the
  panel contract by `assertAdminPanelSpec` (`:15-23`) — so the nesting rule exists, as an exception rather than
  a composition primitive.
- **Root cause:** LRC-CLI-6 — "one screen = one document" was never made a rule, so nesting had to be invented
  per surface.
- **Impact now:** two ActionProviders per admin screen (handlers can be re-created independently — see the
  mount-order comment at `catalog-ui-shell.tsx:19-25`), panel → shell communication limited to a copied string,
  and a third store shape for the editor shell.
- **Impact at 10×:** any cross-screen chrome (banner, unsaved-changes guard, breadcrumb, command palette) has to
  be threaded through both stores and the copy step.
- **Fix:** make the shell/panel relationship explicit in one of two ways, and document it: (a) *one store* —
  `AdminPlatformView` passes its store into `CatalogUiShell` (a `store?` prop) so panel handlers can write
  shell paths, and `title` becomes a `$state` path the shell reads instead of a copied prop; or (b) *real
  slots* — the panel spec is rendered through a shell slot the shell spec declares, so json-render owns the
  nesting. (a) is a 20-line change and removes the copy; (b) is the right end state once
  `LAYOUT_CATALOGUE` grows slots.
- **OSS precedent:** Astro slots and Next.js nested `layout.tsx` both express "chrome + page" as one tree with
  one context; the transferable invariant is *one provider per screen root, children read it*.
- **Effort / risk:** S (a) / low; **Depends on:** CLI-01 (slot metadata on the catalogue entry).
- **Do not:** merge the two stores by copying the panel spec into the shell store. That is the same copy step
  with a bigger payload.

## 4. What is already right (protect it)

1. **`lib/api.ts` is a real seam** — 170 call sites, one error taxonomy (`ApiAuthError`/`ApiConflictError`),
   one `{data}` unwrap ([`api.ts:86-151`](../../../packages/client/src/lib/api.ts:86)). Do not replace it; add
   the missing capability (`timeoutMs`, `on401`) per C1.
2. **The route table is a single sorted list with derived consumers** — `ADMIN_ROUTE_PATHS` is computed from
   `ROUTE_TABLE` with the instruction *"Derived from ROUTE_TABLE — add the route there, not here"*
   ([`admin-routes.ts:32-42`](../../../packages/client/src/auth/admin-routes.ts:32)). This is the one place
   the "derive, do not copy" discipline is already established; CLI-01 extends it, does not undo it.
3. **The catalog loader isolates failure per remote** — `loadRemoteRegistry` catches and returns `null` so one
   broken marketplace package cannot blank the storefront
   ([`catalog-loader.ts:90-103`](../../../packages/client/src/catalog-loader.ts:90)), and the cache key includes
   release id/version so a pointer move invalidates it (`:43-56`). CLI-03 adds verification *inside* this
   function; do not restructure it.
4. **Server-side projection is the authorization model and it works** — nav items *"arrive already filtered"*
   ([`AdminNav.tsx:94`](../../../packages/client/src/admin/components/shell/AdminNav.tsx:94)), and the loader
   treats a 403 on preview as a first-class message
   ([`use-app-page-loader.ts:246-251`](../../../packages/client/src/platform/use-app-page-loader.ts:246)).
   Any CLI-02 change must keep the client check *cosmetic*.
5. **`EditorGate`'s pattern** (message + recovery instruction + console diagnostics) is the right shape; CLI-08
   generalizes it rather than replacing it.
6. **`layout-catalogue.test.ts`** is the template for every enforcement in §5: structural assertions, node
   environment, no React.
7. **No secrets in the bundle** — `process.env` occurrences in `packages/client/src`: **0** (measured). Keep it
   that way; the only "key" shipped is the publishable key, by design
   ([`catalog-loader.ts:20-21`](../../../packages/client/src/catalog-loader.ts:20)).

## 5. Enforcement (make it stay fixed)

One new file, `packages/client/src/client-architecture.test.ts` (vitest, `environment: node`, same technique as
`layout-catalogue.test.ts` — read source text, assert structure). Each assertion below fails if its smell
returns; each is 5–15 lines.

| Rule | Assertion | Kills |
|---|---|---|
| Route ↔ catalogue, both directions | every `ROUTE_TABLE[i].template` has a `layoutEntry`; every `LAYOUT_CATALOGUE` key is either a route template or in an explicit `UNROUTED` allowlist (`home`, `no_access`, `visual_editor`, `admin_shell`) | CLI-01 |
| Route ↔ nav | every `adminRouteId` in `ROUTE_TABLE` appears in `adminShellNavConfig` **or** in an explicit `HIDDEN_FROM_NAV` allowlist | CLI-01 (the `traces` drift) |
| Layer direction | no file under `src/core/` imports `../admin/` or `../editor/`; no file under `src/{auth,lib,documents,components}/` imports `../platform/`; only `src/platform/` may import `src/admin/` | CLI-04 |
| Surface is a chunk | no file under `src/admin/` is reachable from `src/main.tsx` through static `from "…"` only — asserted as "`platform/registry.ts` does not import `admin/registry`" | CLI-05 |
| One error boundary per surface root | `main.tsx` contains exactly one `<RouteBoundary`; `catalog-ui-shell.tsx` wraps `<Renderer>` in `<BlockBoundary` | CLI-08 |
| One state bridge | `bridgeFlags(` appears once in `platform/` and is called by both providers; `createStateStore(` call sites ≤ 2 (one per screen root), none at module scope, and `AdminPlatformView` passes its store into `CatalogUiShell` | CLI-06, CLI-10 |
| MF versions are generated | `mf-init.ts` contains no `version: "` literal (versions imported from a shared table) | CLI-03 |
| Wire types come from contracts | every `apiFetch…<…>` type argument is a `type`/`interface` imported from `@noname/contracts` or `@noname/documents`, or is in an allowlist with a reason | CLI-09 |
| Dev-only code | `devtool` in `rspack.config.mjs` is not a literal string for production (`isDev ? … : false`) | CLI-05 |

Supporting changes (outside the client folder, listed for completeness):
`vitest.config.ts` — add `*.test.tsx` to `include` and the client to `coverage.include` (CLI-07);
`.github/workflows/verify.yml` — run `pnpm verify` on PRs (no CI exists today);
`biome.json` — not the right tool for import direction here (no `noRestrictedImports` guarantee in the installed
version), so the file-content test is the enforcement, not the linter.

## 6. Not verified

| Claim | Status | One-step check |
|---|---|---|
| Actual ship sizes and per-chunk bytes | **static-only** — no build was run (a build writes `packages/client/dist`, outside this audit's allowed writes) | `pnpm --filter @noname/client build` then read `dist/*.js` sizes / a bundle analyzer report |
| That the admin surface really is in the *initial* chunk (vs. tree-shaken) | inferred from static imports (`platform/registry.ts:3`) plus the absence of an `admin` cacheGroup; not measured | the build above, or `rg "admin/registry" dist/*.js` |
| `Renderer`'s behaviour on an unknown component name or a throw inside a block | unknown (external `@json-render/react`); the *consequence* of an uncaught throw (root unmount) does not depend on it | render a spec with a bogus `type` in the running dev server with the console open |
| Whether `traces` is intentionally absent from `adminShellNavConfig` | not proven — could be a deliberate hide | ask the owner, or `rg "settings/traces" docs/` for a decision record |
| Whether a marketplace remote is ever a truly third-party origin in this deployment | not verified (only the local/dev path was read) | inspect a production tenant manifest via `GET /api/tenants/<slug>/catalog` |
| MF resolution behaviour when advertised `version: "0.19.0"` ≠ installed `0.20.0` | not exercised; the drift itself is proven by the two files | add a console `loadRemote` smoke against a built remote and read the share-scope warning |
| Whether the client's 22 affordance checks are ever load-bearing (vs. always matching the projection) | not verified — depends on server projection completeness, out of this package | call a panel URL with an unauthenticated and a low-permission session and compare rendered controls to API 403s |
| `admin_dashboard` vs the `/admin/settings/auth` path: naming drift only, content correct | not proven — the layout content was read, not exercised | open `/admin/settings/auth` in the dev stack and confirm the Auth settings form renders |
| Whether `document.cookie` with `domain=.localhost` ([`session.ts:8`](../../../packages/client/src/auth/session.ts:8)) ever affects a production origin | dev-only by inspection; browsers reject the domain, so likely inert | run the built client on a non-`.localhost` host and check `document.cookie` |

---

## Adopted from ANALYSIS-CLIENT-COMMON-PATTERNS (C1–C5) — not re-audited

The five recurring code-smell classes, their defects (D1–D6) and their fixes (P1–P5) are taken as given; this
document only records where they interact with the architecture findings above.

| Class | What it is | Link | Touch point with this audit |
|---|---|---|---|
| **C1** | Network bypass — 4 fetch implementations + 3 bare `fetch`, 4 different 401 policies, 45 `Content-Type` literals | [ANALYSIS §2 C1](../ANALYSIS-CLIENT-COMMON-PATTERNS.md) | `CLI-04`/`CLI-09`: the missing data layer is why there are 170 fetch sites to migrate |
| **C2** | Draft-state sprawl — 85 `useState` in 12 profiled forms, `isDirty` in 0 of 12 | [ANALYSIS §2 C2](../ANALYSIS-CLIENT-COMMON-PATTERNS.md) | `CLI-06`: 248 `useState` overall is the same missing-owner mechanism at package scale |
| **C3** | Auth-gate copies — 22 gate sites, 19 navigations, presence-only `isLoggedIn` | [ANALYSIS §2 C3](../ANALYSIS-CLIENT-COMMON-PATTERNS.md) | `CLI-02` is the *metadata* half (routes carry no permission); C3 is the *navigation* half. Fix both in `use-app-page-loader` |
| **C4** | Editor derivation copies — 4 rebuilds of the selected view, 3 definitions of "pending block" | [ANALYSIS §2 C4](../ANALYSIS-CLIENT-COMMON-PATTERNS.md) | Not revisited; `editor/` is in scope here only structurally (`CLI-05`, `CLI-10`) |
| **C5** | Action-layer load boilerplate — 30 copies across 17 of 21 files in `core/actions/` | [ANALYSIS §2 C5](../ANALYSIS-CLIENT-COMMON-PATTERNS.md) | `CLI-04`: after the data layer moves, `loadInto` is a 20-line change in the same 21 files — do them together |

Also adopted: the loader's invariants (dependency-array identity, stale guards, setter order, error-path state)
from [ANALYSIS-APP-PAGE-LOADER.md §3](../ANALYSIS-APP-PAGE-LOADER.md), and from
[PKG-catalog.md](PKG-catalog.md) the vocabulary findings `CAT-03` (two truths of the component vocabulary) and
`CAT-09` (dead `src/catalog.ts` + `component-schemas.ts`, 0 importers) — both confirmed while reading for
`CLI-01` and deliberately not filed again here.
