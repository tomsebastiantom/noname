# RFC — Shared navigation menus as a platform-org content type

**Status:** accepted and **Phase 1 implemented and live-walked** on 2026-12-28 under run
`2026-12-26-admin-ux-rollout`: L139 merged `ef37f261`, L140 merged `0e612749`, L141 merged
`21b63d79`, L144 gate fix `814f4499`, L142 final cutover merged `d44dea80`; walk
`W-20261228-001` / `WS-20261228-001` passed on the fresh-reset generation-7 stack — see
`WALK-L142-NAVIGATION-RFC.md`. Phase 2 (navigation editor / guarded menu writes) and Phase 3
(tenant/site menu content types) remain follow-ups.
Owner direction 2026-12-28:
menu membership is explicit content data, not a route flag; admin menus are owned once by the platform
org and projected to every tenant; a normal content type is preferred over a new “system” kind or an
admin-registry document family.
**Date:** 2026-12-28. **Baseline:** `main @ dc5a9587`.
**Related:** [Admin navigation models across OSS consoles](./ADMIN-NAVIGATION-MODELS-OSS.md),
[Admin route placement: My account is a profile-menu destination](./ADMIN-ROUTE-PROFILE-MENU.md),
[RFC — Platform-owned admin panels and routes](../2026-12-17/RFC-PLATFORM-ADMIN-PANELS-AND-ROUTES.md),
[Admin sidebar IA](../2026-12-26/ADMIN-SIDEBAR-IA-OSS-PRECEDENT.md).

## 1. Decision in one page

- **Routes stay pages.** `admin_route` keeps path, panel reference, title, surface, permissions,
  extension requirement and system ownership. Remove `nav`, `profileMenu`, `section`, `order` and
  `icon` from the route data contract. Detail and alias routes remain resolvable by URL without a
  menu flag.
- **Menus are ordinary content data.** Define one normal content type per owner (the platform org's
  first one is `navigation_menu`) with a stable menu id and a typed menu tree. Each entry holds one
  named menu. Other domains/tenants can define their own navigation content types and schemas using
  the same shared tree/target contract.
- **Admin menus are owned once by the platform org.** Its `navigation_menu` entries define
  `admin.sidebar` and `admin.profile`. The server reads those published entries when building every
  caller’s admin manifest; the caller’s projected admin routes decide which links and groups are
  visible. There are no per-tenant copies of the admin menu.
- **Tenant/content menus later use the shared tree/target contract in their own content types and
  orgs.** A tenant defines and owns its navigation content type(s), menu ids such as `site.header`
  or `site.footer`, and any extra fields; the admin platform org does not own those entries. The
  shared menu contract, target union, resolver interface and editor are reused.
- **No system content type flag, no reserved `admin_navigation` document family.** The admin menu
  content type lives in the platform org only, so tenant content APIs and tenant admins cannot read
  or write it. Platform admins remain the owners of platform admin chrome.
- **Pre-production direct cutover.** Remove the route navigation fields in the same slice; reset and
  re-seed environments. No backfill, compatibility reader or dual mode.

This is the storage variant of the menu registry recommended in
[ADMIN-NAVIGATION-MODELS-OSS.md](./ADMIN-NAVIGATION-MODELS-OSS.md). It preserves the approved
2026-12-17 decision that admin routes and panels stay a reserved platform control-plane family: this
RFC does not move routes/panels into tenant content, and it does not use tenant `route`/`layout`
documents for admin pages.

## 2. Why this replaces the current shape

Today `admin_route` carries `section`, `order`, `icon`, `nav` and the temporary `profileMenu` field,
and `adminNavSections` derives the sidebar from that route list. The consequences:

- Adding a route makes it a sidebar link unless an author remembers a negative flag.
- A route cannot belong to two menus; each new menu needs another boolean or enum.
- Groups are implicit `section` strings, cannot exist empty and cannot carry their own identity.
- The profile menu had to search the sidebar projection for an account route. The interim
  `profileMenu` flag was added because the platform account route is a system route whose `nav` bit
  is locked.
- Extension panels already declare a separate `nav` block, but the seeded route is what the manifest
  reads; the extension declaration is not the authority.

The research note’s primary-source survey found that mature multi-menu admin consoles keep navigation
explicit (Directus module bar, Grafana nav tree, GitLab sidebar classes, WordPress/Strapi registration
APIs, Cal.com/PostHog code catalogs). Per-route leaf flags exist, but they are bounded-CRUD
conveniences, not the growing multi-menu model. The recommended shape is a menu tree whose links
reference pages, with explicit groups and no navigation fields on the page record.

## 3. Content type contract

### 3.1 Type definition

