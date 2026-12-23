# LLM domain boundary — critical analysis and go recommendation

**Date:** 2026-12-23
**Status:** Decision analysis feeding [LLM-RFC-LANE-PLAN.md](LLM-RFC-LANE-PLAN.md) v3 (awaiting owner approval; no code)
**Question (owner):** Should the LLM provider/key/model/limit layer be its own `llm` domain? Will it conflict with
`agent`, or do things have to move out of `agent` into `llm`? Is a separate domain even needed? Plus: confirm
(a) no env fallback, (b) new usage rows with no backfill, (c) delete the old implementation since this is dev.

## 1. Verdict

**GO on a separate `domains/llm`, but it must own the whole model-access layer — not only metadata.**

- **Yes**, the registry/policy/limits/usage/credential half belongs in `llm`: it is shared by `agent` **and**
  `ai-generation` and by the admin surfaces, so it is a shared lower layer, not an agent concern.
- **Yes, move the provider-call runtime into `llm`** (`gateway` + `ai-sdk` transport + model-call types). Leaving it in
  `agent` creates a dependency problem (below), and the RFC needs one governed resolution path for both agent runs and
  generation calls.
- **No**, do not move the loop, tools, prompts, approvals, run queue/worker, grants, run-tree envelopes, or draft
  pipelines. Those stay in `agent` / `ai-generation`.
- **No conflict** with `agent` if `llm` is a leaf: `llm` never imports `agent`, `ai-generation`, `run-tree` or
  `secrets`; `agent` and `ai-generation` import `llm`. The current graph is acyclic and stays acyclic.

## 2. What the code says today (evidence, 2026-12-23)

| Edge today | Evidence |
|---|---|
| `agent` → `ai-generation` (heavy) | `agent/tool-deps.ts:7` (`AIPipeline`), `agent/native/executor.ts:8-10` (prompts), `tool-definitions/*`, `capabilities/*`; `agent/native/adapters/ai-sdk.ts:5` imports `ai-generation/llm-env` for the base URL |
| `agent` → `secrets` | `agent/tool-deps.ts:17,29`; `composition/agent-executors.ts:79,192-219` resolves the key via `secrets.resolveLlmApiKey` + env fallback |
| `secrets` → `ai-generation` (type) | `secrets/ports.ts:2` imports `LLMProvider`; `secrets/service.ts:201-207` builds a provider; LLM cache lives there |
| `ai-generation` → nothing | `providers.ts:57-65` builds the provider from env or **mock**; `llm-env.ts:20-27` reads env; `providers.ts:130,144` hardcodes Anthropic model |
| provider transport in `agent` | `agent/native/gateway.ts` (retry/allowlist/fallback), `adapters/ai-sdk.ts` (Vercel AI SDK single-step adapter, base URL from env) |
| old limit authority in `kernel` + `agent` + tenant settings | `kernel/runtime/runtime-policy.ts` (rate/concurrency/models), `agent/spend.ts` (token budgets), `agent/worker.ts:392-460`, `kernel/runtime/redis-limiter.ts`, `tenant_settings.agentBudget/agentPolicies/agentRuntimePolicy` (`kernel/documents/ports/tenant.ts:108-138`) |
| `run-tree` owns run budget envelopes/reservations | `domains/run-tree/schema.ts:77-202`; `composition/run-tree.ts` |

**Decisive structural fact:** `agent` already depends on `ai-generation`. If the provider transport/gateway stayed in
`agent/native`, then `ai-generation` (which also needs a governed model call after env/mock fallback is removed) would
have to import `agent` → a cycle `agent ↔ ai-generation`, or duplicate a second provider path — exactly the "two
sources of truth" the contract forbids. Moving the model-call runtime down into `llm` breaks that cleanly:
`agent → llm`, `agent → ai-generation`, `ai-generation → llm`, `llm → kernel`.

## 3. OSS precedent

