# Live walk — LLM provider keys, models and limits (W1–W6)

**Run:** 2026-12-24 (04:00–04:45 EST), merged `main` at `ec212661` + composer backward-compat fix `2f7bb18e`; a
real defect found during W4 was fixed on main as `cda4b571` and re-walked. Final code HEAD at walk close:
`cda4b571` (docs-only commits follow).
**Stack:** `pnpm dev:stack` already running (API `:3300`, edge `:8787`, client `:5173`); remote Postgres/Redis/Vault
(no restart, no Rancher). Migration `0024` applied.
**Identities:** tenant admin `yogastore` (`http://yogastore.localhost:5173`, human `admin@zitadel.localhost` — actor
user id `404321864576401444`, org `404294781938761764`); platform operator via the **release-operator service
account** (fresh ZITADEL key; `platform_operator` grant on the platform project; org `404317833112059940`) because
the platform console's browser login requires typing the human operator password, which this walk does not do
(boundary below).

**Evidence method:** tenant UI driven through the DSH sidebar browser (real DOM, real session, real API through the
edge); platform operations through the real API with the operator service-account token + edge HMAC identity; DB,
Vault and audit read through the same APIs and a short Vault verification script. Provider and tenant BYOK secrets
were never printed: the browser filled the real UI form with a key fetched from a transient same-origin JSON file
(deleted immediately after the walk) and the response text was checked to contain no secret. Screenshots in
`docs/2026-12-23/walk-evidence/` are DOM-rendered captures from the DSH browser. Outputs below are verbatim from the
live responses.

**Dev-data preconditions.** `pnpm seed:demo` (platform profile; ran `demo-directory` and `llm` steps: 2 providers,
2 models, platform policy) and `pnpm seed:admin-registry` (created + published `admin_platform_llm` panel/route;
added labels to `admin_agents_create`). The seeded `admin_integrations` panel (published revision 2, containing the
deleted `IntegrationsLlmForm`) was republished from the new seed spec via the platform-admin service (revision 4);
`admin_agents_create` was republished (revision 8) so its composer carries `fundingLabels`. On a fresh
recreate + seed all of this comes from the seed directly. First platform key is added in `/admin/platform/llm`; no
env key fallback exists.

## W1 — platform onboarding and the platform-funded path

**Platform (operator API, real):** created the `OpenRouter` provider (`openai_compatible`,
`baseUrl=https://openrouter.ai/api/v1`, id `80b55b5d-407c-43d1-8d76-cc64100a005e`) and the platform credential
`OpenRouter dev key` (id `7b74dd95-171c-4a5b-877b-01cbebe5d6e0`, funding `platform`, last4 `649e`).

| Step | Result |
|---|---|
| POST `/api/platform/llm/credentials` | 201 — credential DTO, `last4:"649e"`, no key |
| POST `…/credentials/<id>/test` | 200 `ok:true`, `latencyMs:566`, **460 models** (openrouter catalogue) |
| POST `…/credentials/<id>/models:refresh` | 200 `fetched:460`, `markedUnavailable:0`, 460 models |
| PUT `/api/platform/llm/policy` | 200 — default `openai/gpt-4o-mini`; allowed models `openai/gpt-4o-mini`, `openai/gpt-4.1-mini`; `defaultCredentialId` = platform key; `limitDefaults {monthlyTokens:50000, runTokens:20000, ratePerMinute:30, concurrency:2}`; `hardCaps {100000,30000,60,4}`; `userDefaults {20000,10000}`; alert threshold 80% |

**Tenant (browser, `yogastore`)** — `GET /admin/settings/integrations` renders the new `LlmSettingsAdmin` console
from the published panel spec (`docs/2026-12-23/walk-evidence/W1-tenant-ai-llm-console.png`; no old single-key form):

- Providers: `Anthropic`, `OpenAI`, `OpenRouter` — each **Platform / Active / “Managed by the platform”**; the
  platform base URL is not shown (projection).
- API keys: `No API keys yet.` (fresh tenant) with the BYOK add form.
- Effective policy: `Platform-funded path — Available`, `Default model: openai/gpt-4o-mini · OpenRouter`,
  `Default key: Routed by the platform`, `Allowed models: openai/gpt-4.1-mini · OpenRouter, openai/gpt-4o-mini ·
  OpenRouter`, `Limits: Monthly 50000 · per run 20000 · rate 30/min · concurrency 2`, alert 80% of monthly cap;
  `Organization BYOK path — Unavailable / LLM_NO_ELIGIBLE_CREDENTIAL`; flags `Platform fallback allowed — No`,
  `Funding override: None`, `Platform funding forced: No`, `Platform override: None`.
