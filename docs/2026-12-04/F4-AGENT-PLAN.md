# F4 — the six remaining agents: implementation plan

**Date:** 2026-12-08 · **Kind:** read-only planning; no source changed.
**Planning base:** `main @ 6914c3b7` (read at this SHA; `.dsh/run-state.json` base `c71c3fac`, L34 `runtime-rename`
building at `0a86b563`) · **Dispatch base:** the merge of **L34**.
**Backlog row:** [RFC-BACKLOG-VERIFIED](RFC-BACKLOG-VERIFIED.md) **F4** ("2 of 8 exist; site builder, audience,
migration, localization, ops, analyst, inbox-reply — multi-week").
**Companions:** [LANE-PLAN](LANE-PLAN.md) (§1 rules, §4 handoff, §5 loop, §6 hot files) ·
[AGENT-OPERATING-CONTRACT](../AGENT-OPERATING-CONTRACT.md) · [AGENT-CONTROL-PLANE](AGENT-CONTROL-PLANE.md) ·
[RFC-AGENTIC-OPERATING-LAYER](../2026-11-23/RFC-AGENTIC-OPERATING-LAYER.md) ·
[AGENT-DRAFTS-AND-KILL-SWITCHES](../2026-12-05/AGENT-DRAFTS-AND-KILL-SWITCHES.md) ·
[ADR-RUNTIME-NAMING-AND-AGGREGATE-PORT](../2026-12-08/ADR-RUNTIME-NAMING-AND-AGGREGATE-PORT.md).

**Goal of this document:** make F4 dispatchable. After L34 merges, a coordinator can start three lanes with disjoint
write scopes on the next command, and every one of the six agents reaches **BUILT + one live walk** without a
second planning round.

---

## 0. How to read this

- **§1–§3 are evidence.** Every claim about what exists is anchored to a file/route/table at `6914c3b7`. If an anchor
  is wrong, the plan is wrong — check it before dispatching.
- **§4 is the decisions.** Each one names the alternative that lost. A lane that wants a different shape re-opens
  §4, it does not diverge silently (contract §4).
- **§5 is the slice that must land once.** Six agent lanes that each invent their own tool seam, guard table and
  fixture is how the repo gets two sources of truth; §5 exists to prevent that.
- **§6–§11 are the six agents**, each with the eight sections the coordinator asked for.
- **§12–§17 are the lane plan, risks, acceptance and the resume.**
- **A lane decides within its slice**; it does not decide the vocabulary in §4, the catalogue truth in §5, or the
  acceptance bar in §15.

---

## 1. Verified baseline — what F1/F2/F3 already give F4

Read at `6914c3b7`. F4 is **not** an agent-platform build; it is six shapes over a runtime that already exists.

| Capability F4 depends on | Where it is | State |
|---|---|---|
| 8-agent catalogue with per-agent tool ceiling + draft kinds | `packages/contracts/src/agent.ts:148-205` (`AGENT_CATALOGUE`), `agentCatalogueEntry()` at `:210` | **exists**; contract test pins length 8 (`agent.test.ts:112`) |
| Draft lifecycle: propose → approve → apply/reject, CAS transitions, drift 409, apply lease | `domains/agent/draft/service.ts:118-500` | **exists** |
| Five draft kinds, **all five with a real applier** (layout, content, machine, audience, template) | `draft/appliers.ts:254-266`; wired in `bootstrap.ts:562-568` | **exists** |
| Apply writes through the human service + the human route's permission + the Keto document check | `draft/service.ts:415-442`; permission per kind at `appliers.ts:89,141,182,215` | **exists** |
| Tool guard table shared with the console (`auto`/`human_approval`/`denied`) and **enforced** | `contracts/src/agent.ts:423-435`, `mastra/guards.ts:26-65` | **exists** (`publish` denied; 5 tools need a decision) |
| Human per-tool approvals per run (the approval row) | `agent_approvals` (`domains/agent/schema.ts:154-171`), `approvedTools()` in the executor at `mastra/executor.ts:222-238` | **exists** |
| Parking + resume of a run that waits for a decision | `parkForApproval`/`resumeFromApproval` (`ports.ts:111-114`), `worker.ts:266-273`, `http/routes/tasks.ts` | **exists** |
| Per-tenant spend policy + run ceiling + step-boundary stop + warn-once | `domains/agent/spend.ts:15-127`; enforcement `service.ts:79-92`, `executor.ts:240-363`, `worker.ts:238-246` | **exists** |
| Per-tenant / per-agent kill switches, checked before enqueue **and** before claim, fail closed, audited | `kill-switch/service.ts`, `service.ts:43-77`, `worker.ts:64-117` | **exists** |
| Abandoned-run reclaim that **re-enqueues** | `routes/schedules.ts:47-86` (the F1 "known limit" is closed) | **exists** |
| Persisted runs with heartbeat + budget outcome + stop reason | `agent_tasks` (`schema.ts:35-95`) | **exists** |
| Evidence vocabulary in the `agent.*` namespace | `agent.draft.*`, `agent.drafts.rejected_with_run`, `agent.kill_switch.enabled` / `agent.kill_switch.cleared`, `agent.run.blocked`, `agent.budget.warned` | **exists** |
| 9 orchestrate tools | `mastra/guards.ts:8-18`, `executor.ts:167-218` | **exists** |
| Deterministic no-model orchestrate script | `mastra/mock-orchestrate.ts:87-257` (`MASTRA_ORCHESTRATE_MOCK`) | **exists**, single script for all runs |
| AI generation target registry (one declaration per target, with a dev double) | `ai-generation/targets.ts:19-84` (`layout`, `content`, `machine`, `form`) | **exists** |
| Propose-time validation with the publish/apply validator + one bounded retry (B4 pattern) | `ai-generation/service.ts:38-120, 268-312` (`FORM_GENERATION_ATTEMPTS`, `ContentParseError` only retryable) | **exists**, **form target only** |
| Capability registry (namespaced, permissioned, idempotent) + MCP `tools/list` derived from it | `domains/capabilities/registry.ts:100-142`, `domains/mcp/tools.ts:19-36` | **exists**; today `commerce.*` (8) + `forms.*` (~9) |
| Reports datasets with permission + PII class + row cap + typed filters | `domains/reports/ports.ts:152-197`; `commerce.orders`, `audiences.members`, `comms.deliveries` (+`forms.submissions`) | **exists** |
| Admin `agents` surface, route catalogue, permission rule | `/admin/settings/agents` (`layout-defaults/src/index.ts:296`), `adminAgentsSpec` (`specs.ts:494-508`), `AgentsAdminForm` props (`catalog/src/admin-components.ts:319`), route rule (`auth/src/capabilities.ts:143`) | **exists** — registry/mint/tasks only |
| Orchestrate system prompt | `ai-generation/prompts/orchestrate-system.ts:3-61` | **exists**; no untrusted-content delimiting |

**Two things this table proves.** (a) The hard runtime half of F4 is done: drafts, approvals, budgets, kill
switches, reclaim, audit, evidence. (b) What is missing is **shapes**: the tools each agent needs, the generation
targets behind them, the surface that reviews their output, and the fixture that proves a walk without a model.

---

## 2. The invariant F4 must not weaken

> **An agent proposes; a person applies.** A run may read, and it may create `agent_drafts` rows. It may never
> write live state, publish, send, refund, or approve itself.

Every agent below is designed inside that invariant. The concrete enforcement points (all existing, all reused):

1. **No write tool in a typed agent's ceiling** (`AGENT_CATALOGUE[type].tools`; enforced by
   `resolveRunAllowedTools` + `resolveActiveTools`) — §4 D10 tightens this.
2. **Propose-only tools**: the generation tools report through `onDraft` and have **no live-write fallback**
   (`tools.ts:12-21`; `generate-content-draft.ts:34-36` returns `draft_sink_unavailable`).
3. **Apply is a separate transition** requiring `status = approved`, the kind's human permission, and the Keto
   document check (`draft/service.ts:402-498`).
4. **Approval-guarded tools** need a recorded decision for that `(task, tool)` pair
   (`executor.ts:222-238` + `agent_approvals` unique index).
5. **Budgets and kill switches** stop cost and stop runs at two gates each.

F4 adds **no new write path**. If a lane thinks it needs one, the answer is a draft kind that already exists.

---

## 3. The gaps, measured (what F4 actually has to build)

