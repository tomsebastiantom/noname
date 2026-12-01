# ADR — Eval workload identity for tenant secrets (EVAL-08, §31)

**Decision (2026-12-01, owner-confirmed):** the eval worker authenticates to Vault as **itself**, using Kubernetes
service-account identity (`VAULT_AUTH_MODE=kubernetes`). It does **not** receive credentials from provisioning, and it does **not**
hold per-tenant long-lived secrets. Provisioning continues to write each tenant's ZITADEL service-account key to
`noname/orgs/<orgId>/eval/service-account`; eval reads it with a policy-scoped token and exchanges it (RFC 7523 private-key JWT) for a
600-second access token, which it caches by key material.

**Context.** `packages/eval/src/vault-auth.ts` supports four modes: `token` (dev), `agent` (CSI/Agent writes a token file),
`approle` (per-org `role_id`/`secret_id` from an environment map), and `kubernetes` (projected SA JWT + per-org role name). The deployed
eval worker is the `worker` container of `deploy/base/app/api.yaml` (`RUN_WORKERS=true`), which sets **no** `serviceAccountName` and does
**not** disable token automounting — so a projected service-account token is already present. (The browser pool disables it deliberately
and must keep doing so: it executes tenant content.)

**Why not "provisioning mints and passes the token".** That creates a second minter and a credential in transit, and it forces eval to
start *after* provisioning and to handle a re-push on every provisioning retry. With identity-based login the ordering question
disappears: eval authenticates whenever it starts, and a tenant whose key has not been written yet raises
`VaultSecretNotFoundError` — a clean, retryable condition rather than a half-issued credential.

**Why the token exchange stays in eval.** The key is a long-lived secret held by Vault; the access token is short-lived and must not
outlive the process. Minting it where it is used, from key material read at use time, keeps the blast radius small.

**Consequences.**
- `approle` and `token` modes are rejected when `NODE_ENV=production` (the file already rejects a static production token), and the
  per-org AppRole environment map is deleted with its cache.
- The app Deployment gains an explicit `serviceAccountName: noname-eval`, so the Vault role binding is a reviewable artifact rather than
  "the default service account". The browser pool's `automountServiceAccountToken: false` stays.
- Vault policy per tenant is created with the tenant (provisioning owns it), scoped to that tenant's path only.
- Tests: a missing tenant key raises `VaultSecretNotFoundError`; production rejects `approle`/`token`; a successful read uses the
  service-account identity rather than a per-org secret.

**Risk accepted.** The worker pod can read every tenant's eval key if its role were misconfigured, so the role must be bound to a policy
that selects the tenant from the request path, not a wildcard. That binding is deployment configuration reviewed with this ADR.
