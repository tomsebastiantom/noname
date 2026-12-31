# Owner-run live walk — encrypted-cookie login, refresh and logout

**Status:** **NOT RUN** — procedure and prerequisites only. Do not read this as a live pass.
**Date:** 2026-12-31
**Merged code:** `b64e1beb2260dc32c03e30a0bfbda67c31b97dff` (merge request `mybvvtjj-86f91c1c`); wave gate
`mybwh8et-5aea909b` passed full `bun run verify` (10,019 tests, 0 fail) and `bun run build` (exit 0).
**Blocker:** remote infra (`192.168.2.16`) is down; the stack refresh failed at infrastructure, not code. The owner
runs this walk when infra is back because the live walk was deferred, not skipped.
**Spec:** [ADR — stateless encrypted-cookie session](ADR-ENCRYPTED-COOKIE-SESSION.md) · [Login session fix](LOGIN-SESSION-FIX.md)
**Implementation evidence:** [L171](../progress/L171-login-encrypted-cookie.md) · [L173](../progress/L173-login-evidence.md)
**Record:** fill [WALK-LOGIN-COOKIE-EVIDENCE.md](WALK-LOGIN-COOKIE-EVIDENCE.md) (blank template) as you go. Record
URLs, status codes, JSON **keys** and cookie **attributes**; **never** put cookie values, `SESSION_COOKIE_KEYS`
values, access/refresh tokens, API tokens or PATs into the evidence, this doc, chat or screenshots.

## 1. Prerequisites (only when infra is back)

Record the output/exit status of each step in the evidence template.

1. **Infra is reachable**: run `bun run infra status --brief` from the repository root and record its output. Do
   not start the walk while `192.168.2.16` / the required services are down.
2. **ZITADEL refresh grant / scope**: run `bun run init:zitadel`. It ensures the public `USER_AGENT`/`NONE` OIDC
   app has the refresh-token grant (`OIDC_GRANT_TYPE_AUTHORIZATION_CODE` + `OIDC_GRANT_TYPE_REFRESH_TOKEN`) and
   the login scope requests `offline_access`. **Stop if it fails or hangs and report — do not fall back** to a
   different client/config. Record exit status and whether the refresh grant was verified.
3. **Stack at the merged SHA**: the stack must serve `origin/main` at `b64e1beb` or later. Read-only checks:
   `bun run lead status` (service/queue/stack/lease view) and `bun run env status` (stack process JSON). If the
   stack is behind or not running, submit a lead-service `stack_refresh` request
   (`bun run lead request --kind stack_refresh --payload '{}'`, then `bun run lead wait <id>`); record the request
   id, stack SHA and generation. `freshReset` is **not** required for this walk unless the owner also wants a
   from-scratch database; record `freshReset: false` (or `true` if a reset was explicitly requested).
4. **Same `SESSION_COOKIE_KEYS` on both sides**: the repository root `.env` and `packages/workers/.dev.vars` must
   hold the same keyring (same `current.kid` and key material; `previous` optional). Locally this is already
   provisioned (read-only check on 2026-12-31: both carry `current.kid=dev-1`, no `previous`, and the key values
   match — values were not printed). **Never print, copy or paste the key values.** Production uses a Wrangler
   secret (`wrangler secret put SESSION_COOKIE_KEYS --cwd packages/workers`). If the two sides differ, the auth
   origin's login cookie will not decrypt at the edge (`401` invalid) — stop and fix provisioning before walking.
5. **Session timing defaults** (record if the owner changes them): shared-host idle **12 h / 43,200 s**, absolute
   **7 d / 604,800 s**; refresh leeway **120 s** (`SESSION_REFRESH_LEEWAY_SECONDS`); idle-touch interval **300 s**
   (`SESSION_TOUCH_INTERVAL_SECONDS`). The local `.dev.vars` check on 2026-12-31 had no timing overrides, so the
   defaults apply. The shared-host window also applies to storefront sessions (residual D-062).