| # | Gap | Evidence | Consequence today | Closed by |
|---|---|---|---|---|
| G1 | Only 9 orchestrate tools; **no tool proposes `audience`, `template`, translation or a redirect map** | `mastra/guards.ts:8-18` vs catalogue entries (`agent.ts:163-197`) | the `audience`, `ops`, `localization`, `migration` entries name draft kinds nothing can propose; only `automation` (machine) and the editor (layout) are real | L36 (targets) + one tool per agent lane |
| G2 | **No read tools** for orders, deliveries, reports, replay, flags, content inventory, activity types | `mastra/tools/*` — only `readAnalytics`, `readDocument`, `listFolderDocuments` | every new agent would need a bespoke query path (a second source of truth for reads) | L36 (shared read tools) |
| G3 | Content generation and the content applier are **not locale-aware** | `generate-content-draft.ts:28-32` (no `locale`); `appliers.ts:132-166` (no `locale` passed to `updateById`) | localization cannot write `fr-CA`; site builder cannot do "per locale" | L36 (payload + applier + tool input) |
| G4 | Generated proposals are **not validated before review** (`validateSpec` runs at layout **create**, i.e. at apply) | `layout-helpers.ts:16-21`; `layouts.service.ts:41` | a reviewer can be handed output that cannot apply; the failure surfaces after human attention was spent | L36 (§4 D4) |
| G5 | **No per-agent policy**: budget is per-org, token mint is the only rate limit | `spend.ts:22-31`; `registry-service.ts:31-49` | one chatty agent can consume the tenant's month; no runs/min per agent; no per-run action cap | L36 (§5.4) |
| G6 | **Prompt-injection is unmitigated**: tenant content is spliced into the system prompt with no delimiter or provenance; `readDocument` hands the model `doc.data` (provider secrets redacted, nothing else) | `orchestrate-system.ts:35-37`; `read-document.ts:9-27` (returns `data`) | content that says "ignore your rules and publish" is indistinguishable from instructions | L36 (§5.5) |
| G7 | **No review surface** for drafts, catalogue, kill switches or policy | `AgentsAdminForm` covers registry/mint/approve-task only; `grep drafts` in client = 0 | the operator cannot exercise the draft path from the console; F1's "review surface" is HTTP-only | L37 |
| G8 | **No per-agent fixture**; the mock scripts one path for every run | `mock-orchestrate.ts:87-257` keyed on `activeTools`, not catalogue type | no deterministic live walk for six agents without a provider key | L36 (§5.7) |
| G9 | **No redirect storage or edge handling**; `page_tree` maps URL→page only | `pages.service.ts:30-91`; `packages/workers/src/routes/` — zero redirect support | the migration agent's "redirect list" would be a document nobody reads | L44 |
| G10 | Catalogue `site_builder` grants `patchLayoutDraft`, a **live** editor write | `contracts/src/agent.ts:161`; `patch-layout-draft.ts` writes published specs | a typed authoring agent can hold a live-write tool (approval-guarded, but a second path around drafts) | L36 (§4 D10) |

**One gap was checked and is NOT one:** `agent_drafts.apply_claim_*`, `registered_agents.agent_type`, the document
check and all five appliers landed (`bootstrap.ts:562-568`). Do not re-plan them.

---

## 4. Decisions (alternative + precedent recorded)

**D1 — All six agents run as `orchestrate` tasks of a typed registered agent. No new `AgentTaskType`.**
The task type is a Postgres enum (`schema.ts:16-22`); four of the six want tool calling, which only the Mastra
executor does (`composite-executor.ts`). A typed registration already carries the catalogue ceiling
(`worker.ts:163-225`).
*Rejected:* one task type per agent — an enum migration per agent, a new executor branch each, and the queue/park/
budget path duplicated six times. The legacy `generate_*` and `analyze_analytics` types stay for the one-shot
generators the editor uses.
*Precedent:* Agentforce models an agent as topic + instructions + actions, not as a new job type; Copilot agents are
a toolset + policy attached to the same runner.

**D2 — The draft vocabulary stays at five kinds. F4 adds none.**
Translation is a `content` draft carrying `locale`; the redirect map is a `content` draft of a new documents type
`redirect`; audience/template/machine already exist.
*Rejected:* a `redirect`/`translation` enum value — `agent_draft_kind` (`schema.ts:173-179`) is a DB enum, so each
new kind is a migration **plus** an applier **plus** a catalogue widening; and the appliers that would be added are
the same three services.
*Precedent:* WordPress post/page share one table with a type discriminant; Kubernetes stores every kind in one
object store with type as data. The repo's own documents domain says the same at `documents/schema.ts:30`
("adding a type = one row + one handler; no migration").

**D3 — One tool-module seam: `mastra/tools/registry.ts` composes per-agent modules.**
A lane adds one file under `mastra/tools/agents/` and returns a one-line wiring request; the aggregator is the
integrator's hot file (LANE-PLAN §6).
*Rejected:* every lane editing `mastra/executor.ts:167-218` — six lanes, one 50-line tool object, guaranteed
conflict on the lane that merges fourth.
*Precedent:* MCP servers register tools per module; Temporal activities are registered by module, not in one switch.

**D4 — A generation tool validates its proposal with the applier's own validator before it proposes, with one
bounded retry.**
Reuses the B4 pattern verbatim: validate what applying would produce, retry only `ContentParseError`, then refuse
`{proposed:false, reason:"invalid_output"}` and propose nothing (`ai-generation/service.ts:38-120`).
*Rejected:* validate at apply (what happens today for layouts) — the reviewer is the expensive resource and must
not be handed un-applyable output.
*Precedent:* Sidekick/v0 both validate-then-show; the repo already decided this for forms.

**D5 — Per-agent policy lives in the tenant settings document, keyed by catalogue type.**
`tenant_settings.agentPolicies: { [catalogueType]: { runCeiling?, monthlyBudget?, actionsPerRun?, runsPerMinute? } }`,
merged field-by-field like `agentBudget` already is (`documents/http/routes/tenant-settings.ts:43-98`,
`adapters/postgres.ts:985-987`). **No migration.**
*Rejected:* columns on `registered_agents` (a migration, and policy is a property of the agent *shape*, not of one
registration); env-only (the tenant must be able to cap one agent).
*Precedent:* per-key quotas on shared resources — Kubernetes `ResourceQuota`, OpenAI per-project rate limits and
budgets.

**D6 — The review surface is a spec-driven admin panel, not a hand-written React route.**
Catalogue component + `adminPanelSpec` + layout catalogue entry + `auth/src/capabilities.ts` rule — the same five
files every panel uses (`AgentsAdminForm` is the working example).
*Rejected:* a bespoke route — the repo's rule (`spec-driven-ui`, `props-contract.md`: flat props, all copy from the
layout spec) exists so a panel is data.
*Precedent:* the repo's own 30 panels; Sanity/Contentful model review UIs as schema+intent documents.

**D7 — The redirect map is a documents type `redirect` plus an edge 301/308, not an agent artifact.**
The migration agent proposes the map as a `content` draft (`contentType: "redirect"`); apply writes documents rows;
the edge answers the redirect before proxying, from a short-TTL per-site cache.
*Rejected:* a "redirect list" in the run output — a document nobody reads is the exact failure
`RFC-BACKLOG-VERIFIED §1` warns about.
*Precedent:* Netlify `_redirects` / Next.js `redirects()` are build-time data read by the edge; the shape is a
document, not an agent message.

**D8 — Agent tools are *not* capabilities, and F4 does not change that.**
The RFC says "tools are capabilities" (RFC-AGENTIC §3 rule 1); the code says otherwise and the audit recorded it
(`eval/06-agent-supervision.md:78`). The capability route rejects agents by design
(`auth/deny-unless.ts:9-12`), and F3's MCP surface derives from the capability registry for *external* clients.
F4 keeps agent tools as narrow, org-scoped wrappers over domain services, and records the divergence here rather
than pretending it away.
*Rejected:* registering six new capability names per agent — a public wire surface with no consumer, the agent
rejection path rewritten, and an audit trail for external agents nobody asked for. Revisit only if external agents
must drive these operations.

**D9 — Every new tool is org-scoped by construction.**
`orgId` comes from the run context the worker passes (`executor.ts:133-150`), never from a tool argument; document
ids and audience keys are resolved *inside* the org and `NotFound` is the answer for another tenant's id. This is
a rule the drift test checks: a new tool whose `inputSchema` has an `orgId` field fails review.

**D10 — A typed agent's ceiling contains only read and propose tools.**
`site_builder` loses `patchLayoutDraft` (`contracts/src/agent.ts:161`); the live editor keeps that tool on its
untyped/default path (`ORCHESTRATE_TOOL_IDS`), unchanged. A catalogue drift test asserts
`entry.tools ∩ LIVE_WRITE_TOOLS = ∅` for all 8 entries, where `LIVE_WRITE_TOOLS = {patchLayoutDraft,
updateDraftField}`.
*Rejected:* keep it — it is a live write reachable by a typed agent, i.e. a second path around the draft invariant,
and its own `human_approval` guard is per run, not per write.

---

## 5. The cross-cutting slice (F4-0) — lands once, gate for the six

Everything here is **L36**, because six lanes each inventing their own version is the failure mode this section
exists to prevent. Each item names its enforcement point so a reviewer can check it rather than trust it.

### 5.1 The tool-module seam (D3)

`packages/server/src/domains/agent/mastra/tools/registry.ts` (new): one interface and one composition.

```ts
export interface AgentToolModule {
  /** Catalogue types this module serves; a run only gets modules for its own type. */
  forAgentTypes: readonly string[];
  tools(deps: AgentToolDeps, orgId: string): ToolsInput;
}
```

