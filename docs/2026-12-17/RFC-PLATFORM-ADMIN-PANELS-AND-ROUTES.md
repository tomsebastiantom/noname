# RFC — Platform-owned admin panels and routes

**Status:** **Approved by owner on 2026-12-17; implemented and live-verified on the
remote-k3s-backed stack. Closure evidence: [PLATFORM-ADMIN-CLOSURE.md](./PLATFORM-ADMIN-CLOSURE.md).** The approval
includes the separate platform-owned admin panel/route document family, platform-only
permissions, tenant-content editing excluded from v1, manual Add tenant in platform admin,
and manager UI for admin panels/routes.
**Baseline:** `main @ 765f5fd7`, reviewed 2026-12-17 on the remote k3s-backed stack.
**Related:** [Evaluation — content surfaces](../2026-12-16/EVALUATION-CONTENT-SURFACES.md),
[RFC — API pagination](../2026-12-16/RFC-API-PAGINATION.md),
[Live E2E runbook](../2026-12-16/LIVE-VERIFICATION-E2E.md),
[Remote infrastructure](../2026-12-17/REMOTE-K3S-INFRA.md).

## 1. Owner direction

Admin panels and admin routes must stop being a separate hardcoded product catalogue. They are
platform-owned configuration, managed by the platform operator like tenant management.

- Move admin panel definitions and admin routes into documents with the same draft, publish,
  pagination, validation and audit expectations as other managed records.
- Keep platform ownership and platform-only write access. Tenant admins must never edit admin
  panels, admin routes, or the tenant-wide capabilities behind them.
- **Manual tenant creation is in scope for the platform admin v1:** the operator console
  exposes an Add tenant path (existing `POST /api/platform/tenants` contract/action) for
  assisted or exceptional onboarding, alongside the public tenant self-service `/signup`
  flow. Both produce the same provisioning records. Tenant admins never see the tenant
  directory or Add tenant control; they exist only in the platform surface.
- No dual read/write mode, no old route fallback, no compatibility aliases. This is a
  pre-release direct replacement.
- The only code that stays outside the data model is the small set of infrastructure needed
  to authenticate, boot and render the admin shell. The exact minimum is a decision in §8.
- **Out of scope for v1:** platform operators must not edit, create or browse tenant content.
  Do not duplicate tenant Content/Routes/Layouts/Forms/Workflows CRUD screens in the platform
  console. Any future support-access view or cross-tenant content operation needs a separate
  approved RFC, explicit tenant/support authorization, and an audit design.
- This RFC changes no code. The platform-operator login problem in §2 is an existing blocker,
  not part of this proposal.

## 2. What exists today — audit

### 2.1 Routes and navigation are code

- `packages/layout-defaults/src/index.ts` contains the static `LAYOUT_CATALOGUE` and the
  `PLATFORM_CATALOGUE` subset. A panel's path is declared beside its spec and surface
  (`/admin/routes` → `admin_routes`, `/admin/platform` → `admin_platform`, and so on).
- `packages/client/src/platform-routes.ts` derives `ROUTE_TABLE` from that catalogue.
  `matchRoute` resolves a URL to a layout template in the browser; the edge schema endpoint
  receives that template name.
- Admin navigation is also static: `packages/layout-defaults/src/labels.ts` owns the nav
  groups/hrefs and the server projects those items by permission. Moving one item or adding
  a panel today requires editing these files, tests, build and deployment.
- The page bodies are static JSON-render specs in `layout-defaults/src/specs.ts`. Complex
  actions and UI components are registered in code; those are capabilities, not route data.
- Tenant-facing public routes already follow the data model in `documents` type `route`.
  Admin panels do not use that model.

### 2.2 Platform access is already enforced

- `requirePlatformOperator` (`packages/server/src/kernel/auth/http/platform-guard.ts`) checks:
  the configured platform org, that the request org is that platform org, a valid user token,
  and a server-resolved `platform_operator` grant on the platform project.
