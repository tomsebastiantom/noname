# Admin overview: what `/admin` should show

**Status:** analysis delivered for owner review (no code, layout, schema, contract or API changed in this
analysis). Written on 2026-12-14 (America/New_York).
**Implementation note:** the owner approved this direction on 2026-12-14; the core v1 (server aggregate,
exact counts, sections and extension-owned panels) is implemented and recorded in
[DECISION-ADMIN-OVERVIEW-EXTENSION-PANELS.md](DECISION-ADMIN-OVERVIEW-EXTENSION-PANELS.md).
**Base:** `d26e215b` (`main`); repo facts below were read at that revision.
**Scope:** the default screen an org admin lands on after sign-in (`/admin` → `admin_home`), its
content, naming, role/domain variation, and the data/notification/schedule/infrastructure sources
behind it. The platform operator console (`/admin/platform`) is covered only where the same question
applies to it.
**Companion research:** [RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md](RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md)
— how major open-source admin consoles design their default screen, with primary-source citations.

---

## 1. The short answer

The current `/admin` screen is a **navigation shortcut list**, not an overview. It is a 54-line
component that renders its configured 14 static cards, fewer after permission filtering (`AdminHome`; [`AdminHome.tsx:24-54`](../../packages/client/src/admin/components/shell/AdminHome.tsx#L24-L54)).
It loads no data, knows neither the caller's role nor the tenant's installed domains, and duplicates a
sidebar that already lists every area (and does so more accurately). That is the root of "it looks
useless": the screen answers *"which doors exist?"*, a question the sidebar has already answered, and
never answers the questions an admin actually opens the admin panel with — *"what needs me now, what
happened, is my setup healthy, what is scheduled?"*

**Recommended shape (v1):** replace the link grid with a permission-projected **Overview** built
server-side from domain state:

1. **Needs attention** — failing/blocked/unfinished items across installed domains (failed workflow
   runs and backlog, failed/bounced deliveries and webhooks, refund-pending or paid-unfulfilled
   orders, form payments failing, team MFA gaps, …), each with a count, severity and deep link.
2. **At a glance** — a handful of domain KPIs (vertical-contributed; commerce contributes orders,
   content contributes drafts/submissions).
3. **Recent activity** — the tenant's audit stream and recent domain items.
4. **Your notifications** — the signed-in admin's own unread in-app inbox (a separate concept from
   operational alerts; see §5).
5. **Set up** — a first-run checklist that disappears when complete (domain, auth/MFA, email
   provider/template, first page/form, install commerce).
6. **Shortcuts** — optional, small, and derived from the same nav list if kept at all.

The one hard rule: **content is computed from live state and filtered by the same permission tables
as the nav**, not a second hand-written list. Naming: keep the nav label `Overview` and make the page
title match (`Dashboard` sets a charts/metrics expectation the product does not need; `Home` collides
with the storefront home).

Details, the existing data inventory, options and the phased path are below.

---

## 2. Why the current overview is useless (root cause)

### 2.1 What it is

| Piece | Where | Fact |
|---|---|---|
| Layout | [`specs.ts:714-726`](../../packages/layout-defaults/src/specs.ts#L714-L726) | `admin_home` → one `AdminHome` element with `{ links: adminHomeLinkConfig }` and flat copy |
| Catalogue | [`admin-components.ts:1040-1058`](../../packages/catalog/src/admin-components.ts#L1040-L1058) | Props are only `panelLabels`, `linksConfig`, `links` — **no data slot** |
| Component | [`AdminHome.tsx:24-54`](../../packages/client/src/admin/components/shell/AdminHome.tsx#L24-L54) | Maps `props.links` to cards; no mount action, no state, no fetch |
| Links | [`labels.ts:1132-1147`](../../packages/layout-defaults/src/labels.ts#L1132-L1147) | 14 hand-written `{ id, href }` entries |
| Shortcut copy | [`labels.ts:1149-1197`](../../packages/layout-defaults/src/labels.ts#L1149-L1197) | `label`/`description` per link |
| Copy | [`specs.ts:720-721`](../../packages/layout-defaults/src/specs.ts#L720-L721) | Title "Dashboard", description "Manage content, layouts, and auth without re-seeding." — stale, developer-facing |

The sidebar is the real navigation: `adminShellNavConfig` ([`labels.ts:24-60`](../../packages/layout-defaults/src/labels.ts#L24-L60))
lists **21** nav ids across the main, settings, observability and account sections. The dashboard
shortcut list is a **fourth hand-maintained list**; it already drifted from the nav:

- it **omits** `content`, `forms`, `workflows`, `orders`, `domain`, `traces`, `account`;
- it **adds** `auth_providers` (`/admin/content/auth_provider`), an id no nav item has;
- it includes `account_security` (which is also a nav id).

The prior audit recorded the same drift ([`ADMIN-ACCESS-AND-USER-MANAGEMENT-UX.md:129-131`](../2026-12-05/ADMIN-ACCESS-AND-USER-MANAGEMENT-UX.md#L129-L131)).
The server filters `props.links` with the route permission table
([`filter-spec.ts:167-174`](../../packages/server/src/domains/edge/filter-spec.ts#L167-L174)), so a
link can never be shown without permission — the problem is not security, it is **relevance**:
permission-correct cards for areas the admin did not come here to browse.

### 2.2 What the design assumed, and why it no longer holds

The overview was written when the admin panel was a handful of panels and the shell nav was the only
index. Its job was "here are the doors". Two changes broke that assumption without changing the
screen:

1. **The shell nav became complete and permission-projected.** Every admin area is already one click
   away in the sidebar, filtered per session by `ADMIN_ROUTE_PERMISSIONS`
   ([`capabilities.ts:155-193`](../../packages/auth/src/capabilities.ts#L155-L193),
   [`filter-spec.ts:56-77`](../../packages/server/src/domains/edge/filter-spec.ts#L56-L77)). A list of
   doors that is *less* complete than the sidebar adds nothing.
2. **The product became multi-domain and multi-role.** Today there are 21 admin areas, a commerce
   extension that is installed per tenant (`extension_installs`,
   [`schema.ts:15`](../../packages/server/src/domains/tenant/schema.ts#L15); manifest `extensions`,
   [`service.ts:58-70`](../../packages/server/src/domains/tenant/service.ts#L58-L70)), and nine staff
   roles with different permission bundles ([`permissions.ts:199-209`](../../packages/auth/src/permissions.ts#L199-L209)).
   The same 14 configured cards (permission-filtered per role) are sent to an analyst, an access
   manager and a store admin, and the same page is sent to a tenant with commerce installed and one
   without it.
   The one area that varies by domain — `orders` — is not even in the shortcut list.

### 2.3 Why the right fix is not "add the missing links"

Adding seven links and sorting by role makes the grid a *worse* sidebar. The useful information was
never on this screen: it lives in state that existing panels already read — workflow backlog, failed
runs, failed deliveries, unpaid/failed form payments, team MFA state, audit events, schedule runs.
The fix is to change what the screen *is*: a state-driven overview of what needs attention and what
happened, with the sidebar remaining the full navigation. That is the shape the options in §10 are
compared on.

---

## 3. What an admin actually cares about

Ordered by how often an admin opens the panel and how little else in the product answers it.

| # | Question the admin arrives with | Where the answer is today | Overview role |
|---|---|---|---|
| 1 | **What needs me now?** — failed runs, failed messages/webhooks, refund-pending or unfulfilled orders, failed form payments, team members without MFA, drafts waiting review | Scattered across 8+ panels, each only after opening it | **Primary: "Needs attention"**, with count + link + age/severity |
| 2 | **What happened since I last looked?** — new orders, submissions/leads, workflow runs, admin changes | Audit stream is API-only; other panels are lists | **"Recent activity"** (bounded, permission-filtered) |
| 3 | **Is my setup complete and working?** — domain verified, email provider/template configured, MFA required, first form/pages, commerce installed | Nothing tells you; you discover it when a send fails with "template not found" or a form alert never arrives | **"Set up" / setup checklist**, hidden when done |
| 4 | **What is scheduled / waiting?** — scheduled sends, workflow runs due/waiting, forms closing; platform: retention and purge schedules | Tenant "scheduled sends" under Settings → Integrations; workflow waits under Workflows → Runs → filter; platform schedules only on `/admin/platform` | **"Scheduled & upcoming"** (tenant: notifications scheduled + workflow backlog; platform: schedule last runs) |
| 5 | **Your messages** — in-app notifications addressed to you | `/account/notifications` and Settings → Integrations → In-app inbox (both per-user) | **"Your notifications"** (unread count + recent); *not* an org-wide alert feed |
| 6 | **Where do I go to do X?** | The sidebar, already role-filtered | **Sidebar wins**; at most 4–6 shortcuts derived from nav |

**Roles change the order and the sections, not the page.** The same permission tables that filter
the nav can decide which sections a session receives:
`admin` gets everything (security, team, integrations, commerce, audit);
`editor`/`publisher` get drafts/publish state and content; `analyst` gets analytics/orders metrics;
`access_manager` gets team/MFA; `replay_viewer`/`trace_viewer`/`flags_manager` currently have only
their one surface plus `home`, so for them the most useful overview is a direct recent view of that
surface (recent sessions / recent error traces / flag state), not cards to it. The live per-role nav
projection recorded in [GAP-AUDIT-ADMIN-ACCESS.md](../2026-12-12/GAP-AUDIT-ADMIN-ACCESS.md) shows
which capabilities each role actually holds.

**What not to put there:** vanity charts with no action, a "total events" counter nobody can act on,
the same link grid under a new title, or greeting fluff. If a number never changes a decision, it is
not overview content.

---

## 4. What we can show today (data inventory)

All sources below already exist in the tree at `d26e215b`; none requires a new domain. Some need a
new **count/summary query** (marked), which is the main implementation cost of an overview.

### 4.1 Core (every tenant)

| Source | Existing endpoint / contract | Permission the API enforces | Useful overview content |
|---|---|---|---|
| **Workflows** | `GET /api/workflows/runs?status=…` returns `{ runs, total }` ([`workflows.ts:256-259`](../../packages/contracts/src/workflows.ts#L256-L259)); `GET /api/workflows/backlog` returns `{ waiting, due, oldestWaitingAt, parkedOnChild }` ([`workflows.ts:271-279`](../../packages/contracts/src/workflows.ts#L271-L279), route `:680-684`) — the contract itself calls these "the numbers an operator alarms on" | `runtime:read` / `runtime:define` | Failed run count, backlog due / oldest waiting, runs parked on a child, unpublished workflow drafts |
| **Forms** | `GET /api/forms` list ([`forms.ts:861`](../../packages/contracts/src/forms.ts#L861)); per-form `GET /api/forms/:id/submissions` includes `counts { total, submitted, partial, spam }` ([`forms.ts:693-699`](../../packages/contracts/src/forms.ts#L693-L699), `:723-726`, `:888-889`) | `content:draft_write` (publish separately) | New submissions in the last N days, spam count, drafts not published, failed/awaiting form payments — **per-form only: an org-wide recent submissions/counts endpoint does not exist** |
| **Notifications / comms** | Deliveries list with status + error ([`api.ts:113-137`](../../packages/server/src/domains/notifications/http/api.ts#L113-L137)); status vocabulary `queued/sending/sent/delivered/bounced/complained/failed/cancelled` ([`delivery-state.ts:10-19`](../../packages/server/src/domains/notifications/delivery-state.ts#L10-L19)); scheduled sends list ([`api.ts:346`](../../packages/server/src/domains/notifications/http/api.ts#L346)); observe report ([`api.ts:185`](../../packages/server/src/domains/notifications/http/api.ts#L185)); per-user inbox ([`api.ts:409`](../../packages/server/src/domains/notifications/http/api.ts#L409), `:445`) | `integrations:manage` for deliveries/scheduled/observe; authenticated user (org + userId) for inbox/unread | Failed/bounced deliveries count; scheduled sends due; gate observe blocks; **current user's** unread inbox — deliveries list is bounded (max 200), no counts endpoint |
| **Webhooks** | Subscriptions with `consecutiveFailures`; outbound delivery log with status/error ([`webhooks.ts:3-50`](../../packages/contracts/src/webhooks.ts#L3-L50)) | `integrations:manage` | Failing subscriptions, recent outbound failures |
| **Team / auth** | `GET /api/auth/:org/users` returns role, state, `mfaEnrolled` ([`team.ts:20-30`](../../packages/contracts/src/team.ts#L20-L30)); session carries `requireMfaForAdmin` ([`team.ts:48-56`](../../packages/contracts/src/team.ts#L48-L56)) | `auth:manage` or `scope:manage` (nav rule) | Members without MFA when the org requires it; inactive staff; newest team changes |
| **Audit / evidence** | Tenant `GET /api/evidence/audit` ([`routes.ts:106`](../../packages/server/src/domains/evidence/http/routes.ts#L106)) guarded by `audit:read` ([`routes.ts:27-43`](../../packages/server/src/routes/evidence.ts#L27-L43)); records list `GET /api/evidence/records` | `audit:read` (tenant admin holds it; other roles do not) | **Recent admin activity** — there is no admin UI for this yet; the endpoint exists |
| **Analytics / traces** | Events `GET /api/analytics/events`, aggregations, conversions ([`analytics-query.ts:78-89`](../../packages/contracts/src/analytics-query.ts#L78-L89)); traces with `hasError` ([`analytics-traces.ts:8-20`](../../packages/contracts/src/analytics-traces.ts#L8-L20), route `:55`) | `analytics:view`, `traces:view` | Recent traffic/events; traces with errors; note ClickHouse can be unavailable and the API boots without it |
| **Agents** | Tasks `GET /api/agents/tasks` statuses include `awaiting_approval`, `failed` ([`agent.ts:10-52`](../../packages/contracts/src/agent.ts#L10-L52), route `:460`); draft review queue `GET /api/agents/drafts` ([`agent.ts:478`](../../packages/contracts/src/agent.ts#L478)) | Admin component visible to any of draft-write / runtime / tenant / agent permissions (`COMPONENT_PERMISSIONS`, [`capabilities.ts:120-129`](../../packages/auth/src/capabilities.ts#L120-L129)); the API guard stays the authority | Drafts awaiting review; tasks awaiting approval / failed |
| **Audiences / flags / replay / site domain** | Existing panels and endpoints (`/api/audiences`, `/api/flags`, replay sessions, site-domain config) | `tenant:manage`, `flags:write`, `session:replay`, `tenant:manage` | Setup state (domain verified? audience bindings?) and, for their roles, recent items |

### 4.2 Commerce (only when the tenant has the `commerce` extension installed)

- Orders: capability `commerce.orders.search` returns a cursor page of
  `{ id, orderRef, status, paymentStatus, fulfillmentStatus, amountMinor, currency, createdAt, … }`
  ([`commerce-orders.ts:10-42`](../../packages/contracts/src/commerce-orders.ts#L10-L42)); the admin
  component calls it through the capability route
  ([`orders-admin-api.ts:71-100`](../../packages/extensions/src/commerce/orders-admin-api.ts#L71-L100)).
  Permission is the **vertical** permission `commerce:orders_view`
  ([`manifest.ts:15-35`](../../packages/verticals/src/commerce/manifest.ts#L15-L35),
  [`capabilities.ts:376-390`](../../packages/verticals/src/commerce/capabilities.ts#L376-L390)).
- **There is no count/aggregate endpoint**: search is page-only. "Refund pending", "paid but not
  fulfilled", "orders today / revenue today" each need a new count query or a capability extension.
- "Billing" in this product is order/payment state: `refund_pending` orders, paid orders not yet
  fulfilled, failed payments (and form `payment.state: "failed" | "awaiting_payment"`,
  [`forms.ts:76-82`](../../packages/contracts/src/forms.ts#L76-L82)). There is **no
  subscription/invoice/billing domain** anywhere in `packages/server/src/domains`.

### 4.3 Platform operator (only the `platform` org, `/admin/platform`)

| Source | Existing endpoint / surface | Permission | Useful overview content |
|---|---|---|---|
| Tenants | `GET /api/platform/tenants`, per-tenant provisioning + verdict | `releases:platform_read` | Tenant count, provisioning failed/stalled, verdicts `block`, suspended |
| **Schedules** | `GET /api/platform/schedules` returns each schedule with `paused`, `dryRun`, `lastRun { startedAt, finishedAt, status, items, dryRun, error }` ([`schedules.ts:9-41`](../../packages/contracts/src/schedules.ts#L9-L41)); run history per schedule | `releases:platform_read` (`SchedulesAdmin` rule, [`capabilities.ts:147`](../../packages/auth/src/capabilities.ts#L147)) | **The "scheduled results" the owner asked about**: last run failed / errored / dry-run / paused, items processed; definitions in code ([`definitions.ts:23-…`](../../packages/server/src/domains/schedules/definitions.ts#L23)): retention purges, agent reclaim, digest flush, `workflows-resume`, `comms-scheduled-scan`, replay retention, evidence chain verify |
| Platform audit | `GET /api/platform/audit` (mounted by `mountPlatformAuditRoutes`, [`platform-audit.ts`](../../packages/server/src/routes/platform-audit.ts); platform operator + `PLATFORM_AUDIT_READ`) | platform operator | Recent operator actions |
| System health | `GET /health` (always 200 liveness: Redis fan-out degraded/subsystems, analytics ready/attempts/lastError/schema, replica `role`), `GET /ready` (DB probe, 503 when unready), `GET /metrics` (Prometheus) ([`health.ts:44-87`](../../packages/server/src/routes/health.ts#L44-L87)) | **None — not in the admin permission model; these are orchestrator endpoints, not tenant routes** | Platform "System" section: DB readiness, analytics/ClickHouse schema head and readiness, Redis fan-out degradation |

The platform console currently renders Tenants + Schedules inside `admin_platform`
([`specs.ts:756-786`](../../packages/layout-defaults/src/specs.ts#L756-L786)); there is no platform
overview, and no admin-facing health surface. `SchedulesAdmin` is not reachable from a tenant admin
session — it is `READ_PLATFORM` in `COMPONENT_PERMISSIONS` and only appears in `admin_platform`
(surfaces: `platform`).

---

## 5. Notification infrastructure: what exists and what "admin notifications" means

The repo has a full **outbound communications** stack, but no org-wide **staff notification** model.
Concrete facts:

- `comms_deliveries` rows carry `status`, `error`, `trigger`, `attemptCount`, provider and events
  ([`schema.ts:17-73`](../../packages/server/src/domains/notifications/schema.ts#L17-L73));
  `comms_inbox_items` is **per user** (`org_id + user_id`, read_at)
  ([`schema.ts:79-95`](../../packages/server/src/domains/notifications/schema.ts#L79-L95)). The inbox
  API always resolves `orgId` + `userId` from the request session
  ([`api.ts:445-455`](../../packages/server/src/domains/notifications/http/api.ts#L445-L455)) — it
  cannot return another admin's or the org's items.
- `notify()` resolves a published `notification_email` content entry by trigger, then runs
  preferences → contact → render → digest → schedule → quiet hours → gate → fatigue cap
  ([`notify.ts:24-29`](../../packages/server/src/domains/notifications/message/notify.ts#L24-L29),
  `:77-82`; content type [`documents.ts:54`](../../packages/contracts/src/documents.ts#L54)). The
  seeded template trigger keys are `welcome`, `agent-task-complete`, `form-submitted`,
  `form-confirmation` ([`triggers.ts`](../../packages/fixtures/src/notifications/triggers.ts);
  platform seed index).
- The existing **admin-facing alert** is the forms operator notification: a form's `notifyEmails`
  each get trigger `form-submitted` ([`outbound.ts:117-130`](../../packages/server/src/domains/forms/outbound.ts#L117-L130)).
  It is an email to an address, not an in-app item, and no read state exists.
- Workflows can send `channel: inbox`, mapped to comms `in_app` for a `userId`
  ([`runner.ts:960-970`](../../packages/server/src/domains/workflows/runner.ts#L960-L970)); `in_app`
  requires a user id and the user's channel preference
  ([`delivery/in-app.ts`](../../packages/server/src/domains/notifications/delivery/in-app.ts)). A
  workflow can therefore notify a specific admin, but nothing addresses "all admins" or "the org".
- Other point-to-point notify paths: agent-task completion (worker hook calls
  `notify({ trigger: templateId ?? "agent-task-complete", to, userId, … })`,
  [`bootstrap.ts:581-593`](../../packages/server/src/bootstrap.ts#L581-L593)), welcome on identity
  creation ([`identity-service.ts:473-474`](../../packages/server/src/domains/auth/identity-service.ts#L473-L474)),
  and runtime transitions whose params carry a notify instruction
  ([`transition-hook.ts:39-41`](../../packages/server/src/routes/transition-hook.ts#L39-L41)). All are
  addressed to a recipient, not an org-wide staff inbox.
- The admin UI already exposes the org-wide **delivery log**, **People** (contacts/consent/observe
  report), **scheduled sends**, **webhook outbox**, and — under Settings → Integrations — a panel
  titled "In-app inbox" that actually shows the *current user's* inbox
  ([`CommsInboxAdmin.tsx`](../../packages/client/src/admin/components/integrations/CommsInboxAdmin.tsx)).
  Account → Notifications shows the same per-user inbox on the storefront account surface.

**Two different things must not be conflated on the overview:**

1. **Operational alerts ("Needs attention")** — *computed from current state* (failed runs,
   refund-pending orders, failed deliveries, MFA gaps). No recipient, no read state, no duplicates;
   they disappear when the underlying problem is fixed. This is the most useful "notification" for an
   admin and is what the overview should show first.
2. **Messages** — things sent to a person (current admin's in-app inbox; the form operator alert by
   email). The overview may show the signed-in admin's unread count and latest few. That is
   "your notifications", not "all admin notifications".

An org-wide staff inbox/announcement feed (fan-out to all admins + per-user read state, priority,
assignment, snooze) does not exist. It is buildable on the notifications domain (the entities and
delivery machinery are there), but it is a **new product concept**, not an overview widget; see O7 in
§10 and the open question in §12.

---

## 6. The three specific asks

| Owner's ask | What exists | What the overview should do |
|---|---|---|
| **"scheduled results"** | Platform cron `schedules` with `lastRun` (status/items/error/paused/dryRun) — `/api/platform/schedules`, platform-only. Tenant-side: scheduled notification sends (`/api/notifications/scheduled`), workflow waiting/due backlog (`/api/workflows/backlog`), form `closeAt` | Platform operator: "Schedules" section listing failed/paused/dry-run jobs and their last result. Tenant admin: "Scheduled & upcoming" from scheduled sends + workflow backlog (only if the role has the permission). Do **not** show platform schedules to a tenant admin — the API is operator-guarded and the data is cross-tenant |
| **"billing issues"** | No billing/subscription domain. Money = commerce orders (`refund_pending`, paid-not-fulfilled, failed payments) and form payment fields | A commerce-contributed "Orders needing action" attention group (needs an orders count query). Content-contributed "form payments failing" if form payments are enabled. Name it "Orders"/"Payments", not "Billing", until a billing domain exists |
| **"infrastructure info"** | `/health`, `/ready`, `/metrics`: API-root orchestrator endpoints, not in any admin permission model; `/health` exposes Redis/analytics/schema/role | A **platform-operator** "System" section/route behind the platform guard (option 8). For tenant admins show *their* integration health (email provider configured, templates published, failing webhooks, domain verified). Never expose the raw `/health` payload to tenants: it is platform-wide info and leaks deployment internals |

---

## 7. Domain and role variation

- **Domain (vertical) variation** should come from **installed extensions**, not from permission
  alone and not from separate home layouts. The tenant's enabled extensions are a first-class row
  (`extension_installs`, [`schema.ts:15-27`](../../packages/server/src/domains/tenant/schema.ts#L15-L27))
  and are exposed in the catalog manifest (`extensions`, [`ports.ts:12-13`](../../packages/server/src/domains/tenant/ports.ts#L12-L13);
  [`service.ts:58-70`](../../packages/server/src/domains/tenant/service.ts#L58-L70)). Today the only
  known extension is `commerce` ([`extensions.ts:8`](../../packages/server/src/domains/tenant/extensions.ts#L8)).
  A commerce-installed tenant gets order widgets; a tenant without it gets none. The vertical
  manifests already contribute capabilities/state machines/evidence permissions; a dashboard
  **contribution** is the missing sibling (see O4).
- **Role variation** should be derived from permissions, not a second role table. The server already
  resolves the permission set for the session and projects the layout with it; the overview endpoint
  can do the same per section: omit a section (and its query) when the caller lacks its permission.
  This preserves the one-authority rule from the permission-projection RFC.
- **Per-tenant customisation** is deliberately not available for product-owned layouts:
  `admin_home` is `owner: "product"` and `orgMayOwnLayout("admin_home")` is `false`
  ([`index.ts:403`](../../packages/layout-defaults/src/index.ts#L403), `:499`). The right long-term
  variation seam is contribution + permission, not an org-specific copy of the layout. If "admin can
  reorder/hide widgets" is wanted later, that is a settings-level preference over widget ids, not a
  layout document (same reasoning as the build-owned-page decision of 2026-12-14).

---

## 8. Naming and IA

- **Page name:** keep the nav id `home` and its label **Overview**; change the page title from
  "Dashboard" to match. `Dashboard` promises charts/KPIs and is the wrong mental model for an
  attention-first screen; `Home` collides with the storefront home; `Landing page` is developer
  vocabulary. Component/spec names (`AdminHome`, `admin_home`) are internal and can stay until a
  code rename is worth the churn — the user-visible title and section headings are what matter.
- **Section names (proposed):**
  - **Needs attention** — the primary block; empty state says "Nothing needs attention" (not a
    cheerful blank).
  - **At a glance** — domain metrics; only rendered when there is at least one metric.
  - **Recent activity** — bounded list with "View audit log"/deep links.
  - **Your notifications** — unread count + latest items; link to the account inbox.
  - **Scheduled & upcoming** — tenant: scheduled sends / waiting runs; platform: schedule runs.
  - **Set up** — checklist with done items collapsed/removed when complete.
  - **Shortcuts** — optional; if kept, derive from the nav list so it cannot drift again.
- **Copy ownership:** every static string is a flat layout prop (as with every admin panel) or a
  label key; server responses carry codes and values (e.g. `domain: "commerce"`,
  `kind: "refund_pending"`, `count`, `href`), not English sentences. This is the repo's
  `AUDIT-HARDCODED-COPY` rule; a new component must add its required label keys to
  `layout-defaults` and the catalogue schema, and the build-owned layout means no tenant DB seed step.
- **Empty/first-run states:** a new org should see "Set up" (domain, auth/MFA, provider/template,
  first page or form) before an empty "At a glance"; a mature org sees attention/activity and no
  checklist. An org with no commerce sees no orders block, not "0 orders".

---

## 9. OSS precedent (summary)

The companion file ([RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md](RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md))
profiles 12 projects from primary sources — Payload, Strapi, Medusa, Vendure, Directus, Saleor,
WooCommerce, Ghost, Frappe/ERPNext, Grafana, Sentry, Supabase — plus WordPress. The recurring
patterns relevant to Noname:

1. **Attention first, metrics second.** Grafana's home has a top-level **Needs attention** filter
   with per-filter empty copy; Sentry's Issues feed defaults to unresolved issues with a
   *Recommended* sort; Frappe has recent-record quick lists and onboarding. ([research §1, §2.10,
   §2.11, §4.1](RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md))
2. **Composable homes need a first-party core.** Strapi and Vendure expose widget registries
   with per-widget permissions (Strapi also ships `Widget.Loading/Error/NoData/NoPermissions`);
   Payload computes a role-aware `defaultLayout({req})` and saves per-user layout preferences;
   Frappe ships typed "Standard" workspaces from apps with site customisation on top and Reset to
   Standard. **Saleor is the counter-example**: its home is only app-extension widgets and shows a
   Pulse promo when none are installed. ([research §2.1–2.3, §2.6–2.7, §2.9, §4.3](RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md))
3. **Stage setup, then operations — and keep it restorable.** WooCommerce shows a setup checklist
   before stats/inbox/store management and can resume "Finish setup" from other screens (its hide is
   documented as permanent — a caution); Grafana's "Get started" only while no live card exists;
   Strapi has a guided tour above widgets. ([research §2.7, §2.10, §2.2, §4.1](RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md))
4. **Operational facts beat vanity charts.** Supabase's project home is mostly facts (service status,
   compute, connected repo, last migration, last backup), each linking down, with skeleton / "Unable
   to load" / "Unavailable" states and grant-gated queries. Ghost suppresses metrics for capabilities
   a publication does not use (no paid subs → no revenue). ([research §2.12, §2.8](RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md))
5. **Permission-aware fallback destinations.** Medusa's `/home` redirects to the first route the
   user may read (`/orders`, `/products`, `/inventory`, …) with a `/no-permissions` fallback;
   Directus remembers `last_page`; Frappe falls back to the module with the most accessible content.
   Useful for Noname's narrow roles. ([research §2.3, §4.4](RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md))
6. **Every widget needs standard states.** Loading, error, no-data, no-permission, unavailable —
   consistently rendered by the host, not invented per widget (Strapi helpers; Supabase's
   "Unavailable" and disabled interaction). ([research §4.3, §4.4](RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md))
7. **Keep analytics/BI separate.** Directus Insights, Sentry Dashboards and Grafana Dashboards are
   their own surfaces with their own edit/permission model; the home links to them rather than
   becoming a chart canvas. ([research §2.5, §2.11, §2.10, §6](RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md))
8. **Anti-patterns confirmed:** link grid as the whole home (Payload's collections/globals cards are
   one widget, not the page); promotional/empty dashboard states (Saleor); irreversible setup
   dismissal (WooCommerce); filler news (WordPress); extension-only homes. ([research §4.5](RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md))

Implications for Noname: keep the first-party `admin_home` shell and defaults, compose additional
sections from installed domains, filter at the **section/source** level, stage setup and make it
restorable, use operational facts with drill-downs and explicit states, and leave charts to the
existing analytics surface. The research's recommended option ("permission-filtered,
domain-composed block page with a seeded default per role") maps onto O3 + O4 below; its "role-based
defaults with a fallback destination" is O9 below; its setup-staging option is part of the
recommended v1, not a separate layout.

---

## 10. Options

Costs are relative to this codebase; "blast radius" is what could break; "rollback" is how a bad
choice is undone without data loss.

| Option | What it is | Cost | Blast radius | Rollback | Precedent / verdict |
|---|---|---|---|---|---|
| **O1. Tune the link grid** | Add missing nav ids to `adminHomeLinkConfig`, sort by route group, fix copy/title | Low (labels/spec only) | None; still no data | Revert labels | Fixes completeness, not uselessness; **rejected as the answer** (sidebar already does this better) |
| **O2. Client-composed overview** | Keep `AdminHome`; add several `MountAction`s calling existing load actions (deliveries, runs, forms…) and render KPI cards from those state paths | Medium; no server route | Multiple requests per load; counts from page-limited lists are **wrong** above 50–200 items; permission logic for each read action is implicit in "component was shown"; every new domain touches the component | Delete actions/cards | Standard json-render data loading; **rejected as the base** because it duplicates aggregation and lies about counts |
| **O3. Server-aggregated overview endpoint** (recommended v1) | One `GET /api/admin/overview` (name TBD) returning a sectioned, permission-filtered DTO built from domain readers; one `AdminOverview` catalogue component + `loadAdminOverview` action; `admin_home` renders it instead of links | Medium: contract + composition query + component + labels; new count queries for orders/deliveries/forms where needed | New server module composing domain ports; must respect layering (no direct imports across domains where a port exists); new component must be classified in `COMPONENT_PERMISSIONS` and catalog completeness; no change to existing panels | Remove the spec element/component and the route; nothing persisted | Directus Insights/Payload dashboard-style aggregation; **recommended** |
| **O4. Contributor/widget registry** | Domain/vertical modules register overview sources (`id`, permission rule, loader, link, ordering); server composes O3's sections from the registry; later the client registry can map widget ids to components | High: new registry + manifest/lifecycle + client extension widgets | Extension API versioning, security review per widget, more surface than v1 needs | Keep O3 payload shape; registry behind it can be removed to static sources | Payload dashboard widgets, Grafana panels, Directus insights; **do as the shape of O3 from day one for server sources**, defer client-pluggable widgets |
| **O5. Role-specific home templates** | Separate layout/spec per role (admin/editor/analyst/…) selected server-side | Medium; grows with roles | Two authorities (role list vs permission rules) unless derived; every new role needs a template | Keep `admin_home`, select by permission instead | **Rejected as separate specs**; role relevance via permission-filtered sections (O3) |
| **O6. Vertical-owned home layout** | Each vertical (commerce, …) ships its own `admin_home`/home variant | Medium-high; duplication of core sections per vertical; product-owned layout rule must change | Layout resolution/ownership + extension bundle + permission projection all interact; tenants without a vertical need a core fallback | Keep core `admin_home` and contributions | **Rejected**; verticals contribute widgets/sections to one overview, not a forked page |
| **O7. Org-wide staff notification center** | Real notifications aggregate (fan-out to admins/roles, per-user read state, priority, link/target, maybe email digest) | High; new domain/entity(s), permissions, UI, retention | Notifications domain and admin shell; spam/duplication with computed alerts | Feature-flag; remove later without schema drop | **Deferred**; start with computed "Needs attention" + current-user inbox (O3). Revisit only if admins ask for announcements/assignment |
| **O8. Platform operator overview + health** | New overview for `/admin/platform`: tenants/provisioning/verdicts, schedules last-run/failures, system health (`/ready`, `/health`, ClickHouse schema), platform audit | Medium; **platform-only** guard needed for any health data exposed to a browser; new contract/component | Platform console only; health data is sensitive and must not leak to tenant sessions | Remove the platform section; health endpoints unchanged | Supabase project-home facts / Grafana solution grouping; **recommended as a separate, follow-on workstream** (user's "scheduled results" and "infrastructure" asks belong here) |
| **O9. Permission-aware fallback landing for narrow roles** | Roles with one work surface (analyst, replay_viewer, trace_viewer, flags_manager) either get a minimal "recent items of your surface" overview or are redirected to their first permitted work surface; no-permission route constant | Low-medium; routing + tests; no new data | Changes what a role sees after login; a redirect must be permission-checked server-side or derived from projected nav | Keep the `/admin` overview reachable; remove the redirect rule | Medusa ordered `DEFAULT_LANDING_ROUTES` + `/no-permissions`; Directus `last_page`; Frappe default-workspace fallback (**research §2.3, §4.4**) |

**Recommended combination:** **O3** as the v1 shape, with O4's *server-side contribution interface*
inside it (so domains/verticals add sources without editing one giant component function), **O8** as
the platform operator follow-on, O1's cleanups (title, remove stale copy) as free wins, and **O7
explicitly deferred**. O2 is only acceptable as a spike; O5/O6 reject the duplication they create;
O9 is the fallback for a role whose permitted sources would still leave an empty page (e.g. a
`trace_viewer` landing on recent error traces). The research's ranked options 1–7 in
[§5 of the research file](RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md) are the same design space seen
from the OSS side; this table is the repo-sized version of it.

---

## 11. Recommended shape in detail (v1)

### 11.1 Request flow (fits spec-driven UI)

```
/admin → admin_home layout (admin_home spec, product-owned)
  → [MountAction loadAdminOverview] → GET /api/admin/overview (contract-parsed)
  → writes $state /admin/overview
  → <AdminOverview props={flat labels}/>
      ↑ reads $state, renders only what the server sent
```

- New contract in `packages/contracts` (response schema, route table, codes) parsed on both sides;
  new action in `core/actions` writing `ADMIN_STATE.overview`; new component registered in
  `admin/registry.ts`; schema in catalog `admin-components.ts`; flat label bundle in
  `layout-defaults/labels.ts`; `adminHomeSpec` switched from `links` to `AdminOverview`. Every
  touched registry that the skill's checklist names (admin registry, schemas, platform routes,
  auth/admin routes) stays in sync; classification added to `COMPONENT_PERMISSIONS` (likely the same
  `{ any: STAFF_PERMISSION_ANY }` as `AdminHome`), and tests pin the catalog completeness.
- Old `AdminHome` component/spec/link config removed in the same change (one source of truth; no
  compatibility shim). If a transition needs the old links, that is a separate deliberate step, not
  a kept path.

### 11.2 Response sketch (conceptual; names are illustrative)

```ts
{
  generatedAt: string,
  sections: {
    attention: Array<{
      id: string,              // stable for dedupe/deep-link
      domain: string,          // "workflows" | "forms" | "commerce" | "notifications" | "team" | ...
      kind: string,            // code: "failed_runs" | "refund_pending" | "delivery_failed" | "mfa_missing" | ...
      severity: "critical" | "warning" | "info",
      count: number,
      since?: string,
      href: string,            // deep link to the panel filtered to this
    }>,
    metrics: Array<{ domain: string; kind: string; value: number; unit?: string; window?: string }>,
    activity: Array<{ id: string; domain: string; at: string; kind: string; subject?: string; href?: string }>,
    notifications: { unread: number; items: Array<{ id: string; title: string; at: string; read: boolean; href?: string }> } | null,
    scheduled: Array<{ domain: string; kind: string; nextAt?: string; lastAt?: string; status?: string; items?: number; href?: string }>,
    setup: Array<{ id: string; done: boolean; href?: string }>,
  }
}
```

- **No prose in the payload.** Titles/labels are codes rendered from the component's flat props (or
  domain data like a form/order name, which is data). This keeps translation and the copy ratchet
  intact.
- **Every section is optional.** A session without `integrations:manage` gets no deliveries
  attention group; a tenant without commerce gets no order widgets; a platform-only source never
  appears in a tenant response.
- **Freshness:** `generatedAt` is shown; sections may be independently degraded (e.g. ClickHouse
  unavailable → analytics metric absent with a note, not a 500 for the whole page). One failing
  source must not blank the overview.
- **Caps and counts:** every attention group is bounded (e.g. top 5) with a total count and a deep
  link. Counts come from SQL aggregates, not from `rows.length` of a capped list.

### 11.3 Server-side sources (the seam)

A source is `{ id, permission, load(ctx): Promise<SectionFragment> }`; the overview service calls
the permitted ones in parallel and merges. Domain-owned sources live beside their domain (the
workflows domain knows how to count failed runs; commerce/vertical knows refund-pending orders; forms
knows unsettled payments; notifications knows failed deliveries), and the composition root registers
them. This is the same "vertical/domain contributes, core composes" pattern already used for
capabilities, state machines and evidence permissions — not a new architecture. The registry can be
a plain injected array in v1; O4's client-pluggable widget registry is a later step.

### 11.4 Permission model

- Route-level: the overview endpoint requires the same condition as opening `/admin`
  (`STAFF_PERMISSION_ANY`-equivalent server guard, i.e. authenticated staff), and each source
  re-checks its own permission (server is the authority; the client receives only what it may see).
- The layout component classification uses `COMPONENT_PERMISSIONS`; nav stays as is.
- No new permission key is needed for v1. A vertical source uses its vertical permission
  (`commerce:orders_view`).
- Do not reuse `/health` in the tenant overview; health is platform data (see §6).

### 11.5 First-run, roles, empty states

- Determine "first run" server-side (e.g. no domain/pages/forms/provider configured) and return a
  `setup` section; hide it once all done or dismissed, and make "Finish setup" restorable from the
  page (WooCommerce's irreversible hide is the documented caution). Dismissal state is a later
  preference, not v1.
- Each role gets the sections its permissions allow; ordering is fixed (attention → setup → glance →
  activity → notifications → scheduled) with empty sections omitted.
- If everything is empty and setup is done, show a single calm "Nothing needs attention" plus a few
  useful links (activity if present); do not render empty cards.
- **States per section:** loading (skeleton/label), error with retry (not a blank card), unavailable
  (e.g. ClickHouse down → "Unavailable", not `0`), no-data with explicit copy ("Nothing needs
  attention", "No orders yet"), domain-not-installed → omitted entirely, permission-less → omitted
  (never a forbidden card). Host-rendered states, as Strapi's `Widget.*` helpers and Supabase's
  project-home cells do; no per-widget invention.
- **Analytics stays separate:** the overview may show one or two linkable numbers and a link to
  Analytics/Traces, but charts and custom dashboards remain the analytics surface (Directus
  Insights / Sentry Dashboards precedent).

---

## 12. Phased plan and open decisions

**Phase 0 (this document):** agree the information architecture, the audience split (tenant admin
vs platform operator), and what "admin notifications" means.

**Phase 1 — tenant admin overview (O3):**
1. Contract + endpoint + source registry seam + `AdminOverview` component + `admin_home` switch;
   remove the static shortcut list (title becomes **Overview**).
2. Sources in priority order: workflow backlog/failed runs; forms submissions (org-wide recent count
   needs a new query) and unpublished drafts; comms failed/bounced deliveries + scheduled sends;
   team MFA gaps; current-user inbox unread/recent; audit recent activity (`audit:read` only);
   commerce order attention via the vertical (with the count query it needs).
3. Setup checklist from existing settings; first-run empty state.
4. Tests: route permission projection, source permission omission, count edge cases (0 vs capped
   list), degraded source, copy ratchet, layout validation of the new props; live walk on a seeded
   tenant (admin/editor/analyst/access_manager) after merge.

**Phase 2 — platform operator overview (O8):** new `/admin/platform` overview or a sibling panel:
tenant/provisioning/verdict attention, schedule last-run/failed/paused/dry-run, system health
(`/ready`, `/health`, ClickHouse schema), platform audit. Health data behind the platform guard;
decide whether to add an operator-only JSON route rather than exposing `/health` through the edge.

**Phase 3 — optional:** server-side contributor registry if Phase 1's seam is a plain list and more
domains need it; role-specific recent views for the narrow roles; org-wide staff notifications only
if the computed alerts prove insufficient (O7).

**Open decisions for the owner:**
1. **"Admin notifications" scope:** computed alerts only (recommended now), or also an org-wide staff
   inbox/announcement feed (new domain surface, O7)?
2. **Role-specific landing:** same overview filtered by permission (recommended), or should narrow
   roles (analyst/replay/trace) land directly on their primary surface?
3. **Platform vs tenant:** confirm "scheduled results" + "infrastructure" live on the platform
   operator overview, while tenant admins get scheduled sends/workflow backlog + integration health.
4. **Counts that need new queries:** orders by status/amount/date, org-wide form submissions recent,
   delivery failed counts — approve the server-side aggregate queries (and acceptable window, e.g.
   7/30 days).
5. **Order/billing wording:** "Orders"/"Payments" until a billing domain exists?
6. **Freshness/caching:** live per request (simple, heavier) vs short TTL cache (more complex), and
   the degraded-source policy.

---

## 13. Evidence and references

- Repo facts read at `d26e215b` (`main`): files linked in §2–§7.
- OSS precedent: [RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md](RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md)
  (primary sources, per-project table and source list).
- Prior repo analyses this builds on:
  - [ADMIN-ACCESS-AND-USER-MANAGEMENT-UX.md](../2026-12-05/ADMIN-ACCESS-AND-USER-MANAGEMENT-UX.md)
    — dashboard shortcut drift, permission projection vs page re-check.
  - [GAP-AUDIT-ADMIN-ACCESS.md](../2026-12-12/GAP-AUDIT-ADMIN-ACCESS.md) — live per-role nav
    projection at 2026-12-12 and the "already built" register.
  - [PERMISSION-PROJECTION-RFC.md](../2026-11-16/PERMISSION-PROJECTION-RFC.md) — nav + component +
    action capability tables and server-side projection.
  - [PLATFORM-CONSOLE.md](../2026-11-12/PLATFORM-CONSOLE.md) — `/admin/platform` audience and guards.
  - [AUDIT-HARDCODED-COPY.md](../2026-12-12/AUDIT-HARDCODED-COPY.md) — copy belongs in flat props /
    label layer, not TSX.
- Not verified live in this pass: no browser walk and no API calls were run for this analysis; every
  claim is code-evidence at the base SHA. The dev stack was not started (the API port was closed at
  the time of reading) and no code changed, so there was nothing to walk.

## Resume

Nothing pending in this analysis. If the owner approves Phase 1, start with the contract + endpoint
in `packages/contracts` and the `AdminOverview` component/labels, then add sources behind the
permission-gated registry. Do not build the platform overview (Phase 2) in the same lane.
