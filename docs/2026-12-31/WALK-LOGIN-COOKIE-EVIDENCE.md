# WALK-LOGIN-COOKIE — live evidence record (blank template)

**Status:** **BLANK — NOT RUN.** Procedure: [WALK-LOGIN-COOKIE.md](WALK-LOGIN-COOKIE.md). Replace every `[ ]` and
`<…>` with what was observed; leave a field as `UNVERIFIED` (with the reason) if it was not checked — never mark
it pass. **Never record cookie values, `SESSION_COOKIE_KEYS`, access/refresh tokens, API tokens or PATs.** Record
cookie **attributes/flags**, response **keys**, URLs, status codes and what was seen.

## 1. Walk identity

| Field | Value |
|---|---|
| Walk id / row | `<walk id; if via lead service, walk_request/walk_claim ids>` |
| Walker | `<owner / name>` |
| Date and time (with zone) | `<YYYY-MM-DDTHH:MM:SS±hh:mm>` |
| Browser / window | `<DSH sidebar browser window id, or owner browser + version>` |
| Spec | [ADR](ADR-ENCRYPTED-COOKIE-SESSION.md) · [Login session fix](LOGIN-SESSION-FIX.md) |
| Merged SHA under test (expect `b64e1beb` or later) | `<git rev-parse origin/main>` — matches? `[ ] yes [ ] no` |
| Merge request / wave gate | `mybvvtjj-86f91c1c` / `mybwh8et-5aea909b` (record any newer ids) |
| Stack SHA and generation | SHA `<…>`; generation `<…>`; serving `origin/main`? `[ ] yes [ ] no` |
| Stack refresh request id (if refreshed) | `<id>`; result `<done/failed>`; stack SHA/generation after `<…>` |
| `freshReset` | `[ ] false (default; no reset needed for this walk)` `[ ] true — request id `<…>` |
| Stack URL tested | `http://yogastore.localhost:5173` |
| Lead service / host lease state | `<output summary of bun run lead status>` |

## 2. Prerequisites and init

| Check | Command | Exit / result | Recorded output summary |
|---|---|---|---|
| Infra reachable | `bun run infra status --brief` | `<exit …>` | `<what it reported, incl. 192.168.2.16>` |
| ZITADEL init / refresh grant | `bun run init:zitadel` | `<exit … / result>` | `<refresh-token grant + offline_access verified? anything failed/hung?>` |
| Stack view | `bun run lead status` / `bun run env status` | `<exit …>` | `<stack SHA/generation, serving?>` |
| `SESSION_COOKIE_KEYS` parity (root `.env` vs `packages/workers/.dev.vars`) | read-only compare, values **not printed** | `<same keyring? current kid(s) only>` | `<NOTE: kid(s) only — no key material>` |
| Session timing in effect | defaults / any overrides | `<idle s / absolute s / leeway s / touch s>` | `<whether .dev.vars/env overrides present>` |
| Baseline cookies/storage clean | DevTools | `[ ] yes [ ] no` | `<cookies/storage names present before login; no values>` |

## 3. Login observations

| Field | Observation |
|---|---|
| Login URL / seeded account | `http://yogastore.localhost:5173/login`; `admin@zitadel.localhost` / `NonameAdmin1!` (per matrix); MFA? `[ ] no [ ] yes — <challenge response keys, no cookie?>` |
| Completed login request | `<method + exact URL>` → HTTP `<status>` |
| Completed-login JSON **keys** | `<e.g. email, displayName>` — contains `accessToken`/`refreshToken`/`idToken`? `[ ] no [ ] yes (FAIL)` |
| `Set-Cookie: __Host-nn_session` attributes | HttpOnly `[ ]` Secure `[ ]` SameSite=`<…>` Path=`<…>` `Domain` absent `[ ]` Max-Age=`<…>` — ciphertext value **redacted** |
| Chunk cookies seen (`__Host-nn_session_<i>`) | `[ ] none` `[ ] yes: names/indexes only <…>`; flags `HttpOnly Secure SameSite=Lax Path=/` `[ ]` |
| `Set-Cookie: __Host-nn_csrf` | path `<…>`, Secure/SameSite `[ ]`, not HttpOnly `[ ]`, Max-Age `<…>` — value **redacted** |
| `document.cookie` names | `<only __Host-nn_csrf expected; no __Host-nn_session / access_token>` |
| `sessionStorage` keys | `<list; no token/identity expected>` |
| `localStorage` keys | `<list; no token/identity expected>` |
| `/session` request | `GET <exact URL>` → HTTP `<status>`; keys `<identity/authority/expiresAt present?>`; any token keys? `[ ] no [ ] yes (FAIL)`; `expiresAt` value `<epoch ms>` |
| Admin page | `<URL>` loaded `[ ] yes`; `<screenshot path / snapshot text / what was seen>` |
| Screenshot/snapshot paths | `<absolute or repo-relative evidence paths>` |

