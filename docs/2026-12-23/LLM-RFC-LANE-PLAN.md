# LLM RFC — Agentic Lane Plan (v3 — domain boundary decided, legacy deletion fixed)

**Source RFC**: [RFC-LLM-PROVIDER-KEYS-MODELS-AND-LIMITS.md](../2026-12-22/RFC-LLM-PROVIDER-KEYS-MODELS-AND-LIMITS.md) @ `origin/main` `0974e10f`
**Run id**: `2026-12-23-llm-rfc` · **Coordinator**: `lead` · **Status**: PLAN v3 — awaiting owner approval (nothing built yet)
**Boundary analysis**: [LLM-DOMAIN-BOUNDARY-ANALYSIS.md](LLM-DOMAIN-BOUNDARY-ANALYSIS.md) (Option B chosen; OSS precedent; moves; deletion list)

## Revision log

### v2 → v3 (owner answers: boundary + no env fallback + no backfill + delete old implementation)

| # | Change | Why |
|---|---|---|
| 13 | **Separate `domains/llm` owns the whole model-access layer, including the provider-call runtime** (`gateway`, `ai-sdk` transport, model-call types/usage), not only metadata. Provider-call files move out of `agent/native`; `ai-generation` and `agent` both import `llm`. | Keeping transport in `agent` would force `ai-generation → agent` (cycle, since `agent → ai-generation` already) or a second provider path. See [boundary analysis](LLM-DOMAIN-BOUNDARY-ANALYSIS.md) §2–5. |
| 14 | **No env fallback, no compat shims, no data migration/backfill** (owner decisions b, c): delete old LLM env provider path, `llm-env.ts`, env/mock fallback, old BYOK paths and old tenant-settings fields; dev data is reset/re-seeded; `llm_usage` starts fresh; no backfill from `agent_tasks`. | Old code and old env knobs would otherwise remain a second authority / hidden fallback; dev-only means we go straight to the fixed target. |
| 15 | **Delete the old agent limit authority too**: `agentBudget`/`agentPolicies` limit fields/`agentRuntimePolicy`, `kernel/runtime/runtime-policy.ts`, `agent/spend.ts` token/rate parts, `/api/agents/budget` policy parts, their tenant-settings DTO/routes and admin UI/contracts. Keep `actionsPerRun`/`maxSteps` and retry/timeout mechanics. | RFC §5.3 says old fields stop being a second authority; owner asked for the fixed approach from day one. Deletion list in analysis §6(c). |
| 16 | **Naming follows `CONTEXT.md`: new tables/fields say `org`, not `tenant`** (`org_policy`, `platform_org_policy`, `org_member_policy`, `org_id`); `tenant_settings` stays only as the legacy document name. Add `llm` as the 27th domain in `CONTEXT.md`. | Repo's binding naming rule; `CONTEXT.md` is the vocabulary source of truth. |
| 17 | **Lanes re-cut**: L1 = kernel + LLM domain (schema, contracts, policy/limits/selection/usage/Vault, runtime move, `ai-generation`/`secrets` LLM removal); L2 = new HTTP + authz; L3 = agent runtime wiring + old limit/UI-policy removal; L4 = new UI + delete old tenant LLM surface (after L2 **and** L3, because shared client files are edited in sequence). | Keeps `main` green per merge while removing every legacy piece in the merge that replaces its last caller. |
| 18 | **L4 dependency corrected**: waits on L2 **and** L3 (not L2 only); no parallel L3/L4 edits to `catalog`/`layout-defaults`/`admin-state`. | Shared client catalogue/spec files are touched by both old-policy removal (L3) and new UI (L4). |
| 19 | **Seed onboarding is explicit, not runtime env**: dev seeding writes provider/model/policy records only; the operator adds the first platform key in the platform UI (also exercises §13.1) or via an explicit one-shot dev step; runtime never reads `.env` keys. | Decision (a) + RFC §9. |

### v1 → v2 (code-review corrections; retained)

