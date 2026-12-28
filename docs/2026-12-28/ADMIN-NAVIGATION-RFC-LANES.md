# RFC admin navigation menus — lane split plan (L139–L142)

**Date:** 2026-12-28
**Run:** `2026-12-26-admin-ux-rollout`
**RFC:** `docs/2026-12-28/RFC-ADMIN-NAVIGATION-MENUS-AS-CONTENT.md`
**Planning inputs read:** the RFC; `docs/2026-12-26/ADMIN-UX-ROLLOUT-PLAN.md`; `docs/progress/coordinator.md`;
`.dsh/runs/2026-12-26-admin-ux-rollout/state.json`; `docs/2026-12-28/ADMIN-ROUTE-PROFILE-MENU.md`;
`docs/2026-12-28/ADMIN-NAVIGATION-MODELS-OSS.md`; and the code paths listed in §3 below.
**Planning baseline:** RFC baseline `main @ dc5a9587`; run state mergedHead `5b2284fa` at the time of planning.
Every lane starts from current `origin/main` at dispatch and rebases before merge.
**Status:** accepted owner direction 2026-12-28; Phase 1 lanes L139–L142 queued under the run. No implementation
has started for the RFC lanes at the time of writing.

## 1. What the split optimizes

The RFC is one pre-production cutover, but a single merge that simultaneously changes the route contract,
seeds the new content type, projects the manifest and rewrites the client cannot stay green at each step.
The split therefore moves the *authority* to explicit menus first and deletes the old route fields last:

1. **contract/validator** (additive, no stored data or rendered UI changes);
2. **seed + server projection** (server starts emitting `manifest.navigation`; the legacy route fields still
   exist and still drive the old client);
3. **client cutover** (client reads only `manifest.navigation`; legacy route fields still exist in the
   contract/server/seeds but are unused by the client);
4. **legacy removal** (delete the route fields, route-manager fields, section label overrides and extension
   nav declaration; then the manifest `navigation` field is made required).

That ordering is the whole compatibility rule: **`section`, `order`, `icon`, `nav` and `profileMenu` stay on the
route contract, seeds, manifest and route manager until the client/projection cutover lanes are merged.**
L140 and L141 must not start reading/writing route navigation metadata for new behavior. L140 may *consume*
the legacy seed metadata once to author the canonical static menu seed; after that, menu authority is the
`navigation_menu` content, not route fields. L142 is the only lane that removes the fields.

## 2. Cutover invariants that every lane must preserve

- **Storage is ordinary content.** `navigation_menu` is a normal content type in the platform org. Do not add
  it to `DOCUMENT_TYPE_RULES`, `PLATFORM_DOCUMENT_TYPES` or `RESERVED_CONTENT_TYPE_NAMES`; no system flag and
  no reserved document family.
- **Routes stay pages.** Route data keeps path, panelRef, title, surface, permissions, required extension and
  system ownership only after L142. Route resolution is never derived from menu membership.
- **Menus are explicit platform-org data.** `admin.sidebar` and `admin.profile` live once in the platform org.
  Tenant callers receive the projected shared menu; there are no per-tenant copies.
- **Projection order is fixed.** Route projection (surface → permissions → extension → panel) runs first.
  Menu projection consumes only the surviving route ids, prunes unavailable targets and empty groups/menus,
  then applies admin-language overrides to the remaining nodes only. A label pack can never resurrect a
  route/group/menu.
- **No fallback.** After L141 the client has no route-derived nav helper and no fallback to static menu data.
  After L142 the contract rejects the old route fields.
- **No backfill.** Pre-production environments are reset and re-seeded; no migration/backfill script.

## 3. Lane map

