# ADR — Stateless encrypted-cookie session, no server-side session store

**Date:** 2026-12-31
**Status:** accepted (owner-approved); implemented and merged at `b64e1beb`; wave gate green; live walk **not yet run** (owner-run; remote infra blocked)
**Decision owner:** owner (session, 2026-12-31)
**Implementation evidence:** [L171 — encrypted-cookie login/session fix](../progress/L171-login-encrypted-cookie.md) · [L173 — login evidence close-out](../progress/L173-login-evidence.md)
**Related:** [Login session fix](LOGIN-SESSION-FIX.md) · [Owner-run live walk](WALK-LOGIN-COOKIE.md) · [Live-walk evidence template](WALK-LOGIN-COOKIE-EVIDENCE.md) · [Tenant-code isolation research](../research/2026-12-31-tenant-code-isolation-shopify.md) · [RFC-PACK-001](../2026-11-26/RFC-PACK-001-TRUST-MODEL.md)

## Context (before the change)

Before this change, the login flow received a ZITADEL access token and no refresh token: the OIDC scope had no
`offline_access`, and the code exchange kept only `access_token`, `expires_in` and `id_token` ([ZITADEL adapter](../../packages/server/src/domains/auth/adapters/zitadel/client.ts)). The client stored the access token in `sessionStorage` and in a JavaScript-written cookie, then cleared both and redirected to `/login` on the first API `401` ([session](../../packages/client/src/auth/session.ts), [API client](../../packages/client/src/lib/api.ts)).

ZITADEL's default access-token lifetime is 12 hours; a previous live walk recorded `expiresIn: 43199`
([walk-g](../progress/walk-g.md)). A page reload could not extend that expiry; only a new login could. The cookie
used `Domain=.localhost`, so a real host dropped it and the session did not survive a fresh tab or browser restart
([ANALYSIS-DEV-ONLY-SHORTCUTS F4](../2026-11-27/ANALYSIS-DEV-ONLY-SHORTCUTS.md)). WebSocket and SSE already used
short-lived tickets, but the SSE client still had an `?access_token=` fallback.

The owner chose:

- use a **stateless encrypted-cookie session on every surface**;
- **no server-side session store** for this update (no session table or Redis record);
- defer **host/origin separation** and tenant-code isolation to separate work.

This ADR records the session decision. It does not claim that host separation or tenant-code isolation is done, and
it does not make same-origin tenant code safe: an encrypted `HttpOnly` cookie prevents tenant code from *reading*
the credential, not from making authenticated same-origin requests.

## Implementation status

- Implemented by L171 (`task-2`, fix rounds `task-13`/`task-16`) and merged at
  `b64e1beb2260dc32c03e30a0bfbda67c31b97dff` (merge request `mybvvtjj-86f91c1c`).
- Wave gate `mybwh8et-5aea909b` passed full `bun run verify` (10,019 tests, 0 fail) and `bun run build` (exit 0).
- **Live walk is not done.** The owner will run [WALK-LOGIN-COOKIE.md](WALK-LOGIN-COOKIE.md) when remote infra
  (`192.168.2.16`) is back; the stack refresh failed at infrastructure, not code. Do not read the green unit
  evidence as a live pass. The blank record is [WALK-LOGIN-COOKIE-EVIDENCE.md](WALK-LOGIN-COOKIE-EVIDENCE.md).

## Decision (as implemented)

1. **The browser receives one encrypted, authenticated cookie per host.** The payload holds the ZITADEL access
   token, refresh token and expiry data — `v`, `kid`, `uid`, `orgId`, `accessToken`, `accessExpiresAt`,
   `refreshToken`, `refreshExpiresAt`, `absoluteExpiresAt`, `idleExpiresAt`, `lastSeenAt`, `csrf` — and no
   per-login row is kept server-side. The value is AEAD-encrypted with AES-256-GCM through WebCrypto (envelope
   `v1.<kid>.<iv>.<ciphertext>`, base64url parts) in the shared runtime-neutral codec
   ([`cookie-codec.ts`](../../packages/auth/src/session/cookie-codec.ts)). It is encrypted and
   integrity-protected, not merely signed: a signed-but-readable JWT would expose the refresh token. The AEAD
   associated data is `noname-session;v=1;kid=<kid>;surface=web;host=<normalized host>`; nothing in the cookie is
   trusted without decryption, authentication and payload validation. Idle, absolute and refresh-cap expiry are
   enforced on decrypt ([`cookie-codec.ts:282-291`](../../packages/auth/src/session/cookie-codec.ts)).
