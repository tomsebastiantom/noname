# Lane plan — platform-owned admin panels and routes

**Run:** `2026-12-17-platform-admin`
**Approved spec:** [RFC-PLATFORM-ADMIN-PANELS-AND-ROUTES.md](./RFC-PLATFORM-ADMIN-PANELS-AND-ROUTES.md)
**Baseline:** `main @ 31260ad1`
**Coordinator ledger:** `docs/progress/coordinator-platform-admin.md`
**Full gate:** `pnpm verify`; final live walk is coordinator-only on the remote k3s-backed stack.

## Approved decisions

- Use a separate platform-owned admin document family (`admin_panel` and `admin_route`), not
  tenant public routes/layouts.
- Admin routes/panels are written only by platform operators with platform-only permissions;
  roles/grants stay in ZITADEL and route records never grant permission.
- Tenant admins receive only the tenant-surface admin manifest filtered by their
  permissions. They never receive platform-surface route metadata and cannot edit admin
  panel/route definitions.
- Manual **Add tenant** is in platform-admin v1; tenant self-service `/signup` remains.
- Platform admin v1 does **not** edit, browse or create tenant content.
- No compatibility fallback to the static admin route catalogue after cutover. Bootstrap/
  auth protocol and the renderer/component/action registry remain code infrastructure.
- Human platform operator login must work in the browser; the API currently works while
  `/admin` and `/admin/platform` remain on Loading.

## Wave 1 — running in parallel

| Lane | Worktree / branch | Owned scope | Job |
|---|---|---|---|
| `platform-boot` | `C:\Workspace\noname-lane-L30`, `lane/platform-boot` | `packages/client/src/platform/**`, `packages/client/src/main.tsx`, `packages/client/src/auth/**`, relevant client tests and minimal `packages/layout-defaults/src/index.ts`/specs if the platform route surface is the cause | Diagnose the live human-operator browser boot failure after login (`/admin` and `/admin/platform`). Fix root cause without building the data-driven manager; add parent-failing tests; document exact cause. |
| `platform-admin-registry` | `C:\Workspace\noname-lane-L31`, `lane/platform-admin-registry` | new `packages/contracts/src/platform-admin*.ts` + contracts exports; new server `platform-admin`/equivalent domain, schema, ports/adapters, routes; auth permission map; composition registration; Drizzle migration for reserved types/indexes; server/contract tests | Platform-only permission keys and reserved platform-owned admin panel/route documents. Generic validated model, CRUD/list/publish/archive/version with cursor pagination, permission-filtered manifest API, platform-only enforcement, tenant projections and tests. No UI migration in this lane. |

Heavy-command budget: these two lanes may each run one scoped test/typecheck at a
time; at most two CPU-heavy commands across both. Coordinator retains full gates, server,
migrations, seed, browser and benchmark.

## Wave 2 — after Wave 1 merges

| Lane | Depends on | Job |
|---|---|---|
| `platform-admin-client` | Both Wave 1 lanes | Switch client route resolution, nav and page loading to the server manifest; seed every existing admin page/nav as platform records; remove static admin entries/routes; no fallback. |
| `platform-admin-manager-ui` | Backend API/contracts and manifest plumbing | Platform-only manager panel/UI: list/search/filter/cursor admin routes and panels; create/edit/reorder labels, sections, path, required permission, panel capability; validation and publish/archive; responsive/accessibility at narrow and wide widths. |

Wave 2 lanes can run in parallel only after their prerequisite merges and with disjoint
write sets. A final review and coordinator live walk close the run.

## Deferred / excluded from v1

- Platform operators editing or browsing tenant content.
- Full impersonation / support access beyond a later separate RFC.
- Broader platform UI features in RFC §11 (onboarding cockpit, health, plans/quotas)
  beyond the `Add tenant` action already in scope.
- 1M pagination benchmark remains deferred by owner from the prior program.
