# ZITADEL agent-client bootstrap (D-048)

**Status:** implemented in lane L105, coordinator runs it against the remote ZITADEL after review/merge.
**Date:** 2026-12-26 (America/Toronto)
**Owner / lane:** L105 — agent-client bootstrap.
**Related:** [AGENT-IDENTITY-MIGRATION](../2026-11-07/AGENT-IDENTITY-MIGRATION.md) §2a (the original
bootstrap that was done by hand), [RESIDUALS-FIX-PLAN](RESIDUALS-FIX-PLAN.md) (D-048),
[discoveries](../progress/discoveries.md) D-048.

## Why

D-048: a fresh agent token mint answered `401 invalid_client`. The untracked `.env` named
`ZITADEL_AGENT_CLIENT_ID` for an application that no longer existed in the configured ZITADEL
project, no init script created the confidential token-exchange client, and the instance security
policy had `enableImpersonation` unset. The server code was right: `mintToken`
(`packages/server/src/domains/agent/registry-service.ts:283-319`) requires
`ZITADEL_PROJECT_ID`, `ZITADEL_AGENT_CLIENT_ID` and `ZITADEL_AGENT_CLIENT_SECRET`, and the guard
(`kernel/auth/http/guards.ts:90`) pins the exchanged token to that client id. Nothing created or
repaired those credentials.

## What changed

`pnpm init:agent` runs [`scripts/init/agent-client.mts`](../../scripts/init/agent-client.mts), whose
pure rules live in
[`scripts/init/agent-client-helpers.mts`](../../scripts/init/agent-client-helpers.mts) and whose
HTTP/atomic-env/guard runtime lives in
[`scripts/init/agent-client-runtime.mts`](../../scripts/init/agent-client-runtime.mts). Both are
tested in [`scripts/init/agent-client.test.mts`](../../scripts/init/agent-client.test.mts) and
[`scripts/init/agent-client-runtime.test.mts`](../../scripts/init/agent-client-runtime.test.mts)
(74 tests, no live IdP; the root vitest config collects `scripts/**/*.test.mts` in `pnpm test`).

Against `ZITADEL_ISSUER` with `ZITADEL_ADMIN_PAT` and `ZITADEL_PROJECT_ID` from `.env`, it:

1. lists every application in the configured project (v1 `_search`, paged);
2. selects the application: if several are named `noname-agent`, it uses the one whose client id
   is `ZITADEL_AGENT_CLIENT_ID` and refuses when that does not identify exactly one (delete/rename
   the extras or set the env id); otherwise it creates the app, or updates the one it found;
3. sets the OIDC configuration to:
   - `applicationType: OIDC_APP_TYPE_WEB` (the v2 enum spelling; the old
     `OIDC_APPLICATION_TYPE_WEB` is not a defined value and protojson would drop it)
   - `authMethodType: OIDC_AUTH_METHOD_TYPE_BASIC` (client id + secret at the token endpoint)
   - `responseTypes: [OIDC_RESPONSE_TYPE_CODE]` and
     `grantTypes: [OIDC_GRANT_TYPE_AUTHORIZATION_CODE, OIDC_GRANT_TYPE_TOKEN_EXCHANGE]`.
     This is the shape ZITADEL v4.23.2 accepts: its v2 converter
     (`internal/api/grpc/application/v2/convert/oidc_app.go`, `oidcResponseTypesToDomain`) maps an
     empty response-type list to `[CODE]`, and the domain then requires the authorization-code
     grant; sending `responseTypes: []` with only token exchange fails `PROJECT-1n8df`. The app is
     therefore **not** token-exchange-only: it has the authorization-code response type and grant
     plus token exchange, still authenticating as a confidential client with its secret.
   - `accessTokenType: OIDC_TOKEN_TYPE_JWT`
   - `accessTokenRoleAssertion: true`, `idTokenRoleAssertion: true`
   - `developmentMode: false`
   - explicit `postLogoutRedirectUris: []` and `additionalOrigins: []`
   - one redirect URI, `http://localhost:5173/agent-client/callback`:
     ZITADEL marks an OIDC application without redirect URIs non-compliant
     (`Application.OIDC.V1.NoRedirectUris`) and the authorization-code grant needs a callback.
     No product flow targets this URI; it is the unused callback of the required code grant.