The platform org owns the first type definition and its two seeded menus. The content type is an
ordinary content type registered through the existing content-type registry (the same machinery as
`auth_provider`, `notification_email` and `editor_prefs`), not a new document family and not a
reserved platform type. This is one owner's content type definition, not a globally fixed type:
another domain or tenant can register its own navigation content type with its own name, fields and
extra data, as long as it exposes a menu-tree field of the shared `MenuNode` contract. The owner's
configuration binds its menu ids to that content type/entry/field; the shared renderer and resolver
only consume the tree contract.

Schema fields:

| Field | Type | Required | Localizable | Meaning |
|---|---|---|---|---|
| `title` | text | yes | no | Operator-facing name of this menu record (for example `Admin sidebar`); not the rendered link label. |
| `menu` | text | yes | no | Stable menu id (`admin.sidebar`, `admin.profile`). Unique per org among navigation entries. |
| `nodes` | json | yes | no (admin definition) | The typed menu tree. |

The admin platform-org definition declares `nodes` non-localizable. Admin labels use the admin label
packs, not content locale maps. A later tenant/content navigation type may choose a different
localization policy for its own definition; the node/target contract remains the same.

Entry ownership:

- **Platform org:** exactly one published entry for `admin.sidebar` and one for `admin.profile`.
  No tenant owns or receives a copy.
- **Tenant org (later phase):** tenant-owned content type/entries for content/site menus. The
  shared tree contract and validator apply to the menu tree; the tenant may define additional
  fields in its own content type schema and decides which site menu ids exist.

### 3.2 Menu tree

```ts
type MenuNode = MenuGroup | MenuLink;

type MenuGroup = {
  id: string;              // stable, unique across the org's menus
  kind: "group";
  label?: string;          // omitted/null for the unlabelled primary group
  children: MenuNode[];
};

type MenuLink = {
  id: string;              // stable, unique across the org's menus
  kind: "link";
  label?: string;          // optional override; defaults to the target page title
  icon?: string | null;    // admin icon name; null/omitted uses the generic fallback
  target: MenuLinkTarget;
};

type MenuLinkTarget =
  | { kind: "adminRoute"; routeId: string }
  | { kind: "url"; href: string };
```

Rules:

- Array order is render order. There is no numeric `order` field on the tree; the owning menu controls
  its order.
- Node `id` is the stable key for language packs, tests and future personalization. It is not the
  route id.
- Groups can be authored empty; projection removes them when no visible child remains. A group
  labelled `null` renders unlabelled (the primary sidebar list).
- Admin menu links in v1 use `adminRoute` targets only. `url` is part of the shared target contract
  for later site/content links and is rejected by admin menu validation.
- A link target is a reference, not a grant. The route’s own permission/extension projection decides
  whether the link exists in the caller’s manifest.
- A route with no link is intentionally hidden from all menus but remains fully resolvable by URL.

Validation (per owner, shared capability):

- **Do not add navigation to `DOCUMENT_TYPE_RULES` or `PLATFORM_DOCUMENT_TYPES`.** That registry is
  for platform-owned singleton document types (for example `redirect`). A rule there runs before
  the content-type schema and locale resolution, and its `key` makes the type a singleton. Navigation
  is an ordinary, multi-entry content type with per-org schema definitions and locale rules; a
  document-type rule would bypass those rules and break the content-type pattern.
- Tree validation belongs to the shared navigation capability: a validator for the configured menu
  content type/field that runs after the normal content-type schema/locale validation. The same
  validator is used by the navigation editor/write path and by the manifest/site menu consumer.
  Generic content writes still pass the ordinary content-type rules; an invalid menu tree is
  rejected with a typed invalid-navigation error rather than stored as a renderable menu.
- A valid link to a route that is missing, unpublished, archived, or filtered by surface,
  permission or extension is **pruned** during manifest projection, not an error.
- A malformed tree, duplicate node id, duplicate menu id or unsupported target kind is a typed
  invalid-navigation error. Do not silently drop it.

## 4. Server and manifest

### 4.1 Route projection remains the authority

The existing manifest projection runs unchanged first: published routes are filtered by the caller’s
org type/surface, effective permissions, installed extensions, and the projected panel. The
navigation projection consumes only that filtered route set.

### 4.2 Navigation projection

The server reads the published `navigation_menu` entries from the platform org through a
server-side content/document adapter (not a tenant HTTP content call). It then:

1. validates the stored tree;
2. filters every `adminRoute` link to route ids that survived the route projection;
3. removes empty groups recursively and omits menus with no remaining visible nodes;
4. applies the caller’s admin language-pack overrides **after** projection, keyed by the stable
   node id, so a pack can never resurrect a removed link or empty group.