6. **Browser**: the DSH sidebar browser (if run through the lead-service walk window
   `walk_claim`/`walk_complete`) or the owner's browser; DevTools/Network and Console access; host
   `yogastore.localhost:5173` (use the same host in every tab; `localhost` is a different host and has no cookie).
7. **Clean baseline**: no `__Host-nn_session*`, `__Host-nn_csrf` or `access_token` cookies for
   `yogastore.localhost`; empty `sessionStorage`/`localStorage` for the origin (or record what existed).

## 2. Login walk

1. Open `http://yogastore.localhost:5173/login` and sign in with the seeded admin from
   [LIVE-VERIFICATION-MATRIX](../2026-12-04/LIVE-VERIFICATION-MATRIX.md):
   `admin@zitadel.localhost` / `NonameAdmin1!` (if MFA is configured for the account, complete it; the MFA
   challenge step returns `sessionId`/`sessionToken`/`authRequestId` and sets **no** cookie — only the completed
   MFA verify/ password / OAuth callback does).
2. In DevTools → Network, select the completed login request (`POST /api/auth/<orgId>/login`, or
   `/mfa/verify`, or `/callback`) and record:
   - HTTP status (expect 200) and the response body **keys** — identity only (`email`/`displayName`); there must be
     **no** `accessToken`, `refreshToken`, `idToken` or other token;
   - `Set-Cookie` headers (record attributes only, never the value):
     - `__Host-nn_session=<ciphertext>; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=<remaining>` — **no
       `Domain`**; if the payload is chunked, also `__Host-nn_session_1`, `_2`, … each `HttpOnly; Secure;
       SameSite=Lax; Path=/`;
     - `__Host-nn_csrf=<token>; Path=/; Secure; SameSite=Lax; Max-Age=<remaining>` — **not `HttpOnly`** (readable
       by same-origin script; the client echoes it as `x-csrf-token`).
   - Note whether any `Set-Cookie` appears on a login 401/challenge (challenge must set no cookie).
3. In DevTools → Console/Application record:
   - `document.cookie` — only `__Host-nn_csrf=…` (redact value); no `__Host-nn_session`, no `access_token`;
   - `sessionStorage` and `localStorage` keys — no access/refresh token and no token helper payload;
   - Cookies table for `yogastore.localhost`: `__Host-nn_session` (and chunks) `HttpOnly` ✓, `Secure` ✓,
     `SameSite=Lax`, `Path=/`, no `Domain`; `__Host-nn_csrf` `HttpOnly` ✗.
4. Confirm `/session` works: in Network find `GET /api/auth/<orgId>/session` (record the exact URL from the
   request), expect 200 with identity/authority fields and `expiresAt` (epoch ms), and **no** token fields.
5. Confirm the admin loads at `http://yogastore.localhost:5173/admin` (shell + role-gated nav; e.g. `/admin/orders`
   list loads per the matrix). Record URL, a screenshot, snapshot text and what was seen.
6. Record the observations in the evidence template.

## 3. Cross-tab and reload

1. **Reload** the same tab. Expect still signed in, no login redirect; `/session` 200; no token in storage/cookie
   (the host-only session cookie is sent automatically).
2. **New tab** to `http://yogastore.localhost:5173/admin` (same host). Expect signed in without a login prompt; the
   new tab hydrates identity from `/session` using the shared `__Host-nn_session` cookie.
3. **Logout in one tab** (UI sign-out). In Network record `POST /api/auth/logout` → 200 and body
   `{ data: { revoked: true|false }, detail? }`; record the clearing `Set-Cookie` headers (`__Host-nn_session=`
   and any chunks, `__Host-nn_csrf=`, each `Max-Age=0`; no `Domain`). Cookies table shows no session/CSRF cookie.
4. **Other open tab**: trigger the next API action (navigation/refresh to `/admin` or an API call). Expect it is
   signed out — its next request carries no valid session, answers 401 (or the public page shows signed-out) and
   the app redirects to `/login`. Record the first request URL/status and the redirect URL. A tab that is never
   clicked need not act until its next request; record exactly what you observed.
