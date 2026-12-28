# Admin navigation is a menu registry, not a route flag

**Status:** research/recommendation only. No product code, contract, seed, test or route changed.
**Date:** 2026-12-28. **Baseline:** `05d0efc0`.

## Short answer

**Most mature admin consoles do not treat navigation membership as a property of the route.** They
either keep an explicit menu/module definition next to the route registry (Directus, Grafana, GitLab,
WordPress, Strapi) or let an entry opt into a menu through a separate registration API. A few derive
the menu automatically from a bounded object registry (Django's `ModelAdmin` registry; Payload's
collections/globals), and those systems add a custom-`Nav` escape hatch as soon as navigation leaves
that registry.

Per-page flags are common at the leaves — Grafana's `addToNav`, Payload's `group: false`, Medusa's
`defineRouteConfig` — so the owner's "do other OSS precedents do this?" question has a nuanced answer:
**yes, leaf flags exist; no, that is not how the mature systems model a growing multi-menu admin.**
The scalable shape is an explicit tree of named menus whose nodes reference routes. That is what this
note recommends for Noname: keep routes authoritative for pages, resolution, permissions and extension
requirements, and move membership, grouping and order into a separate navigation document.

## Why the current shape does not scale

Noname currently puts navigation into the route record. `adminRouteDataSchema` carries `section`,
`order`, `icon`, `nav` and `profileMenu` alongside `path`, `panelRef`, title, surface and permissions
([1]). The sidebar is then derived from the route table: a route is a nav link unless `nav === false`,
`profileMenu === true`, or its path has a parameter ([2]). The profile link is found by searching for
the first route with `profileMenu === true` ([2]). Section order comes from the minimum `order` in each
`section` string; the first section is hidden by position.

Those are **negative exceptions around a default-visible route**. The consequences are structural:

- Adding a page makes it appear in navigation unless an author remembers a flag. Hiding is a per-route
  exception, not an explicit menu decision.
- A route cannot be in two menus at once: `profileMenu` means "not the sidebar", and there is only one
  profile destination. A new menu such as Settings or Command needs another boolean or enum.
- Groups are implicit buckets formed from `section` strings. They have no group object or separate
  label — the section string is both identity and label — and get their order from their members.
- The extension layer already carries a second nav description: an extension panel declares
  `nav.section`, `nav.id`, `nav.group` and `nav.order` ([3]), while the seeded route separately carries
  `section`, `order` and `nav` ([4]). The manifest consumes the route record ([5]), so the extension's nav
  block is not the authority.
- Navigation chrome, label packs and the profile menu are all coupled to route fields rather than a
  menu identity. The 2026-12-28 profile-menu change ([6]) additively extended this shape; the next menu
  would extend it again.

The pre-production contract allows the old shape to be replaced in place, not extended indefinitely.

## What primary sources show

Sources are linked inline. The five requested questions are answered per product: (1) menu source,
(2) profile/account, hidden/detail routes and empty groups, (3) extension registration, (4) permissions
and localization, (5) extension point and scaling tradeoff.