4. **reads the application back** with `GetApplication` after create/update and fails unless
   `applicationType`, `authMethodType`, `grantTypes`, `accessTokenType`, both role assertions,
   `developmentMode`, `redirectUris`, `responseTypes`, `postLogoutRedirectUris` and
   `additionalOrigins` match the desired configuration (`agentApplicationConfigMismatches`), and
   unless `state` is `APPLICATION_STATE_ACTIVE`. An `APPLICATION_STATE_INACTIVE` app is
   reactivated (`ReactivateApplication`) and re-read; any other non-active state fails. "No
   changes" from `UpdateApplication` is not accepted as proof by itself, and a wrong enum cannot
   silently fall back to the zero value. A `GetApplication` **404** (code `QUERY-pCP8P`,
   `Errors.App.NotExisting`) is treated as a stale/absent application id, not a fatal error: that
   id is retried on the **same id** with bounded exponential backoff first (default 3 attempts,
   250 ms base), then excluded and re-resolved by name (bounded to 3 outer attempts). An
   `UpdateApplication` 404 for a listed stale app is handled the same way instead of aborting.
   This covers a stale env client id or a deleted application left in a stale list, and a
   just-created app whose first readback is not yet visible. If a just-created app still cannot be
   read back or found in the list after those retries, the script **fails rather than creating a
   second `noname-agent`**;
5. writes `ZITADEL_AGENT_CLIENT_ID` and `ZITADEL_AGENT_CLIENT_SECRET` to the untracked `.env`
   (default `<repo>/.env`, override with `ENV_FILE`), preserving every other key, comment,
   trailing inline comment on an updated line, `export ` prefix and each line's ending. The target
   must be untracked and gitignored inside a
   work tree; the write is a same-directory temp file + fsync + rename (mode preserved, `0600` for
   a new file), so an interruption or full disk cannot truncate the rest of the dev secrets or
   lose the newly generated secret;
6. enables the instance security policy `enableImpersonation: true` idempotently.

The client secret is written only to `.env`. It is never printed, never placed in an error message
(any error is redacted against the PAT and the secret before output), and never written to a tracked
file. The runtime registers the secret with the redactor the moment it is obtained (including via
the `onClientSecret` callback before `ensureAgentClient` returns), so a throw after generation
cannot print it.

### Idempotency (the secret is not retrievable from the IdP)

ZITADEL returns a client secret only from `CreateApplication` and `GenerateClientSecret`; it
explicitly says the value cannot be read back later. The script therefore decides from the app
list plus the current `.env`:

| State found | Action | Secret |
|---|---|---|
| no `noname-agent` in the project | create + readback | the new create secret |
| `noname-agent` exists; `.env` name its client id **and** has a non-empty secret | update + readback, reuse the app | keep the `.env` secret (no rotation; a running API keeps working) |
| `noname-agent` exists; `.env` names another/deleted client, or has no secret | update + readback, reuse the app | call `GenerateClientSecret`, replace both env values (the D-048 repair) |
| `noname-agent` exists; `--rotate` passed | update + readback, reuse the app | generate a new secret |