2. **Cookie contract.** `__Host-nn_session=<opaque-ciphertext>; Path=/; HttpOnly; Secure; SameSite=Lax;
   Max-Age=<remaining>` with **no `Domain` attribute** ([`cookie-codec.ts:380-423`](../../packages/auth/src/session/cookie-codec.ts)).
   Every surface uses its own host-only cookie; no parent-domain cookie is introduced. All same-origin tabs share
   the login automatically. When the ciphertext exceeds one cookie, it is split into numbered chunks
   `__Host-nn_session_1`, `_2`, … (each `index.total.part`, 3000-char parts, max 8 chunks), and leftover chunks
   from a previously larger cookie are cleared. A companion **readable** cookie
   `__Host-nn_csrf=<csrf-token>; Path=/; Secure; SameSite=Lax; Max-Age=<remaining>` (not `HttpOnly`) carries the
   per-session CSRF token that same-origin script echoes as `x-csrf-token`. Both names and the reader have one
   home in [`browser-cookie.ts`](../../packages/auth/src/session/browser-cookie.ts) (`@noname/auth/session-cookie`).
3. **Cookie writes split by lifecycle step, with one shared codec and keyring.** The **auth origin** creates the
   encrypted session cookie at completed password/MFA/OAuth login — it has just exchanged the authorization code
   and holds the fresh token pair — and never decrypts or refreshes afterwards ([`session-cookie.ts`](../../packages/server/src/domains/auth/http/session-cookie.ts)).
   The **edge BFF** is the sole owner of decrypt/refresh/reissue for every later request ([`workers/src/session.ts`](../../packages/workers/src/session.ts));
   no other component decrypts or refreshes the cookie, and the auth origin never refreshes a session. Both use
   the same runtime-neutral codec (`@noname/auth`) and the same configured keyring, so the cookie minted at login
   verifies at the edge and every reissued cookie stays readable there. Host binding is what rejects a cookie
   copied to another host; `__Host-` only constrains where a browser sends it.
4. **Normal requests never call ZITADEL; a near-expiry access token is a retryable 401.** When the access token
   is within `SESSION_REFRESH_LEEWAY_SECONDS` of expiry (default **120 s**), an ordinary request returns HTTP 401
   `{ error: "Session refresh required", code: "session_refresh_required" }` with **no ZITADEL call, no
   Set-Cookie and no clearing** ([`workers/src/session.ts:235-240`](../../packages/workers/src/session.ts),
   [`proxy.ts:315-325`](../../packages/workers/src/routes/proxy.ts)). This applies to protected, optional-auth and
   public capability/workflow lanes whose cookie Bearer would be used, except routes explicitly marked
   `anonymousOnInvalidCredential` (e.g. analytics ingest stays anonymous by design). A locally re-encrypted idle
   slide ("touch", at most once per `SESSION_TOUCH_INTERVAL_SECONDS`, default 300 s) slides idle up to the
   absolute cap with zero token calls.
5. **`POST /api/auth/session/refresh` is the only refresh caller.** A dedicated, org-independent refresh endpoint
   ([route contract](../../packages/contracts/src/auth-account.ts), [`workers/src/session.ts:326-470`](../../packages/workers/src/session.ts))
   requires exact `Origin` plus a matching `x-csrf-token`. It is the only code path that calls ZITADEL
   `/oauth/v2/token` with the rotating refresh token (`grant_type=refresh_token`, public `client_id`). If another
   tab already rotated the cookie (token not near expiry and verifies), it answers 200
   `{ data: { refreshed: false, expiresAt } }` without calling ZITADEL. After rotation it builds the rotated
   payload and `Set-Cookie` first, then verifies the new access token: every response path after rotation carries
   the rotated `Set-Cookie` — verified → 200 `{ data: { refreshed: true, expiresAt } }`; invalid new access token
   → 401 `session_refresh_failed` + `Set-Cookie`; verification infrastructure failure → 503
   `session_refresh_unavailable` + `Set-Cookie`. A failed refresh **never clears the cookie**: pre-rotation invalid
   refresh → 401 `session_refresh_failed`; transient ZITADEL network/5xx or missing config → 503
   `session_refresh_unavailable`; invalid timing/key configuration → 503 `session_config` (fail closed).