- Composer `/admin/agents/create?agentType=site_builder`: `Model` shows exactly the two allowed models with
  `openai/gpt-4o-mini · OpenRouter (default)` preselected; **no credential select** (no BYOK key; platform
  credential ids are never exposed).
- **Tenant cannot raise platform caps:** tenant `PATCH /api/integrations/yogastore/llm/policy
  {"limits":{"monthlyTokens":999999}}` → 200, effective platform caps stayed `{50000,20000,30,2}` (min with
  platform defaults/hard caps); limit cleared afterwards.

**Boundaries (honest):**
- **Anthropic live test/fetch not run:** the seeded Anthropic provider exists, but the environment has no valid
  Anthropic API key (`ANTHROPIC_API_KEY` absent), so only the OpenAI-compatible provider could be onboarded and
  tested live. Provider kind `anthropic` and its request shape are covered by tests; creating an Anthropic credential
  with a fake key would only prove a typed upstream failure. Recorded rather than faked.
- **Platform console browser login not walked:** the human `operator@noname.localhost` password was not typed into
  the browser (never record/type passwords). The operator surface was proven live by: operator SA token accepted by
  `requirePlatformOperator` (`GET /api/platform/llm/providers` 200); admin manifest for the platform operator returns
  route `/admin/platform/llm` (`title:"Platform LLM"`, `requiredPermissions:["platform:llm_manage"]`,
  `panelRef:fca03bf4-…`); `admin_platform_llm` panel/route are published; render/parity tests cover the console. The
  console's own browser interactions (org selector, override forms) are covered by component tests, not by a
  browser click in this walk.

## W2 — per-org override and expiry

Platform override `PUT /api/platform/llm/orgs/404294781938761764/policy`:
`enabled:true`, `allowedProviders:[openrouter]`, `allowedModels` = the platform subset **plus** the extra model
`openai/gpt-4o`, `limits {monthlyTokens:80000, runTokens:25000, ratePerMinute:45, concurrency:3}`,
`expiresAt = now + 3 min` (`2026-12-24T09:06:57.381Z`), `reason:"W2 walk: temporary higher cap + extra model"`,
`alertThresholds {monthlyTokensPercent:85}` → 200.

| Moment | Tenant effective policy (browser) |
|---|---|
| Override active | `Platform override: Active — W2 walk: temporary higher cap + extra model`; `Override expires at: 2026-12-24T09:06:57.381Z`; models `openai/gpt-4.1-mini`, **`openai/gpt-4o`**, `openai/gpt-4o-mini`; `Limits: Monthly 80000 · per run 25000 · rate 45/min · concurrency 3`; alert **85%** |
| After expiry (reload at 09:07:15Z) | `Platform override: Expired — W2 walk: …`; `Override expires at: 2026-12-24T09:06:57.381Z`; models back to `openai/gpt-4.1-mini`, `openai/gpt-4o-mini`; `Limits: Monthly 50000 · per run 20000 · rate 30/min · concurrency 2`; alert back to **80%** |

The extra model and raised caps appeared only while the override was active; expiry fell back to the platform
defaults automatically (no manual clear was needed; the expired override was then deleted).

## W3 — BYOK, platform cap bypass, attribution and audit

Tenant added `Org OpenRouter key A` via the **real UI form** (`POST /api/integrations/yogastore/llm/credentials`):
notice `API key added.`, card `Org OpenRouter key A / OpenRouter / Organization-funded (BYOK) / Active / ••••649e`,
`Default model: openai/gpt-4o-mini · OpenRouter`; page text contained no key material. Card **Test** →
`Connection test passed — 460 models in 1269 ms.` (`W3-tenant-ai-llm-byok-key-tested.png`).

