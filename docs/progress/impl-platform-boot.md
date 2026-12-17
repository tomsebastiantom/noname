# impl-platform-boot — human platform-operator browser boot

**State:** implementation + scoped gates green; awaiting coordinator review, merge and live walk.
**Branch / SHA:** lane/platform-boot (base 15da8b9d; local commit on top — see `git log -1`, not pushed)
**Wave:** 1
**Owns:** `packages/client/src/platform/**`, `packages/client/src/main.tsx`, `packages/client/src/auth/**`,
`packages/client/src/admin/components/shell/**` (not needed), minimal `packages/layout-defaults/src/**`
(not needed), related tests. One server change was genuinely required (below).
**Updated:** 2026-12-17T13:46:00-05:00

## Done

- Read contract, RFC-PLATFORM-ADMIN-PANELS-AND-ROUTES, LANE-PLAN-PLATFORM-ADMIN.
- Recovered the live walk output from the coordinator's session log (main worktree): after operator
  login POST 200 at `/admin` and `/admin/platform` the body text is `Loading…`; the last `/api/`
  entry is `GET /api/tenants/resolve/noname-platform` (200 in two runs, request-only/pending in the
  instrumented run). `/api/auth/noname-platform/session` and `/api/edge/schema/...` were not issued
  at snapshot time. Note: the walk script's `waitForFunction(!pathname.startsWith("/login"))`
  returns as soon as the URL changes, so the snapshot was ~1 s after redirect, not a 60 s wait.
- Read-only probe of the running stack (curl `--resolve`, no server/browser/DB started) with a real
  operator token from the live `.env` (never printed):
  - `/api/tenants/resolve/noname-platform` → 200 in ~30–60 ms **with and without** a token.
  - `/api/auth/noname-platform/session` → 200; `roles: []`, `permissions: []`.
  - `/api/edge/schema/noname-platform?template=admin_platform` → 200, tenants/schedules panel,
    shell navIds `["home"]` (there is no platform nav item in `labels.ts`).
  - `/api/edge/schema/noname-platform?template=admin_home` → 200, a `NoAccessPanel`
    ("This panel is not available").

## Root cause

**1. Boot gated on best-effort observability (both `/admin` and `/admin/platform`).**
`useAppPageLoader.loadPage()` (`packages/client/src/platform/use-app-page-loader.ts`) awaited
`initBrowserObservability()` *before* the login check, the shared `/session` read and the schema
fetch. `initBrowserObservability()` (`browser-observability.ts:87-128`) first resolves the host org
over the network (`resolveOrgIdFromHostname` → a `fetch` with no timeout) and then `init()` awaits
`createReplayModule(...)`; `createReplayModule` does `await import("rrweb")` and starts the
recorder before its promise settles. None of that is needed to authenticate or render a page. The
live trace is exactly this: the resolve returns, and the loader still issues no `/session` or
schema request because it is parked inside telemetry init. Tenant admins on a warm browser
(chunk cached by the login page, no replay-import wait) do not expose it. This is the same defect
class in `AuthCallbackPage`: it awaited the same telemetry init before navigating after an OIDC
code exchange.

**2. No platform `/admin` home (would remain after boot alone).**
`LAYOUT_CATALOGUE` maps `/admin` to `admin_home` (`layout-defaults/src/index.ts:394-409`), whose
`surfaces` are `["tenant"]`. The edge resolves a template only for the org's surface
(`edge/service.ts` `surfaceFor`), so for the platform org `admin_home` resolves to nothing and
`projectVisibility` returns `NoAccessPanel`. Live schema confirms it. The edge — the only side
that knows the org is the platform org — must serve the existing `admin_platform` panel for the
platform surface's home.

**Recorded, not fixed here (out of lane / separate defects):**
- The platform operator's `/session` returns `roles: []`, `permissions: []` (platform roles live on
  the platform project; the session projection/edge assertion passes only the tenant project id).
  The platform panel does not read `useAdminSession`, so it renders; a general client affordance
  for platform operators would need this fixed server-side. File to start:
  `packages/server/src/domains/edge/http/schema-permissions.ts` works around the same issue for
  schema projection; `/session` (`packages/server/src/domains/auth/http/routes/session.ts`) does not.
