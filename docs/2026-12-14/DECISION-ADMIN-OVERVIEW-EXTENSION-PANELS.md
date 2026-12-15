# Decision: live admin overview + extension-owned admin panels

**Date:** 2026-12-14 (America/New_York)
**Status:** implemented
**Scope:** `/admin` (`admin_home`), the admin overview data read, and how an extension contributes an admin panel.
**Read with:** [ANALYSIS-ADMIN-OVERVIEW.md](ANALYSIS-ADMIN-OVERVIEW.md),
[RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md](RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md),
[EXTENSIONS.md](../2026-07-25/EXTENSIONS.md), the
[permission projection RFC](../2026-11-16/PERMISSION-PROJECTION-RFC.md).

## Root cause

`admin_home` was a 54-line `AdminHome` rendering 14 static cards from `adminHomeLinkConfig`. It mounted no action,
read no data and knew neither the caller's role nor the tenant's extensions. It was a fourth hand-maintained nav list
that had already drifted from the shell (it omitted `content`, `forms`, `workflows`, `orders`, `domain`, `traces`
and `account`, while adding `auth_providers`). The shell already answers "which doors exist", so the landing page
answered no question an admin opens the panel with.

The commerce Orders panel made the second seam visible: the extension shipped `OrdersAdmin`, but its route, layout
spec, labels, sidebar item, nav description, route/component permission rules and no-access fallback were all
hard-coded into `@noname/layout-defaults` and `@noname/auth`. A second extension could not add an admin panel without
editing the platform in four places.

Wiring the workflow backlog into the overview exposed a tenancy defect: `workflowStore.backlog()` had no org predicate
while its comment and route promised "tenant-wide", so `GET /api/workflows/backlog` returned every tenant's waiting
counts. The fix threads the caller's org through store → service → route and adds a parent-failing org-isolation test
(memory store) plus a real-Postgres integration case.

## Shape

### 1. The overview is live, permission-filtered and spec-driven

- `admin_home` now mounts `loadAdminOverview` and renders `AdminHome` from flat layout props. Title is **Overview**
  (the sidebar label); the duplicate panel description render is gone.
- `loadAdminOverview` now reads one server aggregate, `GET /api/admin/overview` (`buildAdminOverview` in
  `packages/server/src/composition/admin-overview.ts`; the route only authenticates and parses), and merges the two
  sources the browser still reads itself (the
  agent approval/draft queues and extension capability probes). Every section is `ok`, `unavailable` (the caller lacks
  the panel's permission, or an extension capability is absent) or `error` (shown with retry, never mistaken for
  "all clear"); one failing source does not blank the page.
- Exact counts replace the capped-list `+` for the core domains: `countFailedDeliveries` (grouped SQL on
  failed/bounced/complained), `countFailedOutboundDeliveries` and `countFailingSubscriptions` (SQL on webhooks), the
  run store's unpaged `total` for failed workflow runs, `formSubmissions.counts` for forms, `countPublished` (published
  forms) and `content.countPublishedByType` (published notification templates) for setup, all on `DocumentRowStore`'s
  exact `countDocuments`, and the team roster when the tenant's MFA policy is on. The workflow backlog
  (`waiting/due/oldestWaitingAt/parkedOnChild`) is now **org-scoped** in the store/service/route; before this fix
  `GET /api/workflows/backlog` counted every tenant's waiting runs while its comment claimed "tenant-wide". The
  client-read agent queues now ask for a page of 100 (`fetchAgentTasks` gained `limit`) and extension capability pages
  stay page-bounded (the `+` marker only appears where a page was actually cap-limited).
- The notification-template and first-form setup items are gated on `content:publish` (the action that completes
  them), not draft write; the integrations setup item uses the integrations readiness rule (`resolveCommsCredentials`
  + a From address), not raw settings; and the activity feed applies the same per-subject-type audit permission
  filter as `/api/evidence/audit` (`filterVisibleAudit` + `evidenceAuditSubjectPermissions`, both callers sharing the
  map; commerce rows need `commerce:orders_view`).
