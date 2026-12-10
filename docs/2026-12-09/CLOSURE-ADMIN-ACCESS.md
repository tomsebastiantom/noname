# Admin access, account and lifecycle — closure (2026-12-10)

**Spec:** [ADMIN-ACCESS-AND-USER-MANAGEMENT-UX](../2026-12-05/ADMIN-ACCESS-AND-USER-MANAGEMENT-UX.md)
**Plan:** [LANE-PLAN-ADMIN-ACCESS](LANE-PLAN-ADMIN-ACCESS.md)
**Avatar RFC:** [RFC-AVATAR-STORAGE-AND-DELIVERY](RFC-AVATAR-STORAGE-AND-DELIVERY.md)
**Main:** `447379d1` · tags `l57-merged` `fc31bd7f`, `l58-merged` `6c102a56`, `l59-merged` `b26bc59f`,
`l60-merged` `5776d0c6`.

## What shipped

| Lane | Outcome |
|---|---|
| **L57** | One server-side `/session` identity/lifecycle foundation: cross-replica last-admin lock (`pg_advisory_xact_lock`), lifecycle routes (invite/role/deactivate/reactivate/remove/reset MFA/password reset), human audit rows (`user`/`user`), MFA reset no longer returns a false 200. |
| **L58** | One page authority: server-projected nav, `ADMIN_ROUTE_PERMISSIONS` / `COMPONENT_PERMISSIONS` / `ACTION_PERMISSIONS`, the `forms` rule, derived nav completeness, `AdminWriteScope`, `useAdminRouteState`, shell-cache fingerprint, edge no-access fallback, account nav entries. |
| **L59** | `/admin/settings/account`: identity, role, abilities, MFA, initials, self display-name edit, password reset, sign out. Team member drawer: role, state, MFA, deactivate/reactivate, remove from store, reset MFA, password reset, “You” badge, last-admin/access-manager refusal, no delete. Self `PATCH /api/auth/:orgId/me/profile`. State matrix + customer `teamRole` normalisation, label-owned copy, keyboard path. |
| **L60** | Private R2 avatar storage (`avatars/v1/<org>/<user>/<version>`), `AvatarStorage` port, ZITADEL metadata pointer, 512 px WebP re-encode with EXIF stripped, self-only staff upload/replace/remove, stable read route with tenant `team`/`public` visibility, `/session` avatar URL/version, account preview/upload, Auth settings toggle. No public bucket, no Gravatar, no documents row. |

## Evidence

| Gate | Result |
|---|---|
| `pnpm verify` on `5776d0c6` | **846 files / 5718 tests passed, 18 skipped, exit 0**; contracts 350 routes / 94 unvalidated; biome clean |
| `node scripts/verify-ui.mjs` | **6/6**, exit 0 |
| [W-ADMIN-NAV](WALK-ADMIN-NAV.md) | **PASS** — admin full nav, editor subset + honest NoAccessPanel on `/admin/settings/scope`, access manager Team/Content access and no Forms |
| [W-ADMIN-ACCOUNT](WALK-ADMIN-ACCOUNT.md) | **PASS** — admin `ZA`/admin/21 areas; access manager `CA`/access_manager/5 areas; MFA/role/initials from `/session` |
| [W-ADMIN-LIFECYCLE](WALK-ADMIN-LIFECYCLE.md) | **PASS** — deactivate → login 401 → reactivate → 200; last-admin disabled “Add another admin first”; access manager cannot act on admin; MFA reset `removed:false`; audit `user`/`user` with before/after |
| [W-AVATAR](WALK-AVATAR.md) | **PASS** — upload/show, replace (old `?v=` 404), team 200/anon 401 `private`, public 200 `public`, switch back 401, remove → 404/initials, SVG 415, 6 MB 413, audit `user`/`user` + `user`/`tenant` |

## Residuals / next owners

- **Walk gaps:** customer-only nav (no customer account), customer avatar 403, 2→1 admin demotion/remove-from-store
  live, soft-nav role change without reload. Covered by tests, not live.
- **L59 P2s (D-022):** drawer focus restore, non-team `DataTable` keyboard test, object-access membership summary,
  account-page double `/session` read, two test-strength items.
- **L60 P2s:** `/session` hard-depends on avatar metadata (503 coupling, recorded), audit-after-write, no storage
  quota/`Last-Modified`, public read has no per-client limiter, anonymous team-tenant read reaches origin before
  401 (accepted), deactivation does not delete bytes (primitive ready), `AvatarService` seam.
- **L58 cleanup:** `useAdminRouteAccess` is call-site-free; `accountSecurityHref` retained; stale-response guard in
  `use-app-page-loader.ts` is deferred (see D-022 / L58 ledger). *H2 (2026-12-10): all three are done — the dead
  helper and prop are deleted, and the loader guards each resume point; see `docs/progress/H2.md`.*
- **L60 layout note:** `admin_account`/`admin_auth` are product-owned; a stale published override needs a layout
  reconcile before the new avatar props show. The walk used the current catalogue.
  *Correction (2026-12-10, H2 review):* reconcile does **not** touch product-owned documents — it reports them as
  `productDocs` and exits 1 while one exists (`scripts/layouts.ts:93`,
  `packages/server/src/domains/documents/services/layout-defaults.ts:28-53`). A stale published `admin_shell` /
  `admin_account` / `admin_auth` override must be **deleted** (then the product layout resolves from the catalogue), or
  `pnpm layouts:reset --yes` + re-seed must be run, which deletes every layout document including tenant-owned
  customisations (data loss). Not run by the H2 lane.

## Hardening wave (2026-12-10)

The follow-up H1/H2 wave removed the structural causes behind the residuals above: avatar delivery moved to a
local Postgres projection and off `/session`; the upload lock uses one transaction-bound connection; deactivation
cleans media and blocks re-upload; anonymous reads are tenant-scoped, hashed and limited before the settings read;
the client has one shared `/session` snapshot with a deadline and stale-response guards; and row focus/dead
surface are fixed. Full gate **856 files / 5815 tests, 20 skipped, exit 0**; `verify-ui` **6/6**; live H1 checks
and DB-gated tests pass. See [HARDENING-CLOSURE](../2026-12-10/HARDENING-CLOSURE.md) for evidence and residuals.

## Reproduce

```powershell
# stack (ports: API 3100, edge 8787, client 5173)
pnpm dev:stack
node scripts/verify-ui.mjs
# full gate
pnpm verify
```

The local walk used fresh Postgres/Redis/Kubernetes forwards (`:30434`, `:30382`) because the default WSL relays
were resetting; that is environment, not app configuration. Avatar uploads require the S3 forward (`:30900`) and
ZITADEL (`:8080`).