| # | v1 problem (evidence) | v2 fix |
|---|---|---|
| 1 | Runtime model seam unowned: gateway built once from env (`composition/agent-executors.ts:129-168`), worker gate from `agentModelSpecs()` (`bootstrap.ts:582`, `worker.ts:411-430`); no lane owned `gateway.ts`, `worker.ts`, `native/types.ts`, `tasks.ts`, `redis-limiter.ts`. | Runtime integration assigned to L3; files named. |
| 2 | Provider/model identity cannot express the RFC: `parseModelSpec` splits `provider/model` at first slash and accepts only `openai\|anthropic` (`native/types.ts:20`, `gateway.ts:82-96`); OpenRouter ids contain slashes; `resolveCredential` returns only `{apiKey, source}` (`gateway.ts:72-75`), so no credential id/funding for attribution; fallback is per model target, not per credential. | Structured `{ providerId, modelId }`; provider row `kind`+`base_url` picks transport; resolver returns credential id/provider/funding; ordered credential fallback in L1 selection + `llm` gateway. |
| 3 | Attribution storage missing: §5.4 needs `llm_usage`; §6.4 needs run model/credential/funding; `agent_tasks` has only `model`/`tokens` (`domains/agent/schema.ts:46,66`). | L1 migration adds `llm_usage` + `agent_tasks.credential_id/provider_id/funding`; L3 writes at settle/consume; limits aggregate `llm_usage`. |
| 4 | Upgrade path missing (old BYOK at `noname/orgs/<orgId>/llm/<provider>`, env keys as platform fallback). | Deleted by owner decision (c): dev reset/re-seed; old paths never read. |
| 5 | "Env fallback deleted" was overbroad/unnamed: comms also uses `createSecretStore()`/`env-fallback.ts`; `secrets/service.ts` (`resolveLlmApiKey`), `ai-generation/providers.ts` (mock + `claude-sonnet-*`), `ai-generation/service.ts:174`. | Scope is LLM only; comms env fallback unchanged; L1 owns the listed files and typed `LLM_VAULT_*` errors. |
| 6 | Wrong route conventions and no `packages/auth`: actual tenant routes live in domain routers (`domains/integrations/http/routes/llm.ts`), platform routes in `routes/platform-*.ts` guarded by `requirePlatformOperator`; new `platform_llm_manage` belongs in `packages/auth/src/permissions.ts` + `platform_operator` service role (platform-only via `TENANT_GRANTABLE_PERMISSIONS`). | L2 owns `packages/auth`, `domains/llm/http` tenant/platform routes, mount in bootstrap. |
| 7 | Two policy authorities left standing: `runtime-policy.ts`, `spend.ts`, `redis-limiter.ts` (`worker.ts:392-460`). | L3 removes the old authority; `llm` resolver is the only one; limiter/run-tree are enforcement mechanisms fed by `llm`. |
| 8 | L4 waited only on L2 while composer eligibility was in L3's `selection.ts`. | Effective-policy/eligibility resolution in L1; L2 exposes it over HTTP. |
| 9 | L4 ∥ L5 "disjoint client dirs" was false (both edit `admin/registry.ts`, `layout-defaults/src/{specs,labels}.ts`, `seeding/.../admin-registry-seed-data.ts`, `auth/capabilities.ts`, `catalog` schemas, `core/actions/index.ts`, `admin-state.ts`). | One L4 UI lane. |
| 10 | Acceptance/walk mapping incomplete; walks deferred to close against contract §6.3 (per-merge live walk). | Acceptance matrix rows 1–6 1:1 + workflow-child test; per-merge regression + live walk in close. |
| 11 | Hardcoded/env model defaults unaddressed. | L1/L3 delete and replace with seeded records; acceptance grep. |
| 12 | Migration mechanics / platform walk prerequisite unstated. | L1 updates `_journal.json`; walk section names the `platform_operator` identity. |

## Pinned inputs

| Input | Value |
|---|---|
| BACKLOG | `docs/2026-12-22/RFC-LLM-PROVIDER-KEYS-MODELS-AND-LIMITS.md` (rows = §13 acceptance items) |
| CONTRACT | `docs/AGENT-OPERATING-CONTRACT.md` |
| STATE | `.dsh/runs/2026-12-23-llm-rfc/state.json` + `.dsh/current-run` (fresh; old run state not resumed) |
| LEDGER_DIR | `docs/progress/<lane>.md`; coordinator: `docs/progress/coordinator.md` |
| PLAN | this file |
| GATE_CMD | `pnpm verify` (typecheck + biome + contracts + full vitest) |
| UI_CMD | real-browser walk on the merged revision (DSH sidebar browser); no `verify-ui` script exists |
| WALK_DIR | `docs/2026-12-23/WALK-<row>.md`, indexed in `docs/progress/WALKS.md` |

