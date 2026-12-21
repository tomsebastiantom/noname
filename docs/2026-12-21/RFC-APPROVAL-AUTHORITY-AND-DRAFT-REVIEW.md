# RFC: Authority ceiling, effect-bound approvals, and grouped draft review

**Status:** Accepted for implementation (owner direction 2026-12-21)
**Date:** 2026-12-21
**Supersedes:** the guard/approval boundary in the AR-C1/C2/D1 implementation and the
per-tool pre-generation approval flow
**Related:** `AGENTIC-RUNTIME-BUILD-PLAN.md`, `AR-A1-RUN-TREE-CONTRACT.md`,
`AR-B1-CAPABILITY-CONTEXT-CONTRACT.md`, `AR-D1`/`AR-T1` walk docs, `AR-C2-NATIVE-LOOP-CONTRACT.md`

## 1. Decision summary

1. **Proposals are not effects.** `generate*Draft` tools (layout, content, translation, state
   machine, audience, template, redirect map) become `auto`. The run must produce drafts without
   stopping for per-tool approval.
2. **The human review of the generated draft is the consent for applying it.** `agent_drafts`
   approve/apply remains; apply requires the draft-kind permission and is attributed to the human
   reviewer, never to the agent.
3. **Only real effects are approval-gated:** external side effects (`nango_trigger`), live writes
   (`patchLayoutDraft`, `updateDraftField`), anything that sends/publishes. `publish` stays denied
   for agents.
4. **Approval is per concrete call, after the model chose its arguments.** Remove the pre-model
   "blocked tools" park. A guarded tool call pauses with its real provider `toolCallId`, canonical
   `argsHash`, and parsed arguments; a run-start allowlist is not an approval of any future call.
5. **One park produces one approval request with items.** Approve all / reject all / per-item
   decisions are applied in one operation; when the request is fully decided one CAS resumes the
   task. No N-request race and no duplicate resume.
6. **Approval is a gate, not authority.** `runAuthority` comes only from the actor who started the
   run: actor permissions ∩ agent catalogue ∩ channel/exposure ∩ parent/workflow grant ∩ runtime
   policy. A reviewer's permission, a blanket approval, or an admin action never widens the run.
   To do something the starter cannot do, a person with that permission must act as themselves
   (start the run, or apply the draft through the human apply route).
7. **UI:** show what the user can authorize before starting; review draft proposals as a grouped
   review card with permission-aware Approve/Apply; route missing-permission cases to a reviewer
   queue; show grouped effect-approval cards only for genuinely guarded actions.

## 2. Problem and evidence

Current code (`packages/contracts/src/agent.ts`, `AGENT_TOOL_GUARDS`) marks every proposal tool
`human_approval` and `APPROVAL_GUARDED_TOOLS` includes the `generate*Draft` family. The native
executor parks **before the model call** when the requested allowlist contains guarded tools, and
the tool-approvals route records one row per `(task, tool)`. The live walk on 2026-12-20/21 proved
the consequence:

- One human request — "Build a landing page for a yoga studio" — parked the site_builder task for
  `generateLayoutDraft` and `generateContentDraft` **before any draft existed**, needing two
  separate approval PUTs. Localization similarly parked for `generateTranslatedContentDraft`.
- The reviewer gate (`canReviewAgentTask`) is `AGENT_MANAGE` or the registered agent's owner, for
  any tool; there is no per-kind/layout reviewer. A workflow child has no registered agent, so
  only `AGENT_MANAGE` can approve it.
- The approval row is per `(task, tool)`, with no `toolCallId` or `argsHash`; the decision is not
  bound to the concrete proposed action.
- Because the UI/API is one tool per PUT, a multi-tool park has multiple independent approval
  requests and resumes; a concurrent distinct-tool decision can leave one approval row without its
  trace span.
- The generated draft is reviewed/applied again through `agent_drafts` approve/apply — a double
  gate.

The result is safer than under-gating but wrong for the product: the user is asked to approve the
agent's **method** before seeing the output, instead of approving the **concrete effect** after
reviewing it.

## 3. Goals and non-goals

### Goals

- Enforce one authority ceiling everywhere a tool is offered or dispatched.
- Remove pre-generation approval for proposal tools.
- Make effect approvals per-call, grouped, batch-decidable, idempotent and bound to concrete args.
- Give users a grouped draft review/apply experience with explicit permission handling and a
  path for "another person must review/apply this."