- Sections:
  - **System status** from `GET /api/admin/status`: database, event bus and analytics as ok/degraded/down. The route
    is staff-only and returns the coarse status the observability modules already compute; it does not expose
    `/health`'s error text, metrics or replica role.
  - **Needs attention** rows: failed/bounced/complained deliveries, failed webhook outbound deliveries, failing
    webhook subscriptions, failed workflow runs, workflow runs due now, forms awaiting payment, active team members
    without MFA when the org requires it, agent runs waiting for approval, agent drafts awaiting review and extension
    probes (commerce: paid/unfulfilled and refund-pending orders). Platform schedule failures are **not** included:
    `/api/platform/schedules` is global and operator-guarded, so it belongs to the platform operator overview
    (follow-on), not this tenant aggregate.
  - **Set up** — permission-filtered first-run checklist (email provider — readiness rule; notification template and
    published form — `content:publish`; MFA policy — `auth:manage`; site address — `tenant:manage`); items the caller
    cannot act on are omitted and a completed checklist hides itself.
  - **At a glance** — linkable exact counts per permitted domain (forms, workflows, team MFA coverage).
  - **Recent activity** — the latest tenant audit events visible to the caller (`audit:read` plus the per-subject
    permission filter), with actor, action and subject shown.
  - **Your notifications** — the signed-in admin's own unread count and latest in-app inbox items (never another
    user's inbox; an org-wide staff inbox does not exist).
  - **Scheduled & upcoming** — upcoming `comms_scheduled` sends with deliver time, destination and trigger, plus
    the workflow waiting/due/parked backlog.
- **Navigation stays on the sidebar.** The owner asked why the overview repeated a "Go to" grid when the
  sidebar already lists every area the session may open (permission-projected). The duplicate grid and its
  `links`/`linksConfig`/`linksTitle`/`linksDescription` copy were removed; `adminShellNavConfig` (including
  extension panels and account items) is the one navigation index. The generic dashboard-links filter in the
  projection stays for other layouts.
- **One account destination.** The Account section also had two links ("My account" and "Account security").
  They are now one "My account" page: identity, role, abilities, profile/avatar, password reset and the
  `AccountSecurityForm` (TOTP enrollment) inline. The admin layout `admin_account_security` is retired;
  `/admin/settings/security` is a compatibility alias to `admin_account`, and the standalone
  `/account/security` storefront page is unchanged. The admin account page no longer links to a second page or
  repeats the sidebar's Sign out button. The security card now uses the same `max-w-3xl` width as the other
  account cards (it was `max-w-xl` and looked inset).
- **Dashboard and collapsible navigation.** The admin landing page is named **Dashboard** (sidebar label and
  panel title; the route id stays `home`). The labelled sidebar sections **Settings**, **Observability** and
  **Account** are collapsible (`aria-expanded` + chevron). Nav entries may also be a link or a collapsible group
  with `children`/`defaultExpanded`; the edge projection filters children recursively and prunes a group left
  with no visible child. Extension contributions keep the generic grouping ability (`groups` +
  `nav.group`/`nav.order`; unknown groups and duplicate ids fail at composition), but commerce's single Orders
  panel stays a direct **Orders** link — wrapping one panel in an "Orders → All orders" group was redundant and
  was reverted.
- **Auth settings and login appearance merged.** `/admin/settings/auth` now renders `AuthSettingsForm` and
  `LoginBrandingForm` as two cards on one page; `/admin/settings/login` is a compatibility alias and the
  `admin_login` layout/nav item is retired. The old outbound "Edit login appearance" link and its label/schema
  are gone; `LoginBrandingForm` now renders its own full-width card and uses the `auth` write scope. The stale
  "Publish to update…" copy and unused publish labels were removed (saving applies to live login). The login
  layout style (centered / split) was verified: the overlay already patched `AuthLayout.layout`, but the split
  brand panel was `hidden lg:flex`, so below the 1024px breakpoint it looked centered. The panel now renders at
  every width (stacked above the form on narrow screens); no setting was removed.
- Copy lives in flat layout props (`adminOverviewLabels`), the component contains no hardcoded sentences; the
  server returns codes/counts and the overlay maps them to labels. Capped client-read sources carry a `+` marker.

