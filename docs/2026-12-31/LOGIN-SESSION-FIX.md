# Login session fix — encrypted-cookie refresh plan

**Date:** 2026-12-31
**Status:** owner-approved; implemented and merged at `b64e1beb`; wave gate green; live walk **not yet run** (owner-run, remote infra blocked)
**Decision:** [ADR — stateless encrypted-cookie session](ADR-ENCRYPTED-COOKIE-SESSION.md)
**Implementation evidence:** [L171 — encrypted-cookie login/session fix](../progress/L171-login-encrypted-cookie.md) · [L173 — login evidence close-out](../progress/L173-login-evidence.md)
**Live verification (pending):** [WALK-LOGIN-COOKIE.md](WALK-LOGIN-COOKIE.md) · [evidence template](WALK-LOGIN-COOKIE-EVIDENCE.md)
**Scope:** fix the forced re-login after ZITADEL access-token expiry and make login shared across same-origin tabs. **No server-side session store.** Host/origin separation and tenant-code isolation are deferred; the live walk is deferred to the owner because remote infra (`192.168.2.16`) is down.

## Problem (before the change)

The app requested only a ZITADEL access token. The OIDC scope had no `offline_access`, and the token exchange kept
only `access_token`, `expires_in` and `id_token` ([ZITADEL adapter](../../packages/server/src/domains/auth/adapters/zitadel/client.ts)).
The access token was stored in `sessionStorage` and a JS-written cookie ([session](../../packages/client/src/auth/session.ts)).
On `401`, the client cleared that state and navigated to `/login` ([API client](../../packages/client/src/lib/api.ts)).

Results before the fix:

- after the access token expired — ZITADEL's default is 12h, and a previous walk recorded `expiresIn: 43199`
  ([walk-g](../progress/walk-g.md)) — login was required again;
- reloading did not extend anything; the `exp` was fixed at issuance;
- a fresh tab could not hydrate from the cookie on a real host because it was written with `Domain=.localhost`;
  a fresh tab/browser restart therefore lost the login;
- an already-open tab kept its old token because each tab had its own `sessionStorage`; there was no cross-tab
  token sync;
- the token was readable by JavaScript and the `access_token` cookie was not `HttpOnly`, so XSS could exfiltrate it;
- the production sign-in could likewise not survive closing the tab/browser.

## Target behaviour (as implemented)

1. **Access-token expiry is invisible to the user.** An ordinary request whose access token is within the refresh
   leeway (default 120 s) answers the retryable 401 `session_refresh_required`; the shared browser recovery calls
   `POST /api/auth/session/refresh` once under Web Locks/in-flight and retries the original request once with the
   newest cookie. The user is sent to login only when refresh fails for real (explicit 401
   `session_refresh_failed` from the refresh endpoint, or the retried request still answers 401), on absolute
   session expiry, or on explicit logout. Transient failures keep the cookie and surface a 503.
2. **Login survives reload, fresh same-origin tabs and browser restart** within the idle and absolute limits
   (shared-host defaults 12 h idle / 7 d absolute; D-062). All same-origin tabs share the host-only cookie.
3. **Browser JavaScript never holds an access/refresh token.** No `sessionStorage`/`localStorage` token, no
   JS-readable token cookie, no access/refresh token in a URL or in a completed-login JSON response; the only
   JS-readable cookie is the non-sensitive `__Host-nn_csrf` CSRF companion. MFA challenge state is a short-lived
   login credential, not the app session.
4. **Logout is immediate in that browser.** The edge logout endpoint clears the session and CSRF cookies and calls
   ZITADEL revocation with the refresh token. A ZITADEL revocation failure still clears the cookies but reports
   `data.revoked: false` — recorded residual D-060, not a revocation pass. A copied cookie remains valid until
   expiry (ADR accepted risk, D-065).
5. **Reload never causes a refresh loop.** One shared recovery implementation (Web Locks critical section +
   in-flight promise + one retry); concurrent cookie requests share one refresh call; a transient failure never
   triggers logout or a redirect storm.

