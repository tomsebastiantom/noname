# impl-platform-boot — human platform-operator browser boot

**State:** implementation + P1 and delta-P2 standards-review fixes done; scoped gates green;
awaiting re-review, merge and the coordinator's live walk.
**Branch / SHA:** lane/platform-boot — round 1 `5af1be3e`, P1 fix commit on top (see `git log -1`),
not pushed; base 15da8b9d.
**Wave:** 1
**Owns:** `packages/client/src/platform/**`, `packages/client/src/main.tsx`, `packages/client/src/auth/**`,
`packages/client/src/admin/components/shell/**` (not needed), minimal `packages/layout-defaults/src/**`
(not needed), related tests. Server and browser-sdk changes were genuinely required (below).
**Updated:** 2026-12-17T14:38:00-05:00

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
trace shows the resolve returns and no `/session` or schema request has been issued at the snapshot
time. Tenant admins on a warm browser (chunk cached by the login page, no replay-import wait) do
not expose it. Same defect class in `AuthCallbackPage`: it awaited the same telemetry init before
navigating after an OIDC code exchange.

**Live confirmation status (P2 note from Standards review):** the source-level dependency is proven
by parent-red tests, but the browser walk has NOT been re-run with a wait for the panel text. The
recorded walk resolved its wait as soon as the URL left `/login`, ~1 s after the redirect, so
"stays on Loading" is a snapshot, not a measured 60 s stall. Do not claim the live root cause is
confirmed until the coordinator re-walks `/admin` and `/admin/platform` waiting for the panel
(e.g. "Tenants") on the merged SHA. If the page then loads without appearing stuck, the live
symptom was measurement timing; the telemetry-gating defect and its regression tests still stand.

**2. No platform `/admin` home.**
`LAYOUT_CATALOGUE` maps `/admin` to `admin_home` (`layout-defaults/src/index.ts:394-409`), whose
`surfaces` are `["tenant"]`. The edge resolves a template only for the org's surface
(`edge/service.ts` `surfaceFor`), so for the platform org `admin_home` resolves to nothing and
`projectVisibility` returns `NoAccessPanel`. Live schema confirms it. The edge — the only side
that knows the org is the platform org — must serve the existing `admin_platform` panel for the
platform surface's home.

### Standards-review P1 fix (round 2)

Dropping the await exposed two losses on the first page:

- `getBrowserSessionId()` was `sdk?.replay.getSessionId() ?? null`, so the first schema request
  had no `x-session-id` while the SDK was starting → the edge could not evaluate the
  session-scoped experience variant for that page.
- `syncBrowserObservabilityContext()` returned early when `sdk === null`, so the schema's
  experience attribution and edge flags were dropped.

Fix, without re-introducing a telemetry wait:

- `packages/browser-sdk/src/index.ts`: export `getBrowserSessionId()`. It reads the same
  `getOrCreateSession()` record `init()` adopts (cheap, sessionStorage) and returns `null` for
  SSR, bots and DNT/GPC — the same signals for which `init()` hands back a disabled SDK.
- `packages/client/src/platform/browser-observability.ts`: client `getBrowserSessionId()` uses
  `sdk.replay.getSessionId()` once the SDK exists, otherwise the cheap SDK read. The page loader
  passes it as `x-session-id` before schema fetch as before.
- `browser-observability.ts`: `syncBrowserObservabilityContext` queues the latest
  context/edgeFlags/options while the SDK is null; `initBrowserObservability` applies it
  (`applyObservabilityContext`) after the SDK is ready and the user is synced. Boot stays
  non-blocking; the first page is attributed and its flags seeded exactly once.

### Delta standards P2 fix (round 3)

`getBrowserSessionId()` read `getOrCreateSession()` without refreshing `lastActivity`. At the 30-minute
idle boundary the first schema request could adopt session A and `init()`, moments later, could find A
expired and mint B — schema header and telemetry then disagreed. Fix: the cheap read now calls
`touchSession(session)` on the record it adopted. Still no SDK start; the privacy gate runs first
(SSR/bots/DNT/GPC return `null` without reading or minting). `init()`'s `getOrCreateSession()` sees the
refreshed record and adopts the same id. Boundary test with a fake clock: a session 1 ms inside the
timeout, advance past the boundary, then `getOrCreateSession()` (what `init()` does) must still return A;
the parent minted a new id.

## Files (all commits on lane/platform-boot)

Round 1 (`5af1be3e`):
- `packages/client/src/platform/use-app-page-loader.ts` — start observability fire-and-forget;
  drop the `await` and the now-redundant immediate `syncObservabilityUserFromSession()`.
- `packages/client/src/auth/callback-page.tsx` — navigate immediately after the code exchange.
- `packages/server/src/domains/edge/service.ts` — for `surface === "platform"` map requested
  `admin_home` to `admin_platform`. Interim until the admin route manifest owns `/admin`
  (RFC §7 phase 4); the client never guesses the surface.
- `packages/client/src/platform/use-app-page-loader.boot.test.tsx`, `packages/client/src/auth/callback-page.test.tsx`,
  `packages/client/src/auth/admin-access.test.tsx`, `packages/server/src/domains/edge/service.test.ts`.