- Record truthful trace spans and audit rows: approvals only where an effect actually needed one.
- Keep server, client, contracts, golden eval and live walk in one reviewed delivery (two
  sequential lanes: backend/API then UI).

### Non-goals

- No new policy engine/service (OPA/Cedar/etc.) in this change; policy stays in the existing tool
  guard/authority modules.
- No per-tool admin roles, no quorum approvals, no auto-apply, no auto-publish.
- No change to the native loop, Mastra removal, workflow engine, trace store or external MCP
  grant model beyond the approval points below.
- No production compatibility mode. The repo is dev-only; the only transitional piece is a thin
  route wrapper so the client stays green between the two lanes (section 10).

## 4. Core invariants

These are binding on every implementation and test.

**I1 — Authority ceiling.** For a run started by actor `U`:
```text
runCeiling = authority(U at start: current membership/permissions/ACLs)
           ∩ agentCatalogue(type)
           ∩ channel/exposure (internal / mcp / http)
           ∩ parent/workflow delegation grant
           ∩ runtimePolicy(models, budgets, quotas)
```
The ceiling is used both when offering tools to the model and at dispatch. A live permission
loss/revocation only narrows (rechecked on dispatch).

**I2 — No approval widening.** `approvalDecision` is an AND gate. Approver permissions never enter
`actorGrant`, `effective_caps`, `run_refs`, budgets or tool dispatch. An admin approving a tool the
starter lacks must not let the run execute it; the tool should not be offered/authorized for that
run in the first place.

**I3 — Proposal auto, effect guarded.** Reads and `generate*Draft` proposals are auto within I1.
Live writes, external effects and send/publish are guarded; `publish` is denied for agents.
The owner's initial request authorizes proposals up to their own ceiling; the draft apply is the
human decision.

**I4 — Approval subject is a concrete call.** Approval is requested after the model selects a
guarded tool and provides arguments; the request item stores the provider `toolCallId`, a
canonical `argsHash` and a bounded args preview. A decision cannot be reused for a different
call/args. No pre-model allowlist park; no synthetic pre-model `toolCallId`.

**I5 — One request per park, one resume.** All guarded calls in one batch form one
`approval_request` with items. Decisions are recorded item-by-item (approve all/reject all or
subset) in one transaction; when the request is fully decided one CAS resumes the task. Duplicate
or late decisions are idempotent/no-op and emit no duplicate spans.

**I6 — Draft review is a human apply action.** Drafts are generated inside I1. Applying a draft
requires the reviewer to satisfy the review gate and the draft-kind human permission; audit
attributes the apply to the reviewer. A reviewer cannot use apply to expand the agent's authority.

**I7 — No ambient identities.** Workflow children inherit the starter's permissions and narrow
further; scheduled/owner runs are capped by the owner's current authority; external MCP
connections remain self-scoped and default-deny. Service/admin automation needing broader power
is a distinct audited actor, not "the agent with admin".

**I8 — Trace is observational.** One approval span per decided item with the item's actual UUID,
real `toolCallId`, decision, duration and parent run/step context; a request may have a parent
group span. Trace failures never block decisions, resumes or applies.

## 5. Tool policy

Replace the static two-way guard use with an effect classification (the existing `AGENT_TOOL_GUARDS`
table can carry the class, extended with a callable policy where needed):

| Effect class | Examples | Execution policy |
|---|---|---|
| `read` | `readContentInventory`, `readDocument`, `readOrders`, `readReportDataset`, `readAnalytics` | auto |
| `propose` | `generateLayoutDraft`, `generateContentDraft`, `generateTranslatedContentDraft`, `generateStateMachineDraft`, `generateAudienceDraft`, `generateTemplateDraft`, `generateRedirectMapDraft` | auto (inert drafts; review at apply) |
| `external_effect` | `nango_trigger` | approval per concrete call |
| `live_write` | `patchLayoutDraft`, `updateDraftField` | approval per concrete call |
| `publish_send` | `publish`, send/publish operations | denied for agents (human route only) |
| `draft_apply` | `POST /api/agents/drafts/:id/apply` / batch apply | human review + draft-kind permission; not an agent tool |

A callable policy **may** narrow further (e.g. live write auto on a draft target, approval on a
published target), but must fail closed when args cannot be safely inspected. The policy sees
`(tool, parsedArgs, runContext)` and returns `auto | approval | deny`. It never widens I1.

Remove the pre-model `blockedApprovalTools(...)` park path for allowlists. Guarded tools remain
offered within the ceiling; the loop pauses only when the model actually calls one.