6. **Browser shared recovery retries once with the newest cookie.** Every cookie transport uses the shared
   browser-safe `@noname/auth/session-recovery` helper ([`recovery.ts`](../../packages/auth/src/session/recovery.ts)):
   one Web Locks critical section (`noname-session-refresh`) plus an in-flight promise keyed by the refresh path,
   one refresh call, then one retry of the original request with the browser's newest cookie. Only an explicit 401
   `session_refresh_failed` (or a retry that still answers 401) is an invalid-session signal → logout/revoke then
   redirect to login; 403/429/5xx/network are transient and surface a synthetic 503
   `SESSION_REFRESH_UNAVAILABLE` while keeping the cookie (no logout). A failed refresh never emits a clearing
   `Set-Cookie` and is never retried indefinitely. This is a per-browser, per-process guarantee only; races across
   edge replicas remain an accepted residual (D-065).
7. **Completed login responses stop returning tokens.** Password login, OAuth callback and MFA verification set the
   cookie at the auth origin and return identity only (`email`/`displayName`, `loginIdentitySchema`); no
   access/refresh/id token appears in a completed-login JSON body
   ([`auth-account.ts`](../../packages/contracts/src/auth-account.ts), [`login.ts`](../../packages/server/src/domains/auth/http/routes/login.ts),
   [`oauth.ts`](../../packages/server/src/domains/auth/http/routes/oauth.ts)). An MFA challenge response may carry
   its short-lived `sessionId`/`sessionToken`/`authRequestId`; it is login state, not the app session, sets no
   cookie and must not be persisted as one. The client uses `/session` for identity, permissions and the
   server-derived `expiresAt` (the edge forwards `x-session-expires-at` from the authenticated payload; the direct
   origin fallback is the verified token `exp`), never tokens. No access or refresh token is written to
   `sessionStorage`, `localStorage`, a JS-readable cookie or a URL.
8. **Transport auth stays explicit.** Collab WebSocket and notification SSE tickets are user-scoped and minted only
   through an authenticated request; the **flags SSE ticket is an anonymous org-scoped capability** (minted from
   `x-org-id` alone) and must never be treated as proof of a user session. WebSocket/SSE endpoints accept tickets,
   not the session cookie. The edge never forwards cookie-derived or raw Bearer to `/api/notifications/stream` or
   collab WebSocket paths, with or without a ticket ([`proxy.ts:263-266`](../../packages/workers/src/routes/proxy.ts));
   the `?access_token=` and `access_token` cookie auth paths are deleted (Bearer is header-only for non-cookie
   clients). Every cookie-authenticated HTTP mutation requires an exact allowed `Origin` (the request's own public
   origin or the exact configured `ADMIN_ORIGIN`; missing/mismatch → 403) and an `x-csrf-token` matching the
   decrypted payload; all WebSocket upgrades require exact `Origin`; CORS reflects only those allowed origins (no
   wildcard/tenant echo); GETs remain safe/idempotent ([`origin-guard.ts`](../../packages/workers/src/origin-guard.ts)).
   Notifications SSE checks its ticket only at connect, so an open stream is not closed by logout or ticket expiry
   (accepted residual D-064).
9. **Key management.** `SESSION_COOKIE_KEYS` is a JSON keyring `{ current: { kid, key }, previous?: { kid, key } }`
   with base64 32-byte AES-256 keys; parsing fails closed when missing/invalid. The cookie/envelope/AAD carry the
   `kid`; the `previous` key is accepted for decrypt only during a rotation overlap
   ([`cookie-codec.ts:70-126,155-160`](../../packages/auth/src/session/cookie-codec.ts)). The auth origin (`.env`)
   and the edge (`packages/workers/.dev.vars`; production Wrangler secret) must hold the **same configured keyring**.
   The key is never committed or logged. A key compromise forges sessions; rotating out every key logs out all
   browsers; loss/rotation without overlap logs everyone out.