## 4. Cross-tab and reload

| Check | Observation | PASS/FAIL |
|---|---|---|
| Reload same tab | `<still signed in? /login redirect? /session status>` | `<…>` |
| New tab same host → `http://yogastore.localhost:5173/admin` | `<signed in without login? URL/status/snapshot>` | `<…>` |
| Logout in tab A | `POST /api/auth/logout` → HTTP `<…>`; body `data.revoked`=`<true|false>`, `detail`? `<…>`; clearing Set-Cookie names `__Host-nn_session` (+chunks) + `__Host-nn_csrf`, Max-Age=0 `[ ]`; no Domain `[ ]` | `<…>` |
| Tab A after logout | cookies gone? `[ ]`; `/admin` → `/login` or 401/redirect? `<observed>` | `<…>` |
| Other open tab B — next request/redirect | `<first request URL/status; redirect to /login? or 401?>` | `<…>` |
| Logout visible to other tabs on next API call | `[ ] yes [ ] no` — `<observed>` | `<…>` |

## 5. Refresh proof

| Field | Value |
|---|---|
| OIDC settings saved before change | file `oidc-before.json` saved? `[ ] yes [ ] no`; saved value of `accessTokenLifetime` = `<…>` (other fields unchanged `[ ]`) |
| TTL changed to | `<value written>` (brief suggests 60s; see leeway note — record chosen value) |
| Edge leeway in effect | `SESSION_REFRESH_LEEWAY_SECONDS` = `<label default 120s / override …>`; if 60s TTL chosen, leeway lowered below 60? `[ ] yes → <value>` `[ ] no` |
| Leeway/`.dev.vars` change and edge reload | `<none / SESSION_REFRESH_LEEWAY_SECONDS=… + stack refresh/restart request id>` |
| Fresh login under short TTL | `<timestamp; login OK? admin loaded?>` |
| Wait past TTL (+ leeway) | `<time waited / timestamps>` |
| First protected request after expiry | `<method + URL>` → HTTP **401**; body keys/code = `session_refresh_required` `[ ]`; no `Set-Cookie` `[ ]`; ZITADEL `/oauth/v2/token` not called before refresh `[ ]` |
| Refresh request | `POST /api/auth/session/refresh` (exact URL `<…>`); Origin `[ ]` + `x-csrf-token` header `[ ]` present; body `{}`; count of refresh calls for the burst = `<1 expected>` |
| Refresh response | HTTP **200**; body keys `data.refreshed` = `<true expected>`, `data.expiresAt` = `<epoch ms>`; no token fields in body `[ ]` |
| Rotated `Set-Cookie` on refresh | `__Host-nn_session` (attrs: HttpOnly `[ ]` Secure `[ ]` SameSite=Lax `[ ]` Path=/ `[ ]` no Domain `[ ]` Max-Age `<…>`) + chunks if any `<…>` + `__Host-nn_csrf` (readable `[ ]`); new ciphertext (value redacted) `[ ]` |
| Original request retried once | `<method + URL>` → HTTP `<expected success>`; new cookie used `[ ]`; no login UI / no `/login` redirect `[ ]` |
| Refresh proof result | `[ ] PASS` `[ ] FAIL — <sequence>` `[ ] UNVERIFIED — <reason; e.g. TTL change not made / leeway not handled / settings not restored>` |
| TTL restored exactly | `PUT oidc-before.json` → HTTP `<…>`; fresh GET diff equal saved `[ ]`; `accessTokenLifetime` back to `<…>`; time `<…>` |
| Leeway/`.dev.vars` restored | `[ ] n/a` `[ ] yes — reverted + edge refreshed/restarted (request id <…>); value back to default 120s` |