### 2. Extensions own their admin panels

New pure module `@noname/extensions/admin-panels`:

- `ExtensionAdminContribution` = `{ panels, groups?, overviewProbes? }`.
- A panel declares its layout key, path, admin route id, component, permission rule, full layout spec (including its
  labels), and optional sidebar `{ section, id, label, description, group?, order? }`. A contribution may declare
  collapsible `groups` (`section`, `id`, `label`, `description?`, `order?`, `defaultExpanded?`); panels in a group
  render as its children and prune with it in the permission/installation projection.
- Commerce's `OrdersAdmin` declaration moved out of `@noname/layout-defaults` and `@noname/auth` into
  `packages/extensions/src/commerce/admin-panel.ts`; its permission key comes from the vertical manifest, and its
  nav is a direct link (the grouping ability is there for extensions that contribute several panels).
- `LAYOUT_CATALOGUE` appends extension panels with `requiresExtension`; the client route table derives from it.
- The origin's projection merges extension component/route rules (no second copy in `@noname/auth`), filters nav and
  overview links, and checks `extension_installs` before serving a panel (an uninstalled extension's deep link gets
  the no-access fallback and its nav item disappears). The client's admin-affordance hooks merge the same rules.
- Boot validates extension permission references through `assertExtensionAdminPermissionReferences`, alongside the
  platform check.

To add a panel from a new extension: create `packages/extensions/src/<name>/admin-panel.ts` exporting a
`ExtensionAdminContribution` (spec + labels + optional overview probes), register it in
`extensionAdminContributions`, register the extension's component/action loader, vertical manifest (if it owns
permissions) and extension name. No edit to `layout-defaults`, `auth`, client routes or the edge projection is
needed; enabling the extension per org is the only runtime switch.

## Decisions and alternatives

| Decision | Alternatives considered | Why this one |
|---|---|---|
| Declaration module in `@noname/extensions/admin-panels`, imported by layout-defaults/client/server | Add a commerce case to each platform table (status quo); server-only panel registry; dynamic client widget registry | Removes the four hard-coded seams without a new architecture. The declaration is pure data so the origin, layout catalogue and client routes read one statement. A server-side contribution registry for overview sources remains the next step when more domains contribute counts. |
| Server aggregate `GET /api/admin/overview` (one permission-filtered read) plus client-read agent/extension probes | Keep the first cut's parallel list reads; one aggregate with a formal per-domain contribution registry (analysis O4); reuse raw `/health` for status | The parallel reads counted capped pages (a `+` on 100 rows is not the number), duplicated each panel's permission rule in the browser, and multiplied the round trips. The aggregate asks each owning service for the exact number, gates each source at the same permission its route checks, and degrades per source. Agent queues (owner-scoped rules) and extension capability probes stay on their existing routes until they get server-side count methods; a formal registry is the follow-on once more domains contribute. |
| Coarse staff-readable system status (3 components, no errors/role/metrics) | Reuse `/health`/`/ready`; platform-only health; no health in overview | The owner asked for infrastructure information in the admin panel. A coarse status is not tenant data and leaks no deployment detail; the raw health payload stays on the orchestrator endpoints. |
| Extension panel declarations carry their own permissions; rules merged in projection and client hooks | Keep platform permission tables and enumerate extension ids | New extensions stop editing `@noname/auth`; boot still fails closed on an undeclared permission. |
| Panel visibility gated by `extension_installs` at the origin | Rely on permission alone; hide only in the client | A role can hold a vertical permission after an extension is disabled, and the client bundle would render a missing component on a deep link. The origin is the authority for both panel and nav. |

Precedent: Strapi/Payload/Vendure widget registries with per-widget permissions and standard
loading/error/no-data states; Grafana "Needs attention" and Sentry unresolved-work default homes (attention first,
not a link grid); Directus/Payload derived navigation. The anti-pattern from Saleor is the promotional link-grid
empty home.

## Known limits

