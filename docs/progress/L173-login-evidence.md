# L173 — login evidence close-out (docs) and owner-run live walk

**State:** docs-only close-out committed on the lane branch; not merged and not pushed — awaiting lead-service merge.
**Branch / SHA:** lane/L173-login-evidence @ this commit (base origin/main `b64e1beb2260dc32c03e30a0bfbda67c31b97dff`; worktree `C:\Workspace\noname-lane-L62`; shared task `task-17`)
**Wave:** docs close-out for the merged encrypted-cookie login/session change (L171)
**Owns:** `docs/2026-12-31/ADR-ENCRYPTED-COOKIE-SESSION.md`, `docs/2026-12-31/LOGIN-SESSION-FIX.md`, `docs/2026-12-31/WALK-LOGIN-COOKIE.md`, `docs/2026-12-31/WALK-LOGIN-COOKIE-EVIDENCE.md`, `docs/progress/discoveries.md` (D-060..D-065 append only), `docs/progress/L173-login-evidence.md`
**Updated:** 2026-12-31T20:05:05Z

## Workstream state (merged code, deferred live walk)

- **Merged SHA:** `b64e1beb2260dc32c03e30a0bfbda67c31b97dff` (`origin/main`). L171 implementation was merged by
  merge request `mybvvtjj-86f91c1c`.
- **Wave gate:** `mybwh8et-5aea909b` passed the full wave profile — `bun run verify` (10,019 tests, 0 fail) and
  `bun run build` (exit 0). This is the merge/unit/integration evidence; it is **not** a live walk.
- **Live walk: DEFERRED to the owner, NOT RUN.** Remote infra (`192.168.2.16`) is down; the stack refresh
  failed at infrastructure, not code. The owner runs the live walk when infra is back.
- **Owner-run procedure:** [WALK-LOGIN-COOKIE.md](../2026-12-31/WALK-LOGIN-COOKIE.md); blank record:
  [WALK-LOGIN-COOKIE-EVIDENCE.md](../2026-12-31/WALK-LOGIN-COOKIE-EVIDENCE.md). Do not claim the walk before the
  evidence file is filled and a PASS is signed off.
- Implementation evidence read in full: [L171-login-encrypted-cookie.md](L171-login-encrypted-cookie.md).
  Design docs updated to actual merged behavior:
  [ADR](../2026-12-31/ADR-ENCRYPTED-COOKIE-SESSION.md), [LOGIN-SESSION-FIX](../2026-12-31/LOGIN-SESSION-FIX.md).

## Done

- Corrected the ADR to actual implementation: AES-256-GCM/WebCrypto runtime-neutral codec
  (`@noname/auth`, envelope `v1.<kid>.<iv>.<ciphertext>`, AAD `noname-session;v=1;kid=…;surface=web;host=…`,
  payload + chunking + CSRF companion); auth origin creates `__Host-nn_session` at completed login; edge is sole
  decrypt/refresh/reissue owner; normal near-expiry requests return retryable 401 `session_refresh_required` and
  never call ZITADEL; only `POST /api/auth/session/refresh` calls ZITADEL; shared browser recovery
  (`@noname/auth/session-recovery`, Web Locks + in-flight + one retry); failed refresh 401 without clearing;
  transient 503 keeping the cookie; org-independent `/api/auth/logout`; public OIDC client retained (no secret);
  `__Host-nn_csrf` + `x-csrf-token` + exact Origin; ticket-only notifications/collab and anonymous org-scoped
  flags ticket. Removed the superseded "edge proactively refreshes / confidential client required / secret on
  edge" wording.
- Corrected LOGIN-SESSION-FIX to actual implementation: status/merged SHA; target behavior; auth-origin login /
  edge request / dedicated refresh / failure / logout / `/session` stages; public client + init refresh grant;
  shared-host 12 h idle / 7 d absolute policy; shared recovery consumers and org-independent logout; "what this
  does not fix" updated with residuals; acceptance criteria mapped to the implemented test files/cases.
