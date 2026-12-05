> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# 06 — The agentic rig, and what actually supervises it

> Static read-only review, 2026-11-25. Scope: `packages/server/src/domains/{agent,ai-generation,eval,capabilities,evidence,release,machines}`, the client review surface, and the named docs. No server started, no provider called, no agent run.

## Verdict

- **The rig is Mastra.** `@mastra/core` 1.57.0 (`packages/server/package.json`) supplies the `Agent` class, the tool primitive (`createTool`) and the model router. One agent (`id: "noname-orchestrator"`) is constructed per run and driven with `agent.generate(...)` — non-streaming (`domains/agent/mastra/executor.ts:273-293`). Everything around it — task entity, BullMQ queue, tool allowlist, artifact collector, progress merge, revert — is hand-written in `domains/agent`. Not LangChain, not an external agent platform, no MCP server or client anywhere in the repo.
- **The model transport is OpenAI-compatible Chat Completions.** Default `openai/gpt-4o-mini`, overridable with `MASTRA_PLANNER_MODEL`; base URL from `OPENAI_BASE_URL`/`LITELLM_PROXY_URL` (`ai-generation/llm-env.ts:2-6`); per-tenant BYOK resolved from Vault at run time, then the platform secret, then an env key, then Mastra's model router (`mastra/resolve-planner-model.ts:57-84`; `secrets/service.ts:142-162`). A second, older path calls `claude-sonnet-4-20250514` for the non-orchestrate `generate*` tasks (`ai-generation/providers.ts:78-92`).
- **The worker is the runtime, not the API request.** BullMQ consumer inside the API process, concurrency 4, orchestrate `attempts: 1` (`agent/worker.ts:46-149`, `agent/service.ts:31-46`). The client polls the task row; there is no SSE/WebSocket push.
- **"Supervision" is post-hoc sign-off, not a gate.** There is no approval before an agent acts. `human_approval` in the tool guard table is a dead label (`mastra/guards.ts:8-12`, no consumer), `approve` only flips a status nothing reads (`agent/service.ts:57-69`), and only *layout* patches can be reverted — unaudited. The default product path needs none of this: every tenant feature runs without an LLM.

## 1. Agent runtime map

| Component | File | What it actually does |
|---|---|---|
| Task aggregate | `agent/entity.ts:26-110` | `pending → running → completed \| failed → approved \| rejected`; review only from `completed` (`agent/task-guards.ts:14-27`) |
| Queue | `agent/service.ts:31-46` | BullMQ `agent` queue; orchestrate is **not retried**, other types retry 3× with backoff |
| Worker | `agent/worker.ts:39-154` | Runs in the API process; resolves the registered agent, injects `agentSlug`, `onBehalfOf`, `allowedTools`; persists partial output each step |
| Executor switch | `agent/composite-executor.ts:10-16` | `orchestrate` → Mastra; everything else → legacy pipeline |
| Planner | `agent/mastra/executor.ts:273-293` | One `Agent` per run: instructions, all 9 tools, `activeTools` subset, `maxSteps` (`:122`), `generate` (no streaming) |
| Tool surface | `executor.ts:140-191`, `mastra/tools/*` | 9 tools: `readAnalytics`, `readDocument`, `listFolderDocuments`, `nango_trigger`, `generate{Layout,Content,Machine}Draft`, `updateDraftField`, `patchLayoutDraft`. `publish` is denied and not registrable |
| Tool policy | `mastra/guards.ts:3-14, 39-43` | `auto` / `human_approval` / `denied`; only `denied` is enforced, allowlist defaults to all 9 |
| Prompt construction | `ai-generation/prompts/orchestrate-system.ts:14-60`; `mastra/orchestrate-prompt.ts:33-42` | System prompt embeds org/task ids, editor page context and up to 14,000 chars of the **live layout spec**; user prompt = last 24 turns + latest message |
| Model + credentials | `mastra/resolve-planner-model.ts:57-84`; `ai-generation/llm-env.ts:2-27` | Tenant BYOK → platform secret → env key → router; dev falls back to `sk-local` for localhost proxies |
| Generation pipeline | `ai-generation/providers.ts:25-133` | Raw `fetch` to `/chat/completions` (`response_format: json_object`) or Anthropic messages; **mock provider when no key** — output looks valid, so absence of a key is silent |
| Cost accounting | `executor.ts:323-324`; `worker.ts:95-97` | Planner + pipeline tokens summed into `agent_tasks.tokens`; no USD, no per-tenant rollup, no alert |
| Rate limits | `agent/registry-service.ts:24-42, 241-262` | Token mint 30/min per agent; accepted token lifetime 900 s; **nothing limits run frequency or spend** |
| Fallback / kill switch | `mastra/mock-orchestrate.ts:9-12`; `executor.ts:40-43` | `MASTRA_ORCHESTRATE_MOCK=true` runs a deterministic 7-step script; `AGENT_ORCHESTRATE_ENABLED=false` disables orchestrate process-wide |
| Authority (in-process) | `mastra/scope.ts:57-149` | Keto check keyed on `Agent:{slug}`, falling back to the **owner's** (`onBehalfOf`) rights (`scope.ts:114-117, 145-147`) |
| Authority (external) | `agent/registry-service.ts:189-262`; `auth/guards.ts:98-172` | ZITADEL machine actor → RFC 8693 exchange for a delegated user token → permission intersection → grant row bound to `jti` |
| Observability | `executor.ts:45-59, 296-297`; `worker.ts:55-140` | OTEL spans per task/tool, `agent.task_id`; polling UI (800 ms editor, 2 s admin) |