- Every tenant registry/provisioning endpoint uses it, as do platform audit, schedules,
  credential reconcile and the cross-tenant release paths.
- Live check with the tenant admin (`admin@zitadel.localhost`) on the remote stack:
  `GET /api/platform/tenants?limit=1` returned **403 Forbidden**; `/admin/platform` rendered
  **“This panel is not available”**; no Platform nav item was shown. Focused platform guard
  and tenant-directory tests passed **12/12**.
- Platform-only permissions (releases across tenants, eval record writes/reads, cross-org
  audit) are excluded from tenant-grantable permissions. Normal tenant admins cannot be
  granted them.
- One naming trap: `tenant:manage` is a tenant-grantable permission for a store's own
  configuration (domain, audiences, preview, settings). It does **not** grant adding
  tenants. Platform tenant creation is guarded by the role, not by that permission.

### 2.3 Human platform login exists, but the browser UI does not boot

The human operator path is configured and works at the API:

- `pnpm init:platform-accounts` creates the platform org/project data, service accounts,
  the human `operator@noname.localhost` (or `PLATFORM_OPERATOR_EMAIL`) with
  `platform_operator`, and the platform host (`noname-platform.localhost` by default).
- Live evidence: human login at `http://noname-platform.localhost:5173` → API login **200**;
  `GET /api/platform/tenants?limit=1` with that token **200**.
- But opening `http://noname-platform.localhost:5173/admin` redirects to login, accepts the
  credentials (POST **200**), then returns to `/admin` and stays on **“Loading…”** for 60s.
  Direct `/admin/platform` does the same. The browser network log after the redirect shows
  only `GET /api/tenants/resolve/noname-platform`; no `/api/auth/noname-platform/session`
  or edge schema request follows.
- Code-level cause candidates:
  1. The hardcoded `/admin` path maps to `admin_home`, whose catalogue surfaces are
     `["tenant"]` only. There is no platform home route in the static catalogue.
  2. Even the one platform-only panel (`/admin/platform`) stalls, so there is a second
     boot-path issue in the platform-org browser flow that needs a focused diagnosis before
     the data-driven refactor. The server/API operator path itself works.

This means the current admin delivery is **not usable by a human platform operator in the
browser**, even though tenant-admin screens and platform APIs work. Fixing this boot path is
a prerequisite to testing the platform manager UI.

## 3. Short answer

Use a dedicated **platform control-plane document family**, not the tenant public route
family:

- **`admin_panel`** documents: the rendered panel (validated JSON-render spec or a named
  registered panel capability) plus optional admin-only content references.
- **`admin_route`** documents: an admin URL pattern, panel reference, navigation group/order,
  title, and declared permission requirement. All are platform-owned records in the platform
  org.
- A new `/api/platform/admin/...` administration API and manager panel are available only
  through the platform-operator guard plus a new platform-only permission.
- The client obtains the admin route manifest from the server for the signed-in org. It no
  longer imports a static admin path/nav table. A missing or invalid manifest is an explicit
  error, never a silent fallback to a code list.
- Tenant admins receive a permission-filtered, read-only projection of **tenant-surface**
  admin routes/panels only. Platform-surface route and panel records are never included in
  their manifest, not even as read-only metadata. Tenant admins cannot create or change any
  admin route/panel, and they are not told the paths or names of platform-only admin pages.

The **one hardcoding exception** is the bootstrap/auth protocol: login, OIDC callback,
session/logout, the manifest endpoint itself and the renderer/component/action registry.
Those are infrastructure, not editable pages. Everything an operator navigates to in the
admin panel is a platform-owned document.

## 4. Design options

### A. Keep code routes, add only DB-controlled visibility/order — reject

Store enable flags/order for static entries in a settings document and keep URL/panel
definitions in `layout-defaults`. This is smaller, but a new admin page still requires a
build, and operators cannot rename/move/remove a route. It does not meet the request and
leaves two sources of truth.