Round 2 (P1):
- `packages/browser-sdk/src/index.ts` — new `getBrowserSessionId()` cheap/privacy-gated read.
- `packages/client/src/platform/browser-observability.ts` — use it when the SDK is pending; queue
  and replay the pending observability context.
- `packages/client/src/platform/browser-observability.deferred.test.tsx` (new) — delayed-init test
  with the real observability module and the real SDK session-id read.
- `packages/browser-sdk/src/session-id.test.ts` (new) — same record as init, DNT gives no id, SSR
  gives null.

Round 3 (delta P2):
- `packages/browser-sdk/src/index.ts` — `getBrowserSessionId()` refreshes the adopted session record
  (`touchSession`) after the privacy gate.
- `packages/browser-sdk/src/session-id.test.ts` — 30-minute boundary test (fake clock) proving the
  cheap read and `init()`'s `getOrCreateSession()` keep the same id.

Environment note (not committed; dist is gitignored): `node scripts/ensure-sdk.mjs` ran the SDK
build so client tests see the new export. `vite build` succeeded; `tsc --emitDeclarationOnly`
could not write in this Windows sandbox (`Access is denied`), so the generated `.d.ts` files were
restored from the main worktree's prebuilt dist with the new `getBrowserSessionId` declaration
appended locally for typecheck. The coordinator's normal build regenerates `dist` from source.
Round 3 did not patch dist; the coordinator rebuilds the SDK dist before merge.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-17 | Telemetry must not gate boot | (a) await observability (current, fails); (b) add a timeout to every telemetry await (still stalls, still couples); (c) start fire-and-forget and let the loader continue. Precedent: Sentry/PostHog/OTel browser SDKs initialize asynchronously without blocking app render. | (c) | Auth check, `/session` and schema no longer depend on a host lookup or a dynamic rrweb import. | Restore the `await` (one line). |
| 2026-12-17 | Platform `/admin` home | (a) add `platform` to `admin_home` surfaces → would serve tenant dashboard to the operator; (b) hardcode the console host in the client → second source of truth; (c) server-side surface-aware template resolution: platform org + `admin_home` → `admin_platform`. Precedent: Django `AdminSite`/`get_urls`, host-based rewrites; the server already owns org→surface. | (c), interim until the manifest route exists | Only the server knows the org is the platform org; no client host/slug assumption. | Revert the edge hunk. |
| 2026-12-17 | OIDC callback telemetry await | (a) leave it; (b) await with timeout; (c) navigate immediately, next document inits telemetry. | (c) | The awaited SDK is discarded on the next navigation. | Restore two lines. |
| 2026-12-17 | P1: session id before SDK | (a) await `init` for the id (re-introduces the gating; P1); (b) replay the schema with the id once ready (double fetch, visible variant flash); (c) export the SDK's own cheap session-record read and use it synchronously. Precedent: analytics SDKs expose a session id/getter without initialising capture; the id is just a storage record. | (c) | One owner of the session record; the header is correct on the first request and `init()` adopts the same id. | Remove the SDK export and fall back to sdk-only (old P1). |
| 2026-12-17 | P1: context before SDK | (a) drop it (P1); (b) re-fetch schema later; (c) queue the latest context and apply on init. | (c) | First page keeps its variant/attribution and flags; no extra request, no wait; latest page wins. | Remove the pending queue and early return. |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Parent red: client boot (round 1) | `pnpm vitest run packages/client/src/platform/use-app-page-loader.boot.test.tsx` @15da8b9d (test only) | 1 | 2 failed / 0 passed — session reads 0 while observability pending |
| Parent red: callback | `pnpm vitest run packages/client/src/auth/callback-page.test.tsx` @15da8b9d (test only) | 1 | 1 failed — no navigation |
| Parent red: edge home | `pnpm vitest run packages/server/src/domains/edge/service.test.ts` @15da8b9d (test only) | 1 | 1 failed / 19 passed — got `admin_home` |
| **P1 parent red: delayed init** | `pnpm vitest run packages/client/src/platform/browser-observability.deferred.test.tsx` @5af1be3e (test + SDK export only) | 1 | 1 failed — `getBrowserSessionId()` was `null` before init |
| **P2 parent red: session boundary** | `pnpm vitest run packages/browser-sdk/src/session-id.test.ts` @0f7aea51 (test only) | 1 | 1 failed / 3 passed — `init()`'s `getOrCreateSession()` minted a new id instead of `session-a` |
| Green: round 1 set | 10 files listed in commit 5af1be3e | 0 | 10 files, 107 tests |
| Green: round 2 focused | `pnpm vitest run packages/client/src/platform/browser-observability.deferred.test.tsx packages/client/src/platform/use-app-page-loader.boot.test.tsx packages/client/src/auth/callback-page.test.tsx packages/client/src/auth/admin-access.test.tsx packages/client/src/platform/use-app-page-loader.test.ts packages/client/src/platform/use-app-page-loader.order.test.tsx packages/client/src/platform-routes.test.ts packages/client/src/layout-catalogue.test.ts packages/server/src/domains/edge/service.test.ts packages/server/src/domains/edge/filter-spec.test.ts packages/server/src/domains/edge/http/schema-permissions.test.ts` | 0 | 11 files, 108 tests |
| Green: all edge domain tests | `pnpm vitest run packages/server/src/domains/edge` | 0 | 9 files, 81 tests |
| Green: all browser-sdk tests | `pnpm vitest run packages/browser-sdk/src` | 0 | 14 files, 57 tests (includes the new session-id boundary test) |
| Green: client guards | path-literals / no-hardcoded-copy / boundary-casts / catalog-vocabulary / surface-coverage / admin-spec-contract | 0 | 6 files, 16 tests |
| Typecheck client | `pnpm --filter @noname/client typecheck` | 0 | tsc --noEmit (after round 2) |
| Typecheck browser-sdk | `pnpm --filter @noname/browser-sdk typecheck` | 0 | tsc --noEmit |
| Typecheck catalog / layout-defaults | `pnpm --filter @noname/catalog typecheck`; `pnpm --filter @noname/layout-defaults typecheck` | 0 | tsc --noEmit (round 1; these packages are unchanged in round 2) |
| Typecheck server | `pnpm --filter @noname/server typecheck` | 0 | tsc --noEmit (round 1) |
| Biome changed files | round 1: 7 files; round 2: 4 files; round 3: 2 files | 0 | no fixes needed |