**BYOK is not bound by the platform caps.** Platform `hardCaps` were temporarily lowered to
`{monthlyTokens:100, runTokens:100, ratePerMinute:10, concurrency:1}` (effective org platform caps 100/100/10/1;
BYOK path caps remained `null` = uncapped). A real agent run was started from the composer
(`site_builder` → registered agent `Live Site Builder`, page `/about-walk`, prompt “Create a short About page for
our yoga studio…”); the Live Site Builder kill switch (stopped since the 2026-12-22 approval walk) was cleared
first through `/admin/settings/agents/policy` (`Kill switch cleared; runs may start again.`).

- Run `0d969e91-0a5a-4b6c-a933-84c36014fb18`: **completed** (status `completed`, no error) in ~44 s, 9 LLM attempts.
- Usage (`GET /api/integrations/yogastore/llm/usage`): `total {tokensIn:16191, tokensOut:1873, tokensTotal:18064,
  runs:9}`; `byCredential: [{key:"baec8ecf-5095-4f19-a128-6b880684798c", 18064, 9}]`; `byUser: [{key:"404321864576401444",
  18064, 9}]`; `byModel: [{key:"openai/gpt-4o-mini", 18064, 9}]`; `byFunding: [{key:"tenant", 18064, 9}]`.
  **18,064 tokens** were spent through BYOK while the platform run cap was 100 and the monthly cap 100 — BYOK
  ignored the platform caps and the run succeeded.
- Platform usage for the same org (`GET /api/platform/llm/usage?orgId=404294781938761764`) returns the **real**
  credential id `baec8ecf-…`, user `404321864576401444`, model, funding `tenant`, same 18,064/9.
- Audit (`GET /api/platform/audit`): `llm.credential.created` — actorType `user`, actorId `404321864576401444`,
  org `404294781938761764`, subjectType `llm.credential`, subjectId `baec8ecf-…`, metadata `{label:"Org OpenRouter
  key A", last4:"649e", funding:"tenant", providerId, credentialId}`; `llm.credential.tested` — same actor, metadata
  `{draftKey:false, modelCount:460, credentialId, providerId}`. No secret in any audit metadata.
- Platform hard caps restored to `{100000,30000,60,4}`.

## W4 — two keys on the same provider: per-key caps, org aggregate and user cap

Second key `Org OpenRouter key B` added through the same UI form (id `c6a9a6b7-f9df-4827-89bc-029a3250d844`,
last4 `649e`, Active, default model unset). Both keys wrap the one valid OpenRouter key available in this
environment; the server treats them as distinct credentials (distinct ids/Vault paths/caps).

| Step | Result |
|---|---|
| Key A monthly limit set to 18,000 via card **Edit key** → Save | `API key settings saved.`; card A: `Default key`, `Key limits: Monthly 18000`, **`Remaining this month: 0 tokens remaining`** (18,064 used > 18,000); card B: `Monthly Unlimited`, **`Remaining this month: Unlimited`** — remaining is taken from the unfiltered org summary, not the filtered/“Only me” usage view |
| Composer picker | With 2 eligible BYOK keys, `#agent-create-credential` appears: `OpenRouter · Org OpenRouter key A · Organization-funded (BYOK) · ••••649e · remaining 0`; `OpenRouter · Org OpenRouter key B · Organization-funded (BYOK) · ••••649e · remaining 25000`; default A; funding label localized (not raw `tenant`) (`W4-composer-two-keys-picker.png`) |
| Run with key A (default) | Refused before any run: `This credential's monthly token limit is exhausted (18064 of 18000 tokens used; 0 requested)` — per-key cap, no provider call |
| Run with key B — first attempt | **Defect found** (see below): the planner call used key B (1,407 tokens recorded on B), then a tool-called generation used the org default key A and the run failed with key A's exhausted message (`e4085904-…`). Fixed on main in `cda4b571` |
| Run with key B — after fix (`52019aa2-c4a9-4c26-8484-d2ed3d3c63b8`) | All **8** attempts used key B (no key A error). It failed at the **org** cap: `The monthly token limit is exhausted (26714 of 25000 tokens used; 0 requested)` |
| Aggregate anti-bypass | Before that run, composer showed key B `remaining 16350` (= org cap 25,000 − key B spend 8,650) while the org had already spent 18,064 on key A; the run was still refused at the org aggregate 25,000. Switching to key B did not bypass the org cap |
| Org cap raised to 40,000; member limit 26,000 on user `404321864576401444` via Team member policy | `Team member policy saved.`; run with key B refused: `This user's monthly token limit is exhausted (26714 of 26000 tokens used; 0 requested)` — per-user cap (org 40,000 and key B uncapped were not the binding limits) |
| Usage after the failed runs | key A `18064 / 9 runs`, key B `8650 / 8 runs`; `byUser` admin `26714`; `byFunding` tenant; `byModel` gpt-4o-mini `26714 / 17 runs` |