- Created the owner-run procedure [WALK-LOGIN-COOKIE.md](../2026-12-31/WALK-LOGIN-COOKIE.md): blocker and
  prerequisites (`bun run infra status --brief`, `bun run init:zitadel` verify refresh grant and stop on
  failure/hang, stack at `b64e1beb`+ via lead service, `.env`/`packages/workers/.dev.vars` same
  `SESSION_COOKIE_KEYS` — never printed/copied), login walk at `http://yogastore.localhost:5173/login`
  (`admin@zitadel.localhost` / `NonameAdmin1!`), cross-tab/reload, refresh proof with exact 401→200→retry
  observations, logout revocation (`revoked:false` is D-060 not a revocation pass), regression smoke and verdict.
- Created the blank evidence template
  [WALK-LOGIN-COOKIE-EVIDENCE.md](../2026-12-31/WALK-LOGIN-COOKIE-EVIDENCE.md) with walker/date, merged SHA,
  stack SHA/generation, freshReset, prerequisites/init, network/cookie/storage observations, cross-tab/reload,
  refresh before/after, logout, regression smoke, residual issues and final PASS/FAIL/gaps.
- Appended **D-060..D-065** to [discoveries.md](discoveries.md) (next free IDs after D-059; verified no
  `D-06x` row exists in the ledger — the only prior mentions are historical "no D-060 was opened" notes in
  L165/OBSERVABILITY docs). Each row has Found/Seen/Class/Sev/Owner/Target/Status.

## Accepted residuals (recorded D-rows)

| ID | Residual | Sev | Owner | Target | Status |
|---|---|---|---|---|---|
| D-060 | Logout revocation failure still clears cookies but returns `data.revoked:false`; copied cookie usable until expiry — never a revocation pass | P3 | auth / edge | next auth hardening (surface `revoked:false`; revisit denylist/store if stronger revocation needed) | OPEN — non-blocking |
| D-061 | `extensionFetch` has no `onInvalid`; a truly dead refresh token surfaces 401 in cart/orders extension paths until a client API call logs out/redirects | P3 | extensions / client | next extensions session-recovery slice (pass invalid-session callback) | OPEN — non-blocking |
| D-062 | Shared-host session window applies admin 12 h idle / 7 d absolute to storefront; storefront 7 d / 30 d deferred until host/origin split | P3 | owner/product + auth | host/origin split or explicit owner decision/env override | OPEN — deferred |
| D-063 | Public OIDC `USER_AGENT`/`NONE` client retained; refresh/revoke use public `client_id`, no server-only secret | P3 | owner + auth | confidential-client hardening (separate owner decision) | OPEN — accepted |
| D-064 | Open notification SSE survives logout and ticket expiry; ticket checked at connect only, no revalidation/close | P3 | notifications / auth | next notifications/auth hardening slice | OPEN — accepted residual |
| D-065 | Stateless no-store residual set: multi-replica refresh race can force re-login; no active-session list/logout-all/per-device revocation; copied cookie valid until expiry | P3 | owner/product (+ auth) | revisit if stronger revocation needed (server session store/denylist + shared refresh serialization) | OPEN — accepted |

## Evidence (read-only inspection; no stack/DB/browser run)

