# impl-platform-admin-manager-ui — platform-only admin panels/routes manager UI

**State:** final P1 delta fix implemented; focused tests and shared/server typechecks green; awaiting re-review + client-lane hook-up (lead owns full gates/live walk)
**Branch / SHA:** `lane/platform-admin-manager-ui` @ `60c2eac2190370468fa693596b173c8c067bb37b` (implementation commits `b8a2b8d1`, review-fix `029b6231`, final delta `60c2eac2`; base `a6932c87`; this ledger commit follows)
**Wave:** 2 — platform-admin manager UI (parallel to client manifest migration)
**Owns:** shared capability registry in `packages/contracts/src/platform-admin-capabilities.ts` + contracts index, server capability seam (`panel-capabilities.ts`), server compatibility guard (`service.ts`, `ports.ts` comment only) + existing platform-admin test fixtures, client manager component/actions/state, catalog schemas + label schema, layout-defaults label defaults, auth classification, dedicated tests, this ledger.
**Updated:** 2026-12-17T21:11:59Z

## Done — original slice

- **Capability key:** registered `platform_admin_routes_manager`; no static admin route/nav/labels edits.
- **Manager component:** `packages/client/src/admin/components/platform/AdminRoutesManager.tsx` (in admin registry + catalog schema): Routes/Panels tabs, responsive desktop tables + mobile cards, server-filtered search/status/surface, current-page required-permission filter, shared CursorPager Next/Prev, loading/empty/error/retry, accessible labels/roles/focus.
- **CRUD:** route/panel draft create/edit with contract validation; panel `renderMode` spec|capability, registered-capability select, spec JSON validation/format helper, existing `contentRefs` preserved (no tenant content UI); save with `expectedRevision`; separate publish/archive; live vs draft revision display; published version history.
- **Actions/state:** 21 actions in `packages/client/src/core/actions/platform-admin.ts` registered via `core/actions/index.ts`; `ADMIN_STATE.platformAdmin` paths. Uses `platformAdminRouteTable`, typed `apiFetchDataParsed`, contract response schemas, `buildPageUrl`, shared `ActionPager`/`CursorPager`; server `ApiFailureError` code/status/message kept typed for UI.
- **Copy modules:** 143-key `platformAdminManagerLabelsSchema` (catalog) + defaults (layout-defaults, subpath `@noname/layout-defaults/platform-admin-manager-labels`); component renders flat props/defaults only (hardcoded-copy guard passes).
- **Permission projection:** `AdminRoutesManager` + 8 mutating actions classified under `platform:admin_routes_manage`; old permission-literal guard narrowed to permit the approved `requiredPermissions` data field while retaining literal bans.

## Done — review-fix round (`029b6231`)