## Server-side flow (as implemented)

Cookie writes are split by lifecycle step: the **auth origin** creates the encrypted session cookie at completed
login (it has just exchanged the authorization code and holds the fresh token pair); the **edge** is the sole
decrypt/refresh/reissue owner for every later request. Both use one shared runtime-neutral codec and the same
configured keyring. No other component decrypts or refreshes the cookie, and the auth origin never refreshes after
login.

1. **Login.** For password, MFA and OAuth callback, the **auth origin** completes the ZITADEL code/token exchange
   with `offline_access` requested (`packages/server/src/domains/auth/adapters/zitadel/client.ts`). It retains
   `refresh_token` and the authoritative `expires_in`; a completed login with no refresh token or missing
   `expires_in` fails closed with **503** instead of setting an unrefreshable cookie
   ([`login-session.test.ts`](../../packages/server/src/domains/auth/http/routes/login-session.test.ts),
   [`login.ts`](../../packages/server/src/domains/auth/http/routes/login.ts),
   [`oauth.ts`](../../packages/server/src/domains/auth/http/routes/oauth.ts)). The completed-login response sets the
   encrypted cookie and returns identity only (`email`/`displayName`). An MFA-first-step response may carry
   short-lived `sessionId`/`sessionToken`/`authRequestId`; that is challenge state, not the session, sets no cookie
   and must not be stored as one.
2. **Cookie payload.** `v` (wire version), `kid` (key id), `uid`, `orgId`, `accessToken`, `accessExpiresAt`,
   `refreshToken`, `refreshExpiresAt`, `absoluteExpiresAt`, `idleExpiresAt`, `lastSeenAt`, `csrf`
   ([`cookie-codec.ts:36-52`](../../packages/auth/src/session/cookie-codec.ts)). `refreshExpiresAt` is the app's
   local policy cap (equal to the absolute deadline), not a value ZITADEL returns; a rejected refresh is the
   authority. The edge validates the envelope, `kid`, AEAD authentication, host/surface binding, payload shape and
   idle/absolute/refresh expiry before trusting any field. Nothing in the cookie is trusted without decryption and
   authentication.
3. **Request.** The edge decrypts the cookie ([`workers/src/session.ts:190-272`](../../packages/workers/src/session.ts)).
   If the access token is valid and outside the refresh leeway, inject `Authorization: Bearer <accessToken>` for the
   API origin; the session cookie itself is never forwarded to the origin. If the access token is within the leeway
   (`SESSION_REFRESH_LEEWAY_SECONDS`, default 120 s), return **401 `session_refresh_required`** with no ZITADEL
   call, no `Set-Cookie` and no clearing — for protected, optional-auth and public capability/workflow lanes whose
   cookie Bearer would be used, except routes explicitly marked `anonymousOnInvalidCredential` (analytics ingest
   stays anonymous). If the cookie is missing/malformed/invalid/expired, return `401` (unprotected public lanes may
   proceed anonymously). The edge sets `x-session-expires-at` from the authenticated payload for `/session`, and a
   local idle slide ("touch") re-encrypts at most once per `SESSION_TOUCH_INTERVAL_SECONDS` (default 300 s), capped
   by the absolute deadline, with no token call. Do **not** inject cookie→Bearer on `/api/notifications/stream` or
   collab WebSocket paths; those remain ticket-only even with a valid session cookie.
