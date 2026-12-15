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

## Shape

### 1. The overview is live, permission-filtered and spec-driven

- `admin_home` now mounts `loadAdminOverview` and renders `AdminHome` from flat layout props. Title is **Overview**
  (the sidebar label); the duplicate panel description render is gone.
- `loadAdminOverview` reads the existing permission-guarded endpoints in parallel and classifies every source
  independently: `ok`, `unavailable` (403 = missing permission, 404 = extension capability not installed) or `error`
  (shown with retry, never mistaken for "all clear"). One failing source does not blank the page.
- Sections:
  - **System status** from `GET /api/admin/status`: database, event bus and analytics as ok/degraded/down. The route
    is staff-only and returns the coarse status the observability modules already compute; it does not expose
    `/health`'s error text, metrics or replica role.
  - **Needs attention** rows: failed/bounced/complained deliveries, failed webhook outbound deliveries, failed
    workflow runs (`total`), agent runs waiting for approval, agent drafts awaiting review, failed platform
    schedules (platform operators only) and extension probes (commerce: paid/unfulfilled and refund-pending orders).
  - **Scheduled sends** — upcoming `comms_scheduled` rows with deliver time, destination and trigger.
  - **Go to** — the quick links are derived from `adminShellNavConfig`/`adminShellNavLabels` (the sidebar's single
    source), so the list cannot drift again; extension panels append to both.
- Copy lives in flat layout props (`adminOverviewLabels`), the component contains no hardcoded sentences. Capped
  source lists (100 rows, orders 50) carry a `+` marker when the page reports more.

### 2. Extensions own their admin panels

New pure module `@noname/extensions/admin-panels`:

- `ExtensionAdminContribution` = `{ panels, overviewProbes? }`.
- A panel declares its layout key, path, admin route id, component, permission rule, full layout spec (including its
  labels), and optional sidebar `{ section, id, label, description }`.
- Commerce's `OrdersAdmin` declaration moved out of `@noname/layout-defaults` and `@noname/auth` into
  `packages/extensions/src/commerce/admin-panel.ts`; its permission key comes from the vertical manifest.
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
| Declaration module in `@noname/extensions/admin-panels`, imported by layout-defaults/client/server | Add a commerce case to each platform table (status quo); server-only panel registry; dynamic client widget registry | Removes the four hard-coded seams without a new architecture. The declaration is pure data so the origin, layout catalogue and client routes read one statement. A server-only registry is the right next step when domain counts need SQL aggregates; the current client read uses the endpoints each panel already uses. |
| Client action reads existing endpoints in parallel; one new status route | One new aggregate endpoint with per-domain source registry (the prior analysis's O3) | Ships the visible overview now without inventing cross-domain count queries; each source is permission-guarded by the existing route. The capped-list `+` marker keeps the count honest. The aggregate endpoint remains compatible with this component and is the follow-on for exact counts. |
| Coarse staff-readable system status (3 components, no errors/role/metrics) | Reuse `/health`/`/ready`; platform-only health; no health in overview | The owner asked for infrastructure information in the admin panel. A coarse status is not tenant data and leaks no deployment detail; the raw health payload stays on the orchestrator endpoints. |
| Extension panel declarations carry their own permissions; rules merged in projection and client hooks | Keep platform permission tables and enumerate extension ids | New extensions stop editing `@noname/auth`; boot still fails closed on an undeclared permission. |
| Panel visibility gated by `extension_installs` at the origin | Rely on permission alone; hide only in the client | A role can hold a vertical permission after an extension is disabled, and the client bundle would render a missing component on a deep link. The origin is the authority for both panel and nav. |

Precedent: Strapi/Payload/Vendure widget registries with per-widget permissions and standard
loading/error/no-data states; Grafana "Needs attention" and Sentry unresolved-work default homes (attention first,
not a link grid); Directus/Payload derived navigation. The anti-pattern from Saleor is the promotional link-grid
empty home.

## Known limits

- Delivery/webhook/agent attention counts are page-bounded (100) and show `+` when capped; orders are bounded at 50.
  Exact counts need the server aggregate/source seam named in the analysis.
- "Staff notification" is still computed attention + the operator's own inbox; no org-wide staff inbox exists.
- Platform overview (tenant provisioning, schedule console, health detail) is not part of this change; only the
  schedule-failed attention row and the coarse status card are surfaced.
- No DOM/component test layer exists; the overview model, status derivation, projection, catalogue derivation and
  extension declarations are unit-tested and the page is walked in the browser.

## Evidence

- Unit: overview model 4/4, admin status 4/4, extension panels 4/4, layout nav 5/5, edge projection 14/14,
  extension panel gating 2/2, client bundle coverage 2/2, registry import graph 4/4, legacy vocabulary 2/2,
  auth capabilities 14/14, vertical permission boot 2/2, bootstrap size 2/2, nav rules 4/4.
- Full suite: 872/893 files passed, 5886 tests passed, 66 skipped, 4 failed — the four MCP
  authorization tests timed out at 15 s in the parallel run while calling ZITADEL; the same file
  rerun alone passed 22/22. Details in `docs/progress/lead.md`.
- Live walk (DSH sidebar, `yogastore.localhost:5173/admin`): Overview title/description once; System status
  Operational with Database / Event bus / Analytics; Needs attention all-clear; Scheduled sends empty; Go to lists
  all sidebar areas including Orders. With a temporary `comms_scheduled` row the Scheduled sends card rendered the
  deliver time, `admin@example.com` and trigger; the row was removed after the walk.