The manifest gains:

```ts
navigation: {
  menus: Array<{ id: string; nodes: MenuNode[] }>;
}
```

The payload is an array so menu order is explicit and ids are lookup keys. The admin surfaces consume
`admin.sidebar` and `admin.profile`; future menus are additional entries, not new manifest fields.

Permissions are never duplicated on menu nodes. A link appears only when its target route is in the
projected route set. The page’s own route/permission/extension check remains the access authority for
direct URLs and actions.

### 4.3 Anti-lockout

- `admin_route.system` still prevents archiving/deleting system routes, and the existing operator
  route visibility lock remains.
- The old route `nav` lock is removed because menu membership no longer lives on the route.
- Navigation editing/publish validation (Phase 2 editor and any admin-navigation write path) must
  reject a platform-surface sidebar in which the platform admin routes-manager entry is missing.
  A caller must always be able to reach the menu/route manager from the platform sidebar. Phase 1
  is seed-owned and seeds that entry; Phase 2 adds the enforced write validation.
- Individual system routes may live in the profile menu (the account route does); they are reachable
  through a menu even when not in the sidebar.

## 5. Client and route-manager changes

- `adminNavSections` is deleted. `AdminNav` renders the projected `admin.sidebar` tree; the first
  unlabelled group needs no positional index rule.
- `AdminTopBar` renders `admin.profile` links after the identity block. `adminAccountLink` and the
  `profileMenu` route flag are deleted. The shell keeps its own Open site and sign-in/sign-out
  actions. The bell’s `Notification settings` link resolves the tenant profile-menu node with the
  stable id `account`; the platform account node is `platform.account`. No path lookup remains.
- `platformConsole` continues to come from `manifest.orgType === "platform"`.
- Command-palette page results and work-queue badges use the sidebar menu links. Active highlighting
  uses the link’s route id; a detail route resolves through the same panel/prefix rule as today,
  without any `nav` field.
- `AdminRoutesManager` no longer edits `section`, `order` or `icon`. Its route editor keeps path,
  panel, title, surface and permissions. Phase 2 adds the navigation editor; Phase 1 has no
  dedicated navigation editor and treats the seeded entries as product-owned data.

## 6. Seeding and extensions

- Add `navigation_menu` to the platform admin seed. Seed the content type definition and the two
  published entries (`admin.sidebar`, `admin.profile`) in the platform org alongside the admin
  panel/route registry seed. The seed uses deterministic admin route ids for every `adminRoute`
  target.
- Convert the current `ADMIN_ROUTE_SEEDS` navigation metadata into menu nodes: sections become
  groups, `order` becomes array order, `icon` moves to link nodes, `nav:false` routes are simply
  absent from menus, and the account routes appear only in `admin.profile`.
- Convert the extension contributions: an extension panel’s `nav` declaration becomes an explicit
  menu contribution (menu id, group id, node id, label, icon, order) that the platform seed writes
  into the corresponding navigation entry. For the commerce extension, **Orders** becomes a link
  under the primary sidebar group. The route/panel declaration no longer carries navigation data.
- Admin label packs gain a `navigation` override map keyed by stable node id; the existing route
  `section` override is removed and the route `title` override remains. Update the pilot fr-CA pack.
- `seed:admin-registry` must also ensure the navigation content type and entries. A pre-prod reset
  and seed must recreate them; no backfill.

## 7. Implementation phases

### Phase 1 — admin menus cut over (this RFC’s implementation target)

1. Shared menu contract and tree validator (menu nodes, target union, id rules, label defaults).
2. Remove `nav`, `profileMenu`, `section`, `order` and `icon` from admin route data, seeds, route
   manager form and tests; update the manifest route sorting to path/title/id.
3. Seed the platform-org `navigation_menu` content type and `admin.sidebar`/`admin.profile` entries
   from route and extension data.
4. Server navigation projection: read platform-org published entries, filter links against the
   caller’s projected routes, prune empty groups, apply admin label packs, return `manifest.navigation`.
5. Client changes: sidebar, profile menu, command palette, badges, active highlighting. Delete the
   route-derived nav helpers and the account-link/profileMenu lookup.
6. Tests, schema/drift checks, route-manager removal tests and a live DSH-sidebar walk with a
   reset+seeded stack. No navigation editor in this phase.

### Phase 2 — operator navigation editing

- Split the platform admin editor into **Admin pages** (route/panel) and **Navigation** (named menu
  trees over published route ids).
- Guard writes with the platform-only admin-routes permission; validate route references, empty
  groups, anti-lockout and node ids on save/publish.