## 6. Logout revocation

| Field | Observation |
|---|---|
| Logout request | `POST /api/auth/logout` → HTTP `<200 expected>` |
| Response body | `data.revoked` = `<true|false>`; `detail` = `<… or absent>` (redact anything sensitive) |
| Clearing `Set-Cookie` | names `__Host-nn_session`, any `__Host-nn_session_<i>`, `__Host-nn_csrf`; `Max-Age=0` `[ ]`; no `Domain` `[ ]` |
| Browser after logout | cookies absent `[ ]`; `/admin` → `/login` (or next API 401 → login) `<observed>` |
| Revocation verdict | `[ ] PASS — revoked:true` `[ ] RESIDUAL D-060 — revoked:false, cookies still cleared; **not** a revocation pass` |
| Cleanup logout | `[ ] done (no signed-in session left)` |

## 7. Regression smoke

| Surface | Result (PASS/FAIL/NOT VERIFIED) | Observation / evidence |
|---|---|---|
| Admin page (`/admin`, e.g. `/admin/orders`) | `<…>` | `<URL/status/screenshot/snapshot/what was seen>` |
| Storefront (`http://yogastore.localhost:5173/`) | `<…>` | `<URL/screenshot/snapshot>` |
| Cart/orders extension call (if seeded) | `<…>` | `<request URL/status; header names cookie + x-csrf-token, no Authorization; storage keys no noname:access_token; cart state>` |
| Notifications stream ticket-only | `<…>` | `<URL (redact ticket), status, no ?access_token=, no Authorization injected, ticket 401 without ticket, open stream after logout/ticket expiry — D-064>` |
| Collab WebSocket ticket behavior | `<…>` | `<URL (redact ticket), connected? close code/time (4401 expected without/after ticket expiry), no Authorization>` |
| Flags stream anonymous org-scoped ticket | `<…>` | `<URL (redact ticket), status; ticket from x-org-id alone, never user-session proof>` |
| Token hygiene across the walk | `<…>` | `<no access_token cookie, no tokens in storage/response bodies/URLs; keys observed>` |

## 8. Residual issues and gaps observed

| Item | Observed / status | D-row / owner |
|---|---|---|
| `<e.g. revoked:false on logout>` | `<observation>` | `D-060` |
| `<e.g. extension call with dead refresh token>` | `<…>` | `D-061` |
| `<shared-host storefront 12h/7d window>` | `<…>` | `D-062` |
| `<public client>` | `<…>` | `D-063` |
| `<open notification SSE after logout>` | `<…>` | `D-064` |
| `<stateless no-store residual set>` | `<…>` | `D-065` |
| `<other>` | `<…>` | `<…>` |

List every skipped/unverified check with its reason. An unattempted refresh proof is UNVERIFIED, not a pass; a
`revoked:false` is D-060, not a revocation pass.

## 9. Final verdict

| Field | Value |
|---|---|
| Final result | `[ ] PASS` `[ ] FAIL` `[ ] BLOCKED` — `<one-line reason>` |
| Checks passed / total | `<n> / <n>` |
| Unverified / skipped checks and gaps | `<list>` |
| Residuals accepted (D-rows) | `<D-060..D-065 observed/confirmed; others>` |
| Live walk request / complete ids (if via lead service) | `<walk_request id / walk_claim id / walk_complete id + result>` |
| Owner sign-off | `<name, date/time>` |
| ADR/login status updated after PASS? | `[ ] yes — date/SHA` `[ ] n/a — not a PASS` |

## References

- [WALK-LOGIN-COOKIE.md](WALK-LOGIN-COOKIE.md) — procedure and prerequisites
- [ADR — stateless encrypted-cookie session](ADR-ENCRYPTED-COOKIE-SESSION.md) · [Login session fix](LOGIN-SESSION-FIX.md)
- [L171 implementation evidence](../progress/L171-login-encrypted-cookie.md) · [L173 close-out](../progress/L173-login-evidence.md)
- [Decisions/residuals ledger](../progress/discoveries.md) (D-060..D-065)
