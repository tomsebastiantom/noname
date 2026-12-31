# Login session fix — encrypted-cookie refresh plan

**Date:** 2026-12-31
**Status:** owner-approved design / not implemented
**Decision:** [ADR — stateless encrypted-cookie session](ADR-ENCRYPTED-COOKIE-SESSION.md)
**Scope:** fix the forced re-login after ZITADEL access-token expiry and make login shared across same-origin tabs. **No server-side session store.** Host/origin separation and tenant-code isolation are deferred.

## Problem

The app requests only a ZITADEL access token. The OIDC scope has no `offline_access`, and the token exchange keeps only `access_token`, `expires_in` and `id_token` ([ZITADEL adapter](../../packages/server/src/domains/auth/adapters/zitadel/client.ts)). The access token is stored in `sessionStorage` and a JS-written cookie ([session](../../packages/client/src/auth/session.ts)). On `401`, the client clears that state and navigates to `/login` ([API client](../../packages/client/src/lib/api.ts)).

Results:

- after the access token expires — ZITADEL's default is 12h, and a previous walk recorded `expiresIn: 43199` ([walk-g](../progress/walk-g.md)) — login is required again;
- reloading does not extend anything; the `exp` is fixed at issuance;
- a fresh tab cannot hydrate from the cookie on a real host because it is written with `Domain=.localhost`; a fresh tab/browser restart therefore loses the login;
- an already-open tab keeps its old token because each tab has its own `sessionStorage`; there is no cross-tab token sync;
- the token is readable by JavaScript and the `access_token` cookie is not `HttpOnly`, so XSS can exfiltrate it;
- the production sign-in can likewise not survive closing the tab/browser.

## Target behaviour