- Read contract in full (`docs/AGENT-OPERATING-CONTRACT.md`), L171 progress in full, current ADR/login docs,
  discoveries tail/format, and the merged code used to keep the docs accurate:
  `packages/auth/src/session/{cookie-codec,policy,recovery,browser-cookie}.ts`,
  `packages/workers/src/{session,origin-guard,routes/proxy}.ts`,
  `packages/server/src/domains/auth/http/{session-cookie,routes/login,routes/oauth,routes/session}.ts`,
  `packages/contracts/src/auth-account.ts`, `scripts/init/zitadel-oidc.ts`,
  `packages/client/src/auth/session-refresh.ts`, `packages/extensions/src/shared/fetch.ts`,
  `packages/client/src/core/forms-api.ts`.
  - Cookie codec: AES-256-GCM, envelope/AAD, payload fields, chunking (3000-char parts, max 8), cookie
    attributes (`Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=…`, no Domain; readable CSRF companion).
  - Edge: near-expiry → 401 `session_refresh_required` without ZITADEL call/Set-Cookie; refresh endpoint is the
    only ZITADEL refresh caller and carries rotated Set-Cookie on every post-rotation path (200/401/503);
    failures 401/503 never clear the cookie; logout org-independent `POST /api/auth/logout`, clears
    session+chunks+CSRF, body `{data:{revoked}, detail?}`.
  - Contracts: `logout` path `/api/auth/logout`, `sessionRefresh` path `/api/auth/session/refresh`,
    `sessionRefreshSchema {refreshed, expiresAt?}`, `loginIdentitySchema` identity only.
  - Auth origin: completed login sets cookie + returns identity only; MFA challenge sets no cookie; missing
    refresh token/`expires_in` fails closed 503; `/session` includes `expiresAt`.
- Read-only local prerequisite check (no secret values printed/recorded): root `.env` has `SESSION_COOKIE_KEYS`
  with `current.kid=dev-1`, no `previous`; `packages/workers/.dev.vars` holds the same keyring (current kid and
  key material match — values not printed) and no `SESSION_REFRESH_LEEWAY_SECONDS` /
  `SESSION_TOUCH_INTERVAL_SECONDS` / `ADMIN_ORIGIN` overrides; `.env` has no idle/absolute overrides → defaults
  12 h / 7 d, leeway 120 s, touch 300 s apply. (The lane worktree has no `.env`/`.dev.vars`; checked the
  primary checkout read-only, never printed values.)
- **Refresh-proof TTL/leeway correction recorded in the walk doc:** the default edge refresh leeway is 120 s
  (`DEFAULT_SESSION_REFRESH_LEEWAY_SECONDS`, `policy.ts:18-19`, `sessionNeedsRefresh` `policy.ts:93-99`;
  `workers/src/session.ts:238-240`). A 60 s access-token lifetime is inside that leeway from issuance, so after
  the refresh endpoint rotates to another 60 s token the retried request is still inside leeway → 401
  `session_refresh_required` again → the shared recovery treats the retried 401 as invalid and logs out
  (`recovery.ts:192-195`). The walk procedure therefore requires either **TTL above the leeway (e.g. 300 s,
  recommended, no edge env change)** or temporarily lowering `SESSION_REFRESH_LEEWAY_SECONDS` below 60 s (e.g.
  5 s) in `packages/workers/.dev.vars` with an edge refresh/restart, restoring both exactly; the brief's 60 s
  TTL alone cannot pass the proof with default leeway. If not handled, the refresh proof is UNVERIFIED.
- **D-061 wording narrowed to code evidence:** the task brief said "extensionFetch/forms do not pass
  `onInvalid`". At `b64e1beb`, `extensionFetch` does not pass it (`packages/extensions/src/shared/fetch.ts:36-40`),
  but client forms (`packages/client/src/core/forms-api.ts:77-85,166-177`) call
  `clientSessionRecoveryOptions()` which supplies the default `onInvalid` (`session-refresh.ts:16-30`). D-061 is
  therefore recorded for the extension transport only, with the accurate code evidence; no code changed.
- D-number collision check: `Select-String` over `docs/**/*.md` for `D-060..D-065` found only historical
  "no D-060 was opened" prose in L165/OBSERVABILITY docs; `docs/progress/discoveries.md` had no D-060+ row.

## Decisions