**Alert threshold (notify-only):** org limit 25,000 with alert threshold 80% ⇒ 20,000. The run kept executing past
18,064→26,714 tokens with no block at the threshold; only the hard 25,000 cap stopped it. The threshold is displayed
in effective policy and stored in usage/effective DTOs; it does not throttle or block (no notification channel is
wired in this environment — recorded residual).

**Defect found and fixed during the walk (L3, `cda4b571`).** `native/executor.ts` resolved the run's pinned
model/credential/funding once (`resolveRunSelection`), but the actor bound into tool-called generation carried only
`userId/agentType/channel/runId/taskId/runTokensUsed` — not the pinned `model`, `credentialId`, `funding`. A run
explicitly choosing key B therefore spent its **planner** attempts on B and its **tool-called generation** on the org
default key A: a run could silently switch keys/funding between attempts and fail on an exhausted default even when
the chosen key had room. Fix: pass the resolved model/credential/funding into the tool actor (mirrors the legacy
executor); regression test `pins the run's explicit model/credential/funding on a generation tool` in
`llm-enforcement.test.ts`. Re-walk after fix: run `52019aa2` spent all 8 attempts on key B, and run `7e06e53d`
(W6) completed with all 6 attempts on key B + `openai/gpt-4.1-mini`. `pnpm -r typecheck` and the executor +
llm-enforcement suites passed on the fix before it was merged to main.

## W5 — missing Vault secret and revoked credential (typed errors)

Third key `Org OpenRouter key C (vault-missing)` was added through the UI (id `aac74065-a3f1-4485-b936-c923dff73c60`),
then its Vault secret was deleted directly (`DELETE /v1/<mount>/data/noname/orgs/404294781938761764/llm/aac74065-…`
→ **204**; `GET` → **404**).

| Step | Result |
|---|---|
| Card C **Test** | `Connection test failed: LLM_CREDENTIAL_SECRET_MISSING: The LLM credential has no stored secret in Vault` — typed code rendered inline; no env/mock fallback (`W5-typed-vault-and-revoked.png`) |
| Card C **Revoke** (confirmed) | `API key revoked. It can no longer be used.`; card becomes `Revoked` and exposes no mutating actions (read-only) |
| Explicit run with revoked key C (`POST /api/agents/tasks` with `credentialId: aac74065-…`, model gpt-4o-mini) | **409** `{"error":"This LLM credential has been revoked","code":"LLM_CREDENTIAL_REVOKED","details":{"credentialState":"revoked"}}`; usage before/after identical (`26714`, 17 runs) → no provider call |

## W6 — policy excludes the model: `defaultIssue` vs blocked composer

Org policy: `allowedModels = [openai/gpt-4.1-mini]` (org allowlist; platform default is `openai/gpt-4o-mini`),
`defaultModel = null`, `defaultCredentialId = null`. Platform allowlist = `{gpt-4o-mini, gpt-4.1-mini}`.

| State | Composer (`/admin/agents/create?agentType=site_builder`) |
|---|---|
| Policy excludes the default model, explicit choice remains | Eligibility: `models = [openai/gpt-4.1-mini]`; `defaultModel:null`; `defaultIssue {code:"LLM_MODEL_NOT_ALLOWED", message:"The default model from credential (openai/gpt-4o-mini) is not in the effective model allowlist."}`; alarm inline: `Default model problem — LLM_MODEL_NOT_ALLOWED: … Choose a model explicitly to continue.`; model select has only `openai/gpt-4.1-mini`; **Start disabled** until the user changes the model (`W6-composer-default-issue.png`). No provider call while blocked. |
| Explicit pick | A `change` on the model select (choosing `openai/gpt-4.1-mini`) enables Start; the run started and **completed**: run `7e06e53d-26ed-475f-b3eb-d8954f534426`, `model:"openai/gpt-4.1-mini"`, `credentialId:c6a9a6b7-…`, `funding:"tenant"`, `tokens:11118`, error null. Usage: `byModel openai/gpt-4.1-mini = 11118 / 6 runs`; key B `19768 / 14 runs`; total `37832 / 23 runs`. |
| Policy excludes **all** models (`allowedModels: []`) | Eligibility `models: []`, `blocked {code:"LLM_PLATFORM_FALLBACK_DISABLED", …}` (and `defaultIssue` same); composer: empty model select, **no credential select**, **Start disabled**, alert `Start is unavailable — LLM_PLATFORM_FALLBACK_DISABLED: No BYOK default model is configured and platform fallback is disabled (org policy allowPlatformFallback=false).` (`W6-composer-blocked-policy.png`); usage unchanged `37832 / 23 runs` — no run created, no provider call. |