5. Record whether logout in tab A is visible to tab B on its next API call (expected yes).

## 4. Refresh proof

### 4a. How the edge decides (read this before changing anything)

- Normal requests **never call ZITADEL**. When the access token is within `SESSION_REFRESH_LEEWAY_SECONDS` of
  expiry (default **120 s**, [`policy.ts:18-19,93-99`](../../packages/auth/src/session/policy.ts)), the edge answers
  HTTP 401 `{ error: "Session refresh required", code: "session_refresh_required" }` with no `Set-Cookie` and no
  clearing ([`workers/src/session.ts:235-240`](../../packages/workers/src/session.ts),
  [`proxy.ts:315-325`](../../packages/workers/src/routes/proxy.ts)). Only `POST /api/auth/session/refresh` calls
  ZITADEL; the shared client recovery refreshes once and retries the original request once
  ([`recovery.ts:173-196`](../../packages/auth/src/session/recovery.ts)).
- **Leeway interaction (important):** a **60 s** access-token lifetime with the default **120 s** leeway is
  inside the leeway from the moment it is issued. After the refresh endpoint rotates to another 60 s token, the
  retried original request is *still* inside the 120 s leeway and the edge answers 401
  `session_refresh_required` again → the client treats the retried 401 as invalid and logs out
  ([`recovery.ts:192-195`](../../packages/auth/src/session/recovery.ts)). **So the brief's 60 s TTL alone cannot
  demonstrate a successful refresh proof with default leeway.** Choose one:
  - **(A) TTL above the leeway (recommended; no edge env change):** set `accessTokenLifetime` to e.g. `300s`
    (five minutes, above 120 s). After a fresh login, wait until past the token's expiry (or at least until
    inside the leeway), trigger an action: first request → 401 `session_refresh_required`; refresh → new 300 s
    token; retry → succeeds (new token is outside the 120 s leeway).
  - **(B) Keep 60 s TTL:** also temporarily set `SESSION_REFRESH_LEEWAY_SECONDS=5` (below 60 s) in
    `packages/workers/.dev.vars`, make the edge stack pick it up (stack refresh/restart), and restore it exactly
    afterwards. With the 5 s leeway, a refreshed 60 s token is outside leeway and the retry can succeed.
  - If neither is done, or the TTL is not changed, mark the **refresh proof UNVERIFIED** and do not claim it.
    Record the exact TTL and leeway used in the evidence.

### 4b. Temporarily shorten the ZITADEL access-token lifetime

Save the OIDC settings first, change **only** `accessTokenLifetime`, and restore exactly after. Use a local
ZITADEL **admin** API access token in an environment variable (never paste it into evidence/history):

```bash
# from the repo root; issuer is ZITADEL_ISSUER from .env (local default http://localhost:8080)
mkdir -p .dsh/scratch/walk-login
curl -sS -H "Authorization: Bearer $ZITADEL_ADMIN_TOKEN" \
  "${ZITADEL_ISSUER:-http://localhost:8080}/admin/v1/settings/oidc" \
  > .dsh/scratch/walk-login/oidc-before.json
# keep a copy, edit ONLY accessTokenLifetime (e.g. "60s" with option B, or "300s" with option A;
# keep the duration format the GET returned and leave every other field byte-for-byte identical)
cp .dsh/scratch/walk-login/oidc-before.json .dsh/scratch/walk-login/oidc-after.json
# ... edit accessTokenLifetime in oidc-after.json only ...
curl -sS -X PUT -H "Authorization: Bearer $ZITADEL_ADMIN_TOKEN" \
  -H "Content-Type: application/json" --data @.dsh/scratch/walk-login/oidc-after.json \
  "${ZITADEL_ISSUER:-http://localhost:8080}/admin/v1/settings/oidc"
```