- **P1 stale editor overwrite fixed:** `RouteForm`/`PanelForm` keys now include `revision` (`route:id:revision:n`, `panel:id:revision:n`), so a server revision update remounts from fresh values and cannot save stale local fields with a newer `expectedRevision`. Test simulates same-id revision 1→2 prop update and asserts fresh title + `expectedRevision: 2`.
- **P1 capability registry single source of truth:** new shared `ADMIN_PANEL_CAPABILITIES` in `packages/contracts/src/platform-admin-capabilities.ts` (only real renderable capability `platform_admin_routes_manager`, with `surfaces: ["platform"]` and `requiredPermissions: ["platform:admin_routes_manage"]`), exported via contracts index. Server `panel-capabilities.ts` now only re-exports the shared registry; client imports the same object and maps every registered key via `satisfies Record<AdminPanelCapabilityKey, string>` (no 23-key fake mirror). Client picker/actions only offer/accept shared keys; server `validatePanelReferences` requires the shared key and an optional deployment `isKnownPanelKey` may only narrow, never widen (test uses an override returning true for `admin_home` and still gets a ValidationError).
- **P1 tenant exposure guard (server):** `service.ts` checks capability surface compatibility in route draft validation, publish validation (against the panel snapshot) and fails closed in `manifest()` (`ADMIN_REGISTRY_INVALID` `admin_capability_surface_mismatch`). A platform-only capability on `tenant`/`both` is rejected with `ValidationError` field `surface`; spec panels remain allowed on tenant/both. Server tests cover both surfaces and the registry-widening override; existing server fixtures now use the shared key or spec panels where tenant/both is needed. `ports.ts` comment now says the override only narrows (comment-only).
- **P1 client resolver permission + surface:** `adminPanelCapabilitySpec(panel, { route, grantedPermissions })` now requires both the route surface and the caller's effective granted permission to satisfy the capability metadata; returns `null` otherwise. Tests cover tenant/both, empty/wrong granted permissions, unknown capability and spec-mode panel. UI route form loads the referenced panel detail (`loadPlatformAdminPanelReference` action/state) when not on the current panel page, offers only capability-compatible surfaces (options filtered; incompatible current surface corrected; hint labels the allowed surfaces and required capability permission).
- **P2 mutation paging fixed:** list `refreshRoutes`/`refreshPanels` now always `loadFirst()` after save/publish/archive (same query, cursor history reset) because list order is `updatedAt DESC`; version history load also restarts at page one after publish. Action test starts on page 2 and asserts the post-save request has no cursor and history is `[null]`; version test asserts reload resets to page one.
- **P2 archive dialog accessibility fixed:** new portal `ArchiveConfirmDialog` with `role="alertdialog"`, `aria-modal`, focus moved to Cancel, Tab/Shift+Tab trapped, Escape cancels, focus returned to the Archive trigger, and all other body children made `inert` + `aria-hidden` and restored on close. Component test verifies focus, trap, Escape, inert restore and trigger focus.
- **P2 open versions panel refresh fixed:** `VersionsPanel` effect loads page one when opened and when the selected item's revision changes while open (publish refresh), keeping the panel open. Component test asserts a second load dispatch after same-id revision update.

## Done — final P1 delta (`60c2eac2`)

- **Reverse panel→route compatibility guard:** `service.ts` now checks live referring routes in two places:
  - `savePanel`: when the panel row is `published`, the new draft capability must remain compatible with every live published route referencing the panel;
  - `publishPanel`: before writing the publication snapshot, the data being published must remain compatible with every live referring route.
  - Failure is a typed `DomainError` `ADMIN_PANEL_CAPABILITY_INCOMPATIBLE` (HTTP 409) with details `{ panelId, routeId, routePath, panelKey, routeSurface }`. A spec panel remains valid on any surface; only capability metadata restricts the surface. This closes the path where a tenant/both route stayed live while a panel draft could be saved/republished as platform-only manager, which would otherwise make the next manifest fail closed with `ADMIN_REGISTRY_INVALID` / `admin_capability_surface_mismatch`.
- **Regression tests (server service):**
  - spec panel published + live tenant route → `savePanel` to `platform_admin_routes_manager` is rejected, revision/draft unchanged;
  - spec panel published, capability draft saved before any live referring route, tenant route then published against the spec snapshot → `publishPanel` of the manager draft is rejected, published snapshot stays spec, and the tenant manifest remains valid.

## In flight

- Nothing running. No full gate, production build, stack, DB or live browser walk was run in this lane.

## Next

1. Lead/reviewer: re-review `60c2eac2` + this ledger, merge, then run full gates/live walk.
2. Client manifest lane: apply the updated hook below (now requires route + granted permissions) and seed `/admin/platform/admin-routes` → capability panel `platform_admin_routes_manager` with surface `platform` and required route permission `platform:admin_routes_manage`. Existing admin pages are seeded as `renderMode: "spec"`.
3. Coordinator: after SDK build rerun client typecheck and `registry.test.ts`; then live walk.

## Exact client-lane integration hook (updated)