**MCP: absent.** No `mcp` reference in `packages/` or `apps/`, no `@modelcontextprotocol` dependency. The RFC's "MCP endpoint" is unbuilt.

## 2. Supervision gates

| Gate | Enforced where | Bypassable? |
|---|---|---|
| Who may start a run | `agent/routes/tasks.ts:50-86` (server): agent owner or admin; orchestrate requires `registeredAgentId` | Yes — a store admin may run anyone's agent; `input.maxSteps` is caller-supplied and uncapped (`executor.ts:122`) |
| Tool allowlist | `mastra/guards.ts:39-43`; `worker.ts:84` | Weak — new agents default to **all** tools (`registry-service.ts:141-144`); `publish` is "denied" only because it was never registered |
| Per-call document permission | `mastra/scope.ts:121-149` | Yes — an editor-scoped run skips the Keto check entirely (`patch-layout-draft.ts:67-79`); otherwise the agent borrows the owner's edit rights on *any* document |
| `human_approval` label | `mastra/guards.ts:8-12` | Not enforced at all — no code consumes the value |
| Approval of agent output | `routes/tasks.ts:137-158`; `service.ts:57-69` | Post-hoc by design: requires `completed`, and nothing consumes `approved` |
| Revert / undo | `routes/tasks.ts:179-186`; `revert-layout-patch.ts` | Partial — layout only (`layout-patch-revert-specs.ts:22`); content edits stay; the revert write passes no `audit` (`revert-layout-patch.ts:47-51`) |
| Publish gate | `documents/routes/layout.ts:119`; `auth/deny-unless-document-access.ts:17` (agents 403) | Yes in effect — agents don't need publish: `patchLayoutDraft` writes the live spec of a **published** layout (`patch-layout-draft.ts:35, 160-162`), and `layouts.service.ts:82-124` has no status check |
| Release gate | `release/api.ts:132-229`: platform org + `platform_operator` + `ready` + promotable migrations + per-tenant verdict | Not by agents (`auth/deny-unless.ts:9-12`); operator-only |
| Eval gate | `eval/gate.ts:39-73` (one Evidence row per decision); `release/api.ts:186-201` fails closed on `missing`/`block`/`unverified` | Verdict is "last decision" (`release/verdict.ts:79-127`), so an old pass on the same `checksVersion` still promotes; the worker does not refuse sampling in gate mode (`eval/job.ts:96-107` vs `:172`) |
| Operator dry-run | `release/api.ts:157`; `schedules/definitions.ts:43-45` | Default-safe; one request body flips it (`dryRun: false`) |
| Capability surface | `capabilities/routes.ts:48-80`: Idempotency-Key required, extension installed, `denyUnless` permission | Agents are rejected outright (`deny-unless.ts:9-12`) — the SDK door is agent-independent by construction |
| Human absent | — | Nothing pauses. The run completes, the edit is already applied, the task waits forever; no timeout, no sign-off queue, no notification unless `input.notify` was set (`bootstrap.ts:481-496`) |

## 3. Non-agent default path

| Feature | Surface | LLM needed? |
|---|---|---|
| Catalog / checkout / orders / inventory | `commerce.checkout`, `orders.search/get/cancel/fulfill/refund`, `inventory.reserve/release` (`packages/verticals/src/commerce/capabilities.ts:244-294`), `/api/capabilities` | No |
| Content + layouts | `/api/documents` CRUD, publish, archive (`documents/routes/content.ts:151`, `layout.ts:119`) | No |
| Orders admin | Commerce capabilities + `extensions/src/commerce/orders-admin-api.ts` | No |
| Comms | `/api/notifications`: email/sms/push/in_app (`notifications/api.ts:41`), consent + suppression gate, templates, schedules, CSV | No |
| Forms | `/api/forms` CRUD, publish, archive, submissions, CSV (`forms/routes.ts:101-190`), public submit capability | No |
| Workflows | `/api/machines` definitions/instances/transitions (`machines/engine.ts`) | No |
| Audiences, flags, analytics, evidence, webhooks | Mounted at `bootstrap.ts:308-316, 877-881` | No |
| Release + eval | `/api/releases`, `/api/eval` (browser + HTTP checks, not a model) | No |
| SDK | `POST /api/capabilities/:name` with `Idempotency-Key` + permission or publishable key | No |