## 6. Approval model and data model

### 6.1 Tables (new migration `0020_agent_approval_requests.sql`)

- `agent_approval_requests`
  - `id uuid pk`, `org_id text`, `task_id uuid`, `run_id uuid` (task id for agent runs; child run
    id for workflow children), `status`: `pending | partially_decided | resolved | cancelled | expired`,
    `created_at`, `resolved_at`, `expires_at` (nullable), `trace_id`/`span_id` (nullable trace
    carrier for the request span), `created_by` (actor id).
- `agent_approval_items`
  - `id uuid pk`, `request_id uuid fk`, `org_id`, `task_id`, `tool text`, `tool_call_id text`,
    `args_hash text`, `args_preview jsonb` (redacted, bounded), `effect text`
    (`external_effect | live_write`), `decision`: `pending | approved | rejected | expired`,
    `decided_by text`, `decided_at timestamptz`, `reason text` (nullable), `created_at`.
  - Unique `(request_id, tool_call_id)`; index `(org_id, task_id, request_id)`.
- Migrate old `agent_approvals` rows as legacy one-item requests (`tool_call_id = 'legacy:' || id`,
  nullable args hash/preview) so history is not lost, then drop the old `(task_id, tool)` unique
  model from new writes. Implementation may keep the old table read-only during the migration if
  the copy is simpler; no dual-write. All new approval writes use the request/item tables.
- No new table for drafts: use `agent_drafts` and add run-level review routing/queue metadata
  (`agent_review_requests`: `id`, `org_id`, `run_id`, `requested_by`, `requested_at`,
  `status: open | resolved`, `note`; or an equivalent existing draft/notification seam). The
  implementation may reuse the existing notification/event seam for "drafts ready" and "review
  requested"; the queue is a read over open requests/drafts, permission-filtered.

### 6.2 Lifecycle

1. Loop executes an auto/propose call normally.
2. On a guarded effect call (after argument validation), the loop emits an `approval_required`
   stop with the batch of pending effect calls. Executor stores one `approval_request` + items
   (tool, `toolCallId`, `argsHash`, bounded preview, effect) and parks the task
   `running → awaiting_approval` in one CAS. The request is one row; items are children.
3. Reviewer decisions: record item decisions in one transaction. `pending` until every item is
   decided (`approved` or `rejected`), then request `resolved`, task CAS back to `pending`,
   enqueue once. Rejection is returned to the model as a typed approval rejection for that call;
   approved items execute. Partial decisions remain visible and do not resume until complete.
4. Timeout/cancel: request becomes `expired`/`cancelled`; items not decided are denied; no fabricated
   approval IDs/spans; existing timeout/cancel typed outcomes preserved.
5. Duplicate/late/conflicting decisions are idempotent or rejected with 409; no second span/resume.

No per-tool UI approval for proposals; no pre-model approval. The `agent_approvals` route/list is
replaced by request/item read/decision APIs (transitional wrapper in section 10).

## 7. Authorization of approvers and apply

- **Review gate:** existing `canReviewAgentDraft/Task` — `AGENT_MANAGE` or the registered agent's
  owner for agent tasks/drafts. Workflow children (no registered agent) have no owner: only
  `AGENT_MANAGE`.
- **Effect permission:** guarded live-write/external calls should be offered only within the
  starter's I1 ceiling. If the starter lacks the effect permission, the tool is not offered and no
  approval request exists; the effect cannot be performed by an approval. A higher-privileged
  person who wants the effect starts their own run as themselves (or performs the human route).
- **Effect approver:** a reviewer satisfying the review gate may approve an effect call; where a
  specific effect permission exists, it must also hold it. The approval never grants execution
  authority beyond I1.
- **Draft apply:** the reviewer must satisfy the review gate **and** the draft-kind permission
  (`draftService.permissionFor` / `requireHumanPermission`). Apply is audited to the reviewer,
  with task/run/draft provenance. This is how a "different person" can apply a draft prepared
  within another user's run: they use their own permission as themselves.
- **Request review:** a starter or reviewer can request review of a draft set; eligible reviewers
  are derived from the same gates/permissions; no assignment/quorum is implied. The request does
  not change run authority.

## 8. API contract

All routes are under `/api/agents`, use existing auth/session/edge actor rules and existing DTO
validation/contracts. Exact field names may be finalized in the contracts package, but these
shapes are binding for the client and tests.

### 8.1 Authority summary

`GET /api/agents/authority?agentType=site_builder`

