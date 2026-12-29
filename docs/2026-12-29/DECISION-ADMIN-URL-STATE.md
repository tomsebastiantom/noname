# Decision — one app URL state layer for deep links

**Status:** implemented and merged to `main` at `e1ff74df`; independent review fixes followed on `main`
(findings and resolutions in [REVIEW-ADMIN-URL-STATE.md](REVIEW-ADMIN-URL-STATE.md)). **No live walk was
run by owner instruction:** the walk checklist is [WALK-ADMIN-URL-STATE.md](WALK-ADMIN-URL-STATE.md).

**Date:** 2026-12-29 (America/New_York). **Base:** `main @ 396602f3` (includes flags Slice A/B and the
list-state sweep).

## Problem

Admin URL state was implemented per screen. Replay owned its own `readSessionIdFromUrl`/`writeSessionIdToUrl`
and `popstate` listener; content kept a private location mirror and history listener; traces and the platform
tenant link read `window.location.search` once without updating it on selection; the page, layout and workflow
editors read `window.location.pathname` in render; agent screens read the run id and one-shot
`requestReview` flag directly; flags built its own filter URL string. Several list-to-detail clicks used
`window.location.href`, causing a full document reload.

That shape had three consequences beyond duplication:

1. a URL change made by another surface or by browser history did not always update the mounted screen,
   because only readers that subscribed to the location saw it;
2. deep links that were read but not written could not be copied after a row click (trace detail, tenant
   languages);
3. the empty/debounced/clear rules for filter params were reimplemented per screen, and the flags search
   could be reverted by a stale debounce value after Enter changed the URL.

## Options

| Option | Cost / risk | Verdict |
|---|---|---|
| A. Keep one small parser/writer pair per screen | Low initial cost; every screen keeps its own `popstate`, history mode, param-preservation and validation rules. This is what produced the drift above. | Rejected |
| B. Add a routing/search-params library | A new dependency and a second navigation model beside the existing `navigateApp`; the app already routes through its own shell and specs. | Rejected |
| C. One location store plus a typed, generic URL-state hook whose parse/serialize are domain-owned | One implementation of browser mechanics; domains keep their schemas and labels; no dependency; scales from a single query string to a path + multi-field state. | **Chosen** |
| D. Mirror all screen state in a global URL store | URL would try to own drafts, pagination cursors and transient selections too; conflicts with local/server state. | Rejected |

This follows the same separation as the web frameworks' search-parameter hooks (Next.js
`useSearchParams` + `router.replace`, React Router `useSearchParams`, TanStack Router validated search
params): the router/browser layer owns location and history; each route owns the typed schema. Noname's
existing `app-navigation.ts` is the location layer — this decision extends it rather than adding a router.

## Design

- `packages/client/src/platform/app-navigation.ts` owns the one app-relative `AppLocation`
  (`pathname`, `search`, `hash`), a cached stable snapshot, `navigateApp(path, { replace? })`,
  `useAppLocation()` and `useAppPathname()` (a pathname-string snapshot so query-only writes do not
  re-render pathname-only consumers). `navigateApp` compares the complete URL including hash, so a
  hash change is no longer a no-op, and dispatches the same `popstate` notification the browser sends
  on Back/Forward.
