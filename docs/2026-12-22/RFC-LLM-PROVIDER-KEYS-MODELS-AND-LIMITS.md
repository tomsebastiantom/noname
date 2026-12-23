# RFC — LLM providers, credentials, models and limits

**Date:** 2026-12-22
**Status:** Design proposal — no implementation yet
**Scope:** platform and tenant administration of LLM provider credentials, model
availability/defaults, and spend/rate/concurrency limits at platform, tenant, key and
user scope.

## 1. Problem

The current code has pieces of this feature but no single governed model:

- LLM keys can come from `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` environment variables
  (`envOpenAiApiKey`, `createLlmCredentialResolver`), while tenant BYOK is stored in
  Vault.
- The native planner model is deployment-level (`AGENT_PLANNER_MODEL`); there is no
  per-tenant or per-key default model, and no UI to fetch or choose provider models.
- Budgets are tenant/agent-wide (`agentBudget`, `agentPolicies`) and are not attributed
  to the credential that paid for a run.
- Runtime policy supports `allowedModels` / `allowedProviders` in tenant settings, but
  has no platform-admin UI, no key-level limits and no per-user limits.

We need a **provider/key/model governance layer** that works for both:

1. the platform paying for a tenant's use (trial / platform-funded key), and
2. a tenant adding and paying for its own provider key (BYOK),

with platform hard ceilings that a tenant cannot raise.

## 2. Terms

| Term | Meaning |
|---|---|
| **Provider** | A configured API family: `openai_compatible` or `anthropic`. OpenAI, OpenRouter, LiteLLM, Groq, Together, etc. are OpenAI-compatible providers distinguished by `base_url`. |
| **Credential** | One API key (or service credential) belonging to a provider. A credential is either **platform-owned** or **tenant-owned**. Secrets are in Vault; metadata is in Postgres. |
| **Model** | A model id fetched from a credential's provider (or seeded manually when a provider cannot list models). |
| **Key-level limit** | A cap attached to one credential (monthly tokens, per-run tokens, rate, concurrency). |
| **Tenant policy** | The tenant's default model, selected model subset, limits and credential choice. |
| **Platform policy** | Platform defaults, hard ceilings, per-tenant overrides and platform credential governance. |

## 3. Principles

1. **Vault-only secrets.** Provider keys are never stored in Postgres or env. The DB
   stores a Vault reference; the server resolves the secret from Vault. There is no
   env fallback for LLM credentials. `.env` holds only the Vault bootstrap settings.
2. **No hardcoded model.** Models, allowlists and defaults are data. A deployment should
   be able to change models without a code or env edit. Seeded defaults are records, not
   code constants. If nothing is configured, model use fails with a clear error.
3. **Spend limits follow the payer.** When the platform funds a run, platform admin
   controls the platform credentials, trial defaults, platform hard spend/rate limits,
   the platform model catalogue and per-tenant overrides. When a tenant funds a run
   with its own key, the tenant controls that key's spend limits and model choice.
4. **Tenant owns its own key and its own policy.** A tenant can add one or more BYOK
   credentials, test/list their models, choose its default, team and user subsets, and
   set tenant/team/user limits. Platform spend, rate and concurrency caps do not apply
   to BYOK, and the platform does not disable/revoke a tenant-owned key. The tenant
   owns key lifecycle and enforcement; at the tenant's request the platform may
   configure alert thresholds (not enforcement).
5. **Every run has an attributed credential and payer.** Usage records the tenant, user,
   agent, credential id and funding source (`platform` or `tenant`). Per-key and
   per-user limits require this.
6. **Limits always take the minimum within their funding path.** Platform caps and
   platform per-tenant overrides govern platform-funded runs; tenant caps govern BYOK
   runs. A higher layer cannot silently widen a lower one in the path it governs.
   Platform overrides are audited and can grant a specific tenant more (e.g. a larger
   trial) without changing the platform default.
7. **No authority widening through approvals/review.** The same resolver enforces these
   limits for human-started, workflow-child and agent-generated runs.

## 4. Ownership matrix

