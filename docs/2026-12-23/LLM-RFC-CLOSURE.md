# LLM RFC — closure (2026-12-24)

**Status: COMPLETE.** The LLM provider-keys/models/limits RFC
([RFC-LLM-PROVIDER-KEYS-MODELS-AND-LIMITS](../2026-12-22/RFC-LLM-PROVIDER-KEYS-MODELS-AND-LIMITS.md)) is implemented
across L1–L4, merged to `main`, verified by the wave gates and exercised live (W1–W6) on the running stack.

| Item | Value |
|---|---|
| Run | `2026-12-23-llm-rfc` (plan v3: [LLM-RFC-LANE-PLAN](LLM-RFC-LANE-PLAN.md)); boundary decision: [LLM-DOMAIN-BOUNDARY-ANALYSIS](LLM-DOMAIN-BOUNDARY-ANALYSIS.md) |
| Final code HEAD | `cda4b571` (walk fix; after `ec212661` L4 merge, `2f7bb18e` composer backward-compat) |
| Final docs HEAD | this closure's commit (after `65f1016c` ledger + walk docs `aea169ba`) |
| Merges | L1 `aa1f6100` · L2 `5daf6dca` · L3 `a0a83edc` (round-2 fixes `74907883`) · L4 `ec212661` (round-1 fixes `36b10b48`) |
| Walk evidence | [WALK-LLM-PROVIDERS-KEYS-AND-LIMITS](WALK-LLM-PROVIDERS-KEYS-AND-LIMITS.md), `walk-evidence/`, [WALKS.md](../progress/WALKS.md) |
| State snapshot | `docs/progress/run-state-snapshots/2026-12-24-llm-rfc-close.json` |
| Migration | `0024` (8 `llm_*` tables + `agent_tasks.{provider_id,credential_id,funding}`); applied to dev DB; 25 migrations total |

## What was delivered

1. **`domains/llm` owns the whole model-access layer** (boundary Option B): entity/service/validation/policy/limits/
   selection/usage/resolver/gateway; Postgres + Vault + provider-client adapters; `runtime/` (gateway, AI-SDK
   adapter, usage recorder); `http/` org + platform routes; `llm_usage` + policy/override/audit rows; migration
   `0024`; composition `composition/llm.ts` + `llm-generation.ts` + `llm-run-admission.ts`.
2. **Vault-only credentials, no env fallback.** Platform keys live at `noname/platform/llm/<id>`, org BYOK keys at
   `noname/orgs/<org>/llm/<id>`; keys are never returned; only `last4` is projected. A missing Vault secret/outage
   fails closed with typed `LLM_CREDENTIAL_SECRET_MISSING` / `LLM_VAULT_*`.
3. **Keys, models, policies, limits, usage, audit.** Platform providers/keys/models/defaults/hard caps/per-org
   overrides (limits, allowlists, trial/expiry, funding override, credential pinning)/effective preview/full-fidelity
   per-org usage; tenant org + member policy, BYOK providers/keys (multiple per provider), org models, effective
   policy, own/org usage, alert thresholds (notify-only). Usage rows record actual provider/model/credential/funding/
   user/agent/run/task and tokens; `llm_usage` has no backfill.
4. **Agent runtime consumes `llm` selection/limits/attribution** (L3): per-run and per-attempt admission, shared
   org/user/credential limiter tiers, run-tree ceilings, cross-model platform fallback, tool-called generation
   binding, legacy direct-generation task actor binding, and deletion of the old limit authority
   (`runtime-policy.ts`, `AGENT_RUNTIME_*`/`AGENT_BUDGET_*`, `/api/agents/budget`, old policy fields/UI).
5. **Admin surfaces** (L4): tenant `AI & LLM` console (`LlmSettingsAdmin`, replacing `IntegrationsLlmForm`),
   composer model/credential picker (`AgentCreateComposer`, `{model,credentialId?}` top-level on task create),
   platform `Platform LLM` console (`/admin/platform/llm`, `admin_platform_llm`, `platform:llm_manage`), and
   removal of the legacy tenant LLM server/client/settings surface (route, service/ports/contracts/tenant-settings
   `integrations.llm`, `"llm"` `OrgSecretKind`, form/actions/labels/auth types/registry entries; snapshot regenerated
   to **432 routes / 408 responders / 333 validated / 75 unvalidated**).
6. **Deleted (no shims):** old env-key/provider resolution (`resolveLlmApiKey`, `resolveLLMProvider`,
   `createLLMProvider`, `llm-env`, `OPENAI_*`/`ANTHROPIC_*`/`LITELLM_*`/`AGENT_*_MODEL(S)` fallbacks), old
   `integrations.llm` settings block (stored documents drop it; writes refused 400 `llm_settings_moved`), old
   single-key form/actions, old budget/runtime-policy authority. Final-state greps are clean in production code.