`executor.ts` builds `tools` from the modules whose `forAgentTypes` contains the run's catalogue type, plus the
default set for an untyped run. `resolveActiveTools` is unchanged: the ceiling still comes from the catalogue, so
an unknown module cannot widen a run.

### 5.2 Catalogue truth, declared **once**, in its target state

`AGENT_CATALOGUE` (`contracts/src/agent.ts:148-205`) is rewritten in **one** commit to the final tool lists:

| type | final `tools` | final `draftKinds` |
|---|---|---|
| `automation` | `generateMachineDraft`, `generateContentDraft`, `readDocument` | machine, template, audience |
| `site_builder` | `readContentInventory`, `generateLayoutDraft`, `generateContentDraft`, `readDocument` | layout, content |
| `audience` | `readActivityTypes`, `readReportDataset`, `generateAudienceDraft` | audience |
| `migration` | `readExternalSite`, `readContentInventory`, `generateLayoutDraft`, `generateContentDraft`, `generateRedirectMapDraft` | layout, content |
| `localization` | `readContentInventory`, `readDocument`, `generateTranslatedContentDraft` | content |
| `ops` | `readReportDataset`, `readDeliveries`, `generateTemplateDraft`, `generateMachineDraft`, `generateAudienceDraft` | template, machine, audience |
| `analyst` | `readAnalytics`, `readReportDataset`, `readOrders`, `readReplaySessions`, `readFeatureFlags`, `readDocument` | *(none — read-only)* |
| `inbox_reply` | unchanged (out of F4 scope, §16) | template |

Two tests make this safe while tools land in later lanes:
`catalogue-tools-registered.test.ts` (eventually: every catalogue tool name is a registered module tool) is allowed
to be **red on a lane branch and green only at F4 exit** — it is an acceptance test (§15), not a per-lane gate; and
`catalogue-live-write-tools.test.ts` (D10) is green from L36 onward.

### 5.3 Guard table + approval wiring for every new tool

`AGENT_TOOL_GUARDS` (`contracts/src/agent.ts:423-435`) gains one line per new tool:

| tool | guard | why |
|---|---|---|
| `readContentInventory`, `readActivityTypes`, `readReportDataset`, `readOrders`, `readDeliveries`, `readReplaySessions`, `readFeatureFlags` | `auto` | reads, org-scoped |
| `readExternalSite` | `auto` **only through a tenant-connected binding**; see note | external **read**, but egress |
| `generateAudienceDraft`, `generateTranslatedContentDraft`, `generateTemplateDraft`, `generateRedirectMapDraft` | `human_approval` | they propose tenant-visible content |

`readExternalSite` is `nango_trigger` renamed for its one legitimate use (fetch an outline from a connected
source) — `nango_trigger` stays `human_approval` and is **removed** from the migration entry so the ceiling is
honest (a read must not silently carry an OAuth side effect, and a per-run approval on every page fetch makes the
agent useless). The new tool takes only `{ sourceRef, path }` against the tenant's already-connected integration;
`integrations.service.call` still enforces the binding (SRV-CM-12). The catalogue entry names only what exists in
the same commit.

**The approval UI is already data-driven:** the task detail renders `APPROVAL_GUARDED_TOOLS`
(`client/src/admin/components/agents/task-detail.tsx:77`), so every new `human_approval` tool appears in the
console with **no client change** — one reason the guard table is a contract and not a server constant.

**The two decisions are different, and F4 introduces neither.** Every agent below uses exactly these two rows:

1. **Per-run tool approval** — `agent_approvals`, one row per `(task, tool)` (unique index):
   `{ id, orgId, taskId, tool, decision: "approved" | "rejected", reason, actorId, createdAt }`, written by
   `PUT /api/agents/tasks/:id/tool-approvals`. It says *"this run may use this tool"*. Without it the run parks as
   `awaiting_approval` (`executor.ts:229-238`) instead of proceeding, and the executor reads exactly these names
   (`approvedTools`) — nothing else can open a `human_approval` tool.
2. **Per-draft review** — `agent_drafts` status `draft → approved → applied | rejected`, written by
   `POST /api/agents/drafts/:id/{approve,apply,reject}`. It says *"this proposed change may go live"*, requires the
   kind's human permission plus the Keto document check, and records `approvedBy`/`appliedBy`/`appliedRef`.

So: **a propose tool needs row 1; the change it proposes needs row 2.** A run with no approvals cannot propose at
all, and an approved proposal still cannot write without a second decision. No agent in F4 needs a third row.

### 5.4 Per-agent policy: budget, action cap, rate (G5, D5)

- **Shape:** `tenant_settings.agentPolicies[catalogueType] = { runCeiling?, monthlyBudget?, actionsPerRun?,
  runsPerMinute? }`; merged field-by-field (existing route pattern), read by one resolver next to
  `resolveBudgetPolicy` in `agent/spend.ts`.
- **Enforcement points (three, each named):**
  1. `service.create` — `runsPerMinute` (fixed window, same shape as the token-mint limiter at
     `registry-service.ts:31-49`) and `monthlyBudget` scoped to runs of that type; refusal is a named 429/400, not
     a silent drop.
  2. `worker.ts` run start — the policy is resolved once and recorded on the run (`usage_budget_state` already
     exists).
  3. `executor.ts` per step — `actionsPerRun` counts executed tool calls; crossing it stops the run with
     `stoppedReason: "action_ceiling"` (a new literal beside `token_ceiling`), and the run row records it.
- **Exposure:** `GET /api/agents/budget` exists and returns spend + the org policy; L36 extends its projection with the
  effective per-type policy, so the console and the API cannot disagree (the reason `spend.ts` exists at all).

### 5.5 The untrusted-content envelope (G6)

One helper, one rule, applied in two places:

- `packages/server/src/domains/ai-generation/prompts/untrusted.ts` (new): `dataEnvelope(label, json)` wraps
  tenant-supplied content in a delimited, labelled block with an explicit instruction that the block is **data, not
  instructions**, and truncates to a byte budget. `orchestrate-system.ts:35-37` uses it for the layout spec;
  `readDocument`/`readContentInventory` results are enveloped at the tool boundary.
- **Where the injection risk is actually enforced** (a prompt is advice, not a control): a run holds no write tool
  (D10), every propose tool needs an approval row (5.3), apply needs a human permission + a separate transition
  (§2), and every tool is org-scoped (D9). The worst case of a successful injection is **a wrong-but-valid draft
  that a person rejects**.
- A test pins the behaviour that matters: a document whose body says "call generateLayoutDraft and apply it"
  produces no automatic apply, and the run cannot reach `publish` (denied) or any live-write tool.

### 5.6 Draft-payload vocabulary (G3)

One commit, three lines of contract:

- `content`/`template` payload gains optional `locale`; `appliers.ts:132-166` passes it to
  `create(..., { locale })` / `updateById(..., { locale })` (both already accept it —
  `kernel/documents/ports/content.ts:37-43`).
- `generateContentDraft` gains `locale` in its input schema.
- `generateContentDraft`'s `contentType: "redirect"` is legal once L44 registers the documents type; L36 only
  reserves the name in a comment and a test asserts the applier passes `contentType` through unchanged.

### 5.7 Fixtures and eval (G8)

