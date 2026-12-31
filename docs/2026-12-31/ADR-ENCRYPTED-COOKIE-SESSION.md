# ADR — Stateless encrypted-cookie session, no server-side session store

**Date:** 2026-12-31
**Status:** accepted (owner-approved) — design only, not implemented
**Decision owner:** owner (session, 2026-12-31)
**Related:** [Login session fix](LOGIN-SESSION-FIX.md) · [Tenant-code isolation research](../research/2026-12-31-tenant-code-isolation-shopify.md) · [RFC-PACK-001](../2026-11-26/RFC-PACK-001-TRUST-MODEL.md)

## Context

The current login flow receives a ZITADEL access token and no refresh token: the OIDC scope has no
`offline_access`, and the code exchange keeps only `access_token`, `expires_in` and `id_token` ([ZITADEL adapter](../../packages/server/src/domains/auth/adapters/zitadel/client.ts)). The client stores the access token in `sessionStorage` and in a JavaScript-written cookie, then clears both and redirects to `/login` on the first API `401` ([session](../../packages/client/src/auth/session.ts), [API client](../../packages/client/src/lib/api.ts)).

ZITADEL's current default access-token lifetime is 12 hours; a previous live walk in this repository recorded `expiresIn: 43199` ([walk-g](../progress/walk-g.md)). A page reload cannot extend that expiry; only a new login can. The cookie uses `Domain=.localhost`, so a real host drops it and the session does not survive a fresh tab or browser restart ([ANALYSIS-DEV-ONLY-SHORTCUTS F4](../2026-11-27/ANALYSIS-DEV-ONLY-SHORTCUTS.md)). WebSocket and SSE already use short-lived tickets, but the SSE client still has an `?access_token=` fallback.

The owner chose:

- use a **stateless encrypted-cookie session on every surface**;
- **no server-side session store** for this update (no session table or Redis record);
- defer **host/origin separation** and tenant-code isolation to separate work.

This ADR records the session decision only. It does not claim that host separation or tenant-code isolation is done, and it does not make same-origin tenant code safe: an encrypted `HttpOnly` cookie prevents tenant code from *reading* the credential, not from making authenticated same-origin requests.

## Decision

1. **The browser receives one encrypted, authenticated cookie per host.** The payload holds the ZITADEL access token, refresh token and expiry data; the server keeps no per-login row. The cookie is encrypted and integrity-protected (AEAD, e.g. AES-256-GCM or JWE), not merely signed: a signed-but-readable JWT would expose the refresh token.
2. **Cookie contract:** `__Host-<name>=<opaque-ciphertext>; Path=/; HttpOnly; Secure; SameSite=Lax` with **no `Domain` attribute**. Every surface uses its own host-only cookie; no parent-domain cookie is introduced. All same-origin tabs share the login automatically. Bind the request host (and surface/purpose) into the AEAD associated data; `__Host-` only controls where browsers send a cookie, not replay, so host binding is what rejects a cookie copied to another host.
3. **The edge decrypts on each request and refreshes server-side.** Add `offline_access` to the ZITADEL authorize scope, enable refresh tokens on the application, and use a confidential OIDC client with its secret only on the auth origin and the edge (the current public login client must be converted or the weaker posture explicitly recorded). When the access token is near expiry, the edge calls ZITADEL with the refresh token, receives the rotated pair, and re-issues the cookie on the response. The access token is never returned to browser JavaScript.
4. **Cookie writes split by lifecycle step, with one shared codec.** The **auth origin** creates the encrypted session cookie at completed login — it has just exchanged the authorization code and holds the fresh token pair. The **edge** is the sole owner of decrypt/refresh/reissue for every later request; no other component decrypts or refreshes the cookie. Both use the same **runtime-neutral codec** and the **same configured key** (key ring/key id), so the cookie minted at login verifies at the edge and every reissued cookie stays readable there. Only the edge reissues after login, because ZITADEL rotates refresh tokens and a raced refresh is not safely idempotent; the auth origin never refreshes a session.
5. **Completed login responses stop returning access/refresh tokens.** At completed password login, OAuth callback and MFA verification the auth origin sets the cookie and returns identity/expiry only. The client uses `/session` for identity, permissions and session expiry; no access token is written to `sessionStorage`, `localStorage`, a JS-readable cookie or a URL. An MFA challenge response may still carry its short-lived challenge state (`sessionId`/`sessionToken`/`authRequestId`); it is login state, not the app session, and must not be persisted as one.
6. **Transport auth stays explicit.** Collab WebSocket and notification SSE tickets are minted only through an authenticated request; the **flags SSE ticket is an anonymous org-scoped capability** (minted from `x-org-id` alone) and must never be treated as proof of a user session. WebSocket/SSE endpoints accept tickets, not the session cookie. The `?access_token=` SSE fallback is removed. Every cookie-authenticated HTTP mutation gets Origin/CSRF defence, because a cookie is ambient authority. Notifications SSE checks its ticket only at connect, so an open notification stream is not closed by logout or ticket expiry unless the edge adds revalidation.
7. **Key management:** use at least one configured AEAD key with a key id in the cookie; support a current and previous key for rotation. A key compromise forges sessions; a key rotation with no previous key logs out every browser. Keep keys out of the repository and logs.
8. **Logout clears the cookie** and calls ZITADEL to revoke the refresh token. It cannot revoke a copy of the cookie that already left the browser; that is the accepted revocation limitation below.