The only caller of `aiPipeline` is the agent executor (`bootstrap.ts:456-473`; `mastra/tools/*`). Removing the rig leaves `ai_generation` rows unused and turns nothing else off — the owner can run the business from the UI/API alone.

## 4. Claims ledger

| Claim (doc) | Verdict | Code |
|---|---|---|
| "Tools are capabilities… permission-checked with the acting user's session, idempotent" (`RFC-AGENTIC-OPERATING-LAYER` §3.1) | **FALSE** | Tools call services directly, never `capabilities`; no idempotency key; permission is Keto on the agent/owner, not the session |
| "Agents write drafts, never live state" (ibid §3.2) | **FALSE** | `patchLayoutDraft` writes published layouts live (`patch-layout-draft.ts:35`); layout update has no status guard |
| "Every action is recorded: tool call → task → draft → approval → applied version" (ibid §3.3) | **PARTIAL** | Task + `document_ops` with `actorType: agent`, `taskId`, `onBehalfOf` (`mastra/context.ts:33-40`); no draft/apply record, no Evidence row, reverts unaudited |
| "Budgets and kill switches are per tenant, per agent" (ibid §3.4) | **FALSE** | No budget table or check; only a process-wide env flag and a token-mint limiter |
| "No `agent_drafts`, no MCP endpoint, no per-agent budget" (ibid §6) | **VERIFIED** (still true) | Grep: zero `agent_drafts`, zero `mcp`, no budget code |
| "Owner + admin review; agents never publish" (`AGENT-OWNERSHIP-AND-REVIEW` §"Who can do what") | **VERIFIED** | `agent/task-review-guard.ts:20-29`; publish denied at `deny-unless-document-access.ts:17` |
| "Agent writes outside granted folder are blocked by Keto" (ibid "Edge cases") | **FALSE** | Owner delegation lets the agent edit anything the owner can (`scope.ts:114-117`); editor-scoped runs skip the check |
| "Human approves before anything goes live" (`IDENTITY-AGENTS-MASTER-PLAN` §"Product vision") | **FALSE** | Approval is post-hoc and unread (`agent/service.ts:57-69`) |
| "Agent token ⊆ creator permissions" (ibid §"Delegation rule") | **VERIFIED** | `intersectAgentPermissions` (`registry-service.ts:201`) |
| "`nag.*` HMAC agent tokens" (ibid §R6/R10) | **FALSE** (superseded) | ZITADEL exchange; doc self-flagged stale at line 3 |
| "Gate never reuses; passes only; mutating checks not cached" (`EVAL-E27-COST`) | **VERIFIED** | `eval/job.ts:96-107`; `isCacheableRun` |
| "A gate may not sample" (ibid §5) | **PARTIAL** | Enforced in the CLI default, not the worker (`job.ts:96` vs `:172`) |
| "`dryRun:false` is rejected, write path not enabled" (`OPERATOR-GUARD-DRY-RUN` §3) | **FALSE** (stale) | `release/api.ts:157, 202-211` promotes |
| "`requirePlatformOperator`: platform org + role resolved server-side" (`PLATFORM-OPERATOR-DESIGN` §4a) | **VERIFIED** | `release/platform-guard.ts:20-49` |
| "New agents default to orchestrate tools; `publish` never exposed" (`AGENT-ORCHESTRATE-DEMO` §1) | **VERIFIED** | `registry-service.ts:141-144`; `guards.ts:13` |
| "Approve/Reject on drafts, status `draft` not published" (ibid §4) | **PARTIAL** | Generated drafts are draft; patch edits are live |
| "No SSE; worker inside API process; poll 800 ms" (`AGENT-CHAT-OBSERVABILITY`) | **VERIFIED** | `agent/generate`; `worker.ts:46`; client hook |
| "Set up by an agent in a day, run by the owner" (`WHAT-ARE-WE`) | **PARTIAL** | Setup path exists but requires a registered agent, ZITADEL agent client credentials, and an LLM key (`registry-service.ts:205-213`) |

## 5. Top safety gaps