Compute budget: coordinator-only stack start/stop/migrations/seed; at most **2 lanes building concurrently**; worker lanes never start the stack.

## Locked decisions (owner answers + defaults)

1. **Boundary (Option B)**: `domains/llm` owns providers/credentials/models, Vault, policy → effective limits/allowlists/defaults, usage, **and** the provider-call runtime (gateway/transport/attempt accounting). `agent` owns runs/loop/tools/prompts/approvals/run-tree composition and consumes `llm`; `ai-generation` owns generation pipelines and consumes `llm`; `integrations` keeps comms/OAuth/webhooks; `secrets` keeps non-LLM secrets. Dependency rules and guard test in [boundary analysis](LLM-DOMAIN-BOUNDARY-ANALYSIS.md) §5.3.
2. **Model reference is structured** `{ providerId, modelId }`; `provider/model` string parsing is deleted from runtime paths. `llm_usage`/`agent_tasks` store `model` (id) and `provider_id` separately. Transport is chosen by provider-row `kind` (`openai_compatible` | `anthropic`) + `base_url`.
3. **No env fallback (b)**: LLM never reads `.env` keys or provider base-url env; no mock fallback on missing credentials; Vault unconfigured/unreachable → typed `LLM_VAULT_*` error; mock/fake model implementations exist only as explicitly injected test/fixture doubles. Comms env fallback unchanged.
4. **No backfill (c)**: `llm_usage` starts at the migration; monthly caps count only new rows; `agent_tasks.tokens` stays the run total; no migration of old BYOK/env keys/tenant settings. Dev data reset/re-seeded.
5. **Delete old implementation from the start**: fixed target, no compat shims; every legacy piece is deleted in the merge that replaces its last caller; deletion list = [boundary analysis](LLM-DOMAIN-BOUNDARY-ANALYSIS.md) §6(c). Old agent limit authority (`agentBudget`/`agentPolicies` limit fields/`agentRuntimePolicy`/`runtime-policy.ts`/`spend.ts` token-rate parts/`/api/agents/budget` policy parts) is replaced by `llm` policy; `actionsPerRun`/`maxSteps` and retry/timeout mechanics stay.
6. **Single authority**: `domains/llm` is the only owner of limit values, allowlists, defaults and funding selection. `run-tree` (per-run ledger) and `kernel/runtime/redis-limiter` (rate/concurrency mechanism) execute values resolved by `llm`.
7. **UI**: one L4 lane (tenant AI & LLM, composer picker, platform LLM panel, all shared wiring) after L2 **and** L3. Platform UI walk prerequisite: `platform_operator` identity (human platform-org operator login if present, else SA token + API/route-manifest evidence; record boundaries honestly).
8. **Naming**: new tables/columns/DTO fields use `org`, not `tenant`; `tenant_settings` document name stays legacy. Update `CONTEXT.md` (27th domain, changed notes).

## Lane graph

```
Wave 1:  L1 Kernel + LLM domain (alone): migration, contracts, domains/llm (registry, policy, limits, selection,
         usage, Vault, gateway/transport move), secrets + ai-generation LLM removal, seed records, boundary test
Wave 2:  L2 New HTTP + authz  ∥  L3 Agent runtime + old limit authority removal
Wave 3:  L4 New UI + composer picker + platform panel + remove old tenant LLM surface (after L2 and L3)
Close:   sequential merges behind per-merge regression + live walk, wave full gate/build, dual reviews, closure
```

Status vocabulary: `OPEN → BUILT (walk owed — Wn) → VERIFIED`. A lane merges only with its gate + reviews green.

## Shared-file ownership