## Why this shape was chosen

It is the only option that satisfies the owner's constraints — persistent login across reload/new tabs, tokens not readable by XSS, and no server-side session store. Auth.js documents the same shape as its JWT session strategy (encrypted JWT in an `HttpOnly` cookie) and supports a database session as the stronger alternative ([session strategies](https://authjs.dev/concepts/session-strategies)); its refresh-token guide stores the refresh token either in an encrypted JWT cookie or in a database ([refresh rotation](https://authjs.dev/guides/refresh-token-rotation)). OAuth 2.0 for Browser-Based Apps recommends a BFF over browser-held tokens ([RFC 10017](https://oauth.net/2/browser-based-apps/)); this is a stateless encrypted-cookie variant of that shape.

## Alternatives considered

| Alternative | Why not chosen |
|---|---|
| **Server-side session store** (opaque session ID; Postgres/Redis row) | Stronger: instant per-session revocation, logout-all, active-session list, and an easy place to serialize refresh. Rejected for this update by the owner; the row is small, so it remains a later upgrade if those controls become required. |
| **Keep access token in `sessionStorage` / JS cookie and add a refresh timer** | XSS can read the long-lived refresh token; the current cross-tab and production-cookie defects remain. Not acceptable. |
| **Longer-lived access token** | Extends the theft window and still has no refresh path; a reload still cannot extend it. |
| **Silent OIDC re-authentication (`prompt=none` iframe)** | Depends on ZITADEL's SSO cookie and third-party-cookie policy, and cannot renew a session after the ZITADEL session is gone. Not a reliable primary path. |
| **Plain signed JWT cookie containing tokens** | The payload is readable; signing is integrity, not confidentiality. Rejected in favour of AEAD encryption. |

## Consequences and accepted residual risks

- **Weaker revocation.** Logout clears the browser cookie, but a copied cookie keeps working until its expiry or until ZITADEL revokes the refresh token. There is no per-session/device kill switch and no active-session list without adding state. "Log out everyone" is coarse: revoke ZITADEL refresh tokens and rotate the cookie encryption key (this logs out all browsers). Existing access tokens remain valid until their own expiry.
- **Refresh-rotation race.** Without shared server state, two concurrent refreshes — from tabs not covered by the client lock or from two edge replicas — can both use the same refresh token; one may fail after ZITADEL rotates it. Use one refresh endpoint on the edge and a per-browser Web Locks/`navigator.locks` critical section, retry once with the newer cookie; races across edge replicas remain accepted and can force a re-login. This is the main reliability cost of omitting the session store ([ZITADEL reuse issue](https://github.com/zitadel/zitadel/issues/9631), [Auth.js race warning](https://authjs.dev/guides/refresh-token-rotation)).
- **Key risk.** Encryption keys are now high-value secrets. Leakage forges sessions; loss/rotation without overlap logs everyone out. Keys need a secret manager and a rotation procedure.
- **Cookie size.** Access and refresh tokens can approach the 4 KiB cookie limit with encryption overhead; Auth.js chunks large cookies. Plan for chunking or a smaller stored payload.
- **Notification stream survives logout.** Notification SSE verifies the stream ticket at connect only; an already-open connection remains until closed, even after ticket expiry, logout or cookie-key rotation. Collab WebSocket closes when its ticket expires. Either add revalidation/close or record this as an accepted residual.
- **Same-origin XSS and tenant code remain fatal.** `HttpOnly` stops token theft, not same-origin script action. Origin separation and isolated tenant execution are still required before tenant code runs on an admin/auth origin. See the [tenant-code isolation research](../research/2026-12-31-tenant-code-isolation-shopify.md).
- **Accepted out of scope:** host/origin separation and tenant-code isolation are deferred, not optional forever; a server-side session store is rejected for this update, so per-device revocation and active-session management are unavailable until that decision changes. None of this is claimed complete.

## References

- [Current session code](../../packages/client/src/auth/session.ts) and [401 redirect](../../packages/client/src/lib/api.ts)
- [ZITADEL OIDC adapter](../../packages/server/src/domains/auth/adapters/zitadel/client.ts)
- [Login session fix](LOGIN-SESSION-FIX.md) — implementation contract and tests
- [Tenant-code isolation research](../research/2026-12-31-tenant-code-isolation-shopify.md)
- [Auth.js: session strategies](https://authjs.dev/concepts/session-strategies), [refresh-token rotation](https://authjs.dev/guides/refresh-token-rotation)
- [OAuth 2.0 for Browser-Based Apps](https://oauth.net/2/browser-based-apps/)
- [ZITADEL: enable refresh tokens](https://help.zitadel.com/how-to-enable-and-receive-refresh-tokens), [token lifetimes](https://help.zitadel.com/configure-oidc-token-lifetimes-in-zitadel)