In the manifest loader's panel-spec slot (`AdminPlatformView`/`CatalogUiShell` expects a `Spec`):

```ts
import { adminPanelCapabilitySpec } from "./admin-panel-capabilities"; // packages/client/src/platform

// panel: AdminManifestPanel from the manifest; route: the AdminManifestRoute that references it
const panelSpec = adminPanelCapabilitySpec(panel, {
  route,                                 // used for route.surface compatibility
  grantedPermissions: session.permissions ?? [], // effective session permissions
});
if (!panelSpec) {
  // show the loader's explicit unavailable/error state; no static route fallback
}
```

The returned spec is `{ root:"panel", elements:{ panel:{ type:"AdminRoutesManager", props:{ ...platformAdminManagerLabels, title: panel.title, description: panel.description } } } }`. The resolver returns `null` for spec-mode/unknown capabilities, tenant/both routes, or a caller lacking the capability's required permission. `AdminRoutesManager` remains registered in the admin catalog/registry; labels default from `@noname/layout-defaults/platform-admin-manager-labels`. No edits to `use-app-page-loader.ts`, `platform-routes.ts`, `labels.ts` or static route/nav tables are needed from this lane. The shared capability vocabulary is `ADMIN_PANEL_CAPABILITY_KEYS` re-exported from `@noname/contracts` and the client registry module.

Seed contract: platform route `/admin/platform/admin-routes` (surface `platform`, `requiredPermissions: ["platform:admin_routes_manage"]`) → `admin_panel` capability panel (`renderMode: "capability"`, `panelKey: "platform_admin_routes_manager"`), title/description. System routes via server-only `createSystemRoute`.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-17 | Shared capability registry in contracts (single source). | Mirror 23 server keys in client (review rejected); duplicate one-key mirror + parity test; full 22-capability renderer mapping; shared contracts vocabulary. | `packages/contracts/src/platform-admin-capabilities.ts`; server re-exports, client maps every key with `satisfies`. | Server validation, picker and client resolver consume one object; new capability without renderer fails client typecheck; no fake accepted keys. | Move back into server + test-only mirror (reintroduces mismatch risk). |
| 2026-12-17 | Server surface compatibility guard + manifest fail-closed. | Client-only guard; server ignore (review rejected); reject in draft/publish/manifest with shared metadata. | Helper checks in `service.ts` using shared metadata; platform-only capability rejected on tenant/both; manifest throws `ADMIN_REGISTRY_INVALID`. | Surface leaks are blocked before data can enter the manifest; existing spec panels remain valid everywhere. | Remove checks and shared metadata (not valid product). |
| 2026-12-17 | Registry override is narrowing only. | Keep deployment widening (review P1 mismatch); remove override entirely (more server API churn); require shared key AND optional override. | Both shared registration and optional override must pass. | Server can never accept a key absent from the shared/client vocabulary; preserves a test/ deployment restriction hook. | Remove override property/usage later; widening remains impossible. |
| 2026-12-17 | Reviewer-facing editor reset on revision change. | Keep local state across revision updates (lost update); merge diffs; remount keyed by id + revision. | Remount `RouteForm`/`PanelForm` on revision; explicit discard of stale local edits. | A newer server revision means local draft is stale; remount prevents saving old values with new revision. | Revert keys; would need dirty-conflict UX. |
| 2026-12-17 | List reload after mutation resets cursor history. | Reload old cursor (records shift under updatedAt DESC); rehydrate cursor by locating record (complex); `loadFirst` same query. | `loadFirst()` after every mutation and version refresh. | No record loss/duplication; simple and deterministic. | Implement cursor rehydration later. |
| 2026-12-17 | Archive confirm as portal alertdialog. | Inline panel (no focus trap/inert); native `<dialog>` (test/environment dependence); portal modal + manual trap/inert/escape/restore. | `ArchiveConfirmDialog` portal component. | Full keyboard/SR behavior, background inert, focus restore; testable in happy-dom. | Revert to inline confirm (fails P2). |
| 2026-12-17 | Management of read/write permission in client resolver. | Trust server manifest only (review rejected); server require route declare permission (more existing test churn); resolver checks granted permissions from session. | `adminPanelCapabilitySpec` requires `grantedPermissions` + compatible route surface. | Defense in depth; route visibility alone cannot render a capability the caller cannot use. | Pass through server-filtered manifest only (weaker). |
| 2026-12-17 | Flat labels in dedicated modules. | Add to shared `labels.ts` (client lane); hardcode TSX. | Catalog schema + layout-defaults defaults subpath; 143-key parity tested. | Shared client file untouched; no TSX copy. | Move exports into shared modules. |
| 2026-12-17 | Normalize permission-literal guard for contract field. | Evade regex; drop field; narrow guard. | `/requiredPermission\s*[:=]/` plus quoted permission literal checks. | `requiredPermissions` is route data, not an authorization prop. | Restore broad regex + remove field (not valid product). |
| 2026-12-17 | System routes follow server semantics. | Whole record read-only; hide; allow server-rejected edits. | Lock reserved fields + archive, allow presentation save/publish with explanation. | UI matches server authority; disabled actions explained. | Disable whole form if semantics change. |