1. **Access token expiry is invisible to the user.** A request near expiry refreshes server-side; the user is only sent to login when refresh fails for real (expired/revoked refresh token, absolute session expiry, or explicit logout).
2. **Login survives reload, fresh same-origin tabs and browser restart** within the idle and absolute limits. All same-origin tabs share the host-only cookie.
3. **Browser JavaScript never holds an access/refresh token.** No `sessionStorage`/`localStorage` token, no JS-readable token cookie, no access/refresh token in a URL or in a completed-login JSON response. MFA challenge state is a short-lived login credential, not the app session.
4. **Logout is immediate in that browser.** The cookie is cleared and the ZITADEL refresh token is revoked. (A copied cookie remains valid until expiry; see the ADR's accepted risk.)
5. **Reload never causes a refresh loop.** A failed refresh lands on `/login` only after one coordinated retry; concurrent requests do not each trigger a logout/redirect storm.

## Server-side flow

Cookie writes are split by lifecycle step: the **auth origin** creates the encrypted session cookie at completed login (it has just exchanged the authorization code and holds the fresh token pair); the **edge** is the sole decrypt/refresh/reissue owner for every later request. Both use one shared runtime-neutral codec and the same configured key. No other component decrypts or refreshes the cookie, and the auth origin never refreshes after login.

1. **Login.** For password, MFA and OAuth callback, the **auth origin** completes the ZITADEL code/token exchange with `offline_access` requested. It receives `access_token`, `refresh_token` and `expires_in`. The completed-login response sets the encrypted cookie and returns identity/expiry only. An MFA-first-step response may carry short-lived `sessionId`/`sessionToken`/`authRequestId`; that is challenge state, not the session, and must not be stored as one.
2. **Cookie payload.** `v` (version), `kid` (key id), `uid`, `orgId`, `accessToken`, `accessExpiresAt`, `refreshToken`, `refreshExpiresAt`, `absoluteExpiresAt`, `lastSeenAt`. `refreshExpiresAt` is the app's local policy cap, not a value ZITADEL returns; a rejected refresh is the authority. The edge validates `kid`, AEAD authentication, host binding and expiry before trusting any field. Nothing in the cookie is trusted without decryption and authentication.
3. **Request.** The edge decrypts the cookie. If the access token is valid (with a small leeway), inject `Authorization: Bearer <accessToken>` for the API origin and forward the request as today. If the cookie is missing/invalid/expired, return `401`. Do **not** inject cookie→Bearer on `/api/notifications/stream` (or make that route reject `Authorization`) so the stream stays ticket-only.
4. **Refresh.** When the access token is near expiry, the edge calls ZITADEL's token endpoint with the refresh token and the server-only client secret, receives a new access/refresh pair, and sets a new cookie on the response. It updates `absoluteExpiresAt` only from the original login; activity may slide the idle deadline up to that cap.
5. **Single-flight.** Use one dedicated refresh endpoint on the edge and a per-browser Web Locks (`navigator.locks`) critical section; other requests wait, then retry after the response's `Set-Cookie`. This is a per-browser, per-process guarantee only: without shared server state, two edge replicas can still refresh the same cookie concurrently. ZITADEL rotates refresh tokens, so that race can fail; it is an accepted residual.
6. **Refresh failure.** A failed refresh must **not** emit a clearing `Set-Cookie`; return `401` and leave the cookie alone. The client retries once with the browser's newest cookie (another tab or response may already have rotated it); only if that retry fails does it call the edge clear/logout endpoint and redirect to `/login`. A transient ZITADEL network/5xx failure returns `503`, keeps the cookie and is not a logout. Do not retry refresh indefinitely.
7. **Logout.** The edge clears the cookie with `Max-Age=0`, calls ZITADEL's revocation endpoint with the refresh token and redirects to `/login`.
8. **Session read.** `/session` returns the identity, permissions and session expiry — never tokens.

Neither the auth origin nor the edge keeps a per-session row for this. They may keep short-lived in-flight primitives (a lock, key cache) but those are not session storage.

## Cookie and key contract

```
Set-Cookie: __Host-nn_session=<aead-ciphertext>; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=<idle>
```

- **No `Domain` attribute.** Host-only; each tenant/custom host gets its own cookie. Do not use `.localhost` or a parent-domain cookie.
- **Confidentiality + integrity.** Encrypt with AEAD (AES-256-GCM or JWE). Do not store a readable/signed-only JWT.
- **Keys.** Load from the secret manager (for example `SESSION_COOKIE_KEYS`); keep a current and previous key for overlap. The auth origin and the edge load the **same configured key ring** (key ids and key material) so the cookie minted at login decrypts at the edge and every reissued cookie verifies there. Never log keys, cookies or decrypted payloads. Rotating out every key logs out all browsers.
- **Shared codec.** Encrypt/decrypt, payload validation and the AEAD associated data live in **one runtime-neutral codec** used by both the auth origin and the edge; neither side hand-rolls its own cookie format. A codec change is a cookie-format change and must roll out on both sides with a version/key overlap.
- **Host binding.** Put the request host (and surface/purpose) in the AEAD associated data and verify it before refresh. `__Host-` does not stop replay on another host if the value is copied; host binding does. Both the auth origin and the edge compute the associated data through the shared codec.
- **Size.** If the payload exceeds the browser's cookie limit, chunk using multiple `__Host-` cookies and reassemble; test the limit. Do not fall back to JS storage. `Max-Age` is `min(idle, absolute remaining)`.
- **CSRF.** Cookie auth is ambient authority. Verify the `Origin` against the admin origin on every state-changing request and add a CSRF token; do not rely on `SameSite` alone (same-site sibling rules).

## ZITADEL configuration

- Add `offline_access` to the authorize scope and enable refresh tokens on the application.
- Prefer a confidential OIDC client (server-side client secret). The current `init:zitadel` creates a public `USER_AGENT` app with auth method `NONE`; convert it or record why a public client is accepted before production.
- Keep `expires_in` authoritative; do not hard-code 3600/43200. Set the ZITADEL access-token lifetime shorter if possible (a 10–15 minute access token limits the value of a leaked one); the refresh-token idle/absolute limits must be at least as long as the app's session policy.
- Defaults in current ZITADEL are access token 12h, refresh-token idle 30 days, refresh-token absolute 90 days; the app's idle/absolute policy should be shorter than or equal to these.

## Session policy

These are proposed defaults, to be confirmed by the owner:

- **Storefront/customer surfaces:** idle 7 days, absolute 30 days.
- **Admin/platform surfaces:** idle 12 hours, absolute 7 days, or shorter if owners accept more re-login.
- Enforce the absolute deadline from the original login; do not let activity extend it. A pure sliding window is not acceptable.
- Enforce idle and absolute server-side from the encrypted payload; the cookie `Max-Age` is the browser-side backstop and is capped by the absolute deadline.

## Client changes

- Delete the `sessionStorage` token helper, the `setTokenCookie` JS writer, the `access_token` cookie reader and `Authorization` header construction. All API calls use same-origin `fetch` with the cookie (default credentials for same-origin).
- Login/MFA/callback handlers stop calling `setSessionToken`; they re-fetch `/session` after login.
- Replace `isLoggedIn()` local-token checks with a `/session` answer (or an explicit non-sensitive session hint). `useAdminSession` already reads `/session`.
- Move JWT-claim helpers to `/session`: `sessionUserId`/`sessionUserEmail` are used by `documents/format-document-activity.ts`, `editor/editor-prefs-api.ts`, `editor/collab/use-layout-collab.ts`, `components/rich-text/use-rich-text-collab.ts`, `editor/collab/collab-display-name.ts`, `platform/browser-observability.ts` and `core/hooks/useCommsInboxStream.ts`. `apiHeaders()` must become cookie-native (or empty) for `lib/api.ts`, `platform/use-app-page-loader.ts`, `platform/admin-manifest.ts`, `core/forms-api.ts`, `data/session-replay.ts`, `platform/browser-observability.ts` and `admin/components/account/AccountAvatar.tsx`; browser-SDK `getHeaders` callers must stop injecting `Authorization`.
- Remove the SSE `?access_token=` fallback and use stream tickets only; keep the WebSocket ticket flow ([collab](../../packages/server/src/domains/collab/collab-ticket.ts), [stream](../../packages/server/src/platform/stream-ticket.ts)). Notification tickets are user-scoped; the flags stream ticket is an anonymous org-scoped capability. See [flags stream](../../packages/server/src/domains/flags/http/routes/stream.ts).
- Stop reading `noname:access_token` directly in extensions: [cart](../../packages/extensions/src/commerce/cart.ts) and [orders-admin-api](../../packages/extensions/src/commerce/orders-admin-api.ts) must use the cookie/session transport.
- On logout, call the edge logout endpoint (cookie clear + refresh revocation); do not only clear local state.
- Cross-tab: the cookie is shared automatically. Refresh coordination uses a Web Locks critical section around the edge's one refresh endpoint; `BroadcastChannel` can notify tabs, but it is messaging, not mutual exclusion. Existing tabs pick up the new cookie on their next request. Login/logout in one tab is visible to other same-origin tabs on their next API call. Multi-replica refresh races remain accepted.

## What this does not fix

- **Host/origin separation** — deferred; admin and storefront currently share a host. The encrypted cookie is not a substitute for that split.
- **Tenant code isolation** — deferred; see [tenant-code isolation research](../research/2026-12-31-tenant-code-isolation-shopify.md). Do not run tenant code on the admin/auth origin in the meantime.
- **Instant per-session revocation, logout-all, active-session list** — requires a server-side store/denylist; accepted as out of scope in the ADR.
- **Cross-domain SSO** — host-only cookies do not span domains; ZITADEL's own SSO session may still require interaction, and external IdP redirect is currently limited to localhost ([oauth.ts](../../packages/client/src/auth/oauth.ts)).
- **Long-lived notification SSE** — an open notification stream is not revoked by logout or cookie-key rotation; it was authorized only at connect. Add revalidation/close or record as an accepted residual.

## Acceptance tests (future implementation)

1. An API request just after access-token expiry refreshes transparently and succeeds; no login form appears.
2. A fresh same-origin tab and a browser restart within the idle window are logged in from the cookie; after the absolute deadline they are not.
3. After login, `sessionStorage`, `localStorage` and `document.cookie` contain no access/refresh token; completed-login JSON contains no access/refresh token; no `?access_token=` is emitted.
4. Concurrent requests around expiry produce one refresh per browser; losing requests retry once and do not clear the cookie; a true failure produces one login redirect after the retry; a transient ZITADEL 5xx/network keeps the cookie and returns `503`.
5. Logout in one tab clears the cookie; another tab's next request is `401` and redirects to login.
6. Cookie flags and host-only scope are asserted on the wire; a cookie copied to another host is rejected because the AEAD associated data binds the host. A same-host copied cookie remains valid until expiry/revocation (accepted residual).
7. A same-site cross-origin `fetch`/form to a cookie-auth mutation without Origin/CSRF fails; collab WebSocket without a valid ticket closes `4401`; notification SSE without a ticket returns `401` and the edge does not inject Bearer there. The flags SSE ticket is anonymous/org-scoped. An open notification SSE survives logout/ticket expiry until revalidation is added (residual).
8. The encrypted payload is unreadable to JS; tampering fails authentication; wrong `kid`/expired `absoluteExpiresAt` is rejected.
9. A cookie minted by the auth origin at completed login decrypts and refreshes at the edge with the shared runtime-neutral codec and the same configured key; the auth origin never reissues after login, and the edge is the only component that decrypts, refreshes or reissues.

## References

- [ADR — stateless encrypted-cookie session](ADR-ENCRYPTED-COOKIE-SESSION.md)
- [Session code](../../packages/client/src/auth/session.ts)
- [API 401 handling](../../packages/client/src/lib/api.ts)
- [ZITADEL adapter](../../packages/server/src/domains/auth/adapters/zitadel/client.ts)
- [Auth.js session strategies](https://authjs.dev/concepts/session-strategies)
- [Auth.js refresh-token rotation](https://authjs.dev/guides/refresh-token-rotation)
- [ZITADEL refresh tokens](https://help.zitadel.com/how-to-enable-and-receive-refresh-tokens)
- [OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