```json
{
  "agentType": "site_builder",
  "actor": { "userId": "..." },
  "allowedTools": ["readContentInventory", "generateLayoutDraft", "generateContentDraft", "readDocument"],
  "canPropose": true,
  "canApply": { "layout": true, "content": true },
  "cannot": [
    { "kind": "layout", "reason": "requires layout publish permission" }
  ]
}
```

The response is computed server-side from I1 and the draft-kind permissions; the client must not
infer authority from role names or a hidden tool list. If the agent has no tool inside the actor
ceiling, `allowedTools` reflects that and the start action is disabled with a reason.

### 8.2 Pending effect approvals

`GET /api/agents/tasks/:id/approval-requests` returns:

```json
{
  "requests": [{
    "id": "uuid", "status": "pending", "createdAt": "...", "expiresAt": "...",
    "items": [{
      "id": "uuid", "tool": "nango_trigger", "toolCallId": "call_provider_...",
      "argsHash": "sha256:...", "argsPreview": { "...": "..." },
      "effect": "external_effect", "decision": "pending",
      "canDecide": true
    }],
    "canDecide": true
  }]
}
```

`canDecide` is projected per viewer from the review gate and effect permission; buttons for
other viewers are disabled, not hidden silently.

`POST /api/agents/tasks/:id/approval-requests/:requestId/decisions`

```json
{ "decisions": [{ "itemId": "uuid", "decision": "approved", "reason": null }] }
```

Also accepts `approveAll`/`rejectAll` only when the viewer may decide every pending item; the
server rejects partial authority (403) rather than silently skipping. Response returns the updated
request plus `resumed: true|false`; when fully decided, one CAS resumes and enqueues. Replays are
idempotent. Errors: 403 no permission, 404 unknown request/task, 409 resolved/conflicting/lost CAS.

### 8.3 Draft review and apply

`GET /api/agents/runs/:runId/review` returns the grouped draft set:

```json
{
  "run": { "id": "uuid", "status": "completed" },
  "drafts": [{
    "id": "uuid", "kind": "layout", "operation": "create",
    "status": "draft", "validated": true,
    "canApprove": true, "canApply": true,
    "applyPermission": "layout publish"
  }],
  "canApplyAll": true,
  "review": { "requested": false }
}
```

Use existing preview/diff fields where available; never expose raw tool names as the primary
label. A draft is presented as layout/content proposal with target/locale/title.

`POST /api/agents/runs/:runId/drafts/apply` body `{ "draftIds": ["uuid", ...] }`:

- Checks review gate and per-kind permission **before** applying any draft; if one is not
  permitted, returns 403 and applies none (the UI sends only permitted IDs).
- Applies selected drafts through the existing human draft services/appliers, each audited to the
  reviewer; returns per-draft result and errors. No agent session is used for execution.
- Existing per-draft approve/apply routes remain the underlying primitives (and for single-draft
  flows); `approve` is a review decision, `apply` is the human write.

`POST /api/agents/runs/:runId/request-review` body `{ "draftIds": [...], "note": "..." }` creates an
open review request for the run/draft set and notifies eligible reviewers. `GET /api/agents/reviews`
returns the queue filtered by the viewer's review/apply gates (no raw data leakage across orgs).

### 8.4 What is removed/deprecated

- No `PUT /tool-approvals` usage in the new UI; the route becomes a thin transitional wrapper to
  the request/item API only while the two lanes are landing (section 10), then removed.
- No pre-model `blockedApprovalTools` park; no synthetic `toolCallId` markers.
- `agent_approvals` old `(task, tool)` unique model is replaced by request/items.

## 9. UI specification

### 9.0 Entry point: main dashboard + a dedicated agent workspace

The primary creation path must not be buried under Agent settings. Add a **Create with AI**
launcher card at the top of the main admin dashboard (`/admin`, above "What needs attention"):

- Shows the authority line for the selected agent/workflow ("Running as you · can read + propose
  drafts · cannot publish") and a one-click quick action **Build a landing page** (the
  `site_builder` prompt pre-filled, editable). The start button is disabled with the server reason
  when the user lacks the proposal ceiling.
- A **Drafts to review** link/badge next to it when the user has drafts or review requests; the
  badge count is permission-filtered.
- The launcher opens a dedicated route **`/admin/agents/create`** (name may be finalized by the UI
  lane, but it must be a real deep-link route in the admin manifest, not only dashboard-local
  state), and starting a run navigates to **`/admin/agents/runs/:runId`** — the agent workspace
  with the run timeline, effect approval cards, draft review/apply and request-review state.