| Lane | Goal (one sentence) | Owns | Depends on | Merge/concurrency | Reseed/reset |
|---|---|---|---|---|---|
| **L139** | Define the shared menu tree/target contract + validator and wire it as an ordinary content-field capability, additively. | `packages/contracts` navigation module + optional manifest field; server content-write capability; tests. | None. | **First, alone.** Everything else reads its frozen contract. | None. |
| **L140** | Seed the platform-org `navigation_menu` content type/entries and make the server project them into `manifest.navigation` with label-pack overrides; convert extension nav declarations into explicit menu contributions. | `packages/seeding` navigation seed + admin-registry CLI; `packages/extensions` menu contribution; `packages/server` platform-admin service/ports/read adapter + admin-language; navigation entries in packs; tests. | L139. | Run **concurrently with L141** after L139; merge **L140 before L141**. | `seed:admin-registry` + `seed:admin-language`; fresh reset+seed for the walk. |
| **L141** | Cut the admin client over to `manifest.navigation` for sidebar, profile menu, command palette, badges and active highlighting; delete route-derived nav helpers. Keep legacy route fields present but unused. | `packages/client` shell/nav/topbar/loader/manifest helpers/work-queue hook; tests. | L139; integration and merge on L140. | Can start with L140 after L139; **merge after L140**. | No schema reset; live walk needs L140-seeded stack. |
| **L142** | Remove legacy route nav fields from contract, server, seeds and route manager; remove route `section` label overrides and the old extension `nav` declaration; make `navigation` required; final gates + walk. | `packages/contracts` route contract + admin-language; `packages/server` platform-admin service/admin-language/anti-lockout; `packages/seeding` registry seed/pack seed/fr-CA; `packages/client` route manager; `packages/layout-defaults` + `packages/catalog` manager labels; `packages/extensions` + edge cleanup; fixtures/tests. | L140 + L141 merged. | **Last, alone.** Owns files both earlier lanes touched. | **Required full DB reset + seed**; old route rows with legacy fields are no longer schema-valid. |

## 4. Lane briefs

### L139 — Shared navigation contract, tree validator and content-field capability

**Goal.** Add one shared `MenuNode`/`MenuLinkTarget` contract and validator, expose an optional
`manifest.navigation` shape, and register the validator as an ordinary content-type field capability. It
changes no stored navigation, seed, manifest projection or UI.

**Owned write paths (indicative, all new or additive):**

- `packages/contracts/src/navigation.ts` (new): `MenuNode`, `MenuGroup`, `MenuLink`, `MenuLinkTarget`,
  `AdminNavigationMenu`, `adminManifestNavigationSchema`, node-id/menu-id schemas, `ADMIN_NAVIGATION_CONTENT_TYPE`,
  the two admin menu ids, the admin label-pack node-id contract, and the shared validator/normalizer
  (`validateNavigationMenuTree`, `validateNavigationMenus`, `resolveMenuLinkLabel`). V1 admin validation
  rejects the `url` target kind; the shared type still carries it for later site/content menus.
- `packages/contracts/src/navigation.test.ts` (new): parent-failing validator cases.
- `packages/contracts/src/index.ts`: export the navigation module.
- `packages/contracts/src/platform-admin.ts` + `platform-admin.test.ts`: add **optional**
  `navigation: adminManifestNavigationSchema` to `adminManifestSchema` (required only in L142 so L139 can merge
  without changing existing manifest producers/fixtures).
- `packages/server/src/domains/documents/services/navigation-field.ts` (new) and a post-schema hook in
  `packages/server/src/domains/documents/services/content-write.ts`: a json field marked with the shared
  capability (proposed `constraints: { format: "navigationMenu" }`) is validated with the same shared
  validator **after** the normal content-type schema/locale validation. Malformed tree → typed
  `INVALID_NAVIGATION` error (a `DomainError` subclass/code, not a silent cast); normal content writes are
  unchanged otherwise.
- Focused server test (e.g. `packages/server/src/domains/documents/services/navigation-field.test.ts`).

**Explicit non-goals.**

- No route field removal (`nav`, `profileMenu`, `section`, `order`, `icon`); no manifest sort change.
- No seed data, no content-type registration, no platform-org navigation entry, no manifest projection, no
  label-pack `navigation` map.
- No client changes and no route-manager changes.
- Do not touch `DOCUMENT_TYPE_RULES` / `PLATFORM_DOCUMENT_TYPES`; do not add a document-type rule.

**Acceptance tests.**

