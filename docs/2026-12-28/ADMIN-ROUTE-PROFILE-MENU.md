# Admin route placement: My account is a profile-menu destination

**Status:** implemented. **Date:** 2026-12-28. **Scope:** admin route contract, server normalize/save, seed data, client manifest/shell/top bar.

## Problem

L130 added the top-bar profile menu with **My account**, but the seeded admin routes for `/admin/settings/account` and `/admin/platform/account` remained normal sidebar routes (`nav` true). The sidebar therefore still rendered a separate **Account** group with the same destination, so the same page had two navigation entries. The 2026-12-26 sidebar IA research already said Account belongs in the profile menu, not in the sidebar.

A plain `nav: false` is not the right shape for this case. `platform.account` is a **system** route, and the registry deliberately locks `nav` on system routes so an operator cannot hide a system page from the sidebar. That lock is a useful invariant and was kept. A client-only path filter would move the duplicate problem into another hardcoded list and leave the manifest saying the opposite of the UI.

## Decision

Add one optional presentation field to admin route data:

```ts
profileMenu: z.boolean().optional()
```

- `true` means the route has its single navigation entry in the signed-in user's top-bar profile menu. It stays resolvable by direct URL and remains in the manifest, but `adminNavSections` excludes it from the sidebar.
- The seed sets `profileMenu: true` for the tenant and platform account routes. Both account routes have metadata to mark their destination independently of the frozen `nav` bit.
- The page loader resolves the profile-menu link from the manifest route with `profileMenu: true` (`adminAccountLink`), not from sidebar sections. The shell passes that one link to the top bar.
- The profile-menu presence is also carried as `platformConsole` from the manifest `orgType`, so removing the account item from the sidebar does not make a platform manifest look like a tenant manifest for the top bar's `Open site` rules.
- No route migration or backfill is added: this is pre-production, so the seed data is the source and environments are re-seeded. The existing `nav` lock on system routes is unchanged.
- The route editor does not expose this field; `saveRoute` preserves the previous value when a draft omits it, so ordinary operator edits do not clear the profile placement.

## Alternatives considered

| Option | Why not |
|---|---|
| Set `nav: false` on the account routes | Blocked for the system platform account route by the deliberate system-route nav lock. Relaxing that lock would let operators hide any system page. |
| Filter `/admin/.../account` in the client sidebar | Hardcoded path exception; manifest and UI still disagree, and every future surface would need the same exception. |
| Remove the account route from the manifest | The profile menu and direct links would lose their resolvable destination; the account panel still needs a route. |
| Keep the sidebar Account group and drop the profile entry | The opposite of the profile-menu decision; account is not a work area (Medusa, Cal.com, PostHog, GitLab precedent in the sidebar IA research). |

## Impact

- Contract additions are optional fields in `adminRouteDataSchema`, `adminRouteDraftSchema`, and `adminRouteSaveSchema`; no route URL, permission, panel, or sidebar label changes.
- Fresh installations and newly recreated seed records carry the field from `ADMIN_ROUTE_SEEDS`; no backfill code ships. An idempotent re-seed of an existing published route will not add it, so existing pre-production environments need a reset+seed (or recreated account route records) for the sidebar change to appear.
- Direct URLs remain: `/admin/settings/account` and `/admin/platform/account` resolve to their panels; `/admin/settings/security` stays a `nav: false` alias.
- Rollback is the code revert plus a fresh seed; no data migration beyond the seed-run publication.

## Verification

- Focused suites (`AdminTopBar`, `AdminShell`, `AdminNav`, `admin-manifest`, `account-admin`, the two seeding files, and `platform-admin/service`): **131 pass / 0 fail across 8 files**; the new server cases pin profileMenu preservation when an editor save omits it, explicit clearing, and a system route moving to the profile menu while `nav` stays locked.
- Client, contracts, server, and seeding typechecks: **0 errors**.
- Format check on the changed files is green after collapsing the seed helper signature; lint is green on the changed files.
- `bun run seed:admin-registry` on the working dev DB moved both account routes to the profile menu during implementation (the temporary backfill was removed after the owner directed pre-prod re-seed only).
- Live DSH sidebar browser at `http://yogastore.localhost:5173/admin` after applying the seed: the navigation list had no Account group; the top-bar profile menu contained `My account -> /admin/settings/account` and no duplicate; opening it rendered the My account page at `/admin/settings/account`. Evidence text and screenshot: `docs/2026-12-28/walk-evidence/admin-account-profile-menu.png`.