| Product | (1) Where the menu comes from | (2) Profile/account; hidden/detail; empty groups | (3) Extensions/plugins | (4) Permissions and labels | (5) Extension point and tradeoff |
|---|---|---|---|---|---|
| **Medusa Admin v2** | A page is a file under `src/admin/routes`. It appears in the sidebar only if it exports `defineRouteConfig({ label, icon, rank })`; settings pages under `/settings` get a settings-sidebar entry. Pages without that config still resolve. ([M1]) | Settings is a separate trailing context; account/profile quick actions sit under the avatar, and settings navigation is a different sidebar. Settings categories are fixed: users can hide/reorder items but cannot add/remove/move categories. Nested dynamic routes are not added to the sidebar. A page title can be overridden with `handle.seo` independently of the sidebar label. ([M1], [M2], [M3]) | Plugins contribute UI routes with the same route config; there is no separate menu registry. ([M1]) | Sidebar customisation is personal or team-wide; saving a team default needs `layout_configuration:update`. Labels come from the route config; the page title is a separate handle. Page permission is separate from layout metadata. ([M1], [M3]) | Low ceremony and single-file ownership. Membership is still route-local, and menu contexts are conventions (main vs settings). A new menu/placement becomes another route convention. ([M1]) |
| **Directus** | The module bar is explicit project data: `directus_settings.module_bar` lists modules, their order, enabled state and custom links. The bar renders the enabled registered modules, not a route table. ([D1], [D3]) | Settings is its own locked module; the bar has no groups. The avatar links to the user's `/users/:id` profile and sign-out; it is shell chrome, not a route flag. Hiding a module removes it from the bar but does not change permissions: a permitted user can still reach it by URL. ([D1], [D4]) | Modules are app-extension configs with routes, `hidden` and a `preRegisterCheck`; they appear disabled in project settings until enabled. ([D2], [D5]) | Hiding does not change access; the bar is a global project setting. Module/link names come from the module or custom-link configuration, and custom links pass through translation. There is no route-level nav permission. ([D1], [D3]) | Very clear operator-editable bar with separate access semantics. Cost: two layers — global module bar plus each module's own internal navigation — and extensions must be installed and enabled separately. ([D1], [D2]) |
| **Cal.com** | The primary sidebar is a hardcoded array in `Navigation.tsx`; the settings sidebar is a hardcoded `getTabs` array. Neither is generated from the route table; labels are i18n keys resolved with `t()`. ([C1], [C2]) | "My account" is an explicit settings group (`/settings/my-account`) with profile, general, calendars, etc., not route metadata. The settings shell filters groups/children explicitly by role and permissions (for example organization admin children and the admin group). There is no generic empty-group-pruning helper in this shell. ([C2], [C3]) | No plugin/nav registry exists in the inspected shell; adding a top-level nav item means changing the arrays in code. ([C1], [C2]) | Settings pages have named permissions (for example Developer → Webhooks, API keys); the shell maps permissions/role to tab visibility. Labels are translated keys. ([C2], [C3]) | Very explicit and easy to reason about, but each menu change is a deploy, and hrefs/labels are duplicated from routes. It does not provide operator-editable IA. ([C1], [C2]) |
| **PostHog** | Products come from a code catalog (`products.json`: path, category, icon, type, intents), not the route table. A server-saved per-user/project sidebar layout supplies defaults and customisation; the UI lets users star and reorder products. ([P1], [P2]) | Account settings is a separate settings surface under `/settings/user*`, not an entry in the product catalog. Personalisation chooses homepage/starred products; it is not route placement. Empty groups are not first-class nodes in the catalog/custom layout. ([P1], [P2], [P3]) | Products are code-owned catalog entries. Sidebar customisation is separate saved JSON (feature-flagged), not a route declaration. No plugin navigation API is present in the inspected layer. ([P1], [P2]) | UI customisation is read only when its feature flag is enabled and is scoped to user + project; resource access is enforced by PostHog RBAC separately. Product labels are catalog literals rather than route translations. ([P1], [P2], [P4]) | Separating catalog from personal layout scales menu experiments and personalisation, but adds persisted layout state and a feature-flagged read path. Adding a product still requires code. ([P1], [P2]) |
| **Grafana** | The backend builds an explicit nav tree in code: `NavLink` sections, IDs, children, sort weights, URLs and icons; permissions are checked while constructing it. Plugin pages join through `plugin.json` includes; admins can relocate apps/pages through config. ([G1], [G2], [G3], [G4]) | The profile is an explicit nav node with Profile, notification history and change-password children, surfaced through the user avatar menu. "New dashboard"/"Import" are `HideFromTabs` action nodes, not page flags. Empty admin, connections and drilldown sections are explicitly pruned after hooks run. ([G3], [G4], [G5]) | `includes` can add a page to the nav (`addToNav`), with `role`/`action`; app/page placement and sort weight are configurable by an administrator. Weight constants let extensions place relative to core items. ([G1], [G2], [G3]) | Nav nodes are gated with `hasAccess`; plugin includes use role and RBAC action. Labels live in nav nodes or plugin include metadata, not in the route. Empty cleanup happens after all permission/hook filters. ([G1], [G4]) | Strong model: explicit tree + plugin contributions + administrator overrides. Cost is layered composition (core tree, hooks, config, plugin includes) and ordering/pruning rules. ([G3], [G4]) |
| **GitLab** | The Admin area is a Ruby `Sidebars::Admin::Panel` with an explicit list of menus; each menu adds explicit items with titles, links and active routes. It is not derived from Rails routes. Admin is a separate top-right area. ([L1], [L3], [L6]) | Profile/preferences live under the avatar menu, not in admin nav. Menus/panels render only when they have renderable items; a menu renders when it has renderable items or a partial; a panel when it has renderable menus. Empty groups are therefore pruned. ([L2], [L4], [L5], [L7]) | Navigation is code-owned sidebar/menu classes; extension is Ruby class extension (`prepend_mod`), not a data/plugin API. ([L1], [L3]) | Each item's `render?` checks `can?` abilities; `BaseMenu` gates menus, and menu `serialize` only includes renderable items. Labels use translated strings (`s_`, `_`). ([L3], [L4], [L5]) | Best permission pruning and structure, but navigation changes are merge requests, not operator edits. Hrefs use route helpers, so they avoid raw path duplication. ([L1], [L3]) |
| **WordPress admin** | Menus are imperatively registered on `admin_menu` via `add_menu_page`/`add_submenu_page`. The slug creates the page URL; this is not automatic route-table derivation. ([W1], [W2], [W4]) | A page can be registered with no parent to keep it out of the menu while still reachable; the docs show `$parent_slug = null`. Profile/account and logout are hardcoded admin-bar nodes gated by capabilities. There is no empty-group pruning; a top-level menu gets its parent link inserted as the first submenu when needed. ([W2], [W3], [W5]) | The `admin_menu` hook plus `add_menu_page` is the extension point. Plugins pass menu title, page title, capability, slug, callback and icon. ([W1], [W4]) | The capability decides whether the menu is shown; the docs require the page callback to check that same capability independently. Menu title and page title are separate arguments; plugin examples pass translated strings. Admin-bar items call `current_user_can`. ([W1], [W3], [W4]) | Maximum extensibility and no central menu registry; correspondingly there is no operator governance, and labels/capabilities are duplicated at each registration. ([W1], [W4]) |
| **Django admin** | The admin index/sidebar comes from the `AdminSite` registry: `get_app_list` builds app/model groups from registered `ModelAdmin`s, sorted by verbose names, and filters by module/model permissions. There is no separate menu config. ([J1], [J4]) | Custom views added through `get_urls()` are routable but are not part of `get_app_list`/the nav. Apps with no permitted models are omitted because `_build_app_dict` skips them. Password/logout links are hardcoded in the header. ([J1], [J3], [J4]) | Extension is registering a `ModelAdmin` or a custom `AdminSite`; there is no menu registration API. Custom navigation requires templates or a third-party admin theme. ([J1], [J4]) | Permissions filter at app/model level (`has_module_permission`, `get_model_perms`) and therefore prune nav. Labels come from app/model `verbose_name` values and template `gettext`; custom views are public unless the author applies permission handling. ([J1], [J2], [J4]) | Zero-config for model CRUD, but arbitrary pages, profile placement and explicit empty groups are outside the derivation. Django is the bounded auto-derived exception. ([J1], [J4]) |
| **Strapi 5** | Plugins call `addMenuLink()` in `register()` for sidebar links and `addSettingsLink()` for settings sections/links. This is an explicit registration API, not a route table. ([S1]) | Profile is a static initials menu with profile/settings/logout. Settings sections are explicit objects; a section can exist independently of routes. The docs do not define route-derived empty-group pruning. ([S1], [S2]) | `addMenuLink` accepts `Component` (which registers the page route) or can be label-only; `position`, `exact`, `target`, `licenseOnly`, notifications and permissions are configurable. `addSettingsLink` creates or extends sections by id. ([S1]) | `permissions` on a menu link control only link visibility; the docs explicitly warn that a user with the URL can still access the page unless the page/server also checks. Labels use `intlLabel` id/defaultMessage and translation files. ([S1], [S2]) | Rich plugin authoring, but route and nav are registered together and menu permissions under-enforce the page unless duplicated. That coupling is the cautionary part to borrow selectively. ([S1]) |
| **Payload CMS** | Built-in nav is generated from collections/globals config; each has `group` and `hidden`. Custom root views do not automatically become nav entries; a custom `Nav` or `before/afterNavLinks` replaces/injects navigation. ([Y1], [Y3], [Y4]) | The account page is a built-in admin route (`/account`) configurable separately. Root components provide `settingsMenu`, logout and the ability to replace the entire Nav. `group: false` hides a link while keeping routes; `hidden` removes nav **and** routing. Groups are an attribute on entries, not first-class tree nodes. ([Y1], [Y2], [Y3]) | Plugins/config contribute collections, globals, custom components/views and root components. For full control, `admin.components.Nav` replaces the sidebar; `settingsMenu` injects into a gear popup. ([Y3], [Y4]) | `hidden` can be a function of the current user; collection access control is separate. `group` accepts a localization object. Custom views are public by default and must secure themselves. ([Y1], [Y4]) | Auto for CRUD, with `group`/`hidden` as leaf flags. Anything beyond CRUD requires replacing Nav, which is powerful but makes navigation non-standard. Good evidence that flags are a local convenience, not a scalable menu model. ([Y1], [Y3]) |