- The saved GET file is the restore source. The ZITADEL console's OIDC settings page edits the same values; if
  using the console, record the current `accessTokenLifetime` (and every other value if the console rewrites them)
  before saving, change only that field, and restore it exactly.
- Restore **exactly** after the refresh proof (and restore any `.dev.vars` leeway change, with a stack refresh):
  `PUT` `oidc-before.json` unchanged, then `GET` again and compare with the saved file (`diff`/snapshot equality).
  Record the restore check. If ZITADEL rejects the PUT or leaves the value unchanged, record that and do not claim
  the proof.

### 4c. Observe the refresh

1. With the short TTL in effect, **log in again** (the new login gets a cookie whose `accessExpiresAt` uses the
   short lifetime; cookies already issued keep their old expiry). Confirm login succeeds and admin loads (if
   the TTL/leeway combination is bad, expect repeated 401/reload-to-login; record it and fix the TTL/leeway per 4a).
2. Wait past the access-token lifetime (and past the leeway window, if any): e.g. TTL 300 s → wait > 300 s before
   triggering; with TTL 60 s + leeway 5 s → wait > 60 s. Do not reload in between.
3. Trigger an API action (click/navigate a data-backed admin surface or reload the admin route so its `/api` calls
   run). In Network record, in order:
   - the first protected request → **401** JSON `{ "error": "Session refresh required", "code":
     "session_refresh_required" }`; **no** `Set-Cookie`; no ZITADEL `/oauth/v2/token` call yet;
   - the client → **`POST /api/auth/session/refresh`** (body `{}`, same-origin, `Origin` + `x-csrf-token`
     headers present; exactly **one** refresh call for the burst) → **200** JSON
     `{ "data": { "refreshed": true, "expiresAt": <epoch ms> } }` and rotated `Set-Cookie` headers:
     `__Host-nn_session` (and chunks if any) + `__Host-nn_csrf`, same flags as login, new ciphertext/token value
     (record attributes only, never the value); the refresh response must not expose any token in its JSON;
   - the **original request retried once** with the new cookie + same `x-csrf-token` → succeeds (its normal
     200/expected status); **no login UI, no redirect to `/login`**; the page stays signed in; `/session` still
     returns identity/`expiresAt`.
   - optional: a second API call immediately after uses the new cookie without another refresh (`refreshed:false`
     behavior only when another tab already rotated; not part of this proof).
4. Also record the refresh endpoint's request URL from Network and whether any `?access_token=` appears anywhere
   (there must be none).
5. If the TTL change is not made (or leeway is not handled for 60 s), or you cannot restore the settings: mark
   the refresh proof **UNVERIFIED** and record the gap. If the retry loops to login, record the failure and mark
   **FAIL**; restore settings, choose a TTL above the leeway (or lower the leeway), and re-run.

## 5. Logout revocation

1. Sign out (UI logout). In Network record `POST /api/auth/logout` → HTTP 200 and body
   `{ "data": { "revoked": true|false }, "detail"?: "…" }` (record the boolean; do not record tokens).
2. Confirm the response carries clearing `Set-Cookie` for `__Host-nn_session` (and any `__Host-nn_session_<i>`)
   and `__Host-nn_csrf`, each `Max-Age=0`; Cookies table no longer lists them; `/admin` now redirects to
   `/login` (or the next API call gets 401 and redirects).
3. **Revocation pass requires `data.revoked === true`.** `revoked: false` means ZITADEL revocation failed or was
   not configured; cookies are still cleared by design. Record it as a **residual (D-060), not a pass for
   revocation** — do not claim logout revoked the refresh token. (`revoked:false` does not fail the cookie-clear
   check; record both separately.)
4. Optional copied-cookie probe (do not treat as required): a copy of the session cookie taken before logout
   remains valid until expiry/revocation as an accepted residual (D-065); do not record cookie values.
5. Log out again after the refresh proof so the account is not left signed in; record cleanup state.

## 6. Regression smoke