- The existing `/admin/settings/agents` stays the inventory/policy surface and
  `/admin/settings/agents/review` stays the review queue (linked from the dashboard/launcher), not
  the only way to start a build.
- The visual editor right-panel chat remains **contextual editing of the current page**; it is not
  the "build a new landing page" creation entry. Workflow templates (e.g. the two-agent
  site_builder → localization chain) can appear as additional launcher cards on `/admin` that
  start the published workflow with the same authority summary.
- If a user has no runnable agent/workflow, the launcher renders a disabled explanation (which
  permission is missing) rather than an empty card; a reviewer without start permission still gets
  the review-queue link.

### 9.1 Start (user asks "Build a landing page")

- Prompt/composer unchanged; add a compact **authority line** from 8.1:
  `Running as: editor@… · can read + propose layout/content drafts · cannot publish`.
- Start button enabled only if the actor can use the agent's read/propose path; disabled with the
  server reason otherwise.
- Optional workflow mode labels: **Generate drafts** (default) and **Generate + request review**
  (same ceiling; creates drafts and opens a review request; never applies).
- No per-tool checkboxes, no "approve all tools", no hidden authority; the user can only narrow
  (the agent/catalogue/ceiling is the maximum).

### 9.2 During the run

- No approval stop for `generate*Draft`; timeline shows draft creation.
- If an effect call is guarded, show one grouped **Effect approval** card with request ID, each
  item's human label/target/args preview, per-item decision, Approve all/Reject all, and the
  reviewer permission gate. One decision applies to the whole group; one resume.
- If the viewer cannot decide, buttons are disabled with "Requires <permission> — request review";
  no "approve on behalf" that widens the run.

### 9.3 Drafts ready for review

- Grouped by run, one card per draft (layout/content/translation/etc.), with preview/diff,
  locale/target, validation state and status.
- Actions per draft: **Approve & apply** (when both review and apply permission), **Approve only**,
  **Reject**; bulk **Approve all & apply** only for drafts the viewer can apply. If a kind is not
  permitted, show the disabled action and "Request review".
- Show the authority line: `You can apply: Layout ✓ Content ✗ (needs Content publish)`.
- Request review opens/sets a queue item; status becomes "Awaiting review by someone with
  <permission>". The original starter can still see the drafts and cannot force apply.
- Notifications: "Drafts ready for review" (starter) and "Review requested" (eligible reviewers);
  no "approval needed" notification for proposal generation.

### 9.4 Reviewer queue

- Queue lists open review requests/draft sets for the org, filtered by the viewer's review/apply
  permissions; shows requester, run, draft kinds and which actions the viewer can take.
- A reviewer with `AGENT_MANAGE` but no draft-kind permission can review/comment, but apply is
  disabled and the queue shows who needs to act. `AGENT_MANAGE` or owner alone never applies
  without the kind permission.
- No per-tool admin UI; no layout-only role is invented (layout/content permissions already come
  from the existing human permission keys used by the apply route).

### 9.5 States to test

1. Starter with propose + apply permissions: start → drafts → one grouped review → Approve all &
   apply → applied; no effect approval.
2. Starter with propose only: start → drafts → review read-only → Request review; no apply.
3. Reviewer with content permission but no layout: content applies; layout disabled/needs reviewer.
4. Admin with `AGENT_MANAGE` but no content/layout permission: can see/review, cannot apply; cannot
   widen the run; can route to an eligible reviewer.
5. User without proposal permission: start disabled with server reason; no run created.
6. Guarded effect: one grouped card; approve all resumes once; reject returns model-visible
   denial; no authority widening; trace has real call IDs.
7. Historical draft approve/apply (single) still works and is attributed to the human.
8. Multi-tool proposal run: no approval park at all; only the draft review card.

## 10. Delivery, compatibility, and lane split

Dev-only; no feature flag or dual authority model. Two sequential lanes:

- **AR-AA1 — backend/API/contracts (lane L79):** guard reclassification, remove pre-model park,
  request/item schema + migration, authority ceiling enforcement/audit, request/decision API,
  draft review/apply/request-review API, trace spans with real toolCallId/argsHash, tests,
  contracts. Keep a thin `PUT /tool-approvals` translation wrapper to the new request model (one
  tool per call, same response shape) so the existing client/tests stay green until the UI lane
  lands; the wrapper never restores proposal approvals or a second authority path.