- `PLATFORM_HOST_SLUG` is hardcoded `"platform"` (`packages/server/src/platform/site-id.ts`) while
  the provisioned console host is `PLATFORM_SLUG ?? "noname-platform"`
  (`scripts/init/platform-accounts.ts`), so `/api/tenants/resolve/:slug` never returns
  `platform: true` for the seeded host. Not needed for this fix.
- There is no `platform` nav item in `adminShellNavConfig` / `labels.ts`; the operator reaches the
  console by URL (`/admin` now lands on it). Not added here — the Wave 2 manifest owns nav.
- Observability is now started after `hydrateTokenFromCookie()` and not awaited, so the first
  schema request may go out before the SDK is ready (no `x-session-id` header; the SDK's own
  page-view/flags attribution for that first page waits for init or is skipped). Accepted:
  telemetry is best-effort and must not gate boot; the SDK syncs its user when it completes.

## Files

- `packages/client/src/platform/use-app-page-loader.ts` — start observability fire-and-forget; drop
  the `await` and the now-redundant immediate `syncObservabilityUserFromSession()` (the SDK calls it
  itself at the end of `initBrowserObservability`, line 121).
- `packages/client/src/auth/callback-page.tsx` — navigate immediately after the code exchange; do
  not await telemetry init.
- `packages/server/src/domains/edge/service.ts` — for `surface === "platform"` map requested
  `admin_home` to `admin_platform`. Interim until the admin route manifest owns `/admin`
  (RFC §7 phase 4); the client never guesses the surface.
- `packages/client/src/platform/use-app-page-loader.boot.test.tsx` (new) — platform operator boot
  with a never-settling `initBrowserObservability`; `/admin/platform` panel and `/admin` server
  template.
- `packages/client/src/auth/callback-page.test.tsx` (new) — callback navigates while telemetry init
  is pending.
- `packages/client/src/auth/admin-access.test.tsx` — platform route rule denies a tenant admin's
  session permissions.
- `packages/server/src/domains/edge/service.test.ts` — platform org `admin_home` → `admin_platform`;
  tenant org stays `admin_home`.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-17 | Telemetry must not gate boot | (a) await observability (current, fails); (b) add a timeout to every telemetry await (still stalls, still couples); (c) start fire-and-forget and let the loader continue. Precedent: Sentry/PostHog/OTel browser SDKs initialize asynchronously without blocking app render; a failed telemetry import is a non-event. | (c) | Removes the coupling at the cause: auth check, `/session` and schema no longer depend on a host lookup or a dynamic rrweb import. | Restore the `await` (one line). |