- Valid tree accepts groups/links in array order, empty groups, unlabelled primary group, optional link label,
  icon, and `adminRoute` targets. Duplicate node ids (within a tree and across one org's menus), duplicate menu
  ids, malformed nodes, unsupported/`url` target in an admin menu and dangling malformed references are typed
  invalid-navigation errors — never silently dropped.
- A normal content write with the navigation field capability rejects a malformed tree after schema/locale
  checks; an ordinary schema-invalid write still fails as a normal content validation error first; the marker
  is usable by an ordinary content type (not a reserved/platform type).
- `adminManifestSchema` still parses existing manifests without `navigation`; it accepts a valid
  `navigation` payload when present.
- `bun run verify` remains green; scoped contracts/server tests and typecheck are the lane proof.

**Required reseed/reset.** None. No persisted shape changes.

**Left for the next lane.** L140 must create the platform-org content type/entries, resolve the
route-seed IDs into menu targets, wire the server read adapter/projection, add the label-pack navigation map
and convert the extension contribution. L141 still needs the client cutover; L142 still needs legacy removal.

---

### L140 — Seed platform-org navigation content and project `manifest.navigation`

**Goal.** Make explicit navigation real: seed an ordinary `navigation_menu` content type and the two
published platform-org entries (`admin.sidebar`, `admin.profile`) from deterministic admin route ids, then
project those entries against each caller's projected routes and add the language-pack navigation overrides.
Legacy route nav fields remain in place and remain the source for the old client during this lane.

**Owned write paths (indicative):**

- `packages/seeding/src/profiles/platform/navigation-menu-seed-data.ts` (new): the canonical static menu
  trees (groups/sections, array order, icons and link targets) expressed against **route seed keys**, so L142
  can delete route `section/order/icon` without rewriting the menu data. It includes:
  - `admin.sidebar` primary unlabelled group + existing labelled groups;
  - `admin.profile` with tenant node id `account` and platform node id `platform.account`;
  - the commerce Orders link contribution.
  The deterministic route id is `adminSeedUuid(orgId, route.seedKey)` (the existing `adminSeedUuid` from the
  registry seed, where `route.seedKey` is `admin_route.<key>`) — never a hardcoded UUID.
- `packages/seeding/src/profiles/platform/navigation-menu-seed.ts` (new) + test: the `navigation_menu`
  content-type schema (`title` text non-localizable, `menu` text non-localizable, `nodes` json non-localizable
  with the L139 navigation field capability), ensure type + create/publish entries through the normal content
  type/content services (not raw inserts). Define and test the Phase-1 overwrite policy: entries are
  product-owned, so seed replaces canonical `title/menu/nodes` on the two seeded entries and publishes; no
  operator-edit preservation until Phase 2. Seed matches by `menu` and never creates duplicates.
- `packages/seeding/src/admin-registry-cli.ts`: construct the content-type/content services and run the
  navigation seed alongside `seedAdminRegistry`. `seed:admin-registry` must create the content type and entries.
- `packages/extensions/src/admin-panels.ts`, `packages/extensions/src/commerce/admin-panel.ts` + tests: add an
  explicit menu contribution (menu id, group id, node id, label, icon, order) for the Orders panel. Keep the
  legacy `nav` declaration in this lane only for existing edge/nav helpers; the menu seed consumes the new
  contribution, not the old `nav`. L142 deletes the old declaration.
- `packages/server/src/domains/platform-admin/navigation.ts` (new): pure projection — validate stored trees,
  filter `adminRoute` links against the caller's projected route-id set, recursively drop empty groups, omit
  empty menus, preserve array order, default link labels to the target route title, and prune a target that is
  missing/unpublished/archived/filtered. Do not duplicate permissions on nodes.
- `packages/server/src/domains/platform-admin/ports.ts`: add the navigation-read port and manifest input to
  `PlatformAdminServiceDeps`; the reader is explicitly a **platform-org, published-only** content read.
- `packages/server/src/domains/documents/adapters/navigation-menus.ts` (new; or an extension of the existing
  documents adapter): read published `navigation_menu` entries for the platform org from the shared
  documents/content-publication storage. Use the published shared projection, not `documents.data` drafts and
  not tenant HTTP content calls.
- `packages/server/src/domains/platform-admin/service.ts`: manifest emits `navigation` after the existing
  surface/permission/extension/panel route projection; route sorting stays `section/order/path/id` in this
  lane; route/panel language application remains, then menu projection uses localized route titles and the
  navigation pack overrides are applied to present nodes only.
- `packages/server/src/domains/platform-admin/admin-language.ts`,
  `packages/contracts/src/admin-language.ts`, `packages/contracts/src/admin-language.test.ts`: add the
  pack-level `navigation` override map keyed by stable node id (proposed
  `navigation?: Record<nodeId, translatedLabel>`), apply it **only after menu projection** and only to nodes
  that already have a rendered label/defaulted route title; a pack cannot label a structural unlabelled group
  or recreate a pruned node. Keep route `section` overrides and the section-consistency validation in this
  lane.
- `packages/seeding/src/profiles/platform/admin-language-pack-seed.ts` + test, and
  `packages/seeding/src/profiles/platform/admin-language-packs/fr-CA.json`: validate navigation override keys
  against the seeded menu node-id vocabulary and add the pilot fr-CA menu translations. `en-US` stays empty.
- `packages/server/src/routes/platform-admin.ts`, `packages/server/src/bootstrap.ts`: wire the navigation
  reader/adapter into `mountPlatformAdminRoutes`.
- Tests: `navigation-menu-seed.test.ts`, extension admin-panel tests, server `navigation.test.ts` /
  `service.test.ts` / manifest route tests, admin-language tests and seed pack tests. Add an isolation test
  that a tenant org's content APIs cannot read or overwrite the platform-org entries and that the manifest
  read is server-side for tenant callers.

**Explicit non-goals.**

- No route field removal, no route-manager form change, no route sorting change.
- No client change; the old client keeps rendering route-derived sections. Do not delete `adminNavSections`
  or `adminAccountLink` here.
- No navigation editor, no guarded navigation write API, no Phase-2 anti-lockout write validation.
- No tenant/content menu types, no `url` target acceptance in admin menus, no reserved content type.
- Do not add navigation to `DOCUMENT_TYPE_RULES` / `PLATFORM_DOCUMENT_TYPES`.

**Acceptance tests (must be parent-failing before the change).**

- Seed: content type exists with the three fields; exactly one published entry per menu id; every
  `adminRoute` target is a deterministic id belonging to `ADMIN_ROUTE_SEEDS`; rerun is idempotent/no duplicate
  entries; malformed seed tree is rejected by the shared validator; commerce Orders appears in
  `admin.sidebar`.
- Projection: a route removed by surface, permission, extension or panel causes its link to disappear; the
  detail/alias routes remain resolvable but have no link; a group that loses all children and a menu that
  loses all nodes are omitted; a valid missing target is pruned; a malformed stored tree, duplicate node id
  across menus, duplicate menu id or unsupported target kind is a typed error (fail closed, not a partial
  manifest).
- Language: fr-CA navigation labels apply by node id to present nodes only; a pack entry for a pruned route
  or removed group has no effect; route `title` overrides still work; the route `section` override and its
  tests still work in this lane.
- Isolation: platform-org `navigation_menu` entries are not returned by tenant content reads/writes; a tenant
  caller receives the shared platform-org `admin.sidebar` menu filtered by the caller's routes.
- `manifest.navigation` is present and deterministic in menu order (recommended canonical order:
  `admin.sidebar`, then `admin.profile`, then remaining ids lexicographic; ids are the lookup keys).
- `bun run verify` remains green with the old client and old route fields.

**Required reseed/reset.**

- `bun run seed:admin-registry` (new content type + entries) and `bun run seed:admin-language` (navigation
  overrides) are required after the change.
- For the merge acceptance walk use a **fresh reset + migrate + platform/demo seed + admin-registry +
  admin-language + demo:commerce**, because the RFC explicitly requires fresh recreation and no backfill.
- No database migration is needed for L140 itself.

**Left for the next lane.** L141 cuts the client over and removes route-derived nav helpers. L142 removes the
legacy route fields/seeds/route-manager fields/section labels/extension `nav`, makes `navigation` required
and runs the final cutover gates and live walk.

---

### L141 — Client cutover to `manifest.navigation`

**Goal.** Render the sidebar and profile menu, command palette, work-queue badges and active highlighting from
`manifest.navigation` (with route-id-to-path resolution through the projected route list), and delete the
route-derived navigation helpers. Keep the route contract and server legacy fields intact for L142.

**Owned write paths (indicative):**

- `packages/client/src/platform/admin-manifest.ts` + `admin-manifest.test.ts`: delete `adminNavSections`,
  `adminAccountLink`, `isNavRoute` and the old `AdminNavSection` derivation; add navigation view helpers
  (find menu by id, resolve `adminRoute` target id to the manifest route path/title/icon, default label,
  flatten sidebar links, active-link matching by route id/target panel/prefix). Keep `platformConsole` from
  `manifest.orgType`.
- `packages/client/src/platform/use-app-page-loader.ts` + loader tests: stop passing `sections`/`accountLink`;
  pass the resolved sidebar tree and profile-menu tree (or the `navigation` menus) to the shell. The loader
  must report missing/invalid `navigation` as an explicit manifest error (no empty-sidebar fallback), even
  while the contract field is still optional in this lane.
- `packages/client/src/admin/components/shell/AdminNav.tsx`, `AdminShell.tsx`, `AdminTopBar.tsx`,
  `admin-nav-icons.ts` if needed, and their tests:
  - AdminNav renders the `admin.sidebar` tree recursively; a `null`/omitted group label is unlabelled (no
    positional index rule); group collapse state keys use the stable group node id; links resolve to hrefs by
    route id; no route-derived `section/order/nav` logic.
  - AdminTopBar renders `admin.profile` links after the identity block; the bell's helper resolves the
    tenant profile-menu node with stable id `account` (platform node is `platform.account`);
    `adminAccountLink`/`profileMenu` route scanning is gone.
  - Command-palette page results come from sidebar menu links; work-queue badges are keyed by the resolved
    sidebar hrefs; active highlighting uses the link's target route id and, for detail/alias routes, the same
    panel/prefix rule as today with no `nav` field read.
- `packages/client/src/core/hooks/useAdminWorkQueueCounts.ts` + tests: accept sidebar navigation links rather
  than the old section shape; preserve the existing agents/integrations href matching and API unchanged.
- Client fixtures/tests that referenced the deleted helpers: `AdminNav.test.tsx`, `AdminShell.test.tsx`,
  `AdminTopBar.test.tsx`, `use-app-page-loader.*.test.ts(x)`, `admin-shell-parsed-props.test.ts` if prop
  shapes change.

**Explicit non-goals.**

- Do not remove `nav`, `profileMenu`, `section`, `order` or `icon` from `adminRouteDataSchema`, the server
  service, seeds or manifest in this lane. Those fields are still emitted; the client simply stops reading
  them.
- Do not change the route manager form/list yet (it still edits the legacy fields until L142 removes them
  from the contract), and do not remove route `section` label overrides.
- Do not touch server, seeding, extension `nav`, layout-defaults labels/specs, or the route sort.
- No navigation editor/Phase-2 write guards.

**Acceptance tests.**

- Sidebar renders `admin.sidebar` groups/links in array order and labels; groups with no visible children are
  absent (server already pruned); unlabelled primary group has no header; `/admin` contains no Account group.
- Profile menu contains My account once for tenant and platform; `/admin/settings/account` and
  `/admin/platform/account` still resolve; platform console omits tenant actions.
- Tenant bell notification settings uses the profile node id `account`; platform manifest has no tenant
  notification-settings link; no path-name lookup remains.
- Command palette pages and work-queue badges derive from sidebar links; active highlighting resolves a detail
  route to the sidebar link for its panel/route prefix.
- `adminNavSections` / `adminAccountLink` / route `nav`/`profileMenu` reads have no callers in client source;
  missing `navigation` is an explicit `AdminManifestError("invalid", …)`, not an empty sidebar.
- Focused client suites + typecheck green; `bun run verify` green on the merged head.

**Required reseed/reset.** No new schema/reseed for L141 itself. The live walk must run on a stack seeded by
L140 (`seed:admin-registry` + `seed:admin-language`); if the dev DB predates L140, run those seeds (or a fresh
reset+seed).

**Left for the next lane.** L142 removes the now-unused legacy route fields, route-manager fields, route
`section` label overrides, extension `nav` and old edge helper, makes `navigation` required, and proves the
final pre-production cutover.

---

### L142 — Remove legacy route navigation and finish the cutover

**Goal.** Delete the old route-navigation shape end to end and finish the RFC Phase-1 cutover: strict route
contract without `nav/profileMenu/section/order/icon`, route sort path/title/id, route-manager fields removed,
route `section` label overrides removed, old extension `nav` declaration removed, `manifest.navigation`
required, full gates and live walk.

**Owned write paths (indicative; every fixture constructing the old route/manifest shapes is included):**

- `packages/contracts/src/platform-admin.ts` + `platform-admin.test.ts`: remove `nav`, `profileMenu`,
  `section`, `order`, `icon` from `adminRouteDataSchema`, `adminRouteDraftSchema` and `adminRouteSaveSchema`;
  remove now-unused `adminSectionSchema`/`adminOrderSchema`/`adminIconSchema` (icon schema moves to the
  navigation contract if not already there); make `navigation` **required** on `adminManifestSchema`.
- `packages/contracts/src/admin-language.ts` + `admin-language.test.ts`: remove `routes.*.section` overrides
  (route override is `title` only; at least `title` must be present); keep `navigation` node-id overrides;
  ensure route-title overrides still work.
- `packages/server/src/domains/platform-admin/service.ts`: remove the legacy normalize/save/system-lock
  fields (`section/order/icon/nav/profileMenu`); remove `nav` from the system-route lock list (reserved
  fields become path/panelRef/surface/requiredPermissions/requiredAnyPermissions/requiredExtension); remove
  `data.nav !== false` from
  `isOperatorVisible`; keep the system-route archive lock and route-level operator access guard; sort
  manifest routes by **path, title, id**; remove any route-section-based sort.
  - Anti-lockout transition: Phase 1 is seed-owned. Add a seed assertion that `admin.sidebar` contains the
    routes-manager entry for platform callers; Phase 2 adds the enforced menu-level write validation this RFC
    defers.
- `packages/server/src/domains/platform-admin/admin-language.ts` + tests: remove route `section` apply logic
  and section-consistency validation; keep route `title`, panel props and navigation node-label overrides.
- `packages/seeding/src/profiles/platform/admin-registry-seed-data.ts` + tests: remove
  `section/order/icon/nav/profileMenu` from `AdminRouteSeed`/route entries; the canonical menu seed from L140
  remains the only navigation source. Remove now-dead `routeFrom` fields.
- `packages/seeding/src/profiles/platform/admin-registry-seed.ts` + tests: remove route `icon` backfill,
  `routeSaveInput` legacy fields and any legacy route presentation handling.
- `packages/seeding/src/profiles/platform/admin-language-pack-seed.ts` + test, and
  `packages/seeding/src/profiles/platform/admin-language-packs/fr-CA.json`: remove route `section` keys and
  section vocabulary/validation; keep route `title` translations and the L140 `navigation` translations.
- `packages/client/src/admin/components/platform/AdminRoutesManager.tsx` + tests: remove section/order/icon
  fields and table/list columns; route editor keeps path, panel, title, surface and permissions. Add the
  route-manager removal tests that prove save/create no longer sends or expects the removed fields.
- `packages/layout-defaults/src/platform-admin-manager-labels.ts` and
  `packages/catalog/src/platform-admin-manager-labels.ts`: remove `section`/`order`/`icon` labels, schema
  fields and section/order templates; update tests importing those label sets.
- `packages/extensions/src/admin-panels.ts`, `packages/extensions/src/commerce/admin-panel.ts` + tests:
  delete the old panel `nav` declaration, old nav item/label helpers and related permission-table fallback to
  `panel.nav.id`; keep the explicit L140 menu contribution as the only navigation declaration.
- `packages/server/src/domains/edge/service.ts` + tests: remove the old
  `extensionAdminNavIdsNotInstalled` hidden-nav call/import if it has no remaining consumer; verify legacy
  admin-shell nav props are empty so no edge nav behavior changes.
- All fixture/test updates in contracts/server/client/seeding for the removed fields and required
  `navigation`; docs/progress ledger for the lane.

**Explicit non-goals.**

- No Phase-2 navigation editor, no guarded navigation write API, no menu-level anti-lockout write validation.
- No Phase-3 tenant content/site menus; no tenant route/content target resolvers.
- No system content type flag; no `admin_navigation` document family; no `DOCUMENT_TYPE_RULES` /
  `PLATFORM_DOCUMENT_TYPES` entry.
- Do not expand into vestigial static shell nav props (`adminShellSpec` `navItems`/`accountItems` and
  `adminShellLabels` legacy nav maps) unless the review explicitly flags them: they are already empty/inert
  and are not route navigation. Removing them is a possible follow-up, not this RFC's cutover.
- No migration/backfill/compatibility reader.

**Acceptance tests.**

- `adminRouteDataSchema`, `adminRouteDraftSchema` and `adminRouteSaveSchema` reject any
  `nav/profileMenu/section/order/icon` key; stored routes and manifest routes no longer carry them.
- Detail and alias routes remain resolvable by URL and in the manifest with no navigation metadata;
  manifest routes sort by path/title/id; detail routes do not appear as sidebar links.
- Route manager no longer edits section/order/icon; create/save round-trips only path, panelRef, title,
  surface, permissions, requiredExtension. Its labels module/schema no longer declares the removed fields.
- Admin language packs accept route `title` overrides and navigation node-label overrides only; the fr-CA
  pack validates and translates menu labels; a removed route/group cannot be restored by a pack.
- Extension `nav` is gone; the commerce Orders menu link still appears in a tenant sidebar when the commerce
  extension is installed and the caller has the permission, and disappears when the extension/permission is
  absent, with route/panel behavior unchanged.
- Platform sidebar seed contains the routes-manager entry; system route archive lock remains; the old
  `nav`-based operator visibility is replaced by the route-level guard without breaking last-route-manager
  protection.
- `bun run verify` and `bun run build` exit 0 on the merged head; fresh reset+seed succeeds; live DSH-sidebar
  walk passes the RFC §10 criteria: no Account group on `/admin`, profile My account once, both account URLs
  resolve, platform console omits tenant actions, Orders link present/absent as above, route manager has no
  navigation metadata, command palette/badges/active highlighting use the sidebar menus.

**Required reseed/reset.**

- **Full pre-production reset is required**: drop/reset tables → migrate → platform accounts/demo seed →
  `seed:admin-registry` → `seed:admin-language` → commerce seed. Existing route/manifest rows containing the
  removed fields fail the strict schema until deleted/replaced; there is no backfill.
- `seed:admin-registry` must recreate the `navigation_menu` content type and both entries; verify deterministic
  route targets still resolve after reset.

**Left for the next lane.** Nothing in Phase 1. Phase 2 (navigation editor, guarded writes, anti-lockout
menu validation and semantic route-reference validation) and Phase 3 (tenant/content menus and content
target kinds) are explicitly out of scope.

## 5. Concurrency and merge order

1. **L139 first and alone.** It freezes the shared tree/target contract, validator and optional manifest
   shape. No other lane should invent its own node/label semantics.
2. **After L139 merges, L140 and L141 can run concurrently** (two heavy slots), because their write sets are
   effectively disjoint: L140 owns server/seeding/extensions/contracts-admin-language; L141 owns the client.
   Both read the L139 contract. L141 uses manifest fixtures while developing; its live/integration proof needs
   L140.
3. **Merge order is L140 → L141, then L142.** Do not merge L141 before L140: a client that rejects missing
   `navigation` must not land before the server emits it. Rebase L141 on L140's head before merge.
4. **L142 must serialize after both.** It removes fields from seeds/contracts the other lanes used, owns
   shared seeding/admin-language/route-manager/extension files, and needs L141's client cutover already
   merged. Do not pair L142 with L140 or L141.
5. The coordinator must run the accumulated-head gate after each merge (`bun run verify` + `bun run build`),
   because L140 and L141 touch different packages but share the manifest contract.

## 6. Best first-lane brief — L139

Dispatch **L139** first. It is the only lane with no stored-data or UI dependency, it unblocks both parallel
lanes, and its validator is the one shared artifact the RFC requires every later writer/consumer to use.
Suggested brief:

> Add the shared navigation menu contract and validator to `@noname/contracts`: typed `MenuGroup`/`MenuLink`
> trees with stable node ids, stable menu ids, `adminRoute`/`url` target union, admin v1 validation (only
> `adminRoute` targets), duplicate/malformed detection and label-default helpers. Add the optional
> `navigation` shape to `AdminManifest` without changing existing producers. Register the same validator as
> an ordinary content-type json-field capability (field marker, e.g.
> `constraints: { format: "navigationMenu" }`) in the documents write pipeline, after normal schema/locale
> validation, with a typed `INVALID_NAVIGATION` error. Add parent-failing tests for valid trees, duplicate
> ids, malformed targets, unsupported `url` in admin menus, and content-write rejection/acceptance. Do not
> touch route fields, seeds, manifest projection, client code, route manager, label packs or
> `DOCUMENT_TYPE_RULES`/`PLATFORM_DOCUMENT_TYPES`. No reseed; `bun run verify` green. Report the contract
> decisions (node id grammar, menu ordering, label defaults) for L140/L141 to consume.

**Why not another lane first:** L140 needs the validator and manifest shape; L141 needs the navigation read
shape and a server-emitting field; L142 cannot start until both cutovers land. Starting L140 or L141 now
would either duplicate the validator or leave main red/type-unchecked mid-cutover.

## 7. Risks and decisions to pin

1. **Strict route schema breaks existing seeded rows in L142.** Removed fields from `adminRouteDataSchema`
   make old rows parse-invalid; the registry fails closed with `ADMIN_REGISTRY_INVALID`. L142 must reset+seed
   and prove it before merge. No backfill by RFC.
2. **Anti-lockout in transition.** Today `isOperatorVisible` uses `nav !== false`. L142 must remove that
   check while keeping the route-manager system route unarchivable and its operator guard; the seed-owned
   sidebar entry is the only Phase-1 guarantee. Add a seed test and walk that a platform operator still sees
   the routes-manager entry. Phase 2's enforced write validation is still owed.
3. **Seed overwrite policy for product-owned menu entries.** If L140 seeds non-destructively like the admin
   registry records, later menu-seed changes will not reach an existing DB; if it overwrites, Phase 2's
   operator navigation edits must switch that behavior. Pin the Phase-1 policy (recommend canonical
   replace+publish for the two seeded entries) in the L140 brief, not after the fact.
4. **Menus are read from the platform org, not tenant content APIs.** The adapter must read published shared
   content slices only, never drafts or previews, and never issue tenant-authenticated HTTP calls. The
   platform org's entries must stay isolated from tenant content listings. This is a server composition
   change with an explicit isolation test.
5. **Cross-menu node-id uniqueness and label packs.** Node ids must be unique across the platform org's
   menus (not only within one tree) because packs are keyed by node id. A pack must not label an intentionally
   unlabelled group or resurrect a pruned node; L140 should pin this semantic and test it. Renaming a seeded
   node id is a breaking pack change (pre-production reset expected).
6. **Manifest menu order.** The RFC says the array makes order explicit, but content entries have no order
   field. Pin a deterministic projection order in L140 (recommended: `admin.sidebar`, `admin.profile`, then
   remaining ids lexicographic) so clients/tests never depend on DB row order.
7. **Optional then required `navigation`.** L139 must keep the field optional for main-green; L141 must reject
   its absence at runtime; L142 must make it required and update every fixture. Leaving it optional after
   L142 would be a silent compatibility layer and fails the no-compatibility rule.
8. **Extension `nav` removal and edge legacy.** The old extension `nav` block still feeds
   `extensionAdminNavIdsNotInstalled` in the edge service. L142 must prove that removing it does not change
   any live admin shell behavior (the static admin-shell nav lists are empty); otherwise keep a focused
   follow-up rather than silently dropping hidden-nav behavior.
9. **Admin shell legacy props are not route navigation.** `adminShellSpec` still declares empty
   `navItems/settingsItems/observabilityItems/accountItems` and the manager labels still have some legacy
   strings. These are inert and outside the route contract; removing them is optional cleanup, not a
   prerequisite for the RFC cutover. Do not let that cleanup expand L142.
10. **No navigation editor in Phase 1.** Generic content writes can still edit the ordinary
    `navigation_menu` type in the platform org; Phase 1 only validates tree shape. Semantic route-reference
    and anti-lockout enforcement arrive with Phase 2's guarded writer. Record this residual in the L140/L142
    ledgers rather than pretending the editor exists.