## Gates (review-fix round)

| Gate | Command | Exit | Counts / result |
|---|---|---|---|
| Shared typechecks (contracts, catalog, layout-defaults, auth) | `pnpm -r --filter @noname/contracts --filter @noname/catalog --filter @noname/layout-defaults --filter @noname/auth run typecheck` | 0 | all five scripts (`auth` also node tsconfig) clean |
| Server typecheck | `pnpm --filter @noname/server run typecheck` | 0 | clean |
| Client typecheck | `pnpm --filter @noname/client exec tsc --noEmit` | 1 | only the same 5 pre-existing `@noname/browser-sdk` dist errors (4× TS2307 + 1 cascading TS7006 in `platform/browser-observability*`); no owned/new errors |
| Focused verification | `pnpm vitest run packages/client/src/core/actions/platform-admin.test.ts packages/client/src/admin/components/platform/AdminRoutesManager.test.tsx packages/client/src/platform/admin-panel-capabilities.test.ts packages/server/src/domains/platform-admin/service.test.ts packages/server/src/domains/platform-admin/http/routes.test.ts packages/catalog/src/capabilities.completeness.test.ts packages/auth/src/capabilities.test.ts packages/client/src/admin/no-permission-literals.test.ts packages/client/src/no-hardcoded-copy.test.ts packages/client/src/catalog-renderer-parity.test.ts packages/client/src/core/actions/admin-action-schemas.test.ts packages/client/src/admin/label-encoding.test.ts packages/client/src/platform/registry-import-graph.test.ts packages/client/src/editor/lib/palette-exclusions.test.ts packages/catalog/src/schema-derived-types.test.ts packages/client/src/catalog-vocabulary.test.ts` | 0 | **16 files / 105 tests passed** |
| Final delta server typecheck | `pnpm --filter @noname/server run typecheck` | 0 | clean |
| Final delta focused server tests | `pnpm vitest run packages/server/src/domains/platform-admin/service.test.ts packages/server/src/domains/platform-admin/http/routes.test.ts` | 0 | **2 files / 36 tests passed** (service 28/28 incl. 2 reverse-guard regressions; HTTP 8/8) |
| Per-file new/affected counts | same run | — | actions 12/12, manager component 11/11, capability registry 4/4, server service 26/26, server HTTP 8/8, guards/regressions 44/44 |
| Syntax/whitespace | esbuild transform parse of changed TS/TSX files; `git diff --check`; BOM scan | 0 | syntax ok, no whitespace/BOM issues |
| Build/full gate/browser/stack/DB | not run | — | out of lane instruction |

## Evidence