10. **Logout is org-independent and clears cookies.** `POST /api/auth/logout` (no `:orgId`;
    [`auth-account.ts`](../../packages/contracts/src/auth-account.ts)) requires exact `Origin`, and a matching
    `x-csrf-token` when a decryptable session cookie authenticates (an expired payload is still decrypted to revoke
    its refresh token). It calls ZITADEL `/oauth/v2/revoke` with the refresh token (`client_id` only, no secret) and
    clears `__Host-nn_session` (plus any presented numbered chunks) and `__Host-nn_csrf` with `Max-Age=0` regardless
    of the revocation result ([`workers/src/session.ts:472-533`](../../packages/workers/src/session.ts)). A logout
    revocation failure still clears the browser cookies but returns `data.revoked: false` (D-060); it is not a
    revocation pass. Logout cannot revoke a copy of the cookie that already left the browser.

## Why this shape was chosen

It is the only option that satisfies the owner's constraints — persistent login across reload/new tabs, tokens not
readable by XSS, and no server-side session store. Auth.js documents the same shape as its JWT session strategy
(encrypted JWT in an `HttpOnly` cookie) and supports a database session as the stronger alternative
([session strategies](https://authjs.dev/concepts/session-strategies)); its refresh-token guide stores the refresh
token either in an encrypted JWT cookie or in a database ([refresh rotation](https://authjs.dev/guides/refresh-token-rotation)).
OAuth 2.0 for Browser-Based Apps recommends a BFF over browser-held tokens ([RFC 10017](https://oauth.net/2/browser-based-apps/));
this is a stateless encrypted-cookie variant of that shape. The chosen AES-256-GCM/WebCrypto codec adds no runtime
dependency and works on both Bun and Workers; the auth-origin-creates / edge-refreshes split keeps one component
calling ZITADEL with a rotating refresh token while still letting the origin set the cookie at the moment it has the
fresh pair.

## Alternatives considered

| Alternative | Why not chosen |
|---|---|
| **Server-side session store** (opaque session ID; Postgres/Redis row) | Stronger: instant per-session revocation, logout-all, active-session list, and an easy place to serialize refresh. Rejected for this update by the owner; the row is small, so it remains a later upgrade if those controls become required (D-065). |
| **Keep access token in `sessionStorage` / JS cookie and add a refresh timer** | XSS can read the long-lived refresh token; the cross-tab and production-cookie defects remain. Not acceptable. |
| **Longer-lived access token** | Extends the theft window and still has no refresh path; a reload still cannot extend it. |
| **Silent OIDC re-authentication (`prompt=none` iframe)** | Depends on ZITADEL's SSO cookie and third-party-cookie policy, and cannot renew a session after the ZITADEL session is gone. Not a reliable primary path. |
| **Plain signed JWT cookie containing tokens** | The payload is readable; signing is integrity, not confidentiality. Rejected in favour of AEAD encryption. |

## Consequences and accepted residual risks

- **Weaker revocation (D-065).** Logout clears the browser cookie, but a copied cookie keeps working until its
  expiry or until ZITADEL revokes the refresh token. There is no per-session/device kill switch and no
  active-session list without adding state. "Log out everyone" is coarse: revoke ZITADEL refresh tokens and rotate
  the cookie encryption key (logs out all browsers). Existing access tokens remain valid until their own expiry.
  A logout revocation failure clears cookies but reports `revoked:false` (D-060).
- **Refresh-rotation race (D-065).** Without shared server state, two concurrent refreshes — from tabs not covered
  by a browser lock or from two edge replicas — can both use the same refresh token; one may fail after ZITADEL
  rotates it. The client uses one refresh endpoint under a per-browser Web Locks critical section and retries once
  with the newer cookie; races across edge replicas remain accepted and can force a re-login. This is the main
  reliability cost of omitting the session store ([ZITADEL reuse issue](https://github.com/zitadel/zitadel/issues/9631),
  [Auth.js race warning](https://authjs.dev/guides/refresh-token-rotation)).
- **Key risk.** Encryption keys are high-value secrets. Leakage forges sessions; loss/rotation without the previous
  key logs everyone out. Keys are provisioned from a secret manager (Wrangler secret / local env), not the
  repository; rotation needs the current+previous overlap.
- **Cookie size.** Access and refresh tokens can approach the browser's 4 KiB cookie limit with encryption
  overhead. Implemented: 3000-char parts in up to 8 `__Host-nn_session*` cookies, with stale chunks cleared. A
  payload beyond that limit fails closed (no JS-storage fallback); a smaller stored payload is the remaining
  option.
- **Notification stream survives logout (D-064).** Notification SSE verifies the stream ticket at connect only; an
  already-open connection remains until closed, even after ticket expiry, logout or cookie-key rotation. Collab
  WebSocket closes when its ticket expires. No revalidation/close was added.
- **Public OIDC client retained (D-063).** The update keeps the public `USER_AGENT`/`NONE` ZITADEL client: refresh
  and revoke send `client_id` only, with no server-only client secret. This weaker posture is accepted for this
  update; converting to a confidential client is separate hardening.
- **Shared-host session window (D-062).** The default 12 h idle / 7 d absolute admin window applies to every
  session on the shared host, including storefront sessions; storefront 7 d / 30 d is deferred until host/origin
  separation (or an explicit owner decision / env override).
- **Extension transport invalid-session gap (D-061).** `extensionFetch` does not pass `onInvalid`; a truly dead
  refresh token surfaces 401 in cart/orders extension paths until a client API call logs out and redirects. Client
  forms/replay/avatar/loader/API paths pass the shared client recovery options and do log out/redirect.
- **Same-origin XSS and tenant code remain fatal.** `HttpOnly` stops token theft, not same-origin script action.
  Origin separation and isolated tenant execution are still required before tenant code runs on an admin/auth
  origin. See the [tenant-code isolation research](../research/2026-12-31-tenant-code-isolation-shopify.md).
- **Accepted out of scope:** host/origin separation and tenant-code isolation are deferred, not optional forever; a
  server-side session store is rejected for this update, so per-device revocation and active-session management
  are unavailable until that decision changes. None of this is claimed complete. Residuals D-060..D-065 are in the
  [discoveries ledger](../progress/discoveries.md).

## References

- [Current session client code](../../packages/client/src/auth/session.ts) and [shared session recovery](../../packages/auth/src/session/recovery.ts)
- [Session cookie codec](../../packages/auth/src/session/cookie-codec.ts), [deadline/refresh policy](../../packages/auth/src/session/policy.ts), [browser cookie names](../../packages/auth/src/session/browser-cookie.ts)
- [Edge session handler](../../packages/workers/src/session.ts), [origin/CSRF guard](../../packages/workers/src/origin-guard.ts), [proxy](../../packages/workers/src/routes/proxy.ts)
- [Auth-origin cookie builder](../../packages/server/src/domains/auth/http/session-cookie.ts), [login route](../../packages/server/src/domains/auth/http/routes/login.ts), [session route](../../packages/server/src/domains/auth/http/routes/session.ts)
- [Auth account route contract](../../packages/contracts/src/auth-account.ts), [ZITADEL adapter](../../packages/server/src/domains/auth/adapters/zitadel/client.ts), [ZITADEL init](../../scripts/init/zitadel-oidc.ts)
- [Login session fix](LOGIN-SESSION-FIX.md) — implementation contract and implemented tests
- [Owner-run live walk](WALK-LOGIN-COOKIE.md) and [blank evidence template](WALK-LOGIN-COOKIE-EVIDENCE.md) — **not run**
- [L171 implementation evidence](../progress/L171-login-encrypted-cookie.md) and [L173 evidence close-out](../progress/L173-login-evidence.md)
- [Tenant-code isolation research](../research/2026-12-31-tenant-code-isolation-shopify.md)
- [Auth.js: session strategies](https://authjs.dev/concepts/session-strategies), [refresh-token rotation](https://authjs.dev/guides/refresh-token-rotation)
- [OAuth 2.0 for Browser-Based Apps](https://oauth.net/2/browser-based-apps/)
- [ZITADEL: enable refresh tokens](https://help.zitadel.com/how-to-enable-and-receive-refresh-tokens), [token lifetimes](https://help.zitadel.com/configure-oidc-token-lifetimes-in-zitadel)