## Gates

| Wave | Head | Result |
|---|---|---|
| Wave 1 (L1) | `030effe0` | `pnpm verify` 0 — 1073 files / 7617 tests (131 skipped); `pnpm -r build` 0; `check:surface` 0 (1722 files); migration 0024 applied; `/health` 200 |
| Wave 2 (L2+L3) | `a0a83edc` | `pnpm verify` 0 — **1088 files passed / 30 skipped; 7769 tests passed / 131 skipped**; `pnpm -r build` 0; `check:surface` 0 (1750); contracts 434/410/333/77; biome 2879; guards 9/27; DB/Redis integration: 28 `*.integration.test.ts` → 26 files passed (incl. `run-tree/handler-wiring` 7/7, `redis-limiter` 6/6, workflows store 12/12, tenant signup 6/6, platform-admin 5/5), 2 pre-existing skips (`agent/approvals-migration`, `release/migration`) |
| Wave 3 (L4 + fixes) | `ec212661` | `pnpm verify` 0 — **1091 files passed / 30 skipped; 7831 tests passed / 131 skipped**; `pnpm -r build` 0; `check:surface` 0 (1749); contracts **432/408/333/75**, wire-named 0 |
| Final gate | `aea169ba` (code `cda4b571`) | `pnpm verify` 0 — **1091 files passed / 30 skipped (1121); 7832 tests passed / 131 skipped (7963)**, 626 s; `pnpm -r build` 0 (client rspack + server Done); `check:surface` 0 (`surface ok`, 1749 files); DB/Redis integration re-run on the final tree (all 28 `*.integration.test.ts` with `.env` loaded): **26 files / 126 tests passed, 2 files / 3 tests skipped, exit 0**; executor 28 + llm-enforcement 18 tests; composer 31; typecheck 0; biome clean |

`pnpm verify` = `check:contracts && check (biome) && -r typecheck && check:deploy && test:deploy && test`.
`check:surface` is separate and was run at every wave. Guards batch (`bootstrap-size` ≤985 split lines,
`encoding-guard`, `label-encoding`, `test-imports-resolve`, `silent-catch`, `mount-uniqueness`,
`acting-org-coverage`, `route-contracts`, `kernel-boundary`, `error-taxonomy`, `no-permission-literals`, `nav-rules`,
`catalog-renderer-parity`, `catalog-vocabulary`) green at L4 (14 files / 43 tests) and in verify.
A base-red `error-taxonomy` raw-throw ratchet (new L2 `test-harness.test-helper.ts` name not matched by the guard's
`test-helpers` exclusion) was fixed on main `cf141422`.

## Reviews

| Lane | Round | Verdict | Outcome |
|---|---|---|---|
| L1 | r1 + r2 + rechecks | PASS WITH FIXES → closed | P0/P1 fixed; residuals recorded in `docs/progress/L1.md` |
| L2 | r1 Standards/Spec/DDD; r2 rechecks | PASS WITH FIXES → no P0/P1 (6 P2) | `a9927c68`, `768dd55b`; cursor period binding, UTC SQL, route parity 404, mount seams, org naming, strict bodies, nested merge, projections |
| L3 | r1 + r2 rechecks | PASS WITH FIXES; r2 found 2 P1s (plain-HTTP typed errors; un-narrowed shared user/key limiter tiers) | fixed `e6fd5c2f` → rebased `74907883`; rebased clean onto `3209dda9` |
| L4 | r1 Standards/Spec/DDD | PASS WITH FIXES; 3 P1s (platform org selector stale after Refresh; per-key remaining from filtered usage; invalid `userLimits` silently dropped) + P2s | fixed `b18dc501` (+`36b10b48`): P1s + typed codes, composer funding/defaultIssue, revoked controls, id prefixes, capability coherence, member roster, raw strict payloads, non-object integrations 400, allowlist-replace copy, expiry/allowed names, shared widgets, label parity test, expanded tests; one real json-render state-read bug fixed |
| Walk | W4 live | Defect: tool-called generation dropped the run's pinned model/credential/funding | fixed `cda4b571` + regression test; re-walked (all attempts pinned) |

## Live walks (W1–W6, 2026-12-24)

Full evidence: [WALK-LLM-PROVIDERS-KEYS-AND-LIMITS](WALK-LLM-PROVIDERS-KEYS-AND-LIMITS.md).