A second run with a healthy `.env` is a no-op on the secret and leaves the env content byte-identical.
A healthy rerun preserves trailing inline comments, `export ` prefixes and per-line endings; only
the two agent values (and their line's value spacing) are rewritten.
The secret cannot be validated without performing an exchange; if the coordinator's mint still answers
`invalid_client`, run `pnpm init:agent -- --rotate` and restart the API.

### Impersonation policy

`GET /admin/v1/policies/security` first: if `enableImpersonation` is already true, no `PUT` is sent.
Otherwise the script `PUT`s `enableImpersonation: true` while carrying the current
`enableIframeEmbedding` and `allowedOrigins` forward (the v1 `SetSecurityPolicy` body is a full
replace and would otherwise reset those), then does a second `GET` and fails if impersonation is
still not true **or if either preserved field changed**. This guards against the historical
wrong-field-name failure ("No changes") recorded in AGENT-IDENTITY-MIGRATION §2a.

### Live-run note (2026-12-26)

The first coordinator run on `main` created `noname-agent` in ZITADEL at **14:20:49Z** (the app is
active), then the script's first `GetApplication` readback answered **404
`Errors.App.NotExisting` (`QUERY-pCP8P`)** because the query projection had not caught up yet; the
script exited 1 before printing its buffered "Created" log. The failure was a readback race, not a
missing application. The fix (same commit as this note): retry `GetApplication` on the same id with
bounded exponential backoff before treating it as absent; tolerate an `UpdateApplication` 404 on a
listed stale id; after a create readback still 404s, look for the just-created app by application
id/client id in a lagging list and fail — never silently create a second `noname-agent`. A
subsequent coordinator rerun is the live acceptance evidence.

## Precedent

- ZITADEL [OAuth 2.0 Token Exchange (RFC 8693)](https://zitadel.com/docs/guides/integrate/token-exchange):
  token exchange is a grant type on the application; the guide recommends **confidential clients**
  (client credentials or JWT assertion) because the exchanging client is trusted with the actor
  token's authority.
- ZITADEL [Generate Client Secret](https://zitadel.com/docs/reference/api/application/zitadel.application.v2.ApplicationService.GenerateClientSecret):
  the v2 `ApplicationService` generates a new secret and says it cannot be retrieved again;
  `CreateOIDCApplicationResponse.client_secret` documents the same create-time-only rule.
- ZITADEL v4.23.2 source (`internal/api/grpc/application/v2/convert/oidc_app.go`):
  `oidcResponseTypesToDomain` maps an empty response-type list to `[OIDC_RESPONSE_TYPE_CODE]`,
  and `oidcGrantTypesToDomain` maps an empty grant-type list to `[OIDC_GRANT_TYPE_AUTHORIZATION_CODE]`.
  The domain then requires the authorization-code grant for that response type, so a request with
  `responseTypes: []` and only `OIDC_GRANT_TYPE_TOKEN_EXCHANGE` is rejected (`PROJECT-1n8df`). The
  accepted shape is explicit `responseTypes: [OIDC_RESPONSE_TYPE_CODE]` plus both
  `OIDC_GRANT_TYPE_AUTHORIZATION_CODE` and `OIDC_GRANT_TYPE_TOKEN_EXCHANGE`.
- ZITADEL discussion [#9078](https://github.com/zitadel/zitadel/discussions/9078): the API
  application type cannot store OAuth2/OIDC grant types; use a **web** application and enable the
  token-exchange grant. This is why the app is `OIDC_APP_TYPE_WEB` rather than `API`.
- The repo's existing init scripts
  ([`zitadel-oidc.ts`](../../scripts/init/zitadel-oidc.ts),
  [`platform-accounts.ts`](../../scripts/init/platform-accounts.ts)): search-then-create by name,
  tolerate "No changes" on `UpdateApplication`, admin PAT in `.env`, and upsert env lines. The new
  script follows that shape but is separate because it has a different credential (admin PAT, not a
  machine key), a different app (`noname-agent` in the tenant project) and a different lifecycle.

## Decisions

| Decision | Alternatives | Why this one |
|---|---|---|
| A separate `scripts/init/agent-client.mts`, not an extension of `zitadel-oidc.ts` | (a) extend `zitadel-oidc.ts`; (b) put it in `platform-accounts.ts` | The agent client is not the SPA login app and not a platform identity; extending either would mix credentials, app lifecycles and failure modes. The script reuses their patterns, not their main. |
| Web app + basic auth + authorization-code + token-exchange grants | (a) API app; (b) public client; (c) token-exchange-only web app | (a) cannot store grant types (loses token exchange); (b) is rejected by the token-exchange security guidance; (c) is rejected by ZITADEL v4.23.2 because an empty response-type list converts to `[CODE]` and requires the authorization-code grant (`PROJECT-1n8df`). The app therefore also carries a code response type/grant with an unused localhost callback; the product only uses its client-secret token exchange. |
| Keep the `.env` secret when the client id matches; generate on missing/mismatched/`--rotate` | Always generate on reuse | Always generating would break a healthy running API on every idempotent run and force a restart; the IdP cannot return the existing secret, so `.env` is the only usable record. |
| Preserve iframe settings on the policy write | Send only `{enableImpersonation:true}` | v1 `SetSecurityPolicy` is a full replace; omitting fields resets them. Preserving them keeps this change scoped to impersonation. |
| Verify policy with a second GET and never treat `No changes` as success on that PUT | Accept 200/"No changes" | The historical failure was exactly a wrong field name answered with "No changes"; a non-sticky update must fail loudly. |
| Read the application back and require an exact configuration match + ACTIVE state | Trust `UpdateApplication`/"No changes"/`GenerateClientSecret` | `UpdateApplication` can answer "No changes" without applying an ignored field; an unknown enum is dropped by protojson. The readback catches a wrong enum, wrong grants/response type, stray logout origins or a missing role assertion; an INACTIVE app is reactivated and required to become ACTIVE. |
| Treat `GetApplication`/`UpdateApplication` 404 as absent, retry the same id with backoff, then re-resolve by name | Abort on 404; immediately re-list/create | A stale env client id / deleted application can surface as a 404 for an id the list still named; aborting blocks the whole bootstrap. Retrying the same id with bounded exponential backoff absorbs projection lag before the id is excluded; re-listing then reuses the live app or creates it. A create that still cannot be read back or listed after retries fails instead of creating a duplicate. |
| Explicit `responseTypes`/`grantTypes`/`postLogoutRedirectUris`/`additionalOrigins` on every create and update | Only set the fields the agent needs | The proto update treats omitted repeated fields as "not changed". The v4.23.2 converter also has defaults for empty lists, so explicit desired values plus readback are the only reliable proof. |
| Atomic `.env` rewrite preserving mode, and a git-ignore guard | Direct `writeFileSync` or trust `.gitignore` | An interrupted/full-disk direct write can truncate unrelated dev secrets and lose a newly generated secret that the IdP cannot return again. Same-directory temp + fsync + rename leaves the old file intact; refusing tracked/not-ignored targets prevents committing a secret. |
| Parse dotenv quoted values with trailing inline comments; preserve `export ` prefix and line endings | Naive regex `^KEY=.*$` | `.env` written by an operator may use `"value" # comment`, `export KEY=value`, CRLF or mixed endings; a rewrite must not corrupt the other values or misread the agent's current client id/secret. |

## Coordinator runbook (exact action)

Preconditions: the `.env` at the repo root has `ZITADEL_ADMIN_PAT` for an instance admin, the remote
`ZITADEL_ISSUER`, and `ZITADEL_PROJECT_ID` for the project that holds `noname-client`. `.env` is
gitignored and must stay untracked.

After review/merge, on `main`:

```powershell
cd C:\Workspace\noname
git fetch origin
git checkout main
git pull --ff-only
pnpm init:agent
```

Expected output (client ids differ; **no secret is printed**):

```text
Initializing ZITADEL agent exchange client via <issuer> ...
Created confidential OIDC app "noname-agent" (client <clientId>).     # or: Reused OIDC app ...
Updated C:\Workspace\noname\.env: ZITADEL_AGENT_CLIENT_ID (client <clientId>) and ZITADEL_AGENT_CLIENT_SECRET (secret not shown; other keys preserved).
Security policy: enableImpersonation enabled.                          # or: already true — no change
ZITADEL agent client bootstrap complete. Restart the API, then retry agent mint.
```

To run in a lane worktree against the main `.env` before the merge (writes only the main `.env`,
which is untracked):

```powershell
cd C:\Workspace\noname-lane-L63
$env:ENV_FILE = "C:\Workspace\noname\.env"
pnpm exec tsx scripts/init/agent-client.mts
```

Then the coordinator restarts the API (it reads the env at process start) — via the stack it owns —
and retries the D-048 walk: register an agent, `POST /api/agents/registry/:id/token` (expect **200**,
not `401 invalid_client`), then use the delegated token for the draft walk. If the remote IdP refuses
a step, the script exits non-zero with the exact HTTP status and ZITADEL message (secrets redacted);
record that status and stop — do not fake success or hand-edit a secret elsewhere.

Restart command: the coordinator owns the local stack; `pnpm dev:stack` is the launcher (a run that
finds a previous dev stack alive stops it first). Run from `C:\Workspace\noname`:

```powershell
pnpm dev:stack
```

Wait for the API health check before the walk. Do not start a second stack beside the existing one.

Force rotation (for example if mint still answers `invalid_client` after a healthy-looking `.env`):

```powershell
pnpm init:agent -- --rotate
```

Rotation keeps the same client id and writes a new secret; restart the API. Tokens minted before the
rotation remain valid until their short server-side grant window expires (default 900 s) and are
bound to the same client id; future mints use the new secret.

## Gates (lane, no live IdP)

- `pnpm exec vitest run scripts/init/agent-client.test.mts scripts/init/agent-client-runtime.test.mts`
  — 74 passed (54 helper + 20 runtime/HTTP/atomic-env).
- `pnpm exec biome check scripts/init/agent-client-helpers.mts scripts/init/agent-client-runtime.mts scripts/init/agent-client.mts scripts/init/agent-client.test.mts scripts/init/agent-client-runtime.test.mts`
  — clean.
- `pnpm --filter @noname/server exec tsc --noEmit -p ../../scripts/init/tsconfig.json` — clean.
- **Not run in the lane (coordinator):** `pnpm init:agent` against the remote ZITADEL, API restart,
  agent registration → mint → draft walk.

## Rollback

- **Stop minting:** remove `ZITADEL_AGENT_CLIENT_ID`/`ZITADEL_AGENT_CLIENT_SECRET` from `.env` and
  restart the API; `mintToken` fails closed with `ZITADEL agent exchange is not configured` (503).
- **Rotate the secret:** `pnpm init:agent -- --rotate`, then restart the API.
- **Delete the client:** call `DeleteApplication` (Connect protocol, v2 application service) with
  the admin PAT, `Connect-Protocol-Version: 1`, and body `{applicationId, projectId}`, or delete
  `noname-agent` in the console. The exact PowerShell, run from `C:\Workspace\noname` on `main`
  (it reads the three values from `.env` into shell variables without echoing the PAT, searches the
  project for `noname-agent` to get its application id, then deletes it):

  ```powershell
  $lines = Get-Content -LiteralPath .env
  function EnvValue($name) {
    $line = $lines | Where-Object { $_ -match "^$name=" } | Select-Object -Last 1
    if (-not $line) { throw "$name is missing from .env" }
    ($line -split '=', 2)[1].Trim().Trim('"')
  }
  $issue = EnvValue 'ZITADEL_ISSUER'
  $pat = EnvValue 'ZITADEL_ADMIN_PAT'
  $projectId = EnvValue 'ZITADEL_PROJECT_ID'
  $headers = @{ Authorization = "Bearer $pat"; "Connect-Protocol-Version" = "1" }
  $search = Invoke-RestMethod -Method POST `
    -Uri "$issue/management/v1/projects/$projectId/apps/_search" `
    -Headers $headers -ContentType "application/json" `
    -Body '{"queries":[],"limit":100,"offset":0}'
  $appId = ($search.result | Where-Object { $_.name -eq 'noname-agent' }).id
  if (-not $appId) { throw "noname-agent not found in project $projectId" }
  $body = @{ applicationId = $appId; projectId = $projectId } | ConvertTo-Json -Compress
  Invoke-RestMethod -Method POST `
    -Uri "$issue/zitadel.application.v2.ApplicationService/DeleteApplication" `
    -Headers $headers -ContentType "application/json" -Body $body
  ```

  Then remove the two env keys and restart with `pnpm dev:stack`. Agents holding a token whose
  `client_id` no longer matches
  `ZITADEL_AGENT_CLIENT_ID` are rejected by the guard and must register/mint again after a new
  client is created (their per-agent machine users are unaffected; the stored
  `zitadel_agent_user_id` remains).
- **Revert impersonation:** `PUT /admin/v1/policies/security` with `enableImpersonation: false` and
  the current iframe settings (do not send a partial body — v1 replaces the whole policy), with
  the admin PAT, `Connect-Protocol-Version: 1`, and the same `EnvValue`/`$headers` preamble from the
  delete snippet:

  ```powershell
  $policy = Invoke-RestMethod -Method GET -Uri "$issue/admin/v1/policies/security" -Headers $headers
  $payload = @{
    enableIframeEmbedding = [bool]$policy.policy.enableIframeEmbedding
    allowedOrigins        = @($policy.policy.allowedOrigins)
    enableImpersonation   = $false
  } | ConvertTo-Json -Compress
  Invoke-RestMethod -Method PUT -Uri "$issue/admin/v1/policies/security" `
    -Headers $headers -ContentType "application/json" -Body $payload
  ```

  Restart with `pnpm dev:stack`. This disables impersonation for every `*_IMPERSONATOR` flow on the
  instance, not only agents; minting will fail at the IdP until it is enabled again.
- There is no git-tracked secret to revert; `.env` and `zitadel_keys/` are gitignored.

## Risks / open items

- `enableImpersonation` is instance-wide. It is only one of the preconditions: the exchanging client
  is confidential, and each per-agent machine user already holds `IAM_ADMIN_IMPERSONATOR`
  (`domains/agent/zitadel-provisioning.ts:177`). The policy does not grant permission by itself.
- The secret lives in plaintext in the untracked `.env`, like every other dev credential; no secret
  is logged or committed by this change.
- The script is idempotent against the IdP's app list. If a future ZITADEL version changes the
  `CreateApplication` response field names again, the fallback search by name resolves the app; the
  normalizer accepts both `appId`/`applicationId` and `oidcConfig`/`oidcConfiguration`.
- No live IdP call was made in the lane. The coordinator's run is the acceptance evidence; a refusal
  must be recorded with its exact status/message.
- Because ZITADEL v4.23.2 rejects token-exchange-only with an empty response-type list, the client
  carries the authorization-code response type and grant as well as token exchange (with an unused
  localhost callback). It remains a confidential client (basic secret) and the product only uses
  the exchange; do not present it as token-exchange-only or reuse it for a browser login flow.
- A `GetApplication` 404 after a create is retried on the same id with bounded backoff, then the
  list is polled for the created app (matching application id/client id); if both still lag past
  the attempts the script fails instead of creating a second `noname-agent`. The same retry
  applies to a 404 on `UpdateApplication` and to readback/state lookup for a stale listed id.