| Thing | Platform admin | Tenant admin |
|---|---|---|
| Platform credentials | create/test/rotate/disable/revoke; assign to tenants | not visible except their availability as "platform model" |
| Platform hard spend limits (platform-funded runs) | set | cannot edit |
| Platform default/allowed models (platform-funded runs) | set | cannot edit; tenant picks from them |
| Platform per-tenant overrides | set/expire for platform-funded runs | see their effective result |
| Tenant BYOK credentials | can manage/support, audited | create/test/rotate/disable/own policy |
| Tenant BYOK spend limits | not set; tenant-owned (platform may only alert if tenant asks) | set per key/tenant/user |
| Tenant default model / allowed subset | can override platform-funded only | choose from platform (when funded) or own BYOK models |
| Tenant/team/user limits | set/override for platform-funded runs | set for BYOK; within platform ceilings when funded |
| Usage | see all | see own tenant, team and own user |

Platform admin is a platform-org identity with a new platform-only permission (proposed
`platform_llm_manage`). Tenant admin uses the existing `integrations:manage` (for
credentials) and agent-policy permissions (for limits). Neither is granted implicitly by
agent approval or reviewer permissions.

## 5. Data model (proposed)

### 5.1 Providers and credentials

```
llm_providers
  id, scope(platform|org), org_id?, name, kind(openai_compatible|anthropic),
  base_url, status(active|disabled), capabilities, created_by, created_at, updated_at

llm_credentials
  id, provider_id, scope(platform|org), org_id?, label,
  vault_path, vault_key,
  funding(platform|tenant), status(active|disabled|revoked),
  trial (bool), expires_at?,
  model_allowlist (nullable jsonb; null = all fetched models),
  default_model (nullable),
  limits { monthly_tokens?, run_tokens?, rate_per_minute?, concurrency? },
  governance { platform_only fields duplicated/mirrored for reading },
  created_by, updated_by, created_at, updated_at
```

- A credential's `vault_path` is immutable; rotation writes a new secret version at the
  same path. Revocation disables the record and deletes/retires the Vault value.
- **Multiple credentials are first-class.** Platform and tenant can each register several
  credentials — e.g. two OpenAI keys, an Anthropic key and an OpenRouter key — each with
  its own provider/base URL, model allowlist and limits. Policy selects a default
  credential per provider/model and may allow an ordered fallback list; all candidates
  are resolved and limited individually. A failed/disabled key is skipped only when a
  fallback is configured and within the effective model policy.
- Platform credentials carry `funding = platform`; tenant-created credentials carry
  `funding = tenant` unless a platform admin explicitly marks otherwise.
- `governance` fields (hard caps, platform allowlist, trial, expiry, status) are editable
  only by platform admin; tenant API/UI rejects changes to them.

### 5.2 Models

```
llm_models
  id, provider_id, model_id, display_name?, source(fetched|manual),
  available(bool), last_seen_at, metadata
```

Model availability is per provider (the list fetched by "Test / list models"), then
narrowed by platform/tenant/key allowlists. `available = false` when a later fetch no
longer returns it; it is not silently removed from historical usage.

### 5.3 Policy

Policy is a hierarchy of optional fields; resolution is field-by-field with **min** for
caps and **intersection** for allowed models:

```
platform_policy             (one)
  defaults: { default_model, allowed_models, allowed_providers,
              limit_defaults: { monthly_tokens, run_tokens, rate_per_minute, concurrency },
              user_defaults }
  hard_caps: { monthly_tokens, run_tokens, rate_per_minute, concurrency,
               max_users?, ... }

platform_tenant_policy      (platform -> one org)
  enabled, funding_override?, default_model?, allowed_models?,
  limits? (may raise above platform defaults, never above hard caps),
  user_limits?, credential_ids?, trial_end?, reason, expires_at?

tenant_policy               (org -> one org)
  default_model?, allowed_models?,
  limits { monthly_tokens?, run_tokens?, rate_per_minute?, concurrency? },
  default_credential_per_provider?, user_defaults?
  agent_type_overrides { [agentType]: ... }

tenant_member_policy         (org + user)
  limits { monthly_tokens?, run_tokens?, rate_per_minute?, concurrency? },
  allowed_models? (subset)
```

The existing `tenant_settings.agentBudget`, `agentPolicies` and
`tenant_settings.agentRuntimePolicy` are folded into (or read as compatibility inputs
to) this resolver for the fields they already own; they stop being a second authority.