| Date | Decision | Options considered | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-31 | ADR/login doc status against merged state | (A) leave design-only wording — false after merge; (B) claim fully verified — false without live walk; (C) record implemented+merged+wave-green, live walk not run/owner-run, link procedure+template. | **C** | The code is merged and wave gate is green; the live walk is genuinely deferred by infra (not code) and the contract forbids claiming an unrun walk. | Revert this docs commit. |
| 2026-12-31 | Live walk execution | (A) lane runs stack/browser — forbidden (docs-only, infra down); (B) record a fake/blocked pass; (C) owner-run procedure + blank evidence template, explicitly NOT RUN, with prerequisites and exact observations. | **C** | Infra is down and lanes must not run stack/browser; the owner runs it later and fills the template; doc status remains truthful. | Replace procedure/template if the owner chooses another walk surface. |
| 2026-12-31 | Residual capture | Record the accepted P3 residuals from the merged design/review in the ledger with class/severity/owner/target instead of leaving them only in prose. | **D-060..D-065** appended in existing style | Contract §3: accepted P3 findings get D-rows with owner/target before review closes; next free IDs after D-059. | Remove the appended rows. |
| 2026-12-31 | Refresh proof TTL vs leeway | (A) copy "60 s TTL" literally — would fail/loop with default 120 s leeway; (B) have the walker also handle leeway / use TTL > leeway and record the choice, mark UNVERIFIED otherwise. | **B** as written in [WALK-LOGIN-COOKIE.md](../2026-12-31/WALK-LOGIN-COOKIE.md) | Code evidence (`policy.ts:18-19,93-99`, `workers/src/session.ts:238-240`, `recovery.ts:192-195`) shows 60 s TTL is always inside 120 s leeway; doc must be executable and truthful. | Revert the refresh-proof section if leeway defaults change. |

## Checks

| Check | Command (lane worktree root) | Exit | Counts / result |
|---|---|---|---|
| Docs-site check | `bun run docs:check` | 0 | 60 pages, 0 errors, 49 pre-existing staleness warnings, 51 notes; this script scans `apps/docs/docs` only, not the dated docs |
| Relative-link + anchor check over the six touched docs | `bun .dsh/scratch/L173/link-check.mjs` | 0 | `files=6 relativeLinks=155 anchored=0 localAnchors=0 external=14` · `RESULT PASS` (checks targets resolve inside the worktree, anchored heading slugs, balanced fences, trailing newline; script lives in gitignored `.dsh/scratch/L173/`) |
| Markdown linter | n/a | — | No markdownlint/link-check binary in lane `node_modules/.bin`; the scratch link check covers links/anchors/fences, and `docs:check` covers the docs site only |
| Scoped diff review | `git status --short`, `git diff --stat` | 0 | only the 6 in-scope docs changed/added (ADR, LOGIN, WALK-LOGIN-COOKIE, WALK-LOGIN-COOKIE-EVIDENCE, discoveries, L173 progress); no code, package, env or other-file changes |

## Resume

> Starting SHA `b64e1beb`; lane commit is HEAD of `lane/L173-login-evidence` (docs-only commit on top of
> `b64e1beb`). Next action: integrator submits the lead-service merge request for this branch
> (`bun run lead request --kind merge --payload '{"branch":"lane/L173-login-evidence"}'`); the lane does not
> merge/push. **Owner next (when infra is back):** run [WALK-LOGIN-COOKIE.md](../2026-12-31/WALK-LOGIN-COOKIE.md)
> — `bun run infra status --brief`; `bun run init:zitadel`; confirm stack at `b64e1beb` or later; fill
> [WALK-LOGIN-COOKIE-EVIDENCE.md](../2026-12-31/WALK-LOGIN-COOKIE-EVIDENCE.md); on a signed PASS update the ADR
> and LOGIN status to include the walk evidence (walk id/date/stack SHA), on FAIL/BLOCKED reopen the fix task and
> record the gap. Re-run docs checks: `bun run docs:check` → exit 0; `bun .dsh/scratch/L173/link-check.mjs` →
> RESULT PASS (scratch script under gitignored `.dsh/`). No other lane work remains.