- **AR-AA2 — UI (lane L80, after AA1 merge):** authority summary, draft review/apply/request
  review, grouped effect approval card, reviewer queue, permission-aware states; remove old
  per-tool approval actions/UI and the transitional wrapper; update client tests and browser walk.
- **Coordinator:** merge gates, live walk with admin + restricted reviewer, trace/ClickHouse check,
  acceptance matrix update.

Intermediate compatibility is not a product mode: the old endpoint is a temporary adapter to the
same request/item tables and retires in AA2. Do not add flags or second semantics.

## 11. Trace, audit, and evals

- Approval span: one per decided approval item, `approvalId` = item UUID, `toolCallId` = actual
  provider call ID, decision approved/rejected/expired, real park→decision timing, parent = the
  task/run trace; request may carry a group span. No synthetic pre-model markers in the normal
  flow because there is no pre-model park. Timeouts without a decision row produce no fabricated
  approval span; record the boundary.
- Audit: approval decisions include approver, request/item, tool, argsHash; draft apply includes
  reviewer, draft/run provenance, kind permission; no reviewer permission is written into run
  authority or budget.
- Golden eval: reclassify proposal tools means `site-builder.approval-required` and any
  generate-draft approval cases must be recast to a real effect (e.g. `nango_trigger` or a live
  write) or to draft review; bump suite version (likely `1.3.0`) and update fixture/live walks.
  Fixture happy path must produce drafts without approval stops; live golden should pass the same
  golden cases at a bounded token cap.
- Acceptance walk: use a starter with permission and a restricted reviewer; verify draft review,
  apply permission, request review, effect group approval, one resume, and trace/ClickHouse
  spans. Also verify a user lacking authority cannot start or apply, and an admin cannot approve
  execution beyond the starter's ceiling.

## 12. Work breakdown and backlog

| Row | Scope | Owner/deps | Status |
|---|---|---|---|
| RFC-AA | This document + backlog/lane plan | coordinator | Accepted |
| AR-AA1 | Backend: guards/effects, authority ceiling, request/item migration, APIs, trace, draft review/apply/request-review, tests/contracts | lane L79; depends RFC | OPEN |
| AR-AA2 | UI: start authority, grouped draft review/apply/request review, effect approval card, reviewer queue, permission-aware states, remove old per-tool UI | lane L80; depends AR-AA1 | OPEN |
| W-AA | Coordinator live walk (admin + restricted reviewer, effect approval, trace) + closure | coordinator after merges | OPEN |

Implementation constraints: no Mastra; no new policy service; no per-tool admin; no approval
widening; no pre-generation proposal approval; keep bootstrap ≤985; no Evidence/release-eval
coupling; full gates and live walk by coordinator only.

## 13. Open questions / resolved decisions

- **Resolved:** approval is per concrete effect call, now bound to provider `toolCallId` + args
  hash; proposals auto; draft review is human apply; reviewer permissions never widen the run.
- **Resolved:** a separate person may approve/apply as themselves; the starter cannot delegate
  authority they lack. Apply needs the draft-kind permission; review alone does not apply.
- **Resolved:** one request per park with items and one CAS resume; no quorum, no per-tool admin.
- **Open for implementation:** exact review-queue notification mechanism (reuse notifications
  service vs a small event), and whether the draft review read endpoint extends an existing
  draft-list route or adds `/runs/:id/review`; both are contract choices for AR-AA1, not policy
  choices.
- **Open for implementation:** whether a live-write effect approval also needs a specific
  permission in addition to `AGENT_MANAGE`; default to the declared effect permission if present,
  otherwise the review gate, with I1 ceiling still controlling execution.

## 14. References

- OpenAI Agents SDK HITL: per-call `needs_approval`, run-wide interruptions, partial approval,
  sticky decisions, fail-closed on uninspectable args — <https://openai.github.io/openai-agents-python/human_in_the_loop/>
- LangGraph interrupts: `interrupt()` at the effect node, durable checkpoint, `Command(resume)`,
  multiple interrupts — <https://docs.langchain.com/oss/javascript/langgraph/interrupts>
- Vercel AI SDK HITL recipe: `needsApproval` between tool call and execution — <https://github.com/vercel/ai/blob/9528712c/content/cookbook/01-next/75-human-in-the-loop.mdx?plain=1>
- Mastra HITL placement: approve where the risk lives; multiple approval prompts are costly; if
  approval depends on workflow state before anything ran, revisit the design — <https://mastra.ai/blog/hitl-where-to-put-approval-in-agents-and-workflows>