4. **Refresh.** Only `POST /api/auth/session/refresh` calls ZITADEL
   ([`workers/src/session.ts:326-470`](../../packages/workers/src/session.ts)). It requires exact `Origin` and a
   matching `x-csrf-token`, decrypts the cookie, and returns 200 `{ data: { refreshed: false, expiresAt } }` without
   a token call when another tab already rotated the cookie (access token not near expiry and verifies). Otherwise
   it calls ZITADEL `/oauth/v2/token` with `grant_type=refresh_token` and the public `client_id` (no client
   secret), receives a new access/refresh pair, rotates `accessToken`/`accessExpiresAt`/`refreshToken`, slides idle
   through `touchSession` (capped by the original `absoluteExpiresAt`), and re-encrypts with the shared codec. The
   rotated `Set-Cookie` is built first and carried on **every** response path after rotation: verified → 200
   `{ data: { refreshed: true, expiresAt } }`; invalid new access token → 401 `session_refresh_failed` +
   `Set-Cookie`; verification infrastructure failure → 503 `session_refresh_unavailable` + `Set-Cookie`.
   Pre-rotation failures emit no `Set-Cookie`. `absoluteExpiresAt` is only from the original login; activity may
   slide idle up to that cap.
5. **Single-flight.** The browser-safe shared helper `@noname/auth/session-recovery`
   ([`recovery.ts`](../../packages/auth/src/session/recovery.ts)) owns one Web Locks critical section per browser
   plus an in-flight promise keyed by the refresh endpoint, so concurrent 401s share one refresh call; after a
   successful refresh it retries the original request once with the newest cookie. This is a per-browser,
   per-process guarantee only: without shared server state, two edge replicas or uncoordinated tabs can still
   refresh the same cookie concurrently. ZITADEL rotates refresh tokens, so that race can fail and force a
   re-login; accepted residual D-065.
6. **Refresh failure.** A failed refresh must **not** emit a clearing `Set-Cookie` and leaves the cookie alone:
   invalid refresh → **401 `session_refresh_failed`**; transient ZITADEL network/5xx or missing issuer/client
   config → **503 `session_refresh_unavailable`**; invalid timing/key configuration → **503 `session_config`**
   (fail closed, no ZITADEL call). The shared client recovery classifies only HTTP 401 with
   `code:"session_refresh_failed"` (or a retry that still answers 401) as invalid → logout/revoke once, then
   redirect to `/login`. 401 without that code, 403 (CSRF/origin), 429, 5xx and network errors are transient: keep
   the cookie, no logout/revocation, surface a synthetic 503 `SESSION_REFRESH_UNAVAILABLE`. Do not retry refresh
   indefinitely.
7. **Logout.** The edge-owned, org-independent **`POST /api/auth/logout`** (no `:orgId`;
   [`auth-account.ts`](../../packages/contracts/src/auth-account.ts)) requires exact `Origin`, and a matching
   `x-csrf-token` when a decryptable session cookie authenticates (an expired payload is still decrypted to revoke
   its refresh token). It calls ZITADEL `/oauth/v2/revoke` with the refresh token and the public `client_id`, and
   clears `__Host-nn_session` (+ any presented numbered chunks) and `__Host-nn_csrf` with `Max-Age=0` regardless
   of the revoke result. Response: 200 `{ data: { revoked: true|false }, detail? }`; `revoked:false` is residual
   D-060 and never prevents the browser cookie from being cleared.
8. **Session read.** `GET /api/auth/<orgId>/session` returns the identity, permissions and the session `expiresAt`
   — never tokens ([`session.ts`](../../packages/server/src/domains/auth/http/routes/session.ts)). `expiresAt` is
   derived from the edge-forwarded `x-session-expires-at` header; a direct origin call falls back to the verified
   token's `exp`.

Neither the auth origin nor the edge keeps a per-session row for this. They may keep short-lived in-flight
primitives (a lock, in-flight promise, keyring cache), which are not session storage. The only platform-token
write is an audit row with a hash for a platform-org login (`login.ts:15-40`), not a session record.

## Cookie and key contract (as implemented)

```
Set-Cookie: __Host-nn_session=<v1.kid.iv.ciphertext>; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=<remaining>
Set-Cookie: __Host-nn_session_<i>=<i>.<total>.<part>; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=<remaining>   # only when chunked
Set-Cookie: __Host-nn_csrf=<csrf-token>; Path=/; Secure; SameSite=Lax; Max-Age=<remaining>                       # readable, not HttpOnly
```