1. **Approval is a label, not a control.** Nothing can be "pending approval": the run is queued immediately (`service.ts:31-46`), side effects land during the run, and `approved` has no consumer. A reviewer who is absent simply never signs off — after the change is already live.
2. **Published layouts are agent-writable.** `patchLayoutDraft` documents "including published layouts" (`patch-layout-draft.ts:35`), bypasses the publish route, and the collab persist path writes the spec with no status check and no audit (`collab/layout-room.ts:166`). The system prompt simultaneously claims "Drafts are not live until publish" (`orchestrate-system.ts:58`).
3. **Delegation widens to the owner's whole footprint.** `agentCanEditDocument` falls back to `onBehalfOf`, so granting an agent one folder is not a boundary; an editor-scoped run skips Keto altogether (`patch-layout-draft.ts:67-79`).
4. **Two tools have no actor check.** `nango_trigger` takes any `integrationId`/`actionName` and calls the org's connected OAuth action (`nango-trigger.ts:17-25`); `readAnalytics` reads the whole org (`read-analytics.ts:16-27`). Both are `auto`, both default-on.
5. **Prompt injection is wide open.** Tenant-controlled layout JSON is spliced into the system prompt (`orchestrate-system.ts:35-37`), `readDocument` returns full `doc.data` (`read-document.ts:73-76`), history is free text, and the model picks tool arguments — including arbitrary document ids and Nango action names. Instruction text in a layout or document is indistinguishable from instructions; no delimiting, no content provenance, no output filtering.
6. **No spend ceiling.** `maxSteps` comes from the request body (`executor.ts:122`), the planner model is env-wide, and tokens are recorded but never budgeted. A loop costs money until the model stops; the only kill switch is a redeploy with `AGENT_ORCHESTRATE_ENABLED=false`.
7. **Revert is partial and invisible.** Reject restores layout specs only (`layout-patch-revert-specs.ts:22`); content field edits persist. The revert calls `layout.update` with no audit (`revert-layout-patch.ts:47-51`), so the audit trail shows the agent's write and not the human's undo.
8. **The draft/apply invariant does not exist.** With no `agent_drafts` and no apply transition, "draft → review → apply → evidence" collapses to "write → status". The same gap makes machine drafts a dead end (`generate-machine-draft.ts` produces a definition, nothing applies it).

## 6. Evidence

- Rig: `packages/server/package.json` (`@mastra/core ^1.57.0`); `domains/agent/mastra/executor.ts:106-343`; `composite-executor.ts:10-16`.
- Prompts: `ai-generation/prompts/orchestrate-system.ts:14-60`; `mastra/orchestrate-prompt.ts:33-42`.
- Model/creds: `mastra/resolve-planner-model.ts:23-84`; `ai-generation/llm-env.ts:2-27`; `providers.ts:43-106`.
- Guards: `mastra/guards.ts:3-44`; `mastra/scope.ts:57-149`.
- Writes: `mastra/tools/patch-layout-draft.ts:32-179`; `update-draft-field.ts:34-126`; `nango-trigger.ts:9-26`; `layout-room.ts:166`.
- Review: `routes/tasks.ts:59-186`; `task-review-guard.ts:1-29`; `revert-layout-patch.ts:24-59`; client `editor/agent/agent-task-review.ts`.
- Identity: `registry-service.ts:189-262`; `auth/guards.ts:98-172`; `auth/deny-unless.ts:6-13`; `auth/deny-unless-document-access.ts:7-46`.
- Gates: `release/api.ts:125-229`; `release/platform-guard.ts:20-49`; `release/verdict.ts:62-128`; `eval/gate.ts:39-73`; `eval/job.ts:55-190`.
- Non-agent: `capabilities/routes.ts:26-80`; `verticals/src/commerce/capabilities.ts:244-294`; `forms/routes.ts:101-190`; `notifications/api.ts:41`; `bootstrap.ts:308-316, 806-881`.

## 7. Open questions

1. **Should `approve` mean "apply"?** Today it is a status only. If yes, the apply transition (and `agent_drafts`) is the missing piece; if no, the button should be labelled "seen".
2. **Is self-approval acceptable?** The task owner is usually the agent owner, and `canReviewAgentTask` allows both — so the recommended reviewer and the delegator are the same person. Is that deliberate for a one-owner business?
3. **Should agents ever touch published layouts?** The RFC says drafts only; the code says "including published". Which is the product?
4. **Who pays for the model?** Platform env key vs tenant BYOK changes both cost and data-residency answers; the fallback order is silent to the owner.
5. **Is MCP a commitment?** It is named as parity with Knock and sold in P1, but nothing exists; the capability registry (idempotent, permissioned) would be the safer base than the agent tools.
6. **What is the eval gate's freshness rule?** A verdict is "last decision", not "within N hours", and the worker will sample in gate mode if asked — worth deciding before a wave rollout.