| Hot file / area | Owner | Note |
|---|---|---|
| `packages/contracts/src/llm.ts` (+ index); `agent.ts` (run input; remove old runtime/budget schemas in L3 when callers go); `documents.ts` (remove old tenant-settings fields in L3) | L1 adds; L3 deletes old | contracts are edited by one lane at a time; sequence L1 → L3 |
| `packages/server/src/domains/llm/**` (incl. `runtime/`, `http/`) | L1 | L2 adds `http/` routes under the domain; L3 consumes runtime/policy; no agent/ai-generation imports inside |
| `packages/server/src/domains/ai-generation/**`, `domains/secrets/**`, `composition/secrets.ts`, `kernel/vault` | L1 | env/mock LLM path and `secrets` LLM slice deleted in L1 |
| `packages/server/src/domains/agent/**` (except `native/gateway*`, `native/adapters/ai-sdk*` moved in L1) | L3 | runtime wiring, worker/tasks, old limit authority removal |
| `packages/server/src/kernel/runtime/**`, `domains/agent/spend.ts`, `composition/{agent-executors,run-tree}.ts`, `domains/agent/native/{types,executor,loop}.ts` | L3 | consumed `llm`; old `runtime-policy` removed |
| `packages/server/src/domains/documents/{http/routes/tenant-settings.ts,adapters/postgres.ts}`, `kernel/documents/ports/tenant.ts` | L3 | old tenant-settings LLM/policy fields removed with their callers |
| `packages/server/src/domains/integrations/http/{api.ts,routes/llm.ts}` + `integrations/{service.ts,ports.ts}` + `tenant_settings.integrations.llm` | L4 | old tenant LLM API/settings removed when new UI replaces it (new API is L2's `domains/llm/http`) |
| `packages/auth/src/permissions.ts` (+ tests, service role) | L2 | new `platform_llm_manage`, platform-only by construction |
| `packages/auth/src/capabilities.ts` | L4 | component + route/nav capability rules (old `IntegrationsLlmForm` rule removed with the component) |
| `client/src/admin/**`, `client/src/core/**`, `catalog/src/**`, `layout-defaults/src/**`, `seeding/src/**` | L3 edits old agent-policy slice; L4 edits new LLM UI afterwards | sequential: L3 merges before L4 (no parallel edits) |
| `packages/server/src/bootstrap.ts` | L2 for LLM mount; L1 for LLM domain composition; L3 for agent/executor wiring | non-overlapping regions; merge order L1 → L2 → L3 |

## L1 — Kernel + LLM domain (wave 1, alone)

**Files:**
- `packages/server/drizzle/0024_llm_providers_credentials_models.sql` + `meta/_journal.json`: `llm_providers`, `llm_credentials`, `llm_models`, `platform_policy`, `platform_org_policy`, `org_policy`, `org_member_policy`, `llm_usage`; `agent_tasks.credential_id/provider_id/funding`; drop nothing that other domains still read until their lane removes it. Tables/columns use `org_id`/`org` per naming rule. No data migration/backfill.
- `packages/contracts/src/llm.ts` (+ index): provider/credential/model DTOs, policies, effective policy, composer eligibility, usage rows, run-input `{ model: {providerId, modelId}, credentialId? }`; error codes.
- `packages/server/src/domains/llm/`: `entities`, `ports`, `schema`, `service` (provider/credential/model CRUD, status transitions, server-side test + list-models client, allowlist/default setters, fail-closed revoked/disabled/expired), `policy.ts` (min/intersection; platform-funded vs BYOK; override/trial expiry; field defaults/team/user subsets), `selection.ts` (default resolution, effective models, ordered credential fallback candidates, composer eligibility incl. label/provider/funding/remaining limit), `limits.ts` (caps per scope, monthly/run/rate/concurrency mapping, user/key/org aggregation), `usage.ts` (record + aggregate), `vault.ts` (paths `noname/platform/llm/<credential-id>`, `noname/orgs/<org-id>/llm/<credential-id>`, get/put/rotate/retire, typed failure), `errors.ts`, `http/` (route modules added by L2), tests.
- **Runtime move**: `agent/native/gateway.ts` → `domains/llm/runtime/gateway.ts`; `agent/native/adapters/ai-sdk.ts` → `domains/llm/runtime/adapters/ai-sdk.ts`; model-call types/usage → `domains/llm/runtime/{types,usage}.ts`; update agent/agent-eval imports; move gateway/transport/usage tests. Gateway credential resolution returns `{ credentialId, providerId, funding, apiKey }`; model reference structured; provider transport by `kind`+`base_url`; ordered credential fallback; attempt outcomes carry credential/provider/funding.
- **LLM-only env/mock removal**: delete `ai-generation/llm-env.ts`; `ai-generation/providers.ts` env/mock selection replaced by an `ai-generation` adapter over `llm` (its `LLMProvider` port calls `llm`; `createMockProvider` → test-only); delete `secrets` LLM slice (`resolveLlmApiKey`, `resolveLLMProvider`, cache, `"llm"` kind, LLM env entries) and `secrets → ai-generation` type import; comms path untouched. `kernel/vault` extraction only if it keeps `llm` independent of `secrets`.
- Seed records: provider/model/policy rows (no keys); docs/`.env.example` remove LLM env keys where present.
- `CONTEXT.md`: add `llm` row (27th domain), update `ai-generation`, `secrets`, `integrations` notes; boundary test (`domains/llm/**` imports no `agent`/`ai-generation`/`run-tree`/`secrets`/`integrations`/`documents`).
- **Verification anchors**: §5, §6.1–6.4, §9; min/intersection truth table, BYOK vs platform funding isolation, override/trial expiry, revoked/disabled fail closed, allowlist error not fallback, two-key anti-bypass, typed Vault errors, usage shapes.

## L2 — New HTTP + authz (wave 2, ∥ L3)

**Files:**
- `domains/llm/http/routes.ts` (tenant) mounted under `/api/integrations/:orgId/llm/...`: credential list/create/update/disable/rotate, `/test`, `/models:refresh`, policy/defaults, effective-policy, usage; `assertActingOrg` + `requireHumanPermission(INTEGRATIONS_MANAGE)`; audit mutations; responses expose label/provider/last4/status/governance only (never secrets).
- `domains/llm/http/platform-routes.ts` under `/api/platform/llm`: providers, platform credentials, test, models refresh, governance, platform policy/hard caps, per-org overrides (expiry/reason), usage; `requirePlatformOperator` + `PERMISSIONS.PLATFORM_LLM_MANAGE`; audit.
- `packages/auth/src/permissions.ts`: `PLATFORM_LLM_MANAGE: "platform:llm_manage"`; add to `SERVICE_ROLE_PERMISSIONS.platform_operator`; verify NOT tenant-grantable (platform-only); `permissions.test.ts`.
- `bootstrap.ts`: construct `llm` domain service + mount both route sets (LLM-domain composition + mounts only).
- Do **not** touch the legacy `/api/integrations/:orgId/llm` route/UI/settings yet — L4 deletes them in the merge that replaces the UI; no shim added.
- **Verification anchors**: §9, §11, §12 security; 401/403 tenant vs platform, audit rows, no-secret responses, typed error → HTTP mapping, validation of model/default against effective set.

## L3 — Agent runtime + old limit authority removal (wave 2, ∥ L2)

**Files:**
- `domains/agent/native/{loop,executor}.ts` + `composition/agent-executors.ts`: consume `llm` selection + `llm.runtime.gateway`; remove env model config (`AGENT_PLANNER_MODEL`, `AGENT_ALLOWED_MODELS`, `AGENT_NATIVE_FALLBACK_MODELS`, `agentModelSpecs`, `configuredModels` in `bootstrap.ts`).
- `domains/agent/worker.ts`: per-run effective policy (org/user/agent/channel); block before provider call when nothing eligible; enforce org/user/key monthly + per-run + runs/min + concurrency via `run-tree` envelope + `redis-limiter` values from `llm`; attribute model/credential/funding; write `llm_usage` via `llm` port.
- `domains/agent/http/routes/tasks.ts` + `service.ts`/`ports.ts`/`entity.ts`: accept `{model, credentialId?}`, validate against effective policy (typed 400), persist `model`/`provider_id`/`credential_id`/`funding`, pass selection to worker.
- **Remove old limit authority**: `kernel/runtime/runtime-policy.ts` (and env `AGENT_RUNTIME_*`), `agent/spend.ts` token/rate parts (and env `AGENT_BUDGET_*`), `/api/agents/budget` policy parts, `run-tree.ts` policy resolution, `contracts/agent.ts` `agentRuntimeOverridesSchema`/`agentRuntimePolicySchema` + limit fields of `agentPolicySchema`, `contracts/documents.ts` + `kernel/documents/ports/tenant.ts` + `documents/adapters/postgres.ts` + `documents/http/routes/tenant-settings.ts` old fields; keep `actionsPerRun`/`maxSteps` + retry/timeout knobs; update client old-policy slice (`AgentPolicyForm`, `AgentsAdminForm` budget section, `auth/agents.ts`, `catalog` old fields, layout labels/specs) in the same merge so `main` stays green; update `agent-eval/live.ts` + `workflows/testing/load-harness.ts`.
- Workflow children / tool-called runs inherit starter user/org/credential/funding context or use explicit service context; cannot escape user/key limits; tests.
- `domains/llm` remains the only policy/limit authority; `run-tree`/`redis-limiter` remain mechanisms.
- **Verification anchors**: §6.1–6.4, §12; allowlist refusal before provider call, revoked/disabled fail closed, Vault outage typed error, fallback only when configured + allowed, min-of-caps, two keys cannot bypass org cap, workflow-child inheritance, attribution rows, no env/mock fallback, old fields/enforcement gone.

## L4 — New UI + composer picker + platform panel + delete old LLM surface (wave 3, after L2 and L3)

**Files:**
- Tenant `AI & LLM` (`/admin/settings/integrations`): credential cards/list + add/edit/test/fetch-models + allowlist picker + default model + org/user/team limits (within platform ceiling for platform-funded) + BYOK add-key + effective limits/usage; actions in `client/src/core/actions/**`; catalog schemas; `admin-state`; `layout-defaults` specs/labels; seed.
- Composer picker (`AgentCreateComposer.tsx`, `agent-workspace.ts`, actions): effective model select; labelled credential select when >1 eligible (provider/label/funding/remaining, never secret); default preselected; disabled/typed error when nothing eligible; sends `{model, credentialId?}`.
- Platform `Platform LLM` panel (new `/admin/platform/llm` route + panel in seed; component under `client/src/admin/components/platform/`): platform credentials + trial/expiry, default model/routing, hard caps, per-org override editor (caps + curated allowlist for platform-funded only), usage.
- Wiring: `admin/registry.ts`, `packages/auth/src/capabilities.ts` (new components + platform route/nav `platform:llm_manage`; remove old `IntegrationsLlmForm` rule with the component), `core/actions/index.ts`, catalog/seed/capability tests.
- **Delete old tenant LLM surface in this merge**: `domains/integrations/http/routes/llm.ts` + registration, `integrations/service.ts` `getLlmConfig`/`updateLlmConfig` + LLM ports, `tenant_settings.integrations.llm` (+ its DTO/route handling), `IntegrationsLlmForm.tsx`, `loadIntegrationsLlm`/`saveIntegrationsLlm` actions, layout/seed/labels section. Final state: no legacy LLM route/component/settings.
- **Verification anchors**: §6.4, §8, §10; picker filtering/narrow-only, blocked state, secret never rendered, capability projection tenant vs platform, admin seed tests; walks W1/W2/W3/W4/W6.

## Acceptance matrix — RFC §13 rows → tests + walks

| RFC row | Test anchor (lanes) | Walk / evidence |
|---|---|---|
| 1. Platform adds OpenAI + Anthropic keys, tests, fetches, subset + default; tenant with no key sees only those models, picks default, cannot raise trial limits | L1 policy/selection; L2 authz/validation; L4 UI capability | **W1** platform setup via platform operator; **W2** tenant view/choice/attempted raise rejected |
| 2. Platform grants one org a larger limit + extra model with expiry; org sees higher cap; after expiry defaults return | L1 expiry/override resolution (injected clock); L3 enforcement | **W2** override with short expiry; before/after effective-cap read (method recorded) |
| 3. Tenant BYOK OpenAI + Anthropic, test/fetch/select/default/per-user limit; platform caps do not apply; platform does not disable; platform audit sees usage; alert threshold at tenant request | L1/L2/L3 BYOK isolation, audit, alert notify-only; L4 UI | **W3** BYOK add/test/fetch/run beyond platform cap (allowed) + platform audit usage + alert threshold |
| 4. Two keys same provider: per-key cap and org/user aggregate enforced; second key cannot bypass org cap; usage by key and user | L1/L3 aggregate min-of-caps + anti-bypass; usage rows | **W4** two BYOK keys same provider: hit key A cap, key B still limited by org aggregate; usage by key/user |
| 5. Vault unavailable / no key: typed setup/provider error; no env key or mock used | L3 Vault-unconfigured/outage typed error + env/mock absence; L2 error mapping | **W5** credential pointing at missing/revoked Vault path → typed error (do NOT stop shared Vault); plus unit/integration test |
| 6. Default/choice not in effective allowlist is a validation error, not a fallback | L1 resolver error; L2 create/update + run-input validation; L4 disabled/error state | **W6** composer model excluded by policy → blocked with typed reason, no provider call |
| Principle 7 / §6.3 workflow children and tool-called runs inherit user/org/key context; cannot escape user/key limits | L3 workflow-child inheritance test | Covered by W3/W4 runs or a dedicated child-run walk if reachable |

## Close (coordinator)

1. Merge order: **L1 → L2 → L3 → L4**. After **every** merge on `main`: per-merge regression (`pnpm -r typecheck`, `pnpm check:contracts`, merged-area tests, `pnpm check`) **and** a live browser walk of the touched surface (contract §6.2–6.3); dual review (Standards + Spec; `ddd-code-reviewer` for server/domain changes) pinned to the merge commit; findings fixed and rechecked.
2. Wave boundaries: full `pnpm verify`, `pnpm -r build`, live matrix over touched surfaces + neighbours, writers stopped on the final revision.
3. Walks per row in `docs/2026-12-23/WALK-<row>.md` with URL, snapshot text, screenshot; W1/W2 platform actions use the recorded `platform_operator` identity (human platform login if available; else SA token + API/manifest evidence, recorded as a boundary — never claim a browser walk that did not happen).
4. §13 rows VERIFIED with links; closure doc lists honest residuals; snapshot committed; scratch deleted; `git status` reviewed.
5. **Final-state acceptance greps**: no production literal/env reference for `gpt-4o-mini`, `claude-sonnet-`, `AGENT_PLANNER_MODEL`, `AGENT_ALLOWED_MODELS`, `AGENT_NATIVE_FALLBACK_MODELS`, `OPENAI_MODEL`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_BASE_URL`, `LITELLM_PROXY_URL` in LLM paths; no `resolveLlmApiKey`, `createLLMProvider`, `agentRuntimePolicy`, `agentBudget`, `IntegrationsLlmForm`, `loadIntegrationsLlm`, `saveIntegrationsLlm`, `integrations.llm`; boundary test green; `CONTEXT.md` updated.

## Traps

- **Never stop shared infra/Vault** to test failure: use a credential with a missing/revoked Vault path or an injected failing store; do not disturb shared Debian k3s services or the running stack (owner: do not restart `pnpm dev:stack`).
- **No compat shims**: delete each legacy piece in the merge that replaces its last caller; `main` must stay green and live-verified after every merge.
- **L3 and L4 must not run in parallel**: both touch `catalog`/`layout-defaults`/client state while removing old policy UI vs adding new LLM UI.
- **`llm` boundary**: no import of `agent`/`ai-generation`/`run-tree`/`secrets`/`integrations`/`documents`; no reading other domains' tables; boundary test enforces.
- **Naming**: new tables/columns/fields say `org`; `tenant` is legacy only (`tenant_settings` document, `tenant_directory`, `domains/tenant`).
- `parseModelSpec`/`AGENT_PLANNER_MODEL` appear in evals, workflow test harness and docs: replace every caller in the same change.
- Old `agentBudget`/`agentRuntimePolicy`/`allowedModels` live in `tenant_settings` and admin UI: removed with their server/contracts/UI callers; stored dev docs with old keys are ignored / reset.
- Platform UI route needs capability + route permission + seed data + `packages/auth` rule; missing one hides the panel.
- API boot takes 60–100 s; "down" is not a conclusion before that. Only the coordinator touches the stack; worker lanes never start it.

## Approval gate

**Nothing proceeds until the owner approves this plan.** On approval: create run state, spawn L1, and proceed wave by wave. v1 was put on hold 2026-12-23; v2 was reviewed; v3 supersedes both with the boundary decision and removal of the legacy implementation.