- **No `Domain` attribute.** Host-only; each tenant/custom host gets its own cookie. Do not use `.localhost` or a
  parent-domain cookie. Every surface uses its own host-only cookie.
- **Confidentiality + integrity.** AES-256-GCM via WebCrypto, envelope `v1.<kid>.<iv>.<ciphertext>` (base64url
  parts); plaintext is the JSON payload. Do not store a readable/signed-only JWT. Nothing is trusted without
  decrypt + payload validation.
- **Keys.** `SESSION_COOKIE_KEYS` JSON keyring `{ current: { kid, key }, previous?: { kid, key } }` with base64
  32-byte AES-256 keys; fail closed when missing/invalid; `previous` is accepted for decrypt only during rotation
  overlap. The auth origin (root `.env`) and the edge (`packages/workers/.dev.vars`; production Wrangler secret)
  must load the **same configured keyring** (key ids and key material) so the cookie minted at login decrypts at
  the edge and every reissued cookie verifies there. Never log keys, cookies, tokens or decrypted payloads.
  Rotating out every key logs out all browsers.
- **Shared codec.** Encrypt/decrypt, payload validation and the AEAD associated data live in **one runtime-neutral
  codec** (`@noname/auth`, [`cookie-codec.ts`](../../packages/auth/src/session/cookie-codec.ts)) used by both the
  auth origin and the edge; neither side hand-rolls its own cookie format. Cookie names and the CSRF reader have
  one browser-safe home (`@noname/auth/session-cookie`,
  [`browser-cookie.ts`](../../packages/auth/src/session/browser-cookie.ts)), consumed by the client and extensions;
  a guard test (`packages/client/src/auth/session-cookie-literal.test.ts`) keeps the literal single-homed. A codec
  change is a cookie-format change and must roll out on both sides with a version/key overlap.
- **Host binding.** AEAD associated data is
  `noname-session;v=1;kid=<kid>;surface=web;host=<normalized host>`; the host is the browser-facing `Host` header
  (lowercased, trailing dot stripped). A cookie copied to another host or surface fails authentication; `__Host-`
  only constrains where a browser sends it. Both the auth origin and the edge compute the associated data through
  the shared codec.
- **Size.** When the ciphertext exceeds one cookie it is split into numbered `__Host-nn_session_<i>` cookies
  (`i.total.part`, 3000-char parts, maximum 8 chunks); present chunks are reassembled and stale chunks a previous
  larger cookie left behind are cleared. No fallback to JS storage; exceeding the chunk limit fails closed.
  `Max-Age` is `min(idle, absolute, refresh cap) remaining`.
- **CSRF.** Cookie auth is ambient authority. The readable `__Host-nn_csrf` companion is echoed in
  `x-csrf-token`; unsafe cookie-auth requests require an exact allowed `Origin` (the request's own public origin or
  the exact configured `ADMIN_ORIGIN`; missing/mismatch → 403) and a matching `x-csrf-token` (constant-time
  compare), including the refresh and logout endpoints. All WebSocket upgrades require exact `Origin`. CORS
  reflects only allowed origins (`Access-Control-Allow-Credentials: true`, `Vary: Origin`), never a wildcard or
  arbitrary tenant origin ([`origin-guard.ts`](../../packages/workers/src/origin-guard.ts)). GETs remain
  safe/idempotent; do not rely on `SameSite` alone.
- **Strict timing config.** `SESSION_IDLE_SECONDS`, `SESSION_ABSOLUTE_SECONDS` (auth origin) and
  `SESSION_REFRESH_LEEWAY_SECONDS`, `SESSION_TOUCH_INTERVAL_SECONDS` (edge) use a shared strict positive-integer
  parser: blank uses the default; present-but-invalid (`0`, `-1`, `12abc`, `1.5`) throws → 503 fail closed, never a
  silent fallback.

## ZITADEL configuration (as implemented)

- Authorize scope requests `offline_access`; the adapter retains `refresh_token` and the authoritative
  `expires_in` ([`client.ts`](../../packages/server/src/domains/auth/adapters/zitadel/client.ts)).