- Keep the content type as the storage/record kind; the navigation editor is the supported writer.
  Generic content writes run the shared navigation validator for a configured menu content type,
  so they cannot bypass the tree contract while still following normal schema/locale validation.

### Phase 3 — tenant/content menus reuse

- Seed/define tenant-owned navigation content types in tenant orgs where content menus are
  supported, using the shared tree/target contract and whatever extra fields that domain needs.
- Add content/site target kinds and their resolvers (content entry, tenant route, URL), content
  publication/locale visibility, and the tenant menu editor.
- Do not move admin routes/panels or platform-org admin menus into tenant ownership.

## 8. Alternatives considered

| Option | Verdict |
|---|---|
| Route `nav`/`profileMenu` flags or a `placement` enum | Rejected: default-visible route with exceptions; one menu per route; every new menu changes the route contract. |
| New reserved `admin_navigation` platform document family | Viable isolation model, but rejected for this direction: admin-only storage and a second navigation store for site menus; less reuse than the shared content type. |
| Code-owned navigation config / shell spec | Rejected: menu changes become deploys, operators lose editable IA, and extension routes need code edits. |
| Reuse tenant content `route`/`layout` documents for admin pages | Still rejected by the approved 2026-12-17 RFC. This RFC uses a platform-org **content type** for platform admin navigation only; it does not mix admin routes/panels with tenant layouts. |
| System content type lock/flag | Not needed for Phase 1: the admin navigation type lives in the platform org only and tenant admins cannot access it. Add schema locking only if a later tenant-owned definition needs it. |

## 9. Risks and accepted boundaries

- **Platform-org content isolation:** the admin menu type and entries are platform-org data. Do not
  expose them to tenant content APIs or tenant content listings. Server-side admin manifest code
  reads them directly; platform operators own them. The generic content API in the platform org is
  not the supported navigation authoring path until Phase 2's guarded editor exists.
- **Write bypass:** the content type is ordinary, so generic content writes could bypass menu-specific
  rules unless the shared navigation validator is registered as a content-type capability/field
  validator (not a document-type rule) and Phase 2 routes edits through the navigation
  service/editor. Phase 1 must at least validate tree shape through that capability; semantic
  route-reference and anti-lockout checks are enforced by the Phase 2 navigation write path and by
  projection (invalid references prune; malformed trees fail closed).
- **Cross-org read dependency:** the admin manifest reads platform-org navigation content. Keep this
  inside server composition with content-service dependencies; never issue tenant-authenticated
  content HTTP calls for it.
- **Route id references:** seeded links use deterministic route ids, but operators can archive or
  move routes. Projection prunes unavailable targets; Phase 2 validation rejects references to
  unpublished routes. A route move keeps its id, so a menu link survives it.
- **Localization:** admin node/group labels use admin language packs, not content locale maps. The
  pack applies after projection to present nodes only. Tenant content menus may choose content
  localization or label keys in Phase 3.
- **Route manager UX:** removing section/order/icon from route forms is a visible change; nav
  editing moves to the Phase 2 navigation editor. Phase 1 must not pretend route metadata still
  controls menus.
- **No compatibility:** old route fields are rejected/removed; pre-prod reset+seed is required.

## 10. Acceptance criteria

- Admin route data has no `nav`, `profileMenu`, `section`, `order` or `icon`. A detail/alias route
  remains resolvable by URL with no navigation metadata.
- `manifest.navigation.menus` is projected from published platform-org `navigation_menu` entries:
  links to routes filtered by surface/permission/extension disappear; empty groups/menus prune;
  malformed trees produce an explicit typed error; valid missing targets prune.
- The admin sidebar and profile menu render from the manifest menu trees. `/admin` has no Account
  group; the profile menu contains My account once; `/admin/settings/account` and
  `/admin/platform/account` still resolve; the platform console omits tenant actions.
- `admin.sidebar` is shared by all tenants from the single platform-org entry; a tenant cannot access
  or overwrite the platform-org menu entry via tenant content APIs.
- The commerce **Orders** link still appears in the tenant sidebar and disappears when the extension/
  permission is absent, with its route/panel behavior unchanged.
- Admin label packs translate menu groups/links by stable node id after projection; a removed route
  or empty group cannot be restored by a pack.
- Route manager no longer edits navigation metadata; Phase 2 navigation editor writes only through
  the platform-guarded navigation API/service.
- `navigation_menu`/navigation content types are not added to `DOCUMENT_TYPE_RULES` or
  `PLATFORM_DOCUMENT_TYPES`; their entries continue through ordinary content-type schema and
  locale validation.
- Gates: focused tests, `bun run verify`, `bun run build`, reset+seed, and a live DSH-sidebar walk on
  the merged head. No backfill or compatibility reader is present.