### B. Reuse tenant `route` and tenant `layout` documents for admin pages — reject

Put admin routes into the existing `route` family, scoped to a platform org, with existing
`layout` documents as panels.

This is attractive because both families already have draft/publish, cursor paging and
document history. It is rejected because:

- the public route resolver is a storefront concept (`path + locale → layout + optional
  content`); admin paths have no locale and require an authenticated, permission-bound
  shell;
- the tenant document APIs and write checks assume tenant content ownership; mixing
  platform admin records into them increases the chance a tenant admin or public resolver
  reads/modifies the wrong family;
- a layout document's `contentRef` is storefront content binding, not the admin panel's
  command/field model;
- clearing a tenant's layouts, re-seeding storefront content or tenant deletion must never
  affect the platform admin UI.

### C. Separate platform control-plane documents and APIs — **recommended**

Add platform-owned reserved document types in the shared store (no separate database needed):

```text
admin_panel
  data: {
    label, description, renderMode, spec / panelKey,
    contentRefs?  // platform-scoped admin content only
  }

admin_route
  data: {
    path: "/admin/..."
    panelRef: admin_panel document id
    label, navGroup, navOrder, icon?
    requiredPermissions: PermissionKey[]   // declared requirement, never a grant
    surface: "platform" | "tenant" | "both"
    system?: false
  }
```

Both are scoped to the platform organization and written only by the platform admin API.
They reuse the shared document store's revision/draft/publish/version/audit and cursor
listing. The admin route manifest is computed server-side from published records and the
caller's effective permissions. Path patterns may declare typed parameters for detail pages
(for example `/admin/workflows/:workflowId`); they are validated against a small router
grammar, not evaluated as code.

Advantages:

- clean ownership and a separate resolver from the storefront;
- testable path/panel/permission model without overloading tenant content;
- one store, backups, transactions and versioning;
- platform operator can add/move/rename/reorder panels without code where the panel uses
  existing renderer/catalog/action capabilities;
- no security coupling: a route record declares a permission but never grants it.

Cost: new document types, APIs, client route loader and manager panel (one implementation
wave). This is the intended investment.

### D. One generic "route with surface" table for tenant and platform — reject

A single doc/type with `ownerScope`/`surface` fields and one resolver. It reduces schema
count but makes tenant/public and platform/admin writes share validation and API paths.
The failure mode is a filter mistake exposing platform routes to a tenant or letting a
tenant route edit affect platform config. Separation at the family + API boundary is safer
and matches the evaluation's "distinct type names for distinct document families" rule.

## 5. Recommended permission model

Do not put role grants in route documents. ZITADEL remains the authority for identity and
role assignment. Add platform-only permission keys when the manager is built:

```text
platform:admin_routes_manage   create/edit/publish admin panels and routes
platform:tenants_manage        create/manage tenant lifecycle
platform:admin_content_manage  platform-only content used by admin panels
platform:release_manage        existing cross-tenant release operations
```

For the first cut, routes may require `platform:admin_routes_manage` in addition to the
existing `platform_operator` role guard. The keys must be in `PLATFORM_ONLY_PERMISSIONS`
(not tenant-grantable), assigned on the platform project/organization. A human and a
service account with the same platform-scoped role/permission behave identically.

Enforcement points:

1. **Manifest** — server filters route/panel records by caller org type + effective
   permissions; tenant admins never receive platform-surface records.
2. **Schema/render fetch** — server re-checks the requested route/panel exists, is
   published, is bound to the caller's surface, and its declared permissions match. A
   guessed URL cannot bypass a missing nav item.
3. **Actions** — every domain API keeps its existing permission guard. Creating a route
   record does not confer its permission.
4. **Write API** — platform-only guard plus the new permission; tenant admin receives 403
   for list, read and write of platform admin records.