| Row | Verdict | Headline evidence |
|---|---|---|
| W1 platform onboarding | **PASS** (Anthropic live + platform browser login recorded boundaries) | OpenRouter provider + platform key created; test 200 (460 models, 566 ms); refresh 460; subset `gpt-4o-mini`/`gpt-4.1-mini` + default + hard caps; tenant sees only platform models, read-only providers (no baseUrl), default preselected in composer; tenant `monthlyTokens:999999` did not raise platform caps (stayed 50k/20k/30/2) |
| W2 override + expiry | **PASS** | Override added `openai/gpt-4o` + caps 80k/25k/45/3 + expiry + reason + alert 85%; tenant effective showed Active + expiry; after expiry state Expired, models back to 2, caps back to 50k/20k/30/2, alert 80% |
| W3 BYOK + platform cap bypass | **PASS** (Anthropic BYOK boundary) | key A added via real UI form; Test 460 models/1269 ms; platform hard caps temporarily 100/100/10/1; agent run `0d969e91` **completed** with 18,064 tokens/9 attempts on BYOK key A; platform usage shows real BYOK id; audit `llm.credential.created`/`.tested`; caps restored |
| W4 two keys + caps | **PASS after fix** | picker: both keys with localized funding/last4/remaining/default; key A cap 18,000 refused; first key-B run exposed tool-selection defect; after `cda4b571`, run `52019aa2` spent all 8 attempts on B and was refused at org aggregate (26,714/25,000) while key B showed per-key remaining 16,350; member cap 26,000 refused at user scope; alert 80% did not block before hard cap |
| W5 typed Vault/revoked | **PASS** | Vault secret deleted (204/404) → Test `LLM_CREDENTIAL_SECRET_MISSING`; Revoke → read-only card; explicit revoked task → 409 `LLM_CREDENTIAL_REVOKED` (`credentialState:revoked`), usage unchanged |
| W6 model exclusion | **PASS** | `defaultIssue LLM_MODEL_NOT_ALLOWED` / `LLM_PLATFORM_FALLBACK_DISABLED` inline, Start disabled until explicit pick; explicit pick run `7e06e53d` **completed** on `openai/gpt-4.1-mini` + key B (11,118 tokens/6 attempts); empty allowlist → blocked composer, no provider call, usage unchanged |

**Walk-discovered defect (`cda4b571`):** `native/executor.ts` built the tool-generation actor without the run's
resolved `model`/`credentialId`/`funding`, so an explicit BYOK choice applied to the planner but tool-called
generation re-resolved the org default key (the first key-B run, `e4085904`, recorded 1,407 tokens on B and then
failed on exhausted default key A). Fix passes the pinned selection into the tool actor (as the legacy executor
already did) + regression test; both later runs (`52019aa2`, `7e06e53d`) spent every attempt on the pinned
model/credential.

## Decisions recorded (plan v3 + implementations)

- **Option B boundary:** `domains/llm` owns provider keys, models, policies, limits, usage and gateway/transport;
  `domains/agent` consumes selection/admission/recording; `ai-generation` consumes the generation lifecycle; no
  other domain reads provider env vars or resolves keys. `integrations` keeps comms/webhooks/OAuth only.
- **Vault-only, no env fallback:** the first platform key is onboarded through the platform surface; runtime key
  resolution never reads env keys/base URLs.
- **No backfill, no new `llm_usage` rows for legacy data:** old `agentBudget`/`agentRuntimePolicy`/old
  `agentPolicies` limit fields and `tenant_settings.integrations.llm` are ignored/removed; writes are refused or
  dropped. Pre-production is recreate + seed.
- **Structured selection:** `{providerId, modelId}` (no `provider/model` strings); top-level `{model, credentialId?}`
  on task create; reserved keys stripped.
- **Naming:** `org` (not tenant) in the LLM domain; funding value `"tenant"` kept as the wire value; the platform
  org is the platform surface.
- **Platform BYOK** stays visibility-only (support view of tenant keys); platform-side BYOK add is deferred.
- **One UI lane after L2+L3:** tenant + platform consoles, composer picker, and legacy UI/server deletion in L4.
- **Alert thresholds are notify-only** (stored/displayed/effective; never block or throttle).

## Residuals / follow-ups (honest)

**Carried from lanes (recorded in `docs/progress/L1.md`…`L4.md`):**
- L1: DNS-rebinding egress hardening for provider base URLs; composite DB CHECK on limits; service split; atomic
  `applyModelFetch`; cross-model fallback accounting/rate boundaries.