Sources: [M1] [Medusa UI routes](https://docs.medusajs.com/learn/fundamentals/admin/ui-routes.md) · [M2] [Medusa user guide](https://docs.medusajs.com/user-guide) · [M3] [Medusa layout configuration](https://docs.medusajs.com/user-guide/tips/layout-configurations) · [D1] [Directus Project Settings](https://directus.com/docs/configuration/project-settings.md) · [D2] [Directus ModuleConfig](https://github.com/directus/directus/blob/main/packages/types/src/extensions/modules.ts) · [D3] [Directus module bar](https://github.com/directus/directus/blob/main/app/src/views/private/components/module-bar.vue) · [D4] [Directus user menu](https://github.com/directus/directus/blob/main/app/src/views/private/components/module-bar-avatar.vue) · [D5] [Directus custom modules](https://directus.com/docs/guides/extensions/app-extensions/modules) · [C1] [Cal.com Navigation](https://github.com/calcom/cal.com/blob/main/apps/web/modules/shell/navigation/Navigation.tsx) · [C2] [Cal.com settings shell](<https://github.com/calcom/cal.com/blob/main/apps/web/app/(use-page-wrapper)/settings/(settings-layout)/SettingsLayoutAppDirClient.tsx>) · [C3] [Cal.com settings permissions](https://cal.com/docs/features/settings-page-permissions) · [P1] [PostHog products.json](https://github.com/PostHog/posthog/blob/master/frontend/src/products.json) · [P2] [PostHog sidebar customisation](https://github.com/PostHog/posthog/blob/master/products/ui_customization/frontend/sidebarCustomizationLogic.ts) · [P3] [PostHog account settings](https://posthog.com/docs/settings/account-settings) · [P4] [PostHog role-based access](https://posthog.com/docs/settings/role-based-access) · [G1] [Grafana plugin.json](https://grafana.com/developers/plugin-tools/reference/plugin-json) · [G2] [Grafana navigation placement](https://grafana.com/docs/grafana/latest/administration/plugin-management/customize-nav-bar/) · [G3] [Grafana navtree models](https://github.com/grafana/grafana/blob/main/pkg/services/navtree/models.go) · [G4] [Grafana navtree service](https://github.com/grafana/grafana/blob/main/pkg/services/navtree/navtreeimpl/navtree.go) · [G5] [Grafana user preferences](https://grafana.com/docs/grafana/latest/administration/user-management/user-preferences/) · [L1] [GitLab Admin panel](https://gitlab.com/gitlab-org/gitlab/-/blob/master/lib/sidebars/admin/panel.rb) · [L2] [GitLab BaseMenu](https://gitlab.com/gitlab-org/gitlab/-/blob/master/lib/sidebars/admin/base_menu.rb) · [L3] [GitLab AdminOverviewMenu](https://gitlab.com/gitlab-org/gitlab/-/blob/master/lib/sidebars/admin/menus/admin_overview_menu.rb) · [L4] [GitLab Sidebars::Panel](https://gitlab.com/gitlab-org/gitlab/-/blob/master/lib/sidebars/panel.rb) · [L5] [GitLab Sidebars::Menu](https://gitlab.com/gitlab-org/gitlab/-/blob/master/lib/sidebars/menu.rb) · [L6] [GitLab Admin area](https://docs.gitlab.com/administration/admin_area/) · [L7] [GitLab user profile](https://docs.gitlab.com/user/profile/) · [W1] [WordPress add_menu_page](https://developer.wordpress.org/reference/functions/add_menu_page/) · [W2] [WordPress add_submenu_page](https://developer.wordpress.org/reference/functions/add_submenu_page/) · [W3] [WordPress admin bar My Account](https://github.com/WordPress/wordpress-develop/blob/trunk/src/wp-includes/admin-bar.php) · [W4] [WordPress admin_menu hook](https://developer.wordpress.org/reference/hooks/admin_menu/) · [W5] [WordPress admin menu source](https://github.com/WordPress/wordpress-develop/blob/trunk/src/wp-admin/includes/plugin.php) · [J1] [Django AdminSite](https://github.com/django/django/blob/main/django/contrib/admin/sites.py) · [J2] [Django app list template](https://github.com/django/django/blob/main/django/contrib/admin/templates/admin/app_list.html) · [J3] [Django admin base template](https://github.com/django/django/blob/main/django/contrib/admin/templates/admin/base.html) · [J4] [Django admin docs](https://docs.djangoproject.com/en/6.1/ref/contrib/admin/) · [S1] [Strapi navigation API](https://docs.strapi.io/cms/plugins-development/admin-navigation-settings) · [S2] [Strapi admin panel](https://docs.strapi.io/cms/features/admin-panel) · [Y1] [Payload collections](https://payloadcms.com/docs/configuration/collections) · [Y2] [Payload admin overview](https://payloadcms.com/docs/admin/overview) · [Y3] [Payload root components](https://payloadcms.com/docs/custom-components/root-components) · [Y4] [Payload custom views](https://payloadcms.com/docs/custom-components/custom-views).

### Cross-cutting reading

1. **Explicit navigation is the dominant mature pattern, but not a monolith.** Directus resolves an
   operator-editable bar from project data ([D1]); Grafana and GitLab materialise explicit code trees
   ([G4], [L1]); WordPress and Strapi expose registration APIs ([W1], [S1]); Medusa and Payload
   auto-derive only the bounded page/CRUD portion and require a custom nav for anything else
   ([M1], [Y1], [Y3]).
2. **Profile/account is shell chrome or a separate settings context, not a route placement predicate.**
   WordPress and GitLab put it in the avatar/admin bar, Strapi in initials, Directus in the module-bar
   avatar, Grafana as a profile node, and Medusa/Cal.com in a settings context. Noname's
   `profileMenu` flag has no direct peer in these models ([W3], [L7], [S2], [D4], [G4], [M2], [C2]).
3. **Deep links survive hiding everywhere.** Directus says hiding does not change permissions and the
   URL stays reachable; WordPress supports a page registered without a menu parent; Payload's
   `group: false` keeps routes while `hidden` goes further and removes routing. Hiding is a menu
   decision; it is not access control ([D1], [W2], [Y1]).
4. **Empty groups are not universal, but the mature tree models prune them.** Grafana prunes empty
   admin/connections/drilldown sections after hooks; GitLab's menu/panel `render?` requires renderable
   children; Django omits apps with no permitted models. Fixed-group products (Directus, Cal.com,
   Medusa settings) leave empty categories to the owning shell ([G3], [L4], [L5], [J1], [D1], [C2],
   [M3]).
5. **Menu permissions must not become the page's only permission gate.** WordPress requires the callback
   to check the capability too; Strapi explicitly warns that menu-link permissions do not protect the
   page. Grafana gates nodes with RBAC, but its route/proxy action remains the page's authority
   ([W1], [S1], [G1], [G4]).
6. **Localization belongs to the label owner.** Strapi uses `intlLabel` ids/translations, Cal.com uses
   i18n keys, GitLab uses `s_`/`_`, Django derives app/model verbose-name translations. The route is not
   a translation table ([S1], [C1], [L3], [J1]).

## Recommended Noname model: named menu documents over route IDs

**Recommendation: a platform-owned, versioned navigation document with named menus whose nodes
reference route documents by stable ID.** Routes remain the single source for page resolution, panel
binding, path, title, surface, permissions, extension requirements and system ownership. Navigation
becomes an explicit, many-to-many relation: zero or more menu entries per route, each entry in one named
menu.

This is not "routes are the single source of everything". It keeps the useful part — a page has one
definition and one resolution path — and refuses the part that does not scale: encoding menu membership
as route fields. A route ID reference means moving a URL never breaks a menu, and a route can appear in
the sidebar, profile menu or a future settings/command menu without duplicating the page.

### Proposed shape

```ts
// Route: the page definition. No nav/profileMenu/section/order/icon flags.
{
  id, path, title, panelRef, surface,
  requiredPermissions, requiredAnyPermissions, requiredExtension, system
}

// Navigation: explicit menus. Array order is render order.
{
  menus: {
    sidebar: [
      { id: "primary", kind: "group", label: null, children: [
        { id: "dashboard", kind: "link", routeId, icon? },
        { id: "routes", kind: "link", routeId, icon? }
      ] },
      { id: "settings", kind: "group", label: "Settings", children: [...] }
    ],
    profile: [
      { id: "account", kind: "link", routeId, label? }
    ]
  }
}
```

Rules that make it a model, not another bag of flags:

- **Named menus are data.** `sidebar` and `profile` are menu ids initially; a later `settings` or
  `command` menu is added to the document, not a new enum value or route field. Profile is simply the
  `profile` menu, never a boolean.
- **Node identity is stable.** Group and link nodes have stable ids (seed keys in seed data, document
  ids at runtime). Labels/localization and later personal/team layout overrides key off these ids.
- **Link nodes reference concrete route ids only.** Dynamic routes cannot be links, replacing the
  current implicit `path`-contains-`:` rule. A route with no link is intentionally hidden and remains
  fully resolvable by URL.
- **Groups are explicit nodes.** A group can be created before its children and labelled independently
  of any route. An unlabelled primary group is `label: null`, not "the first section by order". A group
  with no visible children is valid in the draft and pruned in projection.
- **Labels have one default.** A link's label uses the route title unless the node overrides it; groups
  carry their own labels. Route titles remain page/copy data. Label packs target route seed keys and
  navigation node ids; the server applies them after projection, so a removed route or empty group
  cannot be resurrected by a pack. This preserves the current post-projection localization invariant
  ([7]).
- **The manifest carries both projections.** The server filters routes exactly as today (surface,
  permission, extension, omitted if its projected panel disappears) ([5]); it then filters every menu to
  route ids still present, recursively removes empty groups, and returns the menus. The `profile` menu
  may contain both tenant and platform account routes; each caller receives the one its route
  projection allows. The old `profileMenu` search and its `orgType` side effect disappear.
- **Active highlighting is derived, not flagged.** Exact menu link → route id; otherwise a link whose
  route path is the longest prefix of the concrete URL; otherwise a link with the same panel. This
  replaces the current `nav !== false`/[`profileMenu`] logic ([2]) without storing a navigation field on
  the detail route.
- **Permissions are never duplicated on menu nodes.** A link appears only if its route is in the
  already-projected route set. Route permissions (including OR rules and `requiredExtension`) remain
  the single authority; there is no menu-level permission that could show a link to an inaccessible
  page. This is the property Strapi's documentation warns about and WordPress asks authors to enforce
  manually ([S1], [W1]).
- **Extensions claim menu membership separately from the route/panel.** An extension contributes its
  page/route definition and, separately, one or more menu entries (menu id, parent group id, order,
  optional label). A missing group or route id fails composition, as current extension group references
  do ([3]). Uninstalling an extension removes its routes; its entries then disappear and groups prune.
  Extension route permission remains the only permission. This replaces the duplicated
  panel `nav` block and seeded route nav fields ([3], [4]).
- **Anti-lockout moves out of `nav` flags into navigation validation.** System routes can still be
  individually hidden (for example an account page in a profile menu), but publishing a navigation
  document must leave at least one projected operator-visible menu entry and the route-manager entry
  reachable through a menu. That preserves the existing recovery invariant without locking a system
  route's sidebar bit.
- **Publishing invariants are explicit.** A navigation document cannot reference unpublished or missing
  route ids; archiving a referenced route requires removing its link(s) or is rejected. This is the same
  class of invariant the manifest already enforces for dangling panels ([5]), applied to the relation.

The immediate operator UI consequence is a split, not a new per-route dialog: the Admin pages editor
keeps path/title/panel/permissions, and a Navigation editor arranges named menu trees, choosing routes
from the published route list. A route not present in a menu is shown as "not in navigation" as a
derived state, not stored as a flag. The current routes/panels definition can be replaced in place;
pre-production environments are reset and re-seeded, with no backfill or compatibility layer.

### Alternatives, cost, blast radius and rollback

| Option | Cost | Blast radius | Rollback | OSS precedent | Verdict |
|---|---|---|---|---|---|
| **A. Keep route fields; add a `placement` enum or more booleans** | **S** — one contract/seed/editor field plus projection branches | Route contract, seeds, manifest projection, route editor, profile lookup; every future menu touches the route contract | Revert code; re-seed fields | Medusa route config; Grafana page `addToNav`; Payload `group`/`hidden` ([M1], [G1], [Y1]) | **Rejected by the owner and not a long-term shape.** It is the current problem renamed: membership stays negative/default-visible, a route cannot be in multiple menus, and groups remain derived strings. |
| **B. Separate navigation documents referencing route ids (recommended)** | **M–L** — nav contract/storage/seed, menu editor, projection, validation, extension contributions, label-pack keys and tests | Admin registry contract, seeds, manifest schema/projection, shell and top bar, route manager (split editor), extension contributions, label packs; no page path/panel/permission changes intended | Revert code and reset/re-seed; navigation documents are additive seed data with no live consumers outside the app. Pre-production, so no backfill | Directus `module_bar`; Grafana navtree; GitLab sidebar classes; WordPress menus; PostHog saved sidebar layouts ([D1], [G3], [L1], [W1], [P2]) | **Recommended.** Explicit menu tree, route-id references, multi-menu membership, no per-route placement flags, natural extension and profile handling. Highest upfront cost, but the first model that absorbs the next menu without changing routes. |
| **C. Code-owned navigation manifest / extension decorators** | **M** — code declarations, composition and per-menu registration API | Manifest projection, shell, seeds, extension API; no operator navigation editor | Revert code; no stored navigation data | GitLab sidebar classes; Cal.com arrays; Strapi `addMenuLink`; Grafana core tree ([L1], [C1], [S1], [G4]) | **Not recommended here.** Simplest deployment story and good for code-owned products, but it makes menu changes deploys, gives up the operator-editable IA that the route/panel registry already provides, and does not naturally model per-tenant/platform composition. |
| **D. Auto-derive menus from route hierarchy/registry** | **S** — derive from parent path or object registry; no menu editor | Manifest/shell; no new stored document | Revert code | Django `AdminSite.get_app_list` ([J1]) | **Rejected.** It only works while every page is a uniform registry object. It cannot express a profile menu, an intentionally empty group, a hidden detail route or a route that belongs to two menus without exceptions/flags — the exact cases that pushed this investigation. |

A variant worth naming but not recommending: menu nodes storing **URL strings** instead of route ids
(Directus custom links, WordPress slugs). It is easy to add an arbitrary link, but it duplicates the
route's path and breaks on a route move; it also cannot inherit route permission/extension projection.
The recommended shape deliberately uses route ids, not paths.

## Recommendation summary

Adopt **Option B**. Keep routes as the single page/resolution/permission source; add a separate
navigation document whose named menus hold trees of stable group/link nodes and whose links point at
route ids. Make `sidebar` and `profile` menu ids, not route flags. Let route projection determine what
can appear, recursively prune empty groups after projection, localize labels through stable node/route
keys, and have extensions contribute menu entries separately from their route/panel definitions.

This matches the mature model in Directus/Grafana/GitLab/WordPress far better than a new placement enum:
the menu is an explicit tree over pages, while the route remains a page. It costs more than another
flag and needs a real navigation editor plus publish validation; that cost buys the end of special
cases for account menus, empty groups, multiple menus, extension navigation and future personalisation.

## Sources

Primary-source links are inline in the table and repeated by key above. Repo references for the
current shape:

1. Route data contract — [platform-admin.ts](../../packages/contracts/src/platform-admin.ts#L265-L302).
2. Manifest/sidebar projection — [admin-manifest.ts](../../packages/client/src/platform/admin-manifest.ts#L341-L418).
3. Extension nav declaration — [admin-panels.ts](../../packages/extensions/src/admin-panels.ts#L38-L61).
4. Seeded route shape — [admin-registry-seed-data.ts](../../packages/seeding/src/profiles/platform/admin-registry-seed-data.ts#L78-L95).
5. Manifest projection — [service.ts](../../packages/server/src/domains/platform-admin/service.ts#L1273-L1306).
6. Profile-menu decision — [ADMIN-ROUTE-PROFILE-MENU.md](ADMIN-ROUTE-PROFILE-MENU.md).
7. Post-projection language merge — [admin-language.ts](../../packages/server/src/domains/platform-admin/admin-language.ts#L504-L531).

**Decision status:** recommendation for the owner. No implementation started.