5. **Recovery/anti-lockout** — login, logout, OIDC callback and the route manager itself are
   reserved system routes. The manager cannot archive/delete the last route-manager entry
   or hide all platform navigation.

An unauthenticated visit to an admin URL redirects to sign-in as today. A signed-in tenant
admin who guesses a platform-only URL receives the same generic “panel not available”
response as any other unavailable panel; the API returns 403/404 without revealing whether
the platform route exists. Platform surfaces are never exposed for “discoverability”.

Resolve the existing naming ambiguity: keep `tenant:manage` as a tenant-owned settings
permission but never use that name for platform tenant provisioning. Consider a future
rename to `tenant:configure` in a separate breaking change; do not widen its meaning.

## 6. Admin-only content and tenant-specific views

- Platform admin content/types live in the platform organization only and never appear in
  any tenant's Content entries list. The existing tenant Content workspace remains
  tenant-scoped.
- An admin panel may reference a platform-owned content entry for help copy, announcements
  or configuration. It must not read tenant content directly unless an authenticated
  platform API explicitly authorizes it.
- Tenant-specific customization of admin navigation should not create tenant-owned platform
  routes. V1 recommendation: platform operators manage the shared admin panel/route set;
  tenant admins only get visibility by permission and their own scoped content.
- If per-tenant admin extensions are needed later, model them as a separate tenant-scoped
  extension/panel document that can select only whitelisted capabilities and can never
  grant permissions. Do not let a tenant document mark itself `platform`.

## 7. No-hardcoded / no-fallback migration

Implementation phases after this RFC is approved:

1. **Fix the existing human platform browser boot** (`/admin` and `/admin/platform`) and
   add a live test; the platform API works but the admin UI is unusable today.
2. Add the reserved `admin_panel`/`admin_route` types, validation, versioned publish,
   cursor list, manifest endpoint and platform-only manager API/UI.
3. Seed every current admin page and its nav entry as platform records (IDs deterministic
   by route key). Include `admin_routes` itself and a platform home route.
4. Switch the client router and nav to the signed-in caller's manifest. Delete the static
   admin entries from `LAYOUT_CATALOGUE`/`ROUTE_TABLE`, nav label/path constants and tests.
   Do not keep a code fallback. If the manifest cannot be loaded or has no matching route,
   show an explicit unavailable/error state.
5. Remove old fixed `/admin/platform` code route only after the record is proven live; seed
   it in the same direct cutover, not as a compatibility read.
6. Keep only bootstrap protocols and the renderer/component/action registry in code.
   Platform operators may change which registered capability is routed where, but cannot
   inject executable code.
7. Verify with: platform operator login/browser walk; tenant-admin 403 and no platform nav;
   route create/move/rename/publish reflected after reload; missing manifest no fallback;
   missing permission hides nav **and** direct URL/API access; no-storefront-route mixing;
   and existing full suite/build/typecheck.

## 8. Decisions requested

1. Approve the separate platform-owned `admin_panel`/`admin_route` document family (option C)
   rather than reusing tenant public `route`/`layout`.
2. Approve platform-only permission keys (`platform:admin_routes_manage`, etc.) in addition
   to `platform_operator`; keep role grants in ZITADEL, never in documents.
3. Confirm that login/OIDC/logout/session protocol and renderer/component/action registry
   stay in code as bootstrap, while every navigable admin page and its route come from
   platform documents. If "no hardcoding" is meant to include login itself, choose that
   explicitly; it introduces a bootstrap circularity that needs a reserved signed-out
   manifest.
4. Confirm v1 does **not** let tenant admins create or modify admin routes/panels; they only
   see the permission-filtered tenant projection. Any future tenant extension is a separate
   type and never `platform`.
5. Confirm `admin_panel` may use registered JSON-render components/actions only; new React
   behavior still needs code, while adding/moving panels using existing capabilities needs
   no code.

## 9. Prior art — primary sources