### 5.4 Usage

Every execution records:

```
llm_usage / run attribution
  org_id, user_id, agent_type, run_id, task_id,
  credential_id, provider_id, funding(platform|tenant),
  tokens_in, tokens_out, tokens_total, model, period
```

The current `agent_tasks.tokens` stays as a run total; new key/user attribution rows (or
columns) answer "who spent what on which key". Usage is the source for all limits and
the platform/tenant dashboards.

## 6. Resolution and enforcement

### 6.1 Credential selection

For a run and a requested model:

1. Determine candidate credentials for the tenant:
   - tenant BYOK credentials for the provider/model, if the tenant has them and selected
     one;
   - otherwise platform credentials assigned to the tenant / platform pool, if the
     tenant is allowed platform funding and its trial/policy allows it.
2. Prefer an explicitly chosen tenant default credential; otherwise provider order and
   then the credential with the most specific match. Provider/base URL must serve the
   model.
3. A platform credential may be used only when the tenant policy permits platform
   funding, the platform tenant policy is enabled, and the credential is `active`.
4. **Spend limits follow the funding source.** A platform credential uses the platform
   trial/default budget plus the tenant/user/key caps in that path. A BYOK credential
   uses the tenant/user/key caps; the platform does not set a spend/rate/concurrency
   cap on it, disable/revoke it, or restrict its model list by default. A tenant that
   wants its platform-funded allowance must use a platform credential; switching to
   BYOK moves spend and key control to the tenant.

### 6.2 Allowed models

For a **platform-funded** request the effective model set is:

```
provider fetched models
  ∩ credential.model_allowlist (if set)
  ∩ platform_policy.allowed_models/provider list
  ∩ platform_tenant_policy.allowed_models (if set)
  ∩ tenant_policy.allowed_models (if set)
  ∩ tenant_member_policy.allowed_models (if set)
```

For a **tenant-BYOK** request the platform model catalogue is not a restriction: the
tenant may choose from its own fetched provider models, narrowed only by its own
credential/tenant/member allowlists. The platform does not curate or block the BYOK
model list by default.

Default model resolution: key default → tenant member/policy default → platform-tenant
default → platform default for platform-funded runs; for BYOK it is the tenant/key
default within the tenant's own models. A default that is not in the effective set is a
configuration error, not a silent fallback to an unapproved model. Providers with no
fetched model list require a manual model id, which must still pass the applicable
allowlists.

### 6.3 Limits (all are ceilings)

Dimensions: **monthly tokens**, **per-run tokens**, **runs per minute**, **concurrent
runs**. Per-request/action ceilings remain the existing `actionsPerRun`/`maxSteps`
guards as well.

For any scope (tenant, user, agent type, key), the effective value is the minimum of
the caps in the active funding path:

- **Platform-funded path:** platform hard cap, platform per-tenant override, platform
  limit default, tenant policy, tenant member policy, agent-type/channel policy,
  credential limits.
- **Tenant-BYOK path:** tenant policy, tenant member policy, agent-type/channel policy,
  credential limits. Platform caps (spend/rate/concurrency) do not apply to BYOK.

Enforcement points:

- **Before a run starts:** tenant/monthly, user/monthly, key/monthly, concurrency and
  rate (existing Redis limiter + budget envelope).
- **Inside a run:** per-run token ceiling, action ceiling, model allowlist, provider/key
  resolution.
- **At provider call:** model must be in the resolved allowed set; key must still be
  active and in the allowed funding/policy.
- **Workflow children / tool-called runs:** inherit the starter's user/tenant/key
  context or use an explicit service context; they cannot escape a user or key limit.
- **Revoked/disabled keys:** fail closed with a typed provider/key error.

Key limits are enforced **per credential** and also in **aggregate per tenant and per
user** across all credentials in that funding path; otherwise adding a second key would
bypass a per-key cap. A tenant that uses both platform and BYOK credentials sees each
path's spend separately; the tenant's own aggregation applies to its BYOK credentials.

### 6.4 Choosing a key and model when creating/running an agent

The default and the per-run choice are both supported:

- **Defaults are set by an administrator.** Platform admin sets the platform default
  model and the platform-funded credential/routing. Tenant admin sets the tenant default
  model, default credential per provider/model (BYOK) and any team/user subset.