- L2: L2 HTTP tests remain the route authority; platform BYOK visibility-only; platform-admin BYOK add deferred.
- L3: per-attempt fallback/tool-generation rate+concurrency (no per-attempt Redis acquire; monthly/run caps still
  enforced per attempt); approval-resume token continuity (loop charged total/tool accumulator restart at 0;
  envelope + usage rows persist); legacy fallback-key task-row attribution (task row keeps creation selection on
  success; usage rows attribute actual key); unknown-usage `llm_usage` rows record 0 tokens (reserved estimate
  covers envelope/loop/tool actor/ceiling).
- L4: JSON-map editors for `agentTypeOverrides`/`channelOverrides`/platform `userLimits` (server strict; `{}` is a
  no-op); tenant `defaultCredentialPerProvider` is a full-map editor; effective preview is org-level (scoped
  previews via member editor/API); composer eligibility uses URL `agentType` while creation uses the registered
  agent type (server re-validates); console audience is `integrations:manage` (agent/auth-only managers cannot open
  the tenant console by design; policy API remains wider); no period selector in consoles; end-user own-usage
  surface is the admin console/composer, not a separate self-service page; remaining form-shell duplication between
  the two consoles (shared widgets extracted; shells still ~2k lines each); platform Test/Refresh depends on API
  host reachability to the provider.
- Walk observations: per-key “remaining” is key-scope (`org cap − that key’s spend`), not the org aggregate (the
  composer can show `remaining 16350` for key B while the org aggregate is already exhausted; admission enforces
  it); BYOK composer lists the provider's full fetched catalogue (460 OpenRouter models); composer create-time
  errors show the server sentence without a `CODE:` prefix (console Test/save paths do include it); agent runs can
  overshoot the monthly org cap by in-flight attempts (pre-attempt admission; no retro-reservation for aggregate).
- Boundary notes: **no valid Anthropic key** in the environment, so Anthropic test/fetch/run paths are test-covered
  only; the platform console's **browser login** (human operator password) was not typed — the operator surface
  was proven via the release-operator service account (fresh ZITADEL key), admin manifest
  (`/admin/platform/llm`, `platform:llm_manage`), published panel/route and render/parity tests; the two BYOK keys
  in W3/W4 wrap the same OpenRouter key (distinct credential ids/Vault paths/caps); the release-operator key file
  was refreshed locally because the old key predated the ZITADEL migration (not committed; `zitadel_keys/` is
  gitignored).
- Dev-data note: on an existing database, `seed:admin-registry` adds missing label props and new panels/routes but
  does not rewrite a published panel's elements; `admin_integrations` and `admin_agents_create` were republished
  from the new seed specs for the walk (fresh recreate + seed produces them directly). Older published composer
  panels without `fundingLabels` stay valid (`2f7bb18e`: optional prop + fallback to the wire value).

## Final-state checks

- `git status` clean on `main` except the concurrent writer's `docs/progress/lead.md` and untracked
  `docs/2026-12-23/AI-NATIVE-EVALUATION.md` (never staged).
- Production greps clean: no legacy form/actions/auth/settings symbols; no LLM env-key/base-URL fallbacks in LLM,
  agent or ai-generation production paths; no old budget/runtime-policy authority (only deletion comments); no
  `"llm"` `OrgSecretKind`; no old `/api/integrations/:orgId/llm` route (snapshot 432/408/333/75).
- Route contracts, kernel boundary, bootstrap size, encoding/label/permission/parity guards green.
- Run scratch removed after snapshot; run state marked complete; goal complete.

## References

- Plan: [LLM-RFC-LANE-PLAN](LLM-RFC-LANE-PLAN.md) · Boundary: [LLM-DOMAIN-BOUNDARY-ANALYSIS](LLM-DOMAIN-BOUNDARY-ANALYSIS.md) · RFC: [RFC-LLM-PROVIDER-KEYS-MODELS-AND-LIMITS](../2026-12-22/RFC-LLM-PROVIDER-KEYS-MODELS-AND-LIMITS.md)
- Progress: `docs/progress/L1.md`, `L2.md`, `L3.md`, `L4.md`, `coordinator.md`; walks: `docs/progress/WALKS.md`
- Walk: [WALK-LLM-PROVIDERS-KEYS-AND-LIMITS](WALK-LLM-PROVIDERS-KEYS-AND-LIMITS.md) + `walk-evidence/`
- Contracts: `packages/contracts/src/llm.ts` · Domain: `packages/server/src/domains/llm/**` · Composition: `composition/llm*.ts` · UI: `client/src/admin/components/{integrations,platform}/`, `core/actions/{llm,platform-llm}.ts`