- **Payload CMS — Admin Panel.** The admin is dynamically generated from configuration; it
  offers role-based access control and an `admin.user` restriction so only users in the
  designated admin collection can enter `/admin`; access control is also applied to admin
  features. This supports separating the operator/admin identity from tenant users and
  treating admin access as a distinct authorization surface.
  <https://payloadcms.com/docs/admin/overview>
- **Directus — Extensions / App Extensions.** Modules are the top-level areas of Data Studio,
  loaded at their own routes and extensible; extensions can contribute new modules. This
  supports a data/extension model for admin navigation rather than one fixed menu, provided
  the extension boundary is permissioned.
  <https://directus.io/docs/guides/extensions/overview>
- **Django admin — `AdminSite` and `ModelAdmin`.** Custom admin sites are supported;
  `ModelAdmin.get_urls()` extends a model admin's URLconf, and Django documents wrapping
  custom views with `AdminSite.admin_view()` and permission predicates such as
  `has_view_permission()`. This is the useful warning from prior art: every custom route
  must be wrapped in authorization, not just hidden from navigation.
  <https://docs.djangoproject.com/en/5.2/ref/contrib/admin/>
- **Medusa — Admin customizations.** The admin is customized by adding new sections with
  Widgets and new pages with UI Routes. That supports making pages/routes extensible by
  registered capabilities while keeping the page code itself in the application/plugin.
  <https://docs.medusajs.com/learn/fundamentals/admin>

These systems differ in whether route registration is code-hosted extensibility or
runtime data. None treats route visibility as authorization. Noname should take the
data-driven route/manifest part while retaining server-side role/permission enforcement
and versioned platform ownership.

## 10. Recommendation

Approve **Option C** and a one-time platform-admin bootstrap fix first. Keep the admin
route/panel definitions and platform-only admin content as reserved, platform-scoped
documents; resolve navigation and page rendering from a permission-filtered server
manifest; enforce the platform operator identity and platform-only permissions on every
read and write; remove the static admin catalogue and all fallback routes after the clean
cutover. This gives platform operators runtime control without giving tenant admins any
platform authority and without weakening the existing server-side checks.

No implementation is performed by this RFC.

## 11. Platform-operator job inventory and tenant self-service

The investigation should start from **tenant lifecycle and cross-tenant risk**, not from
copying tenant admin screens into a platform console. A platform screen is justified when a
tenant cannot or must not do the job for itself.

### 11.1 What tenants already self-manage

- **Acquisition:** the public `/signup` platform surface exists for a person with no tenant:
  request → email verification → provisioning progress → ready. Its APIs are
  `POST /api/signup`, `/verify`, `/status`, `/retry` and `GET /slug`. It is the intended
  self-serve tenant-creation path, not an operator-only feature. It still needs a live
  end-to-end exercise with email delivery and provisioning in the target environment.
- **Normal store administration:** tenant admins (and delegated staff by permission)
  manage content, routes, layouts, forms, workflows, orders, auth settings, site domain,
  integrations, team members, content access, agents, audiences, analytics, flags, replay
  and traces. Platform operators should not duplicate those daily tenant workflows.
- **Tenant-level configuration:** tenant settings and `tenant:manage` govern a store's own
  domain, audiences, preview and similar settings. This is different from platform tenant
  lifecycle management (§2.2).

### 11.2 What platform operators can do today

Existing operator APIs cover the non-delegable control plane:

- tenant directory and per-tenant detail, provisioning state, health verdict and verdict
  acknowledgement, history, invite;
- create tenant directly, backfill pre-existing tenants, rollback a tenant, offboard and
  purge (destructive lifecycle operations);
- tenant site-domain override;
- cross-tenant release rollout;
- platform-wide schedules, platform audit and credential reconcile;
- human/service-account access guarded by `platform_operator`.

These are the right kind of platform powers: they cross the tenant boundary or repair the
tenant lifecycle. The browser console for a human operator is currently broken (§2.3);
the APIs work.