- **The run composer can choose from what is available to that actor.** It shows the
  effective model list (already filtered by platform/tenant/user/key policy) and, when
  more than one credential is eligible, a labelled credential picker (provider, label,
  funding, remaining limit; never a secret). The actor's default is preselected.
- **Platform-funded runs choose a model, not a platform key.** The platform routes the
  model to an eligible platform credential; the tenant never sees or chooses the
  platform credential id. A tenant can choose another platform-available model if its
  policy permits.
- **BYOK runs can choose a tenant credential.** A tenant admin can make one key the
  default per provider/model; team/user policy may restrict the picker or allow any
  key allocated to that tenant. Switching a run to a key not allocated to the tenant is
  forbidden; switching to a platform credential requires the tenant's platform-funding
  policy to allow it.
- **A per-user/team restriction can narrow the list**, not widen it. A user cannot
  select a credential or model excluded by tenant/platform policy. If the actor has no
  eligible credential/model, the composer explains why and the run is blocked before
  any provider call.
- **The run records the selected model and credential id** (and funding source), even
  when defaults were used, so usage/limits are attributed correctly.

## 7. Platform-funded tenants ("trial" path)

- Platform owns the platform credential and sets its `funding = platform`.
- Platform admin sets platform default/allowed models and trial limits. A tenant with
  no own key sees the platform available models only. Platform can set platform-level
  user defaults and per-user hard caps for this funded path.
- Tenant admin may choose a default and a team subset from those available models and
  set tenant/team/user limits up to the platform ceiling. It cannot raise the platform
  trial/user cap or add models the platform has not made available.
- Platform can grant an individual tenant a larger limit or more models with a
  per-tenant override (`platform_tenant_policy`), optionally with expiry and reason.
  This is how "special tenants get more" works without changing the global default.
- When the trial ends or the platform override expires, the default/platform limits
  apply again and the UI shows why.

## 8. Tenant-BYOK path

- Tenant admin adds one or more of its own credentials in **Admin → Settings →
  Integrations → AI & LLM**: provider/base URL, key (Vault), label; test the endpoint;
  fetch models; select models and a default per provider/model. Multiple keys (e.g. two
  OpenAI keys plus Anthropic and an OpenAI-compatible provider) are supported.
- Tenant chooses its own models from what its provider returns and sets its own
  tenant/team/user spend limits. Platform curated model list and platform spend caps do
  not restrict BYOK by default.
- Platform does not disable/revoke a tenant-owned credential, set rate/concurrency
  caps, or restrict its model list by default; it retains audit and usage visibility.
  At the tenant's request it can configure alert thresholds, not enforcement.
  Platform per-tenant overrides apply to platform-funded use only. Tenant cannot edit
  platform-funded credentials or governance.
- If BYOK is not configured or fails, platform-funded fallback follows the tenant's
  `allowPlatformFallback` policy and the platform's availability; if not allowed, the
  run fails clearly rather than using an env key.

## 9. Vault setup (no env fallback)

- Vault is a required dependency for LLM credential resolution. If Vault is not
  configured, startup or the first credential operation fails closed with a clear
  setup error; no implicit env key is used.
- Secret paths (proposal):
  - platform: `noname/platform/llm/<credential-id>`
  - tenant: `noname/orgs/<org-id>/llm/<credential-id>`
  - payload: `{ "apiKey": "..." }`
- Existing `.env` keys are migrated once into a platform credential record in Vault;
  `.env` keeps only `VAULT_*` bootstrap settings. The migration is an explicit
  operator/platform-admin action, not a runtime fallback.
- Secrets are never returned by any API. List/read responses expose label, provider,
  last4/suffix, status and governance only. Test/rotate/revoke are server-side audited
  operations.
- Vault unseal/availability is a hard dependency; a provider-key read failure is a
  typed error, never a silent null that triggers mock or env behavior.

## 10. Admin surfaces

### Platform admin

- **Providers & credentials:** add provider (OpenAI / Anthropic / OpenAI-compatible
  base URL), add one or more credential keys, test endpoint, fetch/select models, set
  default, see key-level limits, enable/disable/revoke, funding/trial fields.
- **Models & defaults:** platform available models, platform default, platform-wide
  hard caps and trial defaults, per-provider model lists.