Earlier, with `allowedModels = [openai/gpt-4.1-mini]` and a BYOK credential default model that is not in the org
allowlist, the same defaultIssue mechanism rendered `LLM_PLATFORM_FALLBACK_DISABLED` (“No BYOK default model is
configured and platform fallback is disabled”) — both default-path problems surface as an inline `defaultIssue`
while an explicit allowed model stays selectable.

**State restored after the walk:** org policy `allowedModels:null`, `defaultModel:null`, `defaultCredentialId:null`;
org and member limits cleared; key A monthly limit cleared; key B active; key C revoked (W5 evidence); platform
policy remains the W1 subset (`gpt-4o-mini`, `gpt-4.1-mini`) with the OpenRouter platform credential; usage history
`37,832 tokens / 23 runs` retained.

## Observations / residuals (not defects)

- **Anthropic live** (W1/W3): no Anthropic key in the environment; Anthropic provider/model row and `anthropic`
  request path are test-covered only.
- **Platform console browser clicks** (W1/W2/W4): operator API + published panel/route + admin manifest + render
  tests; human operator password was not typed into the browser.
- **Per-key “remaining” is key-scope**: it is `org-scope path cap − that key’s spend` (contract comment), not the
  org aggregate; with the org cap 25,000 and key A at 18,064, key B showed `remaining 16350` and the run was still
  refused at the org aggregate. The composer/console cannot show “org remaining” per key; admission enforces it.
- **BYOK model list**: with an org key on a platform provider the composer lists the provider’s whole fetched
  catalogue (460 OpenRouter models); platform-funded (no-key) orgs see only the platform allowlist. Expected from
  BYOK semantics, but the long list is a UX follow-up.
- **Composer create-time errors** show the server sentence without a `CODE: ` prefix (e.g. the key/user/org cap
  refusals); the console Test/save paths do render `CODE: message`. Small consistency follow-up.
- **Alert threshold** is stored/displayed and notify-only; no notification delivery path was exercised; it did not
  block at 80%.
- **Platform BYOK** remains visibility-only (L2 deferral): platform console shows tenant keys for support, no
  platform-side BYOK add.
- **Agent run overshoot at caps**: the key-B run reached 26,714 against the 25,000 monthly org cap before the next
  admission refused (cap checks are pre-attempt; in-flight attempts are not retro-reserved for the aggregate — the
  existing L3/residual boundary; per-run ceiling 20,000 was not hit). Recorded in `docs/progress/L3.md` /
  `L4.md` residuals.

## Verdict

| Row | Verdict |
|---|---|
| W1 | **PASS** (platform provider/key/test/fetch/subset/default/caps live; tenant read-only projection, default preselection, cap non-escalation; Anthropic live and platform browser login recorded as boundaries) |
| W2 | **PASS** (override active → extra model + higher caps + expiry shown; expired → platform defaults restored) |
| W3 | **PASS** (BYOK via UI, test/fetch, run beyond platform caps on BYOK with real usage attribution, platform usage real ids, audit rows; Anthropic boundary; per-user limit shown in W4) |
| W4 | **PASS after fix** (two keys, per-key cap, org aggregate anti-bypass, per-user cap, usage by key/user; L3 tool-selection defect found, fixed in `cda4b571`, re-walked) |
| W5 | **PASS** (missing Vault secret → `LLM_CREDENTIAL_SECRET_MISSING`; revoked → 409 `LLM_CREDENTIAL_REVOKED`, usage unchanged) |
| W6 | **PASS** (policy excludes model → inline `defaultIssue` + Start disabled until explicit choice; explicit choice completed on the allowed model; empty allowlist → blocked composer, no provider call) |