### 11.3 Useful next operator capabilities

Candidate capability map (design candidates only; no code or API is added by this list):

| Candidate | Operator job | Why the tenant cannot do it | Notes / existing base |
|---|---|---|---|
| Tenant onboarding cockpit | See signup requests and their verification/provisioning state; resend verification/invite; retry stalled provisioning; cancel a pending claim | Signup status currently belongs to a one-tab bearer; one tenant cannot see or repair another tenant's onboarding | Build on existing signup/provisioning records; never expose the signup bearer or password |
| Tenant lifecycle with dry-run | Suspend/offboard/rollback/purge with an affected-resources preview, typed confirmation, job progress and history | Only the platform crosses tenant boundaries; purge is destructive | Existing rollback/purge/rollback APIs and history exist; add safe preview and explicit status transitions before more buttons |
| Tenant health and support overview | Provisioning, domain resolution, enabled extensions/integration health, storage/queue warnings, last platform errors | Tenant sees only its own site; needs cross-tenant aggregate metadata for incident response | Metadata/health only, never customer content or credentials; every view audited |
| Plan, entitlement and quota management | Set plan/limits and enable or disable platform entitlements per tenant, with effective-state explanation | Tenant admins cannot decide their commercial plan or cross-tenant capacity | `tenant_directory.plan` exists as a field but do not assume enforcement exists; first check the entitlement/quota domains before exposing controls |
| Global defaults and template rollout | Publish a tenant-facing content-type, layout, feature flag or admin theme to a set of tenants with per-tenant override/rollback | The template is platform-owned and shared across tenants | Reuse release-wave/preview mechanics; do not silently overwrite tenant-authored documents |
| Admin announcements/help content | Maintain platform-owned notices, links and help copy shown in admin panels | It is platform content visible across tenants; not tenant content | Fits the `admin_panel`/platform admin content model in §6 |
| Scoped support access | Time-limited, audited support view for one tenant when necessary | Tenant support may require seeing tenant-specific state | High risk; start with read-only metadata/health. Full impersonation or content access needs a separate RFC, explicit consent/approval, visible banner and complete audit |
| Credential reconciliation | Review recorded vs live platform grants, apply recorded changes, explain stale/unrecorded grants | Tenant users cannot manage platform ZITADEL grants | Existing guarded APIs; present page status and operator identity, never grant values in URLs |

Not recommended as v1 platform features:

- duplicating tenant content editors, forms, workflows or team UIs in the platform console;
- allowing platform operators to edit, create or browse customer content (explicitly out of
  scope for now; revisit only in a separate support-access RFC);
- unrestricted impersonation without a separate approval/audit design;
- letting tenant admins configure platform routes or permissions (already rejected in §5–6).

### 11.4 How to investigate each candidate

Use the same evidence-first method as the pagination RFC:

1. Walk the tenant lifecycle (`prospect → signup → verify → provisioning → ready → healthy →
   plan change/suspend → offboard/purge`) and name the actor at each step.
2. Inventory the current operator route table and UI: `packages/contracts/src/platform.ts`,
   tenant lifecycle contracts, platform actions and `admin_platform` spec. Mark each job as
   working, missing, or unsafe.
3. Check the tenant-side equivalent in the same pass. If a tenant can already do the job,
   do not duplicate it; if only a platform operator may do it, name the permission and
   server check it needs.
4. For each candidate record: value, authority boundary, sensitivity, existing API/store,
   audit requirement, destructive blast radius, and whether self-service already covers
   it. Test the core with the existing unit/route suites before proposing UI.
5. Prefer **least privilege**: platform operators see aggregate/operational metadata by
   default; tenant content, secrets and user sessions require a separately approved
   support-access design.
6. Do not add a platform capability just to fill a menu. The first implementation wave
   should be the admin panel/route registry plus the onboarding/lifecycle recovery and
   health overview; higher-risk capabilities are separate RFCs with their own gates.