- **Tenants:** per-tenant overrides (models, limits, user caps, platform funding on/off,
  trial expiry, reason), effective-limit preview and usage.
- **Usage:** by tenant, user, credential, model and period.

### Tenant admin

- **AI & LLM:** available platform models (when platform-funded) and own BYOK keys;
  add/test/fetch/select models; choose default; set tenant and user limits; see
  effective limits, platform caps, and usage by user/key/model.
- **Users:** per-user spend/rate/run limits (within tenant/platform ceiling).
- No access to platform credentials or governance fields; clear disabled reasons when a
  platform cap or expired trial blocks an action.

### End user

- Sees own usage/limit state where relevant; cannot manage keys or raise limits.

## 11. API sketch (names illustrative)

```
GET/POST   /api/platform/llm/providers
GET/POST   /api/platform/llm/credentials
POST       /api/platform/llm/credentials/:id/test
POST       /api/platform/llm/credentials/:id/models:refresh
PATCH      /api/platform/llm/credentials/:id/governance
GET/PUT    /api/platform/llm/policy
GET        /api/platform/llm/tenants
PUT        /api/platform/llm/tenants/:orgId/policy
GET        /api/platform/llm/usage

GET/POST   /api/integrations/:orgId/llm/credentials
POST       /api/integrations/:orgId/llm/credentials/:id/test
POST       /api/integrations/:orgId/llm/credentials/:id/models:refresh
PATCH      /api/integrations/:orgId/llm/policy
GET        /api/integrations/:orgId/llm/effective-policy
GET        /api/integrations/:orgId/llm/usage
```

Every route validates its request/response through contracts and audits mutations
(provider, credential, policy, key disable/rotate, model refresh).

## 12. Non-goals / boundaries of this design

- Not implementing provider-native SDK adapters beyond `openai_compatible` and
  `anthropic` in phase 1; custom providers using the OpenAI-compatible API work.
- No billing/invoicing engine; limits use tokens as the existing budget currency. Cost
  display can be added later from provider pricing metadata.
- No automatic cross-model fallback outside the effective allowlist. If a model fails,
  a configured fallback model is considered only if it is in the allowlist and the
  policy allows it.
- No env fallback, no mock fallback on missing credentials, and no tenant ability to
  widen platform caps through agent/reviewer approvals.

## 13. Phasing and acceptance

**Phase 1 (foundation)**

- Vault-only credentials; remove env fallback for LLM provider keys; migrate the
  current platform key into a Vault credential record.
- Provider/credential/model registry; test endpoint and list models.
- Platform policy + tenant policy + key-level and per-user limits; usage attribution by
  credential and user.
- Platform admin and tenant admin surfaces for keys, models/defaults and limits.
- Credential selection + model allowlist + min-of-caps enforcement in the agent loop,
  worker limiter and budget guard, including workflow children.

**Phase 2 (extensions)**

- Per-tenant trial lifecycle/expiry animations and plan/feature entitlement UI.
- More team/role scopes and richer usage/cost dashboards.
- Native adapters for additional providers.

**Acceptance outlines**

1. Platform adds an OpenAI key and an Anthropic key, tests both, fetches models, selects
   a subset and a platform default; a tenant with no key sees only those models,
   chooses one default and cannot raise platform trial limits.
2. Platform grants one tenant a larger limit and an extra model with an expiry; the
   tenant sees the higher effective cap; after expiry the default cap and model set
   return.
3. Tenant adds one or more BYOK keys (e.g. OpenAI + Anthropic), tests/fetches/selects
   models, sets its default and a per-user limit; its limits govern that path. Platform
   trial/spend/rate/concurrency caps do not apply to the BYOK path, and the platform
   does not disable the key; platform audit sees usage, and an alert threshold can be
   set at the tenant's request.
4. Two keys of one provider (for either platform-funded or BYOK): each key's cap and the
   tenant/user aggregate cap are enforced; adding a second key cannot bypass the tenant
   cap. Usage shows tokens by key and user.
5. Vault unavailable/no key: model calls fail with a typed setup/provider error; no
   env key or mock is silently used.
6. A model default/choice not in the effective allowlist is a validation error, not a
   fallback to an unapproved model.
