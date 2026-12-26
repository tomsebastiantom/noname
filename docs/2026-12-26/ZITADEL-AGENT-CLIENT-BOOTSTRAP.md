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
[`scripts/init/agent-client-helpers.mts`](../../scripts/init/agent-client-helpers.mts) and are tested
in [`scripts/init/agent-client.test.mts`](../../scripts/init/agent-client.test.mts) (30 tests, no
live IdP; the root vitest config collects the file in `pnpm test`).

Against `ZITADEL_ISSUER` with `ZITADEL_ADMIN_PAT` and `ZITADEL_PROJECT_ID` from `.env`, it:

1. lists every application in the configured project (v1 `_search`, paged);
2. creates `noname-agent` when absent, or updates its configuration when present;
3. sets the OIDC configuration to:
   - `applicationType: OIDC_APPLICATION_TYPE_WEB`
   - `authMethodType: OIDC_AUTH_METHOD_TYPE_BASIC` (client id + secret at the token endpoint)
   - `grantTypes: [OIDC_GRANT_TYPE_TOKEN_EXCHANGE]` only
   - `accessTokenType: OIDC_TOKEN_TYPE_JWT`
   - `accessTokenRoleAssertion: true`, `idTokenRoleAssertion: true`
   - `developmentMode: false`
   - one inert redirect URI, `http://localhost:5173/agent-client/callback`:
     ZITADEL marks an OIDC application without redirect URIs non-compliant
     (`Application.OIDC.V1.NoRedirectUris`). The app has no authorization-code response type or
     grant, so no browser flow can reach it.
4. writes `ZITADEL_AGENT_CLIENT_ID` and `ZITADEL_AGENT_CLIENT_SECRET` to the untracked `.env`
   (default `<repo>/.env`, override with `ENV_FILE`), preserving every other key, comment and the
   file's line endings;
5. enables the instance security policy `enableImpersonation: true` idempotently.

The client secret is written only to `.env`. It is never printed, never placed in an error message
(any error is redacted against the PAT and the secret before output), and never written to a tracked
file.

### Idempotency (the secret is not retrievable from the IdP)

ZITADEL returns a client secret only from `CreateApplication` and `GenerateClientSecret`; it
explicitly says the value cannot be read back later. The script therefore decides from the app
list plus the current `.env`:

| State found | Action | Secret |
|---|---|---|
| no `noname-agent` in the project | create, then use the create response | the new create secret |
| `noname-agent` exists; `.env` name its client id **and** has a non-empty secret | update config, reuse the app | keep the `.env` secret (no rotation; a running API keeps working) |
| `noname-agent` exists; `.env` names another/deleted client, or has no secret | update config, reuse the app | call `GenerateClientSecret`, replace both env values (the D-048 repair) |
| `noname-agent` exists; `--rotate` passed | update config, reuse the app | generate a new secret |

A second run with a healthy `.env` is a no-op on the secret and leaves the env content byte-identical.
The secret cannot be validated without performing an exchange; if the coordinator's mint still answers
`invalid_client`, run `pnpm init:agent -- --rotate` and restart the API.

### Impersonation policy

`GET /admin/v1/policies/security` first: if `enableImpersonation` is already true, no `PUT` is sent.
Otherwise the script `PUT`s `enableImpersonation: true` while carrying the current
`enableIframeEmbedding` and `allowedOrigins` forward (the v1 `SetSecurityPolicy` body is a full
replace and would otherwise reset those), then does a second `GET` and fails if impersonation is
still not true. This guards against the historical wrong-field-name failure ("No changes") recorded
in AGENT-IDENTITY-MIGRATION §2a.

## Precedent

- ZITADEL [OAuth 2.0 Token Exchange (RFC 8693)](https://zitadel.com/docs/guides/integrate/token-exchange):
  token exchange is a grant type on the application; the guide recommends **confidential clients**
  (client credentials or JWT assertion) because the exchanging client is trusted with the actor
  token's authority.
- ZITADEL [Generate Client Secret](https://zitadel.com/docs/reference/api/application/zitadel.application.v2.ApplicationService.GenerateClientSecret):
  the v2 `ApplicationService` generates a new secret and says it cannot be retrieved again;
  `CreateOIDCApplicationResponse.client_secret` documents the same create-time-only rule.
- ZITADEL discussion [#9078](https://github.com/zitadel/zitadel/discussions/9078): the API
  application type cannot store OAuth2/OIDC grant types; use a **web** application and enable the
  token-exchange grant. This is why the app is `OIDC_APPLICATION_TYPE_WEB` rather than `API`.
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
| Web app + basic auth + token-exchange grant only | (a) API app; (b) public client; (c) web app with auth-code + token-exchange | (a) cannot store grant types (loses token exchange); (b) is rejected by the token-exchange security guidance; (c) gives the agent-exchange client an interactive login flow it never needs. |
| Keep the `.env` secret when the client id matches; generate on missing/mismatched/`--rotate` | Always generate on reuse | Always generating would break a healthy running API on every idempotent run and force a restart; the IdP cannot return the existing secret, so `.env` is the only usable record. |
| Preserve iframe settings on the policy write | Send only `{enableImpersonation:true}` | v1 `SetSecurityPolicy` is a full replace; omitting fields resets them. Preserving them keeps this change scoped to impersonation. |
| Verify policy with a second GET and never treat `No changes` as success on that PUT | Accept 200/"No changes" | The historical failure was exactly a wrong field name answered with "No changes"; a non-sticky update must fail loudly. |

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

Force rotation (for example if mint still answers `invalid_client` after a healthy-looking `.env`):

```powershell
pnpm init:agent -- --rotate
```

Rotation keeps the same client id and writes a new secret; restart the API. Tokens minted before the
rotation remain valid until their short server-side grant window expires (default 900 s) and are
bound to the same client id; future mints use the new secret.

## Gates (lane, no live IdP)

- `pnpm exec vitest run scripts/init/agent-client.test.mts` — 30 passed.
- `pnpm exec biome check scripts/init/agent-client-helpers.mts scripts/init/agent-client.mts scripts/init/agent-client.test.mts`
  — clean.
- `pnpm --filter @noname/server exec tsc --noEmit -p ../../scripts/init/tsconfig.json` — clean.
- **Not run in the lane (coordinator):** `pnpm init:agent` against the remote ZITADEL, API restart,
  agent registration → mint → draft walk.

## Rollback

- **Stop minting:** remove `ZITADEL_AGENT_CLIENT_ID`/`ZITADEL_AGENT_CLIENT_SECRET` from `.env` and
  restart the API; `mintToken` fails closed with `ZITADEL agent exchange is not configured` (503).
- **Rotate the secret:** `pnpm init:agent -- --rotate`, then restart the API.
- **Delete the client:** `POST /zitadel.application.v2.ApplicationService/DeleteApplication` with
  `{applicationId, projectId}` (or delete `noname-agent` in the console). Remove the two env keys
  and restart the API. Agents holding a token whose `client_id` no longer matches
  `ZITADEL_AGENT_CLIENT_ID` are rejected by the guard and must register/mint again after a new
  client is created (their per-agent machine users are unaffected; the stored
  `zitadel_agent_user_id` remains).
- **Revert impersonation:** `PUT /admin/v1/policies/security` with `enableImpersonation: false` and
  the current iframe settings (do not send a partial body — v1 replaces the whole policy). This
  disables impersonation for every `*_IMPERSONATOR` flow on the instance, not only agents; minting
  will fail at the IdP until it is enabled again.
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