| 2026-12-17 | Platform `/admin` home | (a) add `platform` to `admin_home` surfaces → would serve the tenant dashboard (tenant actions) to the operator; (b) hardcode the console host in the client → a second source of truth for deployment config (`PLATFORM_SLUG` is not a client constant); (c) server-side surface-aware template resolution in the edge: platform org + `admin_home` → `admin_platform`. Precedent: Django `AdminSite`/`get_urls` resolves admin URLs per site; host-based rewrites choose targets server-side; the server already owns org→surface (`surfaceFor`) and permission projection. | (c), interim until the manifest route exists | Only the server knows the org is the platform org; no client host/slug assumption and no tenant panel leak. One expression in `getSchema`, removable when the manifest supplies `/admin`. | Revert the edge hunk; `/admin/platform` still boots. |
| 2026-12-17 | OIDC callback telemetry await | (a) leave it (same class of hang, auth completion blocked); (b) await with a timeout (still delays sign-in, new timeout policy); (c) navigate immediately, let the next document init telemetry. | (c) | The awaited SDK is discarded on the very next navigation; waiting can only delay or block sign-in. | Restore the two lines in `callback-page.tsx`. |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Parent red: client boot | `pnpm vitest run packages/client/src/platform/use-app-page-loader.boot.test.tsx` @15da8b9d (test only) | 1 | 2 failed / 0 passed — both blocked at `expect(sessionReads).toHaveLength(1)` (0 reads) |
| Parent red: callback | `pnpm vitest run packages/client/src/auth/callback-page.test.tsx` @15da8b9d (test only) | 1 | 1 failed — pathname stayed `/auth/callback` (never navigated) |
| Parent red: edge home | `pnpm vitest run packages/server/src/domains/edge/service.test.ts` @15da8b9d (test only) | 1 | 1 failed / 19 passed — expected `admin_platform`, got `admin_home` |
| Green: changed + related (after fixes) | `pnpm vitest run packages/client/src/platform/use-app-page-loader.boot.test.tsx packages/client/src/auth/callback-page.test.tsx packages/client/src/auth/admin-access.test.tsx packages/client/src/platform/use-app-page-loader.test.ts packages/client/src/platform/use-app-page-loader.order.test.tsx packages/client/src/platform-routes.test.ts packages/client/src/layout-catalogue.test.ts packages/server/src/domains/edge/service.test.ts packages/server/src/domains/edge/filter-spec.test.ts packages/server/src/domains/edge/http/schema-permissions.test.ts` | 0 | 10 files, 107 tests passed |
| Green: all edge domain tests | `pnpm vitest run packages/server/src/domains/edge` | 0 | 9 files, 81 tests passed |
| Green: client guards | `pnpm vitest run packages/client/src/path-literals.test.ts packages/client/src/no-hardcoded-copy.test.ts packages/client/src/boundary-casts.test.ts packages/client/src/catalog-vocabulary.test.ts packages/client/src/platform/surface-coverage.test.ts packages/client/src/platform/admin-spec-contract.test.ts` | 0 | 6 files, 16 tests passed |
| Typecheck client | `pnpm --filter @noname/client typecheck` | 0 | tsc --noEmit |
| Typecheck catalog | `pnpm --filter @noname/catalog typecheck` | 0 | tsc --noEmit |
| Typecheck layout-defaults | `pnpm --filter @noname/layout-defaults typecheck` | 0 | tsc --noEmit |
| Typecheck server (server hunk) | `pnpm --filter @noname/server typecheck` | 0 | tsc --noEmit |
| Biome on changed files | `pnpm exec biome check <7 changed source/test files>` | 0 | 7 files, no fixes needed |

Not run (coordinator-owned): full suite, build, contracts check, live browser walk, server/stack/DB.

## Evidence

- Live (coordinator, main worktree; not re-run here): `after url http://noname-platform.localhost:5173/admin`
  and `/admin/platform` → `after text Loading…`; `session token present true`; last `api requests`
  = `GET /api/tenants/resolve/noname-platform` (200 in the two response-only runs; request without
  response in the instrumented run). No `/session`, no `/api/edge/schema/...` requested.
- This lane, read-only curl probe against the running :5173 (Host via `curl --resolve`), operator
  token: resolve 200; session 200 (empty roles/permissions); schema `admin_platform` 200 panel;
  schema `admin_home` 200 NoAccessPanel.
- Probe scripts (local, not committed) under `.dsh/scratch/diag/`: `probe-resolve.mjs`,
  `probe-resolve-host.mjs`, `probe-admin-home.mjs`.
- No live browser walk was performed in this lane (forbidden by the lane brief); the coordinator
  owns the post-merge walk.

## Blockers

- none.

## Resume here

> Branch from the commit on `lane/platform-boot` (see `git log -1` after handoff). Re-read RFC §2.3
> and §7 phase 1. The boot fix is at `packages/client/src/platform/use-app-page-loader.ts:282-290`,
> the callback at `packages/client/src/auth/callback-page.tsx:23-29`, and the interim `/admin`
> platform home at `packages/server/src/domains/edge/service.ts:182-196`. Run
> `pnpm vitest run packages/client/src/platform/use-app-page-loader.boot.test.tsx` and
> `pnpm vitest run packages/server/src/domains/edge/service.test.ts`. Coordinator next: review,
> merge, then walk `/admin` and `/admin/platform` on the merged SHA as `operator@noname.localhost`
> and confirm the tenants/schedules view loads; confirm tenant admin at `/admin/platform` still sees
> "This panel is not available".