| Project | What it separates | What maps to Noname |
|---|---|---|
| **LiteLLM Gateway** | Request flow: auth + budget checks (virtual key cache/DB) → rate limiting for **key, user, team, server** → **Router** (load balancing, fallbacks, retries) → provider translation → async spend logging; DB stores keys/teams/spend. Agent frameworks are clients, not the owner. ([architecture](https://docs.litellm.ai/docs/proxy/architecture)) | `llm`: providers/credentials, policy, limits, key/user/org aggregation, gateway+fallback+retry; `agent`: the caller loop. The RFC's §6.1–6.4 is almost a port of this flow. |
| **Dify** | Replaced the LangChain model interface with a dedicated **Model Runtime**: unified provider/model interface, providers declared as data (YAML + credential form schemas), frontend-independent, OpenAI-compatible support; workflow/agent engine sits above it. ([Dify v0.4.1 model runtime](https://www.dify.ai/blog/the-model-runtime-restructure)) | provider/model catalog as data (`llm_providers`/`llm_models` + `kind`/`base_url`), one runtime for every consumer; no provider npm-style code per key. |
| **Vercel AI Gateway / AI SDK** | Gateway centralises credentials, routing, provider failover, budgets, observability; AI SDK provides the single-step provider adapters. ([AI Gateway](https://vercel.com/docs/ai-gateway), [models & providers](https://vercel.com/docs/ai-gateway/models-and-providers)) | The repo already uses the AI SDK single-step adapter shape (`agent/native/adapters/ai-sdk.ts`); moving it under `llm` keeps the adapter but moves policy/credentials to the owner. |
| **Open WebUI** | Admin model settings (selected/pinned defaults, per-model access/hide/curated models, system model for background work) live in an admin model layer separate from chat; defaults resolve per user/group/instance in a documented fallback chain. ([model settings (admin)](https://docs.openwebui.com/features/models/model-settings/)) | defaults/subsets resolution in `llm/selection.ts`; composer picker never sets policy; "curated model" ≈ platform-funded curated set, BYOK own models. |
| **Repo precedent** (ports & adapters + architecture audit R-A/R-B) | Domain = `ports → entity → service → adapters → api → index`; services depend on ports; **no domain reads another domain's tables** (`docs/2026-10-10/architecture-audit/03-PACKAGE-CONFORMANCE.md:15,67-79`); `CONTEXT.md` classifies each domain and forbids `tenantId` in new code. | `llm` owns its tables/ports; `agent` calls `llm` ports, never reads `llm_*` tables; naming uses `org`. |

**Counter-example to keep in mind:** Dify's own blog describes the cost of leaving the model interface tangled with an
external framework and the UI. The failure mode for Noname would be `llm` importing `agent`/`run-tree` for "the run" or
`agent` keeping a second allowlist/token budget. The boundary below prevents both.

## 4. Options

| Option | Shape | Cost / blast radius | Verdict |
|---|---|---|---|
| **A — metadata-only `llm`** | `llm` = provider/credential/model rows, policy, Vault, `llm_usage`; provider transport/gateway stay in `agent/native`; `ai-generation` gets keys from `llm` but keeps its own HTTP call or imports `agent` | Smallest move; leaves two provider call paths or creates `ai-generation ↔ agent` coupling; env/mock removal cannot be completed cleanly; retry/fallback policy differs per consumer | **Reject** — two call paths, coupling, RFC §6.3/§3.7 "same resolver" is not achievable |
| **B — full model-access layer `llm`** (recommended) | `llm` owns providers/credentials/models, Vault, policy→effective limits/allowlists/defaults, usage, **and** provider transport/gateway (retry/fallback/attempt accounting); `agent` and `ai-generation` call `llm`; loop/tools/runs stay in `agent` | Medium move: `gateway.ts` + `ai-sdk.ts` + model-call types move (tests move too); old env/mock/provider and old agent-limit authority deleted; no new cycle; `llm` becomes the single authority | **Recommend** |
| **C — fold `llm` into `agent`** | Everything stays in `agent`; `llm` is a folder inside `agent` | Breaks `ai-generation` (must import `agent`, cycle); admin/HTTP surface entangled with run machinery; contradicts the repo's domain convention and OSS pattern; limits/credentials stay coupled to run code | **Reject** |

## 5. Recommended placement (Option B)

### 5.1 Moves into `domains/llm`

| Current | New location | Why |
|---|---|---|
| `agent/native/gateway.ts` | `domains/llm/runtime/gateway.ts` | retry/allowlist/fallback/credential selection is model-access, not agent logic |
| `agent/native/adapters/ai-sdk.ts` (+ tests) | `domains/llm/runtime/adapters/ai-sdk.ts` | single-step provider transport; base URL/kind come from the provider row, not env |
| model-call half of `agent/native/types.ts`: `MODEL_PROVIDERS`, `ModelTarget`, `ModelCallInput`, `ModelAttempt*`, `ModelCallErrorInfo`, `ModelOutput`, `ModelGateway*`, `TransportInput/Output`, `TokenUsage`/`CanonicalMessage`/`ModelToolDescriptor` | `domains/llm/runtime/types.ts`; `agent/native/types.ts` keeps loop/agent types and imports model types from `llm` | one vocabulary for "a model call"; no duplicate types |
| `agent/native/usage.ts` | `domains/llm/runtime/usage.ts` | provider usage normalisation belongs with the provider attempt |
| `ai-generation/providers.ts` env/mock selection, `ai-generation/llm-env.ts` | replaced by an `ai-generation` adapter over `llm` (its `LLMProvider` port calls `llm`); env helper deleted; mock double moves to test harness | one provider path; no env/mock fallback |
| `secrets` LLM parts: `resolveLlmApiKey`, `resolveLLMProvider`, LLM cache, `"llm"` secret kind, `openai_api_key`/`anthropic_api_key` env entries, `LLMProvider` import | deleted; `llm` owns its Vault adapter (raw KV client shared via `kernel/vault` if extracted) | `llm` owns the credential lifecycle; `secrets` remains comms/webhooks/auth_provider |
| `agent/spend.ts` token-budget + rate/concurrency policy, `kernel/runtime/runtime-policy.ts` model/rate/concurrency resolution | `domains/llm/policy.ts` + `limits.ts` (resolved values); `actionsPerRun`/`maxSteps` stay in `agent` | single authority for limits; `redis-limiter`/`run-tree` remain the enforcement mechanisms |
| `integrations` LLM slice: `http/routes/llm.ts`, `getLlmConfig`/`updateLlmConfig`, LLM ports, `tenant_settings.integrations.llm` | `domains/llm/http` (tenant `/api/integrations/:orgId/llm/...`, platform `/api/platform/llm`); old tenant fields/routes deleted | `integrations` = comms/OAuth/webhooks again; one LLM surface |

### 5.2 Stays where it is

- **`agent`**: run creation/queue/worker (`worker.ts`, `service.ts`, `queue.ts`), loop/transcript/tools/traces
  (`native/loop.ts`, `executor.ts`, `transcript.ts`, `tools.ts`, `trace.ts`), prompts, approvals, grants, kill-switch,
  run-tree handler, `actionsPerRun`/`maxSteps` guards, task routes (extended to accept the chosen model/credential).
  It calls `llm` for the effective selection/caps, calls `llm.runtime` for the provider call, and reports usage to
  `llm.usage.record` — it never reads `llm_*` tables.
- **`ai-generation`**: prompts, targets, form/layout patch logic, `AIPipeline` port; its provider adapter calls `llm`.
- **`run-tree`**: budget envelopes/reservations (per-run ledger). It does not branch on providers; `model` columns stay
  as run facts.
- **`integrations`**: comms, OAuth/Nango, provider events, webhooks.
- **`kernel/runtime/redis-limiter.ts`**: a mechanism primitive; it takes resolved rate/concurrency values from `llm`
  and enforces them for org/user/key scopes (keys extended).
- **`platform-admin`**: no LLM logic; only admin route/panel seed data and the `platform_llm_manage` capability.

### 5.3 Dependency rules (enforced, not just documented)

```
contracts (@noname/contracts)
      ▲            ▲              ▲
      │            │              │
  domains/agent ───┼─► domains/ai-generation
      │            │              │
      └────────────┴──────► domains/llm  ──► kernel/*   (errors, http, auth guards, runtime primitives, vault KV)
                              ▲
                    admin http routes (mounted by bootstrap)
```

- `llm` may import only `kernel/*`, `@noname/contracts`, and its own adapters (Vault, `@ai-sdk/*`).
- `llm` **must not** import `agent`, `ai-generation`, `run-tree`, `secrets`, `documents`, `integrations`.
- `agent`, `ai-generation` may import `llm`; `agent` may import `ai-generation` (already does); no reverse edge.
- No domain reads another domain's tables. `llm` gets `usage.record` calls from `agent`/`ai-generation` through a port;
  monthly aggregation reads only `llm_usage`.
- `llm` knows `orgId`, `userId?`, `agentType?`, model ref, credential id? and flags (`funding`); it receives `runId`/
  `taskId` only as opaque attribution fields in `usage.record` and never composes run state.
- **Add a boundary test** (small, like `no-permission-literals.test.ts`): scan imports under
  `packages/server/src/domains/llm/**` and fail if any non-test file imports `../agent`, `../ai-generation`,
  `../run-tree`, `../secrets`, `../integrations`, or `../documents`.

### 5.4 Naming / vocabulary

Per `CONTEXT.md` naming rule: **new tables, columns and fields say `org`, never `tenant`.** The RFC's data model
(§5.3) will be implemented as `org_policy`, `platform_org_policy`, `org_member_policy`, `org_id`; DTO fields use
`orgId`; existing `tenant_settings` document type keeps its name (tolerated legacy). Add `llm` to the
`CONTEXT.md` domain-classification table (27th domain, Supporting) and update the `ai-generation` ("provider pipeline"
moves out), `secrets` and `integrations` notes. URL paths keep the RFC's `/api/integrations/:orgId/llm/...`.

## 6. Owner decisions confirmed

### (a) No env fallback — delete, do not keep a "dev fallback"

- Delete `ai-generation/llm-env.ts` (`openAiCompatibleBaseUrl`, `openAiCompatibleModelId`, `envOpenAiApiKey`);
  delete `createLLMProvider()`'s env/mock selection; the mock double becomes an explicitly injected test/fixture
  adapter only (runtime never chooses it).
- Delete `secrets`' LLM path and the `openai_api_key`/`anthropic_api_key` env entries in
  `secrets/adapters/env-fallback.ts`. Comms' env fallback is unchanged (LLM-only scope; say so if you want that gone too).
- Provider `base_url` comes from the provider row — `OPENAI_BASE_URL`/`LITELLM_PROXY_URL` no longer configure the LLM
  path. Vault unconfigured/unreachable → typed `LLM_VAULT_*` error on the first LLM operation; no env key, no mock,
  no silent null. (Do not stop shared Vault to test it; use a missing/revoked path or an injected failing store.)
- Environment model knobs (`AGENT_PLANNER_MODEL`, `AGENT_ALLOWED_MODELS`, `AGENT_NATIVE_FALLBACK_MODELS`, `OPENAI_MODEL`)
  and old policy env defaults (`AGENT_BUDGET_*`, `AGENT_RUNTIME_*`, enterprise overrides JSON) are deleted; the same
  values become seeded platform/tenant policy records. Retry/timeout/step/reserve knobs
  (`AGENT_MODEL_MAX_ATTEMPTS`, `AGENT_MODEL_ATTEMPT_TIMEOUT_MS`, `AGENT_MODEL_TOTAL_DEADLINE_MS`,
  `AGENT_MODEL_ATTEMPT_RESERVE_TOKENS`, `AGENT_MAX_STEPS`) stay — they are mechanics, not policy.

### (b) New `llm_usage` rows, no backfill

- `llm_usage` starts at the migration moment; monthly caps count only those rows. `agent_tasks.tokens` stays the run
  total; old runs are not backfilled and not counted against the new monthly cap.
- `agent_tasks` adds `credential_id`, `provider_id`, `funding`; `llm_usage` carries `org_id/user_id/agent_type/run_id/
  task_id/credential_id/provider_id/funding/model/tokens_in/out/total/period/created_at` + indexes.
- No data migration for old BYOK secrets, old env keys, or old `tenant_settings` policy values: dev data is reset/re-seeded.

### (c) Remove the old implementation from the start — fixed target, no compat shims

Delete list (final state must have none of these; each piece is deleted in the merge that replaces its last caller so
`main` stays green at every step):

| # | Legacy piece | Files |
|---|---|---|
| 1 | Env/mock LLM provider path | `ai-generation/llm-env.ts`, env/mock selection in `ai-generation/providers.ts`, `createLLMProvider` default in `ai-generation/service.ts:174`; `createMockProvider` becomes test-only |
| 2 | LLM slice of `secrets` | `resolveLlmApiKey`/`resolveLLMProvider`/LLM cache/`"llm"` kind/LLM env entries in `secrets/service.ts`, `secrets/ports.ts`, `secrets/adapters/env-fallback.ts`, `composition/secrets.ts`; `agent/tool-deps.ts` secrets dep; fixtures |
| 3 | Hardcoded models / env model config | `"openai/gpt-4o-mini"` (`composition/agent-executors.ts:68`), `"gpt-4o-mini"` (`llm-env.ts:14`), `"claude-sonnet-4-20250514"` (`providers.ts:130,144`), `AGENT_PLANNER_MODEL`, `AGENT_ALLOWED_MODELS`, `AGENT_NATIVE_FALLBACK_MODELS`, `OPENAI_MODEL`, `bootstrap.ts:582` `configuredModels: agentModelSpecs()`, `agentModelSpecs` |
| 4 | Old agent limit authority | `kernel/runtime/runtime-policy.ts` (model/rate/concurrency resolution) + env `AGENT_RUNTIME_*`; `agent/spend.ts` token/rate parts + env `AGENT_BUDGET_*`; `worker.ts:392-460` static model gate; `contracts/agent.ts` `agentRuntimeOverridesSchema`/`agentRuntimePolicySchema` and limit fields of `agentPolicySchema`; `run-tree.ts` policy resolution; `/api/agents/budget` policy parts; `agent-eval/live.ts` + `workflows/testing/load-harness.ts` fixtures. **Keep** `actionsPerRun`/`maxSteps` and retry/timeout knobs. |
| 5 | Old tenant-settings fields | `kernel/documents/ports/tenant.ts` `TenantLlmIntegration`, `agentBudget`, `agentPolicies` limit fields, `agentRuntimePolicy`; `documents/adapters/postgres.ts` handling; `documents/http/routes/tenant-settings.ts`; `contracts/documents.ts` DTO fields |
| 6 | Old tenant LLM API + settings + UI | `domains/integrations/http/routes/llm.ts` + `http/api.ts` registration; `integrations/service.ts` `getLlmConfig`/`updateLlmConfig` + LLM ports; `tenant_settings.integrations.llm`; `IntegrationsLlmForm.tsx`; `loadIntegrationsLlm`/`saveIntegrationsLlm` actions; layout spec/labels/seed section; `admin-state` paths |
| 7 | Old agent-policy admin UI for LLM limits | `AgentPolicyForm.tsx` budget/rate/model columns; `AgentsAdminForm.tsx` budget section; `auth/agents.ts` budget/runtime-policy fns; `catalog/src/admin-actions.ts` + `admin-components.ts` old fields; layout labels/specs; tests |
| 8 | Old Vault LLM paths | `noname/platform/<provider>_api_key`* and `noname/orgs/<org>/llm/<provider>` are abandoned; new paths `noname/platform/llm/<credential-id>`, `noname/orgs/<org-id>/llm/<credential-id>`; dev `.env` keys are an operator onboarding source only (platform UI or explicit dev step), never read by runtime |

`*` platform Vault naming was `noname/platform/<name>` in `secrets/adapters/vault.ts:8-10`.

**What replaces the old UI:** tenant `Admin → Settings → Integrations → AI & LLM` gets credential cards + policy/limits +
usage; `Admin → Settings → Agents` keeps only `actionsPerRun`-type agent config; platform console gets the LLM panel.
`agentBudget.warnAtPercent` / `inflightOnExhaustion` are dropped (the RFC only needs alert thresholds; add them as a
tenant policy field). The new monthly/rate/concurrency limits live in `llm` policy tables, not `tenant_settings`.

## 7. Risks and mitigations

| Risk | Mitigation |
|---|---|
| `llm` drifts into a god-domain (imports run/agent types, or enforces run mechanics) | Boundary test + review checklist; `llm` has no `run`/`loop` concepts; run-tree/limiter stay mechanisms outside `llm` |
| Moving gateway/transport breaks agent tests | Move the tests with the code (`gateway.test.ts`, `ai-sdk.test.ts`, `usage.test.ts` → `domains/llm/runtime`); `agent` loop tests use `llm` gateway port; typecheck gates the move |
| `ai-generation` rewiring changes form-generation behavior (mock mode, prompts) | Keep `LLMProvider` port; only its production adapter changes; `mode:"mock"` only from an injected test double; form/layout tests run unchanged where they inject fakes; live walk checks real generation |
| Deleting old limit fields breaks client/server at the same commit | Delete each field in the same merge that updates all its callers; L3 trims old agent-policy server+client slice, L4 removes old LLM UI; sequential merges keep `main` green |
| Old Vault secrets/seed data left behind | Dev reset + re-seed; old paths never read; cleanup operator action recorded; real `.env` keys never printed/committed |
| Provider `kind`/`base_url` vs old `provider/model` spec in evals/fixtures/docs | Remove `parseModelSpec` from runtime; fixtures use structured `{providerId, modelId}`; migration of test fixtures only |

## 8. Sequencing impact

- **L1** grows by the runtime move (gateway/transport/types/usage + tests) and the `ai-generation`/`secrets` LLM removal;
  it stays the single kernel/LLM-domain owner and the critical path.
- **L3** consumes `llm` runtime and deletes the old agent/model/limit authority (item 4, 7 server/contracts/client slice).
- **L4** adds the new UI and deletes the old tenant LLM surface (item 6) in the same merge; it rebases after L3 so the
  shared client catalogue/spec files are edited in sequence, not in parallel.
- **L2** (new HTTP + authz) still runs ∥ L3; no new shim is added anywhere.

## 9. Go recommendation

**GO — Option B**, with the owner's decisions (a) no env fallback, (b) new rows/no backfill, (c) remove the old
implementation and go straight to the fixed target. The plan in [LLM-RFC-LANE-PLAN.md](LLM-RFC-LANE-PLAN.md) is updated
to v3 with this boundary, the moves, the deletion list and the guard test. Nothing is implemented until the owner
approves.