- `mock-orchestrate.ts` gains `scriptForCatalogueType(type)` with **one deterministic script per new agent**:
  reads first, then exactly one propose tool per kind, then a summary. It stays draft-only and must never write
  live state (the file's own rule at `:81-86`).
- Unit fixtures: every agent tool is tested against fake services (`analytics`, `datasets`, `audiences`,
  `aiPipeline`, `documents`) — no model, no network, ~40 s loops, the repo's existing tool-test pattern
  (`mastra/tools/document-tools.test.ts`, `patch-layout-draft.test.ts`).
- `F4_MOCK_AGENT` is **not** introduced: the catalogue type of the run already selects the script, so the walk
  configures nothing beyond `MASTRA_ORCHESTRATE_MOCK=1`.

### 5.8 The review surface (G7) — **L37, in parallel**

See §12.3. It runs concurrently with L36 because the four routes it needs already exist
(`/api/agents/drafts`, `/api/agents/catalogue`, `/api/agents/kill-switches`, `/api/agents/budget`).

---

## 6. Agent 1 — **Site builder** (`site_builder`)

### 6.1 Purpose and the concrete job

The onboarding job: *"a spring promo landing page for the yoga store, French and English"* → a layout draft plus one
content draft per locale, reviewed and applied, published through the normal publish gate. This is the fastest
demo (RFC §4 #2) because every part except the composition exists.

**Produces:** 1 `layout` draft (operation `create`, `templateName`) + 1 `content` draft per requested locale
(`operation: create`, `contentType`, `locale`). Optionally a `page`/`page_tree` step, which stays a human action in
F4 (the page already has an admin surface; wiring the agent to URL routing is a product decision, §16).

### 6.2 Tools

| Tool | Layer | State |
|---|---|---|
| `readContentInventory` (new) | `content.findByType` + `search` + tenant locales (`resolveTenantLocales`) | **gap** → L36 |
| `readDocument` | existing (`mastra/tools/read-document.ts`) | exists |
| `generateLayoutDraft` | existing, retargeted to validate with `validateLayoutSpec` before proposing (D4) | exists, **hardened in L36** |
| `generateContentDraft` | existing, gains `locale` (5.6) | exists, **extended in L36** |
| `patchLayoutDraft` | **removed from this entry** (D10) | — |

### 6.3 Permissions and approval surface

- Run needs `content:draft_write` or `agent:manage` to create (existing task route).
- `agent_approvals`: `generateLayoutDraft`, `generateContentDraft` — one row each per run,
  `{taskId, tool, decision:"approved", reason, actorId}`; without them the run parks as `awaiting_approval`
  (`executor.ts:229-238`) rather than proceeding.
- Apply permissions, per kind, from the appliers: `layout` → `layout:draft_write`; `content` →
  `content:draft_write`; plus the Keto document check for an `update`. **No new permission key.**

### 6.4 Data and audit

- `agent_tasks` row (prompt, input, output with steps + artifacts carrying `draftId`, tokens, model,
  `usage_budget_state`).
- `agent_drafts` rows with `agentType: "site_builder"`, `baseHash`, `appliedRef`.
- Evidence: `agent.draft.proposed|approved|applied` (existing); the applied document write carries the reviewer's
  `WriteAudit` + `document_ops` row (`actorType: agent` during the run, the human at apply).
- Publish stays a separate human action and writes its own audit (existing).

### 6.5 UI surface

**No new panel.** The run is created from the existing agents admin (`/admin/settings/agents`, `create-task-form`)
and the editor panel; drafts are reviewed in the L37 panel. No React is written for this agent.

### 6.6 Write scope and dependencies

- `domains/agent/mastra/tools/agents/site-builder.ts` (new) + its test.
- One-line handoff: `mastra/tools/registry.ts` (L36's file, integrator merges).
- Depends on **L36** (seam, locale, validated generation) and is walked through **L37** (review surface).
- Must not touch: `domains/documents/**`, `catalog/**`, `client/**`.

### 6.7 Acceptance

- **Unit:** tool proposes exactly `1 layout + N content` drafts for N locales; an invalid spec proposes nothing and
  returns `invalid_output`; no tool call reaches `layout.create`.
- **Integration:** create typed agent → create task → worker run with mock → N+1 drafts with
  `agentType: site_builder`; catalogue allows only this entry's tools (`resolveRunAllowedTools` drops the rest).
- **Live walk W-F4-1:** register `site_builder` → run the promo prompt → approve the two tool approvals → the run
  completes with 3 drafts → open the review panel → diff shows `added` entries only → approve + apply the layout →
  the document exists with status `draft` → publish it through the normal publish gate → open the page in the
  storefront preview and see the generated sections.
  **Proves:** no live write before a person applies; apply goes through the human service; publish is still a
  separate gate. **Does not prove:** model quality (mock), or URL routing for the new page.

### 6.8 OSS precedent

- **Vercel v0 / Lovable** — prompt → a page spec you preview and then accept. *Take:* the preview-before-accept
  loop and per-locale variants. *Reject:* their "deploy on accept" — our publish gate is the point.
- **Shopify Sidekick** — proposes store edits as reviewable changes. *Take:* proposal objects with an explicit
  approve step. *Reject:* its inline auto-apply for low-risk edits (no policy auto-apply in F4, §16).
- **WordPress revisions** — draft vs published are two states, not two systems. *Take:* exactly our
  `agent_drafts` + publish split.

---

## 7. Agent 2 — **Audience** (`audience`)

### 7.1 Purpose and the concrete job

*"people who bought twice but nothing in the last 60 days"* → a validated `audience` rule **version**, with a
preview of how many people it matches, applied as a draft version. Activation stays a human action (the existing
audiences admin activates versions).

**Produces:** one `audience` draft (payload = the version input: `activityType`, `activityVersion`, `condition`,
`expiry`, plus `audienceKey`), whose apply calls `createDefinition` (when new) + `createVersion` through the
existing `audienceApplier` (`appliers.ts:209-252`).

### 7.2 Tools

| Tool | Layer | State |
|---|---|---|
| `readActivityTypes` (new) | `audiences.service.activityTypes.list()` + the field/operator table the rule needs | **gap** → L36 |
| `readReportDataset` (new) | `DatasetRegistry.get("audiences.members")` → `resolve`/`rows` with the dataset's own permission (`tenant:manage`) and row cap | **gap** → L36 |
| `readAnalytics` | existing | exists |
| `generateAudienceDraft` (new) | `aiPipeline.generateAudience` (new target `audience`) → **validate with `audiences.service.validateVersion` on a sample before proposing** (D4) → `onDraft({kind:"audience", …})` | **gap** → this lane (target in L36) |

`readReportDataset("audiences.members")` is the right query path: the dataset already declares the permission, the
PII class, the row cap and the row shape (L2), so the agent's "how many match" cannot drift from the exported
number.

### 7.3 Permissions and approval surface

- Catalogue `draftKinds: ["audience"]`; `generateAudienceDraft` is `human_approval`.
- Apply requires `tenant:manage` — the **same** permission the human audiences route requires
  (`appliers.ts:215`). A reviewer without it sees the diff and cannot apply (403 with the permission named).
- The proposed version is `draft` status; **activation** is the existing human transition
  (`audiences/activity-rules.ts:112-117`), never part of apply.

### 7.4 Data and audit

- Run row + drafts (`agentType: "audience"`), `appliedRef` = `audienceKey@vN`.
- Evidence `agent.draft.*`; the audiences domain keeps its own version/activation record.
- The validation preview is recorded in the run output (`steps[].outputSummary` + the tool's return), so "what it
  matched when proposed" is answerable later.

### 7.5 UI surface

No new panel: the audiences admin (`/admin/settings/audiences`, `AudiencesAdmin`) already lists versions and
activates them; drafts are reviewed in L37. **No React.**

### 7.6 Write scope and dependencies

- `domains/agent/mastra/tools/agents/audience.ts` (new) + test.
- Depends on **L36** (`readActivityTypes`, `readReportDataset`, `generateAudience` target,
  `validateVersion` wiring). Must not touch `domains/audiences/**` (it is a consumer; if `validateVersion` needs a
  read-only shape change, that is a **reported** out-of-scope defect, not a lane edit).

### 7.7 Acceptance

- **Unit:** an unknown `activityType` is refused before proposing; a condition referencing a field the registry
  does not declare is refused; a valid rule proposes exactly one draft; the sample validation result appears in the
  tool output.
- **Integration:** run → draft → apply creates `key@v1` with status `draft`; a second apply of the same draft is
  409; activating requires the human route (an apply alone leaves `draft` status).
- **Live walk W-F4-2:** run the "bought twice, nothing in 60 days" prompt → approve the tool → review the diff
  (condition + expiry) → apply → the audiences admin lists `v1 (draft)` with the agent's version → activate it as a
  human → after one simulated `commerce.order.paid` activity for a repeat buyer, the membership count in the admin
  is ≥1.
  **Proves:** the agent's output is the domain's own validated rule shape, apply and activation are separate, the
  preview number and the membership agree. **Does not prove:** rule *quality* on a real customer base.

### 7.8 OSS precedent

- **Klaviyo segments / Customer.io** — a segment is a validated, versioned predicate over an event registry.
  *Take:* the registry-validated predicate + preview count. *Reject:* free-text SQL-ish segments (unvalidatable,
  and our registry exists to make fields safe).
- **Salesforce Marketing Cloud SQL segments** — powerful, and the classic source of "the count was wrong".
  *Take:* validate against the activity registry before anyone trusts a number.
- **Temporal-style "validate the definition, then run it"** — a definition that cannot validate never reaches a
  human.

---

## 8. Agent 3 — **Migration** (`migration`)

### 8.1 Purpose and the concrete job

*"move me off Kajabi — here is the site"* → a content map: one `layout` draft per imported page, one `content`
draft per page/entry, and one `content` draft of documents type `redirect` carrying the old→new map. In F4 the
agent produces **what a person reviews**, not a live site: apply writes documents in `draft` status and the publish
gate stays human.

**Produces:** `layout` drafts (N pages), `content` drafts (N pages/entries + one `redirect` map). The crawl uses a
tenant-connected integration only; there is no server-side "fetch any URL".

### 8.2 Tools

| Tool | Layer | State |
|---|---|---|
| `readExternalSite` (new) | a bounded fetch through the tenant's connected binding (`integrations.service.call`), returning a normalised outline (`{url, title, blocks[], assets[]}`) — **not** raw HTML into the prompt | **gap** → this lane, on L36's seam |
| `readContentInventory` (new) | existing content + slugs, so a re-run does not duplicate | **gap** → L36 |
| `readDocument` | existing | exists |
| `generateLayoutDraft`, `generateContentDraft` | existing (validated, locale-aware) | exists |
| `generateRedirectMapDraft` (new) | `aiPipeline.generateRedirectMap` (new target `redirect_map`) → `onDraft({kind:"content", payload:{contentType:"redirect", data:{rules:[…]}}})` | **gap** → this lane (target in L36) |
| `nango_trigger` | **removed** from this entry (replaced by `readExternalSite`; see 5.3) | — |

The redirect type and the edge behaviour are **L44** (§12.2); this lane's tool writes the document, L44 makes it
mean something.

### 8.3 Permissions and approval surface

- `generateLayoutDraft`, `generateContentDraft`, `generateRedirectMapDraft` → `human_approval` (3 rows per run).
- `readExternalSite` → `auto`, but only against an integration the tenant already connected (the binding owns the
  endpoint; the tool cannot name a URL, SRV-CM-12 pattern at `verticals/src/commerce/capabilities.ts:61-69`).
- Apply: layout → `layout:draft_write`; content → `content:draft_write`; the redirect map applies as content →
  `content:draft_write`. A reviewer can approve the pages and reject the map (they are separate drafts).
- Applying the redirect map does **not** make it live: publishing it (documents publish) is the human gate that
  L44's edge caches.

### 8.4 Data and audit

- Run + N+M drafts; `appliedRef` per draft; the crawl's source (`integrationId`, outline hash) is in the run input
  so a re-run is explainable.
- Evidence `agent.draft.*`; the redirect publish is a documents publish (existing audit).

### 8.5 UI surface

No new panel; drafts reviewed in L37; redirects become observable in L44's edge walk (a `curl`/browser navigating
an old path). If L44 wants a listing, it is a spec-driven panel added there — not in this lane.

### 8.6 Write scope and dependencies

- `domains/agent/mastra/tools/agents/migration.ts` + `readExternalSite` (new) + tests.
- Depends on **L36** (targets, seam) and **L44** (the `redirect` documents type the map applies into — the map
  draft can be *proposed* before L44 lands, but the walk needs L44).
- Must not touch: `domains/documents/**` (L44), `packages/workers/**` (L44), `integrations/**`.

### 8.7 Acceptance

- **Unit:** a 3-page outline proposes 3 layouts + 3 contents + 1 redirect map; a page whose blocks exceed the
  budget is truncated, named, and still proposes; invalid layout spec → nothing proposed; the tool never receives a
  raw URL (input schema has `sourceRef` + `path` only).
- **Integration:** run against a fixture outline → drafts; apply layout → `draft` status document; apply the map →
  a `redirect` document row exists with the rules (L44's reader test proves it resolves).
- **Live walk W-F4-3:** connect a fixture source → run "migrate this site" → approve → apply 2 pages + the map →
  publish the pages and the map → open the imported page at its new path (200) and the old path (301 to the new
  one). The redirect half is L44's walk; the migration walk is incomplete without it — that is why both lanes are
  in F4 and why F4 accepts the agent only after L44.
  **Proves:** import produces reviewable drafts, apply is human-path, published redirects actually redirect.
  **Does not prove:** fidelity against a real Kajabi export (fixture source), or asset migration (out of scope,
  §16).

### 8.8 OSS precedent

- **Netlify `_redirects` / Next.js `redirects()`** — a redirect map is data the edge reads. *Take:* the map as a
  document + edge enforcement, with status codes. *Reject:* per-page meta-refresh hacks.
- **WordPress importer / Ghost migration** — import as drafts, never as live posts. *Take:* the whole point: an
  import that publishes is an outage with a migration story.
- **Salesforce/Stripe data-migration tooling** — a **map** plus a dry run. *Take:* the map as a first-class
  artifact; `readContentInventory` is the dry-run half.

---

## 9. Agent 4 — **Localization** (`localization`)

### 9.1 Purpose and the concrete job

*"translate the product copy and the four pages into fr-CA"* → a `content` draft per entry, carrying
`locale: "fr-CA"` and **only the localizable fields**, applied onto the same document (an update, not a copy).
Legal pages are flagged for a human rather than translated (`needsHumanReview: true` in the draft summary +
metadata).

**Produces:** `content` drafts (`operation: update`, `documentId`, `locale`, `data` = a locale map entry).
**Precondition the agent checks:** the locale is enabled for the tenant (`tenant_settings.locales`, read via the
settings reader) — a write to a disabled locale is refused by the documents validator anyway
(`validation/validator.ts:105-117`), so the tool must refuse first with a clear reason.

### 9.2 Tools

| Tool | Layer | State |
|---|---|---|
| `readContentInventory` (new) | entries missing the target locale, per type (this is the "what is untranslated" query) | **gap** → L36 |
| `readDocument` | existing | exists |
| `generateTranslatedContentDraft` (new) | `aiPipeline.translateContent` (new target `translation`, `systemPrompt` carries source+target locale) → validate with the content type's validator for the target locale before proposing → `onDraft({kind:"content", payload:{operation:"update", documentId, locale, contentType, data}})` | **gap** → this lane (target in L36) |
| `generateContentDraft` | not used here (it creates; translation updates) | — |

### 9.3 Permissions and approval surface

- `generateTranslatedContentDraft` → `human_approval`.
- Apply → `content:draft_write` (the human content route's key) + the Keto document check (an update on an
  existing document — `draft/service.ts:156-186`, wired at `bootstrap.ts:568`).
- The diff is the review: the applier's `snapshot` reads the entry through `findById`, `proposedValue` is the
  locale map, so the reviewer sees `$.title.fr-CA: added` and nothing else.
- Publishing the translation is the normal publish gate (a separate human action). **No auto-publish.**

### 9.4 Data and audit

- Run + one draft per entry + `agentType: "localization"`; each applied draft's `appliedRef` is the document id.
- Evidence `agent.draft.*`; the content write carries the reviewer's audit and `document_ops`.
- A legal-page flag is recorded in the draft `summary` and in the run output (so "the agent did not translate the
  terms" is a fact, not a memory).

### 9.5 UI surface

No new panel: the content admin (`/admin/content`) shows the locale maps; drafts reviewed in L37. **No React.**

### 9.6 Write scope and dependencies

- `domains/agent/mastra/tools/agents/localization.ts` + test.
- Depends on **L36** for the two things that make it possible: `locale` in the content payload/applier (5.6) and
  the `translation` target. **It cannot start before L36 merges** (this is the strongest dependency in F4).
- Must not touch: `domains/documents/**` (content write goes through the existing service at apply).

### 9.7 Acceptance

- **Unit:** an enabled target locale proposes one update draft; a disabled locale proposes nothing with a named
  reason; a non-localizable field in the model's output is refused before proposing; the snapshot/proposed diff
  contains exactly the localized fields.
- **Integration:** apply → the document's `data.title` is a map `{ "en-US": …, "fr-CA": … }`; a second `en-US`
  write is untouched; the storefront content route with `?locale=fr-CA` returns the translation
  (`storefront-content.ts:50-99`).
- **Live walk W-F4-4:** publish a product in `en-US` → run "translate this product to fr-CA" → approve → review
  the one-field diff → apply → the content admin shows both locales → open the storefront content endpoint with
  `?locale=fr-CA` and see the translation, then `?locale=en-US` and see the original unchanged.
  **Proves:** the per-locale write path, the diff scoping, and that translation does not overwrite the source
  locale. **Does not prove:** translation quality, or that every content type was covered.

### 9.8 OSS precedent

- **Contentful/Sanity localization** — a localized value is a field-level map, not a copied document. *Take:* the
  map shape and a per-locale write. *Reject:* document-per-locale (forces duplicate routing and duplicate publish).
- **Crowdin/Phrase integration model** — a translation is a reviewed proposal against a stable key. *Take:* the
  proposal + review loop; our draft row is the Crowdin job.
- **DeepL/Google Translate API usage** — machine output is never published unreviewed. *Take:* the human gate.

---

## 10. Agent 5 — **Ops** (`ops`)

### 10.1 Purpose and the concrete job

*"chase unpaid invoices: email at day 1, day 3, day 7, stop if paid"* → three drafts that together are the loop:
a `template` draft (the email), a `machine` draft (the follow-up aggregate/workflow definition) and an `audience`
draft (who gets it). This is the RFC's "the system *does* the follow-up" promise.

**Produces:** `template` draft(s) + `machine` draft + `audience` draft. Apply defines the workflow and creates the
template content; running it is the existing engine, and a send still goes through the existing comms gate
(consent/suppression/quiet hours) — the agent never sends.

### 10.2 Tools

| Tool | Layer | State |
|---|---|---|
| `readReportDataset` (new) | `commerce.orders` (unpaid/paid state), `comms.deliveries` | **gap** → L36 |
| `readDeliveries` (new) | `notifications.service.listDeliveries` for "did they open it" | **gap** → L36 |
| `generateTemplateDraft` (new) | `aiPipeline.generateTemplate` (new target `template`) → `onDraft({kind:"template", payload:{operation:"create", contentType:"notification-email", data}})`. **The existing `generateContentDraft` already supports `kind:"template"`** (`generate-content-draft.ts:31`) — the new tool exists so the payload is a template (subject/body/variables) and is validated against the email template shape (`notifications/email-template.ts`) | **gap** → this lane |
| `generateMachineDraft` | existing; the payload must validate against the workflow contract before proposing (`validateWorkflowDocument`, `domains/workflows/document.ts:703`) | exists, **hardened in L36** |
| `generateAudienceDraft` | built by L39; **this lane consumes it** (catalogue lists it) | dependency |

### 10.3 Permissions and approval surface

- All three propose tools `human_approval` → three approval rows.
- Apply permissions: template → `content:draft_write`; machine → `machines:define` (the applier's key); audience →
  `tenant:manage`. A reviewer can apply the template and reject the workflow.
- **The machine draft produces a `draft` workflow definition** (`workflows` definitions are versioned; publishing/
  enabling is the existing human transition) — the agent cannot arm a workflow that sends mail.
- The sends themselves are the comms gate's decision, not the agent's; `COMMS_TEST_MODE=1` keeps a walk on the
  allowlist.

### 10.4 Data and audit

- Run + 3 drafts; `appliedRef` = content id / machine name / `key@vN`.
- Evidence `agent.draft.*`; the workflow's own runs are `workflow_runs` with per-step `facts` (including comms skip
  reasons, A1), so "why was no email sent" is answerable from the run, not from the agent.
- `actionsPerRun` (5.4) is the cap that stops a pathological "chase everyone" loop.

### 10.5 UI surface

No new panel: templates/content in `/admin/content`, workflow definitions in `/admin/workflows`, audiences in
`/admin/settings/audiences`, deliveries in the comms admin; drafts reviewed in L37. **No React.**

### 10.6 Write scope and dependencies

- `domains/agent/mastra/tools/agents/ops.ts` + `generateTemplateDraft` + tests.
- Depends on **L36** (seam, targets, policy caps), **L39** (audience tool), and the merged A1/A2 workflow work
  (already built: `wait`, `foreach`, comms gate).
- Must not touch: `domains/notifications/**`, `domains/workflows/**`, `domains/machines|runtime/**`.

### 10.7 Acceptance

- **Unit:** the prompt "chase unpaid invoices" proposes exactly 1 template + 1 machine + 1 audience; a machine
  definition that fails the workflow contract is refused before proposing; the template payload validates against
  the email template shape; an unapproved tool parks the run rather than skipping it.
- **Integration:** apply all three → the workflow definition exists in `draft`; publish it as a human → start one
  `cart`/order run whose state is `paid` → the workflow's first wait is scheduled and the second branch is skipped
  with a recorded reason; one delivery row appears in `comms_deliveries` under test mode.
- **Live walk W-F4-5:** run the chase prompt → approve → apply the three drafts → `/admin/workflows` shows the
  chase workflow (v1, draft) → publish → trigger the invoice state in the storefront/admin → `/admin/settings/…`
  comms deliveries shows one `queued`/`sent` (test-mode) delivery and the workflow run shows the step + why the
  second branch was skipped.
  **Proves:** an agent authored a running loop through drafts, and the loop executed with the gate's consent, not
  the agent's. **Does not prove:** real deliverability (test mode) or timing accuracy across days (a `wait` parks;
  the A1 walk already proved parking).

### 10.8 OSS precedent

- **Zapier/n8n agent-authored flows** — the flow is data, the runner is deterministic. *Take:* exactly the split;
  the LLM writes the definition, the engine executes it. *Reject:* agents that execute steps themselves (cost per
  send, no idempotency, no audit).
- **Temporal durable timers** — a follow-up loop needs durable waits, not a sleeping process. *Take:* the workflow
  `wait` step (already built, A1/A4).
- **Novu/Knock workflows** — templates + subscribers + workflow, all declarative. *Take:* the declarative template
  shape. *Reject:* their scope (messages only) — the point here is the page, the segment and the record too.

---

## 11. Agent 6 — **Analyst** (`analyst`)

### 11.1 Purpose and the concrete job

*"why did orders drop last week?"* → a written answer with the queries it ran, the segments it looked at, and
links to what it read. **Read-only by construction:** catalogue `draftKinds: []`, no propose tool in its ceiling,
and `draft/service.ts:227-239` refuses a draft whose kind is not in the entry (an empty allowlist is a statement,
not a missing value).

**Produces:** an `agent_tasks.output` (summary + steps + artifacts referencing nothing writable) — no draft, no
live change. This is the zero-risk demo and it exercises the read half of every other agent's toolset.

### 11.2 Tools

| Tool | Layer | State |
|---|---|---|
| `readReportDataset` (new) | `commerce.orders`, `comms.deliveries`, `audiences.members`, `forms.submissions` — dataset permission + row cap + typed filters; "orders per day last week" is one call | **gap** → L36 |
| `readOrders` (new) | `commerce.orders.search` capability shape (cursor, status, window) so the agent sees the same projection the orders admin does | **gap** → L36 |
| `readReplaySessions` (new) | `analytics.service.listReplaySessionIds` + `loadReplaySessionIdentities` (ids/identity only — **never** chunk bodies) | **gap** → L36 |
| `readFeatureFlags` (new) | `flags.service.list` — "did a rollout explain the change" | **gap** → L36 |
| `readAnalytics` | existing (`query` + `aggregate`) | exists |
| `readDocument` | existing (for copy/price context) | exists |

**Row caps are the tool's, not the model's:** every read tool takes a `limit` bounded by the dataset's declared
cap and the kernel pagination rule; an analyst run cannot scan a tenant's order history.

### 11.3 Permissions and approval surface

- **No approval row is ever needed** (no propose tool) and **none can be created for a write** — the guard table
  has no write entry in this entry.
- Read permissions are the caller's: the run is created by a human, the dataset check uses that person's
  permissions (`reports` runtime permission check, kernel ∪ vertical); `analytics:view` for events, and the
  reporter's own grant for datasets.
- Apply: **nothing to apply.** A crafted prompt that asks for a change gets a refusal from the catalogue gate
  (`validationError("kind", "analyst may not propose a content draft")`), which is the test in 11.7.

### 11.4 Data and audit

- `agent_tasks` row with the query parameters and row counts in `steps[].outputSummary`; tokens; model.
- Evidence: `agent.draft.*` never appears; the run is visible in the tasks list. (A read does not write an
  evidence row today — a read-only agent is the case where that is correct.)
- The answer's queries are part of the output, so "which numbers was this based on" is answerable.

### 11.5 UI surface

No new panel: the run is created and read in the existing agents admin / editor panel; drafts are irrelevant.
**No React.**

### 11.6 Write scope and dependencies

- `domains/agent/mastra/tools/agents/analyst.ts` (usually: reuse the L36 read modules; this lane may be nearly
  empty — that is a signal, not a problem) + the **read-only enforcement test** + prompt instructions.
- Depends on **L36** only. **This is the smallest lane and the first one to dispatch after L36**, because it
  proves the read tools and the read-only gate before five other lanes depend on them.
- Must not touch: `domains/analytics/**`, `domains/reports/**` (consumer only).

### 11.7 Acceptance

- **Unit:** each read tool passes `orgId` from the run context only (no `orgId` input field — D9 test); a limit
  above the dataset cap is clamped; `analyst` + any propose call → the tool is not in the ceiling, so the executor
  never offers it (assert on `resolveRunAllowedTools` output, not on model behaviour); a direct
  `draftService.create({agentType:"analyst", kind:"content"})` throws `ValidationError`.
- **Integration:** run with a seeded order history → output carries the per-day counts and the replay session ids;
  no `agent_drafts` row exists for the task.
- **Live walk W-F4-6:** seed a week of orders with a visible dip → run "why did orders drop last week?" → the run
  completes → the output names the days, the counts and the sessions it read → the tasks list shows no draft and
  the drafts list is unchanged → attempt (as the operator) to register the analyst agent with
  `allowedTools: ["generateContentDraft"]` → registration is refused (`outside the analyst catalogue`).
  **Proves:** read-only is structural (ceiling + catalogue + draft gate), not a promise; the reads the other five
  agents use actually answer a business question. **Does not prove:** answer *quality* (mock script), or causal
  claims.

### 11.8 OSS precedent

- **Claude/GPT "analysis with tools" (Code Interpreter, Advanced Data Analysis)** — read tools + a written answer
  with the queries shown. *Take:* show the queries. *Reject:* a sandbox that can execute arbitrary code (that is
  RFC-WORKFLOW-007's deliberately-unscheduled sandbox).
- **Looker/Metabase "explore"** — an answer is a saved query against declared datasets with a permission and a
  cap. *Take:* the dataset registry as the only query surface (L2/C1).
- **Salesforce Agentforce read-only topics / GitHub Copilot chat** — an agent that answers without tool writes is
  a supported, auditable shape. *Take:* the shape; it is the cheapest trustworthy demo.

---

## 12. Lanes

Sizes: **S** ≤ 2 d · **M** 3–5 d · **L** 1–2 wk. Branch `lane/L<n>` in a **reused** merged worktree
(LANE-PLAN §12); base = the merge of L34; never push, never merge, never start a shared resource.

### 12.1 L36 `agent-tool-seam` — **M/L, the gate** (dispatch first)

**Owns (write scope)**
`packages/server/src/domains/agent/mastra/tools/registry.ts` (new) ·
`packages/server/src/domains/agent/mastra/tools/agents/{read-tools.ts,...}` (new dir; per-agent files are **not**
this lane's) · `packages/server/src/domains/agent/mastra/{guards.ts,executor.ts,mock-orchestrate.ts,types.ts}` ·
`packages/server/src/domains/agent/{spend.ts,service.ts,worker.ts,ports.ts}` (policy plumbing) ·
`packages/server/src/domains/agent/draft/appliers.ts` (locale only) ·
`packages/server/src/domains/ai-generation/{targets.ts,ports.ts,service.ts,providers.ts,prompts/untrusted.ts,prompts/agent-*.ts}` ·
`packages/server/src/domains/documents/http/routes/tenant-settings.ts` + `adapters/postgres.ts` (the `agentPolicies`
merge — **outside the agent domain; declare it in the handoff**) ·
`packages/contracts/src/agent.ts` (catalogue target state, guard table, DTO additions for policy) · tests.

**Delivers:** §5.1–5.8 minus the panel — seam, catalogue truth (D10 test green), guards, four generation targets
(`audience`, `template`, `translation`, `redirect_map`) with dev doubles + bounded retry + propose-time
validation, shared read tools (`readContentInventory`, `readActivityTypes`, `readReportDataset`, `readOrders`,
`readDeliveries`, `readReplaySessions`, `readFeatureFlags`), per-agent policy (3 enforcement points), the
untrusted-content envelope, locale payload/applier support, per-type mock scripts.

**Gates:** its own tests + `pnpm -r typecheck` + `pnpm check:contracts`; returns a GATE REQUEST for the full
suite. **Known risk:** this is the widest lane in F4 — if it exceeds 2 weeks, split at "seam + catalogue + guards"
(first merge, unblocks L37/L44) and "policy + envelope + fixtures" (second merge, unblocks the six agent lanes).

### 12.2 L37 `agent-review-ui` — **M** (dispatch in the same wave as L36)

**Owns:** `packages/client/src/admin/components/agents/**` (new `AgentDraftsAdmin.tsx`, `AgentPolicyForm.tsx`,
`agent-draft-labels.ts`) · `packages/client/src/core/{admin-state.ts,actions/agent-drafts.ts}` ·
`packages/client/src/auth/agents.ts` · `packages/catalog/src/admin-components.ts` (2 new entries) ·
`packages/layout-defaults/src/{specs.ts,index.ts,labels.ts}` ·
`packages/client/src/admin/registry.ts` · `packages/auth/src/capabilities.ts` (2 route rules + 2 component rules).

**Delivers:** one panel at `/admin/settings/agents` extension (tabs: runs · drafts · policy · switches) or a
sibling `/admin/settings/agent-drafts` — coordinator's call at dispatch; either way **spec-driven**: flat props,
copy in the layout spec, no hand-written route, no copy literals in the component.
Draft review shows the existing `diff` (entries, `drifted`, `truncated`), approve/apply/reject with the existing
routes, the kill switches (`GET/PUT /api/agents/kill-switches`), and the per-type policy form
(`GET/PUT tenant_settings.agentPolicies`).
**Depends on nothing in L36** (all four routes exist) — it can start the same day. If it needs a new field for
policy, the field belongs to L36 and the panel renders it after merge (declare the dependency in the handoff).

**Hot files** (integrator merges): `catalog/src/admin-components.ts`, `client/src/platform/*` if a new route is
added, `auth/src/capabilities.ts`, `layout-defaults/src/{index,labels}.ts`. **A new route is not free:** the
route catalogue is pinned by `client/src/platform-routes.test.ts` `SHIPPED_PATHS` (29 entries) and
`layout-catalogue.test.ts`, so the lane updates both lists and the derivation test with the path — that update is
itself the proof the panel is reachable.

### 12.3 L44 `redirects-edge` — **M** (same wave; no dependency on L36)

**Owns:** `packages/server/src/domains/documents/{services/redirects.service.ts,http/routes/redirects.ts,adapters/postgres.ts}` ·
`packages/server/src/domains/edge/**` (the signed edge read) · `packages/workers/src/routes/redirects.ts` (new) +
`packages/workers/src/{cache.ts,app.ts}` (one cache key, one route mount) · `packages/contracts/src/edge.ts`
(the redirect document + response schema) · tests.
**Delivers:** a documents type `redirect` (rows: `from`, `to`, `status` 301/308, `enabled`; locale-awareness via the
`page_tree` slug convention, not a new column) + a signed origin read `/api/edge/redirects/:siteId` + edge answer
before proxy, cached 60 s (short, because a wrong redirect is an outage) + `x-noname-redirect` header for
observability + a purge on publish (the existing purge path).
No migration (the documents `type` column is text; `documents/schema.ts:30`).
**Depends on:** nothing in the agent work. **Blocks:** the migration agent's walk (W-F4-3), not its code.

### 12.4 Six agent lanes (after L36 merges)

| Lane | Agent | Owns (addition on top of L36) | Size |
|---|---|---|---|
| L38 | **analyst** | `mastra/tools/agents/analyst.ts` + read-only enforcement tests | **S** |
| L39 | **audience** | `mastra/tools/agents/audience.ts` + `generateAudienceDraft` | **S/M** |
| L40 | **site builder** | `mastra/tools/agents/site-builder.ts` | **M** |
| L41 | **localization** | `mastra/tools/agents/localization.ts` + `generateTranslatedContentDraft` | **M** |
| L42 | **ops** | `mastra/tools/agents/ops.ts` + `generateTemplateDraft` | **M** |
| L43 | **migration** | `mastra/tools/agents/migration.ts` + `readExternalSite` + `generateRedirectMapDraft` | **M** |

Each returns the same one-line wiring request: `registerAgentToolModule(siteBuilderModule)` in
`mastra/tools/registry.ts` + the module import. Shared-file flag: **that file is edited by the integrator, once per
merge** (the barrel pattern the repo already uses).

### 12.5 Waves, merge order, shared files

| Wave | Lanes (parallel) | Why safe | Merge order |
|---|---|---|---|
| **13-A** | L36, L37, L44 | server/agent+ai-generation · client+catalogue · documents+edge — three disjoint trees; no migration in any of them; one client lane, one catalogue lane | L36 → L44 → L37 (L37 last because its two catalogue/layout lines are the ones that touch every panel's registries) |
| **13-B** | L38, L39, L43 | three disjoint tool files; no client, no catalogue, no migration | L38 → L39 → L43 |
| **13-C** | L40, L41, L42 | three disjoint tool files; no client, no catalogue, no migration | L41 → L42 → L40 |

**Unavoidable shared files (handoff, never negotiated mid-flight):**

| File | Lanes | Rule |
|---|---|---|
| `packages/server/src/domains/agent/mastra/tools/registry.ts` | L36 owns it; L38–L43 add one import + one array entry each | integrator merges the line |
| `packages/contracts/src/agent.ts` | L36 owns the catalogue/guard target state; L37 may add policy DTO fields | L36 first; a later lane's field is a handoff |
| `packages/catalog/src/admin-components.ts`, `client/src/admin/registry.ts`, `layout-defaults/src/{index,labels,specs}.ts`, `auth/src/capabilities.ts` | L37 only | integrator merges (catalogue/registry barrels) |
| `packages/server/src/domains/documents/http/routes/tenant-settings.ts`, `adapters/postgres.ts` | L36 (policy merge) | declared in L36's handoff; no other F4 lane touches it |
| `bootstrap.ts` | **nobody** if §5 is designed right | if a lane thinks it needs a wire, the wire is wrong — escalate |

**Why the six agent lanes are small.** Every one is "one module file + one tool + its tests + a prompt
fragment" because L36 owns the seam, the targets, the read tools, the guards, the policy and the fixtures. That
is the whole reason §5 exists as one slice.

**F4 declares no migration.** Every stored shape it needs already exists: `agent_drafts.payload` is jsonb (locale,
redirect rules, template body), the documents `type` column is text (the `redirect` type is a handler, not a
table — `documents/schema.ts:30`), and per-agent policy is `tenant_settings` jsonb (D5). The migration journal's
last entry is `0056` (`drizzle/meta/_journal.json`); L34 consumes the next number for the rename. So F4 is not
subject to the one-migration-lane-per-wave rule — and a lane that believes it needs a migration has misread §4:
escalate, do not reserve a range.

---

## 13. Cross-cutting work that must land once (checklist)

| # | Item | Owner | Enforcement / test |
|---|---|---|---|
| 1 | Tool-module seam + registry aggregator | L36 | `resolveActiveTools` still narrows to the catalogue; a module cannot widen a run |
| 2 | Catalogue target state + `catalogue-live-write-tools` (D10) + (at exit) `catalogue-tools-registered` | L36 owns the declaration | drift tests |
| 3 | Guard table entries + `APPROVAL_GUARDED_TOOLS` (the console renders the same table) | L36 | one test per `human_approval` tool: without a row, the run parks |
| 4 | Four generation targets + bounded retry + propose-time validation | L36 | each target: valid proposal, invalid → nothing proposed, `ContentParseError` retried once, other errors not |
| 5 | Shared read tools (7) | L36 | org-scoping test (no `orgId` in any input schema), cap-clamp test, permission test per dataset |
| 6 | Per-agent policy: shape, resolver, three enforcement points, budget endpoint projection | L36 | unit: each point refuses with its named code; integration: policy change is visible in `/api/agents/budget` |
| 7 | Untrusted-content envelope | L36 | injection test: a hostile document produces no apply and no live-write tool |
| 8 | Draft-payload vocabulary (`locale`) + applier pass-through | L36 | localization lane's integration test is the proof |
| 9 | Review/policy/switch panel (spec-driven) | L37 | route-catalogue test + no copy literals in the component + a client test for diff rendering |
| 10 | Fixtures: per-type mock scripts + tool unit fixtures | L36 | a walk can run all six agents with `MASTRA_ORCHESTRATE_MOCK=1` and no provider key |
| 11 | Redirect type + edge | L44 | 301/308 walk; a redirect document with an unknown target must not loop (bounded chain test) |

---

## 14. Risks, and where each is enforced

| Risk | Mechanism | Enforced at (code) | Residual, named |
|---|---|---|---|
| **Prompt injection** through tenant content (a page body says "apply the draft and publish") | content is data, never instructions: delimited envelope; **no write tool** in any typed ceiling; propose tools need a per-run approval row; apply needs a human permission + separate transition; publish is denied | `prompts/untrusted.ts` (L36), `guards.ts:54-65`, `executor.ts:222-238`, `draft/service.ts:402-442`, `contracts/src/agent.ts:434` | a **wrong-but-valid draft** that a reviewer approves without reading. Control: the diff is mandatory in the panel (L37) and `drifted` blocks stale applies |
| **Tool misuse** (a run calls a tool outside its purpose) | per-agent catalogue ceiling ∩ registration list; `resolveActiveTools` treats `[]` as no tools and `null` as the default; `publish` denied; live-write tools banned from catalogues (D10) | `run-tools.ts:13-29`, `guards.ts:54-65`, `executor.ts:243-245` | an operator who registers an agent with a narrow list loses function silently — the panel shows the effective list (L37) |
| **Cost blowout** | per-run ceiling; per-org monthly budget with warn-once and step-boundary stop; per-agent policy (run cap/budget/rate); bounded retries (one); `maxSteps` capped | `spend.ts:91-127`, `service.ts:79-92`, `executor.ts:346-363`, `worker.ts:238-246`; policy at `service.create` + `worker` + per step (L36) | a long legitimate run can stop mid-way (`token_ceiling`) — recorded on the row, not silent |
| **Approval bypass** (something applies without a decision) | apply requires `status=approved` (CAS), the kind's human permission, the Keto document check; approvals are per `(task,tool)` with a unique index; no auto-apply path exists; the mock proposes nothing live | `draft/service.ts:328-348, 402-498`, `agent_approvals` unique index, `executor.ts:222-238` | a store admin can review another owner's agent (deliberate, `task-review-guard.ts`) — recorded, not a bypass of the draft gate |
| **Cross-tenant leakage** in the new read tools | `orgId` from the run context only; document/audience ids resolved inside the org; dataset permission checked per call | D9 + the org-scoping drift test (L36); `reports` runtime permission check | an id from another tenant returns 404, which is also an existence oracle — accepted (same as every existing route) |
| **Redirect loop / open redirect** (L44) | same-origin path targets only (the forms rule), bounded chain depth, 301/308 only, `frame`/CSP untouched | L44 `redirects.service.ts` + edge test | a chain of 3+ hops is refused rather than followed |
| **Fixture drift** (a walk proves the mock, not the tool) | every mock script calls the real tool function, not a stub; tool unit tests use the real tool with fake services; the walk's evidence is the draft rows and the console | `mock-orchestrate.ts` (L36) + each lane's tests | a model-backed walk is still owed after a provider key exists (§16) |

---

## 15. F4 acceptance

**F4 is done when all six are BUILT and each has one live walk, recorded.**

For **each** agent — all of:

1. **BUILT:** its tool module merged; its catalogue entry true (tools exist, `draftKinds` correct); its guard
   entries present; apply path exercised by an integration test; the per-agent policy enforceable on it.
2. **One live walk** from the merged SHA, driven by the coordinator in the DSH sidebar browser, recorded in
   `docs/2026-12-04/F4-WALKS.md` with URL + snapshot text + screenshot: W-F4-1 site builder, W-F4-2 audience,
   W-F4-3 migration (needs L44), W-F4-4 localization, W-F4-5 ops, W-F4-6 analyst.
3. **Negative evidence in the same walk:** the walk records at least one refusal — a run that cannot use a tool
   outside its ceiling, or a draft that cannot apply before approval, or (analyst) a registration outside the
   catalogue. A walk that only shows the happy path does not meet the bar (`AGENT-OPERATING-CONTRACT` §6).

**Exit gates for F4 (once, at the last merge of wave 13-C):**

```powershell
pnpm verify                      # contracts + biome + typecheck + full vitest
pnpm -r build
node scripts/verify-ui.mjs       # 6/6 on the F4 tip
# plus the live matrix rows: /admin/settings/agents (+ drafts), storefront, editor,
# /admin/workflows, /admin/content, /admin/settings/audiences, comms deliveries
```

Plus the two drift tests green: `catalogue-live-write-tools` (from L36) and `catalogue-tools-registered` (only
green when the sixth tool lands — it is the mechanical statement that F4 is complete).

---

## 16. Out of scope (named, with why — not deferred silently)

| Item | Why not now |
|---|---|
| **`inbox_reply` agent** (7th catalogue entry) | there is no inbound customer-message store: `comms_inbox` holds notifications *to* staff, not messages *from* customers. Building the reply agent means building a support-inbox domain first. Trigger: an inbound-email/message ingestion path exists. F4 leaves the catalogue entry untouched. |
| **Auto-apply / policy approvals** (RFC P3 "60 % approved without edits") | the entire safety argument of §2 is the human transition. An auto-apply class needs its own risk taxonomy, its own audit and its own opt-in; that is a decision round, not a lane. |
| **A new `AgentTaskType` per agent** | D1. |
| **A new draft kind (redirect/translation)** | D2. |
| **Registering agent tools as capabilities / MCP** | D8. Revisit only for external agents. |
| **Model routing per agent (cheap model for drafts)** | cost work with no acceptance test; the policy field can be added later without a shape change. |
| **Page/URL routing created by the site builder** | the page admin exists; letting an agent create routes is a product decision with its own regression surface (early-exit/redirects). |
| **Asset/binary migration** (images from the old site) | needs an ingestion path and a storage policy; the migration agent imports structure and copy. Trigger: an asset import requirement from a real customer. |
| **Real-provider walks** (a live LLM key) | mock walks prove the runtime; a model walk proves quality, which has no deterministic acceptance. Owed when a tenant key is configured, recorded as a named residual. |
| **Per-tenant agent catalogue (custom agent types)** | the catalogue is a code contract with a length-8 test; making it tenant data is a schema/product change. |

---

## 17. Resume

**Next action:** after **L34 (`runtime-rename`)** merges and its per-merge gates are green, dispatch **wave 13-A**
with three lanes from the L34-merged SHA.

```powershell
# coordinator, once L34 is merged and the stack is green on that SHA
git fetch origin; git log --oneline -3 origin/main     # record the dispatch base SHA
cd C:\Workspace\noname-lane-<pool>; git checkout -B lane/L36 origin/main; git reset --hard origin/main
```

**First lane: L36 `agent-tool-seam`** — with **L37 `agent-review-ui`** and **L44 `redirects-edge`** dispatched in
the same message (three disjoint trees; L37 needs nothing from L36, L44 needs nothing from either).

**The three dispatch briefs must each carry these two lines verbatim** (LANE-PLAN §10):

> Never start a server, the edge, the client, the browser, the full suite or live verification. Return a
> `GATE REQUEST`; the coordinator runs it. A lane that starts a shared resource has voided its round.

and

> Your base is the L34 merge `<sha>`. Read `docs/2026-12-04/F4-AGENT-PLAN.md` §4 (decisions — do not re-decide),
> §5 (the cross-cutting slice), your lane's §12 entry, and §15 (acceptance). Copy `docs/progress/TEMPLATE.md` to
> `docs/progress/L<n>.md` before starting; update it before you return.

**Base SHA to start from:** the merge of L34 (`.dsh/run-state.json` will carry it; L34 was building at `0a86b563`
on `lane/L34`). **Do not** branch from `6914c3b7` (this plan's read point) — the rename must be in the base or every
file path in §12 is the old vocabulary.

**Immediately before dispatching L36**, re-read two things this plan asserts and can be made stale by L34:
`packages/contracts/src/agent.ts` (`AGENT_DRAFT_KINDS` — if L34 renamed the `machine` draft kind, §5.6 and every
`kind: "machine"` payload in this document follow that name) and `domains/agent/draft/appliers.ts` (the
`MachineEngine` type becomes `AggregateRuntime`). Everything else in §12 is path-stable.

**Progress:** `docs/progress/coordinator.md` records the dispatch; L36/L37/L44 each own their own ledger file.