- Shared capability registry: one registered key (`platform_admin_routes_manager`) with `surfaces: ["platform"]` and `requiredPermissions: ["platform:admin_routes_manage"]`; client mapping key set equals registry key set; client test asserts the mapping and permission rule match `COMPONENT_PERMISSIONS.AdminRoutesManager`.
- Label schema/defaults: **143 keys each**, same order, schema parse test passed.
- Review-fix focused tests: **16 files / 105 tests passed**, including the new stale-revision, surface-compatibility, focus/inert/Escape, versions-refresh, registry-override, tenant/both surface and page-reset cases.
- Final delta: server typecheck exit 0; platform-admin service tests **28/28** and HTTP tests **8/8** passed (36 tests total), including both reverse-guard regressions.
- Shared + server typecheck exit 0. Client typecheck still reports only pre-existing absent browser-sdk dist errors; the worktree is not built by rule.
- No full gate/production build/stack/DB/live browser walk was run.
- **Heavy-command budget note:** the original round ran 4 tsc/vitest-containing tool invocations (already recorded); this review round added 1 combined typecheck+focused-test invocation. The lead should account for the cumulative budget; no full-suite/build commands were used.

## Residuals / blockers

- **Client typecheck baseline blocker (not caused by this lane):** `@noname/browser-sdk` points at unbuilt `dist/index.js`/`dist/index.d.ts`; without a permitted build, `@noname/client` `tsc --noEmit` cannot exit 0. Also the pre-existing `packages/client/src/platform/registry.test.ts` cannot import the admin graph for the same reason. Our capability test source-pins the exact `AdminRoutesManager` registry entry and the catalog-renderer-parity guard passed. After the lead builds/installs the SDK, rerun both.
- **No full gates / live walk / migration**: coordinator-owned after merge; client lane still owns seeding `/admin/platform/admin-routes` and its capability panel, plus manifest wiring with the updated hook.
- **Server scope note:** the review explicitly required server-side compatibility validation, so this round edited `service.ts` (guard + manifest fail-closed), `ports.ts` (comment only), the server capability seam and existing server platform-admin test fixtures. No unrelated server production files changed. If ownership strictly excludes these, lead should cherry-pick only those hunks.
- **Deployment extensions:** the shared registry is the only accepted vocabulary; the optional `isKnownPanelKey` hook can only restrict it. A deployment needing another capability must add it to shared metadata and to the client mapping (typecheck enforces the client side), not inject a server-only key.
- **No tenant exposure:** route/panel data remains platform-owned; tenant/both surface routes referencing a platform-only capability are rejected server-side and client resolver returns `null`; no static route/nav edits.
- **Existing server fixtures changed:** platform-admin service/HTTP/integration tests previously used `admin_home` as a capability fixture; they now use the real shared capability or spec panels for tenant/both coverage. DB-gated integration tests were not run (no DB).

## Resume here

> Start from `lane/platform-admin-manager-ui` @ `60c2eac2190370468fa693596b173c8c067bb37b` (this ledger commit follows). Lead: re-review and merge. Client lane: update the hook to `adminPanelCapabilitySpec(panel, { route, grantedPermissions: session.permissions ?? [] })`, use `ADMIN_PANEL_CAPABILITY_KEYS` from `@noname/contracts`, and seed the platform route with required permission `platform:admin_routes_manage`. Coordinator: build SDK, rerun client typecheck + registry test, then full gates/live walk. Final delta focused rerun: `pnpm vitest run packages/server/src/domains/platform-admin/service.test.ts packages/server/src/domains/platform-admin/http/routes.test.ts`. Full manager UI focused rerun: `pnpm vitest run packages/client/src/core/actions/platform-admin.test.ts packages/client/src/admin/components/platform/AdminRoutesManager.test.tsx packages/client/src/platform/admin-panel-capabilities.test.ts packages/server/src/domains/platform-admin/service.test.ts packages/server/src/domains/platform-admin/http/routes.test.ts`.