Record PASS / FAIL / NOT VERIFIED (with reason) per surface; a skipped check is not a pass.

| Surface | What to check | Evidence to record |
|---|---|---|
| Admin page | `/admin` shell + role-gated nav loads signed in; e.g. `/admin/orders` list (empty is a pass if demo has none per matrix) | URL, status, screenshot/snapshot, what was seen |
| Storefront | `http://yogastore.localhost:5173/` renders seeded content; customer/session surfaces work | URL, screenshot/snapshot |
| Cart/orders extension call (if seeded) | Network shows same-origin cookie + `x-csrf-token`, **no** `Authorization` header and no `noname:access_token` in `sessionStorage`/`localStorage`; guest cart uses the publishable key; a near-expiry call can recover once with the shared `extensionFetch` recovery | request URL/status, header names (not values), storage keys |
| Notifications stream | ticket-only: no `?access_token=` in URL; no `Authorization` injected by the edge; without a ticket it returns 401; an open stream is not closed by logout/ticket expiry (residual D-064 — record what you saw) | request URL/status, headers names, close/keep observation |
| Collab WebSocket | connects only with a valid ticket (no session cookie auth); server closes when the ticket expires (`4401` per acceptance test); no Authorization injected on the WS path | URL (redact ticket), close code/time |
| Flags stream | anonymous org-scoped ticket behavior (minted from `x-org-id` alone; never treated as user session); no `?access_token=` | request URL/status, ticket source |
| Token hygiene | no `access_token` cookie, no token/identity in `sessionStorage`/`localStorage`, no token in any response body/URL across the walk | storage keys, response keys, Network search |

## 7. Verdict and cleanup

- Final result is **PASS** only if: login (cookie flags/identity-only body/no JS tokens/`/session`/admin), reload
  and cross-tab, refresh proof (401 `session_refresh_required` → one refresh 200 + rotated `Set-Cookie` → retry
  succeeds, no login UI), logout (cookies cleared and `data.revoked === true` for the revocation claim), and the
  smoke surfaces all observed in this walk. Otherwise **FAIL** or **BLOCKED** with the gap named.
- `revoked:false` is a recorded residual, not a revocation pass. An unattempted refresh proof (no TTL change) is
  UNVERIFIED, not a pass. A failed/blocked walk reopens the row/fix task.
- Cleanup: restore ZITADEL `/admin/v1/settings/oidc` from `oidc-before.json` exactly and verify with a fresh GET
  (diff equal); restore any `.dev.vars` leeway change and refresh the stack if changed; remove any scratch copies
  of tokens/secrets (the OIDC settings file has no secrets); confirm no cookie/token values were written into the
  evidence.
- Fill [WALK-LOGIN-COOKIE-EVIDENCE.md](WALK-LOGIN-COOKIE-EVIDENCE.md) with the observations, update the ADR/login
  doc status only after a PASS, and record the walk id / stack SHA / generation / `freshReset` in the progress
  ledger. If run through the lead service, complete the walk with `walk_complete` and its evidence.

## References

- [ADR — stateless encrypted-cookie session](ADR-ENCRYPTED-COOKIE-SESSION.md) · [Login session fix](LOGIN-SESSION-FIX.md)
- [Blank evidence template](WALK-LOGIN-COOKIE-EVIDENCE.md)
- [L171 implementation evidence](../progress/L171-login-encrypted-cookie.md) · [L173 close-out](../progress/L173-login-evidence.md)
- [Live verification matrix](../2026-12-04/LIVE-VERIFICATION-MATRIX.md) (seeded admin credentials; core paths)
- [Session policy helpers](../../packages/auth/src/session/policy.ts), [edge session handler](../../packages/workers/src/session.ts), [shared recovery](../../packages/auth/src/session/recovery.ts), [proxy](../../packages/workers/src/routes/proxy.ts)
- [Decisions/residuals ledger](../progress/discoveries.md) (D-060..D-065)