Not run (coordinator-owned): full suite, build, contracts check, live browser walk, server/stack/DB.

## Evidence

- Live (coordinator, main worktree; not re-run here): `after url .../admin` and `/admin/platform`
  → `after text Loading…`, `session token present true`, last `api requests` = resolve (200 in two
  runs; request-only in the instrumented run). No `/session`, no `/api/edge/schema/...` requested
  at that snapshot. Snapshot ≈ 1 s after redirect; re-walk waiting for panel text is owed.
- Read-only curl probe against the running :5173 (Host via `curl --resolve`): resolve 200; session
  200 (empty roles/permissions); schema `admin_platform` 200 panel; schema `admin_home` 200
  NoAccessPanel.
- Probe scripts (local, not committed) under `.dsh/scratch/diag/`: `probe-resolve.mjs`,
  `probe-resolve-host.mjs`, `probe-admin-home.mjs`.
- No live browser walk performed in this lane (forbidden); coordinator owns it.

## Residual (not fixed here)

- The platform operator's `/session` returns `roles: []`, `permissions: []` (platform roles live on
  the platform project; the session projection does not include them). The platform panel does not
  read `useAdminSession`, so it renders; a general client affordance for platform operators would
  need this server-side. Start: `packages/server/src/domains/edge/http/schema-permissions.ts` works
  around it; `packages/server/src/domains/auth/http/routes/session.ts` does not.
- `PLATFORM_HOST_SLUG` is hardcoded `"platform"` while the seeded console host is
  `PLATFORM_SLUG ?? "noname-platform"`; `resolve/:slug` never returns `platform: true` for the
  seeded host. Not needed for this fix.
- No `platform` nav item exists in `adminShellNavConfig`/`labels.ts`; the operator reaches the
  console by URL (`/admin` now lands on it). Not added — Wave 2 manifest owns nav.
- Observability now starts after `hydrateTokenFromCookie()` without being awaited; the first
  schema request gets the session id cheaply and the pending context is replayed when the SDK is
  ready. Telemetry that never initialises simply never attributes; it never blocks the page.
- Live confirmation of the root cause (waiting for panel text) is still owed by the coordinator.

## Blockers

- none.

## Resume here

> Branch from the latest commit on `lane/platform-boot` (round 1 `5af1be3e` + P1 fix; see
> `git log -1`). The boot fix is at `packages/client/src/platform/use-app-page-loader.ts:282-290`,
> the callback at `packages/client/src/auth/callback-page.tsx:23-29`, the interim `/admin`
> platform home at `packages/server/src/domains/edge/service.ts:182-196`. The P1 fix is in
> `packages/browser-sdk/src/index.ts` (`getBrowserSessionId`) and
> `packages/client/src/platform/browser-observability.ts` (`pendingContext` /
> `applyObservabilityContext`, `getBrowserSessionId`). Run
> `pnpm vitest run packages/client/src/platform/browser-observability.deferred.test.tsx`
> `pnpm vitest run packages/browser-sdk/src` to re-prove it. The round-3 boundary refresh is in
> `packages/browser-sdk/src/index.ts` (`getBrowserSessionId` → `touchSession`), covered by
> `packages/browser-sdk/src/session-id.test.ts`. Coordinator next: re-review, merge,
> then walk `/admin` and `/admin/platform` as `operator@noname.localhost`, waiting for the
> tenants/schedules panel text (e.g. "Tenants"); confirm tenant admin at `/admin/platform` still
> sees "This panel is not available". Note the local SDK `dist` was rebuilt and its `.d.ts`
> restored by hand (environment `tsc` write denial) — run the normal build after merge.