- **Public OIDC client retained** per the owner brief: `bun run init:zitadel` creates/updates a public
  `OIDC_APPLICATION_TYPE_USER_AGENT` app with `OIDC_AUTH_METHOD_TYPE_NONE` and grant types
  `OIDC_GRANT_TYPE_AUTHORIZATION_CODE` + `OIDC_GRANT_TYPE_REFRESH_TOKEN`
  ([`zitadel-oidc.ts:274-278,309-311`](../../scripts/init/zitadel-oidc.ts)). Refresh and revoke send only the
  public `client_id`; there is no server-only client secret. Converting to a confidential client is deferred
  hardening (D-063).
- Keep `expires_in` authoritative; do not hard-code 3600/43200. A completed login with no refresh token or no
  `expires_in` fails closed 503 (never sets an unrefreshable cookie). Set the ZITADEL access-token lifetime
  shorter if possible (a 10–15 minute access token limits a leaked token's value), but keep it above the edge
  refresh leeway (`SESSION_REFRESH_LEEWAY_SECONDS`, default 120 s) or lower that leeway to match — see the walk
  document's refresh-proof note.
- Defaults in current ZITADEL are access token 12h, refresh-token idle 30 days, refresh-token absolute 90 days; the
  app's idle/absolute policy should be shorter than or equal to these.
- The live prerequisite `bun run init:zitadel` and the refresh-token grant must be verified on the stack before the
  live walk; if init fails or hangs, stop and report — no fallback configuration.

## Session policy (as implemented)

- **Single shared-host window:** default **12 h idle (43,200 s)** and **7 d absolute (604,800 s)** applied to
  every session on the shared host (admin and storefront) until host/origin separation; configurable with
  `SESSION_IDLE_SECONDS` / `SESSION_ABSOLUTE_SECONDS` on the auth origin
  ([`policy.ts:10-21`](../../packages/auth/src/session/policy.ts)). Storefront 7 d idle / 30 d absolute is deferred
  (residual D-062). Invalid present values fail closed 503.
- Enforce the absolute deadline from the original login; activity may slide idle only up to that cap. A pure
  sliding window is not acceptable.
- Enforce idle and absolute server-side from the encrypted payload (on decrypt and at the edge); the cookie
  `Max-Age` is the browser-side backstop and is `min(idle, absolute, refresh cap) remaining`.
- Refresh leeway default 120 s (`SESSION_REFRESH_LEEWAY_SECONDS`); idle-slide persistence interval default 300 s
  (`SESSION_TOUCH_INTERVAL_SECONDS`); a touch reuses the local codec with zero ZITADEL calls.

## Client and extension changes (as implemented)

- Deleted the `sessionStorage` token helper, `setTokenCookie` JS writer, the `access_token` cookie reader,
  `getAccessToken`, `hydrateTokenFromCookie`, the `Authorization` header construction and
  `sessionStorage`/`localStorage` token/identity persistence. All API calls use same-origin `fetch` with the
  cookie (`credentials: "same-origin"`) and `x-csrf-token` from the shared CSRF companion reader
  ([`session.ts`](../../packages/client/src/auth/session.ts)). `apiHeaders()` returns only the CSRF header.
- Login/MFA/callback handlers re-fetch `/session` after login; identity is kept in memory from the last `/session`
  answer (`recordSessionIdentity`), with `hasSessionHint()` (presence of the non-sensitive CSRF companion) as the
  explicit hint instead of local token checks. `sessionUserId`/`sessionUserEmail`/`sessionDisplayName` read the
  remembered `/session` snapshot.
- **Shared browser-safe recovery** in `@noname/auth/session-recovery`
  ([`recovery.ts`](../../packages/auth/src/session/recovery.ts)): one Web Locks critical section
  (`noname-session-refresh`) + in-flight promise keyed by the refresh endpoint, one refresh POST, one retry of the
  original request with the newest cookie; only explicit 401 `session_refresh_failed` (or retry still 401) is
  invalid; 403/429/5xx/network are transient → synthetic 503 `SESSION_REFRESH_UNAVAILABLE`, cookie kept, no logout.
  It skips public auth/signup/tenants/flags/notifications-webhooks/public-forms paths and the refresh/logout paths.
  Consumers: client API (`lib/api.ts`), `extensionFetch` (cart/orders), `forms-api`, `session-replay`,
  `admin-manifest`, `use-app-page-loader` (schema retry + render attribution) and `AccountAvatar`; client
  [`session-refresh.ts`](../../packages/client/src/auth/session-refresh.ts) supplies only the client's
  invalid-session policy (`clientSessionRecoveryOptions`: logout/revoke once, redirect to login) and the
  org-independent logout call. All client consumers that pass `clientSessionRecoveryOptions()` do log out and
  redirect on an explicit invalid refresh. `extensionFetch` passes no `onInvalid` (residual D-061): a truly dead
  refresh token surfaces 401 in cart/orders until a client API call logs out/redirects.
- Logout: `postServerLogout` calls the org-independent `POST /api/auth/logout` with `x-csrf-token`;
  `terminateBrowserSession` single-flights it, clears local identity state and redirects to login. It does not only
  clear local state.
- SSE/tickets: no `?access_token=` fallback; notifications stream is ticket-only with no Bearer injection (edge
  never forwards a cookie-derived or raw Authorization there); collab WebSocket keeps its ticket flow
  ([collab](../../packages/server/src/domains/collab/collab-ticket.ts),
  [stream](../../packages/server/src/platform/stream-ticket.ts)); notification tickets are user-scoped; the flags
  stream ticket is an anonymous org-scoped capability ([flags stream](../../packages/server/src/domains/flags/http/routes/stream.ts)).
- Extensions: [cart](../../packages/extensions/src/commerce/cart.ts) and
  [orders-admin-api](../../packages/extensions/src/commerce/orders-admin-api.ts) use the same-origin cookie +
  `x-csrf-token` via [`shared/fetch.ts`](../../packages/extensions/src/shared/fetch.ts); they no longer read
  `noname:access_token` or send `Authorization`; signed-in vs guest is the non-sensitive CSRF cookie hint; guest
  cart still uses the publishable key; `extensionFetch` consumes the shared recovery (one refresh + one retry) and
  cart state is preserved on a retryable 401.
- Cross-tab: the cookie is shared automatically. Refresh coordination uses the shared Web Locks critical section
  around the one refresh endpoint; `BroadcastChannel` can notify tabs, but it is messaging, not mutual exclusion.
  Existing tabs pick up the new cookie on their next request; login/logout in one tab is visible to other
  same-origin tabs on their next API call. Multi-replica refresh races remain accepted (D-065).

## What this does not fix

- **Host/origin separation** — deferred; admin and storefront currently share a host. The encrypted cookie is not
  a substitute for that split. The shared-host window applies the admin 12 h idle / 7 d absolute policy to
  storefront sessions until then (D-062).
- **Tenant code isolation** — deferred; see [tenant-code isolation research](../research/2026-12-31-tenant-code-isolation-shopify.md).
  Do not run tenant code on the admin/auth origin in the meantime.
- **Instant per-session revocation, logout-all, active-session list, per-device kill switch** — require a
  server-side store/denylist; accepted out of scope in the ADR (D-065). A copied cookie remains valid until expiry
  (or until its refresh token is rejected/revoked); logout revocation failure still clears cookies but reports
  `revoked:false` (D-060).
- **Public OIDC client** — retained (`USER_AGENT`/`NONE`, `client_id` only, no server-only secret); accepted residual
  D-063, confidential-client hardening separate.
- **Extension transport dead-refresh outcome** — `extensionFetch` has no `onInvalid`; as above (D-061).
- **Cross-domain SSO** — host-only cookies do not span domains; ZITADEL's own SSO session may still require
  interaction, and external IdP redirect is currently limited to localhost
  ([oauth.ts](../../packages/client/src/auth/oauth.ts)).
- **Long-lived notification SSE** — an open notification stream is not revoked by logout or cookie-key rotation;
  it was authorized only at connect. No revalidation/close was added (D-064).
- **Live verification** — the unit/integration evidence is green, but the owner-run live walk
  ([WALK-LOGIN-COOKIE.md](WALK-LOGIN-COOKIE.md)) has **not** been run (infra down). Do not claim it as verified.

## Acceptance criteria mapped to implemented tests (live walk pending)

The merged code (base `b64e1beb`) has the following tests; the live walk is the remaining verification and is
recorded in [WALK-LOGIN-COOKIE-EVIDENCE.md](WALK-LOGIN-COOKIE-EVIDENCE.md). Tests never replace the live walk.

| # | Criterion | Implemented test evidence (merged at `b64e1beb`) | Live walk step |
|---|---|---|---|
| 1 | A request inside/near access-token expiry recovers transparently via one refresh + one retry; no login form | `packages/auth/src/session/recovery.test.ts` (shared Web Locks single-flight + one retry); `packages/client/src/lib/api-session-recovery.test.ts` (401 → refresh → retry; invalid vs transient); `packages/workers/src/routes/proxy-session.test.ts` (near-expiry → 401 `session_refresh_required`, zero token calls; refresh rotation; rotated Set-Cookie on every post-rotation path) | Refresh proof (pending) |
| 2 | Fresh same-origin tab / browser restart within idle window is signed in; after absolute deadline not | `packages/auth/src/session/cookie-codec.test.ts` (idle/absolute/refresh expiry enforced on decrypt; Max-Age policy); shared host-only cookie design | Cross-tab/reload (pending) |
| 3 | No tokens in `sessionStorage`/`localStorage`/`document.cookie`; completed-login JSON has no access/refresh token; no `?access_token=` | `packages/client/src/auth/session.test.ts` ("does not read legacy sessionStorage/localStorage tokens or a JS access_token cookie", "exposes no token-writing, token-reading or token-hydrating helpers", "uses the readable __Host-nn_csrf companion as the CSRF header and session hint", "keeps identity in memory from the last /session answer, not in storage"); `packages/server/src/domains/auth/http/routes/login-session.test.ts` (password/MFA/OAuth set cookie, identity-only body, MFA challenge sets no cookie); `packages/contracts/src/auth-account.test.ts`; `packages/auth/src/http/request-token.test.ts` (query/cookie access_token ignored); `packages/auth/src/session/cookie-codec.test.ts` (cookie flags; CSRF readable) | Login observations (pending) |
| 4 | Concurrent requests share one refresh; loser retries once without clearing; true failure → one logout/redirect after retry; transient ZITADEL 5xx/network keeps cookie and returns 503 | `packages/auth/src/session/recovery.test.ts`; `packages/client/src/auth/session-refresh.test.ts`; `packages/client/src/lib/api-session-recovery.test.ts` (403/429/500/502/503 + 401 without `session_refresh_failed` are transient; explicit invalid logs out); `packages/workers/src/routes/proxy-session.test.ts` (two concurrent near-expiry normal requests → 401, zero token calls; refresh only endpoint; 401 `session_refresh_failed` no clear; 503 keeps cookie; 401/503 after rotation still carry Set-Cookie; invalid timing env → 503 `session_config`) | Refresh proof (pending) |
| 5 | Logout in one tab clears cookies; another tab's next request is 401 and redirects to login | `packages/workers/src/routes/proxy-session.test.ts` (logout is org-independent on localhost with no tenant slug; revoke + clear session/CSRF cookies; revocation response observed); `packages/client/src/auth/session-refresh.test.ts` (single-flight org-independent logout); `packages/contracts/src/auth-account.test.ts` (logout/refresh route descriptors) | Logout revocation + Cross-tab (pending) |
| 6 | Cookie flags and host-only scope on the wire; cookie copied to another host rejected; same-host copied cookie valid until expiry/revocation (accepted) | `packages/auth/src/session/cookie-codec.test.ts` (HttpOnly/Secure/SameSite=Lax/Path=/ no Domain; CSRF readable; chunking; host binding/AAD; tamper; wrong kid; rotation overlap; expiry); `packages/workers/src/routes/proxy-session.test.ts` (host binding) | Login cookie flags + Refresh rotated Set-Cookie (pending) |
| 7 | Same-site cross-origin cookie mutation without Origin/CSRF fails; collab WS without ticket closes `4401`; notification SSE without ticket 401 and no Bearer injected; flags SSE ticket anonymous/org-scoped; open notification SSE survives logout/ticket expiry (residual) | `packages/workers/src/routes/proxy-session.test.ts` (missing CSRF → 403; Origin refusal; notifications stream with/without ticket gets no Authorization; collab WS no-ticket no Authorization); `packages/extensions/src/commerce/cookie-session.test.ts` + `actions.test.ts` (CSRF header, no Authorization/access token); `packages/auth/src/http/request-token.test.ts`; residual D-064 | Smoke: tickets/streams (pending) |
| 8 | Encrypted payload unreadable to JS; tampering fails authentication; wrong `kid`/expired `absoluteExpiresAt` rejected | `packages/auth/src/session/cookie-codec.test.ts` (AEAD, tamper, wrong kid, rotation overlap, idle/absolute/refresh expiry, chunking) | Login observations (pending) |
| 9 | A cookie minted by the auth origin at completed login decrypts and refreshes at the edge with the shared runtime-neutral codec and same configured key; origin never reissues; edge is sole decrypt/refresh/reissue owner | `packages/server/src/domains/auth/http/routes/login-session.test.ts` (origin sets `__Host-nn_session` + CSRF cookie at completed login; identity only; fails closed without refresh token); `packages/workers/src/routes/proxy-session.test.ts` (edge decrypt/inject/refresh/reissue/logout); `packages/auth/src/session/cookie-codec.test.ts` (shared codec) | Login → Refresh proof (pending) |

Parent-failing proof and full lane evidence are in the [L171 progress](../progress/L171-login-encrypted-cookie.md);
the merge/wave evidence is in the [L173 progress](../progress/L173-login-evidence.md).

## References

- [ADR — stateless encrypted-cookie session](ADR-ENCRYPTED-COOKIE-SESSION.md)
- [Owner-run live walk](WALK-LOGIN-COOKIE.md) and [blank evidence template](WALK-LOGIN-COOKIE-EVIDENCE.md) — **not run**
- [Session client code](../../packages/client/src/auth/session.ts) and [API 401 handling](../../packages/client/src/lib/api.ts)
- [Session cookie codec](../../packages/auth/src/session/cookie-codec.ts), [deadline/refresh policy](../../packages/auth/src/session/policy.ts), [shared recovery](../../packages/auth/src/session/recovery.ts), [browser cookie names](../../packages/auth/src/session/browser-cookie.ts)
- [Edge session handler](../../packages/workers/src/session.ts), [origin/CSRF guard](../../packages/workers/src/origin-guard.ts), [proxy](../../packages/workers/src/routes/proxy.ts)
- [Auth-origin cookie builder](../../packages/server/src/domains/auth/http/session-cookie.ts), [login route](../../packages/server/src/domains/auth/http/routes/login.ts), [session route](../../packages/server/src/domains/auth/http/routes/session.ts)
- [Auth account route contract](../../packages/contracts/src/auth-account.ts), [ZITADEL adapter](../../packages/server/src/domains/auth/adapters/zitadel/client.ts), [ZITADEL init](../../scripts/init/zitadel-oidc.ts)
- [Auth.js session strategies](https://authjs.dev/concepts/session-strategies)
- [Auth.js refresh-token rotation](https://authjs.dev/guides/refresh-token-rotation)
- [ZITADEL refresh tokens](https://help.zitadel.com/how-to-enable-and-receive-refresh-tokens)
- [OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