- `packages/client/src/platform/app-url-state.ts` owns pure helpers (`appLocationFromHref`,
  `appQueryValue`, `withAppQuery`, `appHref`, `appLocationHref`) and the generic `useAppUrlState` /
  `useAppQueryParam`. `useAppUrlState` takes a domain `parse` and `serialize`, owns initial parse, the
  `popstate` subscription, the current URL, push/replace through `navigateApp`, SSR-safe empty state and an
  optional `beforeLeave` guard. The guard is checked on every URL change (including writes through the
  hook's own setter, because `navigateApp` notifies through `popstate`); it restores the current URL
  and keeps the current value when an editor refuses a navigation (used by content's unsaved-changes
  confirmation).
- Domain URL modules keep only their schema: `content-admin-url.ts`, `flags-url.ts`, the agent path/query
  helpers, layout/search helpers. They no longer read or write the browser location themselves.

Writing rules:

- push is the default for selection changes (replay session, trace, content editor); filters and sanitising
  rewrites use replace;
- the shared query-param hook and serializers built on `withAppQuery` (flags, replay, traces, tenant)
  preserve unrelated query parameters and the hash; full-location serializers (the content workspace and
  the agent-run hand-off) own their complete query shape;
- empty parameters are omitted; a canonical rewrite removes stray `cursor`/`page` from the flags list;
- a URL that fails the domain's validation falls back to a safe value, never a raw echo;
- opaque pagination cursors stay inside the pagers, not in the URL.

## Scope completed

Flags list filters (`q`, status, type) and canonical URL cleanup; session replay `session`; traces
`traceId`; platform tenant languages `tenant`; content workspace filters and editor; agent run
`runId`/`requestReview` and agent-create `agentType`/`prompt`; pages/routes path; layout template path and
segment; workflow path; access tabs; account-security `redirect`/`mfaRequired` reads; public edit/preview
readers and redirect-path building; login storage cleanup; signup verification-token URL scrub. Page and
layout list rows now navigate in-app through `navigateApp` instead of reloading the document.

Review follow-up: preview target/edit-exit URL builders, auth/MFA destination query assembly, the
session/editor login redirect, and the agent-run path now use the shared helpers; trace detail loading
is single-flight and list refresh preserves the open detail; pathname-only consumers no longer
re-render on query writes; the account-security continue redirect is validated with `safeRedirect`.
`AnalyticsEventsAdmin`, added to `main` by the later L146 lane, was also moved onto `useAppUrlState`
while re-checking the platform-wide invariant.

Deliberate boundary: full-page navigations remain full-page — OAuth callback/IdP redirects, logout,
post-login/post-MFA redirects, server preview redirects, preview tab opening and the external form
success/payment redirects. Those are authentication or cross-document transitions, not in-app URL state.
Their path/query building uses the shared location/query helpers; the browser navigation itself stays a
document load because the destination is a different document/auth boundary. `LoginForm` reads its
password-reset/MFA/signup fields once from the shared location; those auth params are parsed by
`viewFromSearch` as domain state, not URL-driven working state.

## Behaviour changes recorded for review

- Traces row selection writes `?traceId=` and Back hides the detail; the platform Languages toggle writes
  and clears `?tenant=`. A trace list refresh keeps the open detail; deep-link/list interactions no
  longer issue duplicate or stale detail requests.
- Page/layout list opening is an in-app navigation; the route id comes from the subscribed location.
- Flags search only writes the settled draft when it still equals the current input, so an older debounce
  value cannot undo an Enter/filter/URL change.
- The flags page removes stray `cursor`/`page` parameters while keeping unrelated query parameters.
- Redirect return targets now preserve the URL fragment (`appLocationHref` includes the hash); this is
  intended and was previously dropped.
- The account-security `redirect` continues to accept only a leading-single-slash same-origin path;
  protocol-relative, absolute and scheme URLs are rejected by `safeRedirect`.

## Security notes

URL values remain untrusted input and are validated by each domain parser; the server's auth, org scope and
permission checks are unchanged. The shared hook never accepts a tenant/permission from the URL. Security
credentials (signup `token`) are still removed from the address bar immediately after being taken; the
signup flow keeps them in session storage, not in a URL or shared state. The existing `redirect` handling
keeps its same-origin validation; `AccountSecurityForm` now uses that shared `safeRedirect` check for
both the continue link and the post-enrollment navigation.

## Verification

- Shared hook tests cover round-trip parsing, push/replace, unrelated-parameter/hash preservation,
  `popstate`, blocked `beforeLeave`, normalization and location subscription.
- Domain tests cover flags URL filters/debounce/paging, replay selection, traces promotion, platform tenant
  toggling, content URL/editor authority, and the existing agent/page/layout/workflow/account behaviour.
- Independent two-axis review of `e1ff74df` and the review-fix verification are recorded in
  [REVIEW-ADMIN-URL-STATE.md](REVIEW-ADMIN-URL-STATE.md).
- The owner requested no live walk here; the combined-live-walk checklist is the walk document above.
- Rollback: revert the lane's commits; no database migration or seed change is involved.