- Agent approval/draft queues are read client-side (owner-scoped API) with an explicit page of 100, and extension
  capability probes (commerce orders) stay page-bounded (50) — both show `+` only when that page filled. An exact
  commerce order count needs a vertical `orders.summary` capability (and a runtime count query). Every other attention
  count is exact.
- "Staff notification" is still computed attention + the operator's own inbox; no org-wide staff inbox exists.
- Platform overview (tenant provisioning, schedule console, health detail) is not part of this change; only the
  coarse status card is surfaced. Schedules/schedule failures are not read by the tenant aggregate.
- Narrow roles (analyst, replay/trace viewer, flags manager) get the coarse status and their own inbox, while
  navigation stays in the sidebar; they have no analytics/traces/replay recent-work block yet. The analysis's O9
  permission-aware fallback or role-specific recent views remain the follow-up for those roles.
- Partial failures inside an `ok` section are surfaced as a page-level "Some checks could not be completed" banner
  with retry (the failed source's row is omitted); there are no per-source error ids or per-section retry buttons.
- The MFA-gap source calls `listTeamUsers` (one IdP MFA lookup per user) on every load when `requireMfaForAdmin` is
  on; caching it is a follow-up.
- The activity feed shows raw audit action/subject values (and actor); there is no audit-log panel or human-readable
  event vocabulary yet.
- No DOM/component test layer exists; the overview aggregate, overview model, status derivation, projection,
  catalogue derivation and extension declarations are unit-tested and the page is walked in the browser.

## Evidence

- Unit (final working tree): `composition/admin-overview.test.ts` 11/11 (permission skips for every source, exact
  counts, commerce audit visibility, publish-gated setup, comms readiness, org-scoped backlog, partial/error
  sections); `contracts/admin-overview.test.ts` 2/2; client `overview-model` 5/5; evidence routes 7/7; workflows
  store 4/4 + subworkflow-park 22/22; document partition 5/5; admin-nav 5/5; validate-spec 6/6; catalog
  completeness 4/4; both no-hardcoded-copy gates; admin status 4/4. Initial base-suite evidence is in
  `docs/progress/lead.md`.
- Real Postgres (explicit `DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:30432/app`):
  `routes/admin-overview-sources.integration.test.ts` 3/3 (delivery count, failed outbound webhooks, failing
  subscriptions, org isolation) and `domains/workflows/store.integration.test.ts` 10/10 (including the new
  backlog org-scoping case) — 13/13.
- Gates: `pnpm -r typecheck` exit 0; `pnpm check` exit 0 (7 pre-existing warnings); `pnpm check:contracts`
  exit 0; `pnpm check:deploy` + `pnpm test:deploy` 93/93 exit 0; `pnpm -r build` exit 0 (full production build;
  the pre-existing server `rootDir` failure is fixed); `pnpm clickhouse:migrate --status` exit 0. Full
  `pnpm test` final run: **875 passed files + 21 skipped (896);
  5906 tests passed / 70 skipped; exit 0** (integration files that need an explicit `DATABASE_URL` are among the
  skipped, and were run separately above).
- Full-suite flake root-caused while re-running: the auth guard called ZITADEL `ListAuthorizations` for a token
  carrying only declared vertical role claims (it checked only kernel permissions), so the MCP authorization test
  timed out under parallel load. The fallback now runs only when both permission sets are empty; a guard
  regression test covers a `commerce:viewer` token, and the 22 MCP tests run in ~0.5 s without IdP latency.
- Live walk (stack restarted: API 3300, edge 8787, client 5173): API `/api/admin/overview` as admin returns
  attention/metrics/setup/activity/notifications/scheduled/backlog all `ok`, setup count 5, activity 8; analyst
  gets only `status` + own inbox (domain sections `unavailable`); editor gets forms metrics/attention `ok`,
  setup `unavailable` (publish-gated), no audit/scheduled/backlog. Browser reload of
  `yogastore.localhost:5173/admin` (DSH sidebar) renders all sections; Go to includes My account and Account
  security; activity shows actor/action/subject; metrics are links. Earlier base live walk (before the aggregate)
  covered status, scheduled-send row rendering/cleanup and commerce disable/enable panel gating; those extension
  panel tests are unchanged and still pass.
