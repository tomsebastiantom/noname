# Auth-flow edge upstream timeout

**State:** complete on `main`; pushed.
**Base:** `main @ 5ef2e508`.
**Commits:** `cf36fbe2` (auth-flow budget) · `d292ce0e` (validation + production vars).

## Problem and root cause

The browser login showed `Upstream unavailable` on `POST /api/auth/noname-platform/login`.
The edge log showed the request cancelled after 10,010 ms with `The operation was aborted`
and classified as `503 origin_timeout`. The API login handler runs several sequential
ZITADEL session/OIDC calls, and ZITADEL intentionally delays a failed password for up to
10 seconds. A direct server-side credential run succeeded in 6.4 seconds; the credentials
were valid. The edge applied its generic 10-second origin budget to this longer multi-step
flow.

## Fix

- Added the named `HTTP_BUDGETS.authFlow` budget (30 seconds) in `@noname/http`.
- Added a deploy-time `AUTH_FLOW_UPSTREAM_TIMEOUT_MS` option for the edge. Valid values are
  integers from 15,000 to 60,000 ms; a missing value uses the 30-second default; malformed
  or out-of-range values fail loudly instead of silently creating a 30 ms login timeout.
- Auth-flow policy now marks only the credential/session POST routes: login, register,
  password-reset request/confirm, MFA verify and callback. All other origin calls keep the
  10-second generic budget.
- Set the option to `30000` for dev and production. Production variables were moved into
  `[env.production.vars]` (the prior top-level fields were not applied by Wrangler).
- No automatic retry was added for POST login; it is not an idempotent operation.

## Verification

- Focused suite: 4 files / 96 tests passed, including a proxy-level test that login gets the
  configured 45-second budget and an ordinary POST still gets 10 seconds.
- Typechecks: `@noname/http`, `@noname/workers` exit 0.
- Biome check: changed files clean.
- `wrangler deploy --dry-run` (dev and production): the Worker binds
  `AUTH_FLOW_UPSTREAM_TIMEOUT_MS = "30000"`; production also binds its configured API origin
  and ZITADEL issuer.
- Live API login through the edge after the fix: **200**, 7,846 ms on the first run and
  **200 at 9,964 ms** on a later run — the latter would have crossed the old 10-second cutoff.
- Browser verification was intentionally waived by the owner (“I checked myself”); no
  browser walk is claimed for this change. A browser run started after the live login check
  was aborted on that instruction.

## Reviews

- Standards review of `cf36fbe2`: no P0/P1. P2 items (too-low values, proxy negative test)
  addressed in `d292ce0e`.
- Spec review: production vars placement issue found and fixed in `d292ce0e`; malformed-value
  handling addressed; no remaining blocker for this timeout fix.

## Residual / next

- This does not extract the login flow into the dedicated Auth Gateway/BFF. It prevents the
  edge from aborting the current flow before ZITADEL answers; login still spends 7–10 seconds
  in the current laptop-to-remote-ZITADEL topology.
- Wrangler still warns that the pre-existing top-level ZITADEL client/project IDs are not
  present under `env.production.vars` and therefore are not inherited. Production needs those
  deployment-specific values supplied separately; this change does not invent them.
- No 100-concurrent login load test was run.

## Resume

No action required for this fix. If work continues, the next step is the dedicated Auth Gateway
extraction and a 1/10/50/100-concurrent load test on the lines in the decision above.
