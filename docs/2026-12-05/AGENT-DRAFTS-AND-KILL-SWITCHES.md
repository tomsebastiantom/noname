# Agent drafts and kill switches (F1 + F2)

**Date:** 2026-12-05 · **Lane:** L8 `agent-drafts` · **Base:** `13b0ca44` · **RFC:**
[RFC-AGENTIC-OPERATING-LAYER](../2026-11-23/RFC-AGENTIC-OPERATING-LAYER.md) §3, §5, §6 ·
**Backlog:** [RFC-BACKLOG-VERIFIED](../2026-12-04/RFC-BACKLOG-VERIFIED.md) F1/F2

This records the architecture and the alternatives behind `agent_drafts`, the review/apply transition, and the
per-tenant / per-agent kill switches. It is the decision record the operating contract §4 asks for because the
change adds a stored format (two tables, one run column) and an operational procedure (stopping agents).

---

## 1. Root cause

**Mechanism.** The agent runtime could author live state. The three generation tools called the domain services
directly — `generate-machine-draft.ts:35` called `machines.define`, `generate-layout-draft.ts:39` called
`layout.create`, `generate-content-draft.ts:33` called `content.create` — so an LLM answer became a definition or a
document in the same step that produced it. There was no row that said "this is a proposal": the only record was
the task's `output` artifact, which nothing could review, apply or roll back. The gap is visible in the data model:
`grep -r agent_drafts` returned 0 on the base.

**Why it existed.** The agent work was built as a generation feature, not an authoring one. The RFC's four rules
(drafts only, capabilities as tools, everything recorded, budgets + kill switches) were written after the tools
existed; the two hard blockers — no draft table, `generate-machine-draft` not wired to an apply path — were
recorded in `docs/2026-11-25/eval/06-agent-supervision.md` §8 ("the draft/apply invariant does not exist") and
never removed. Generation was allowed to write because the tools were trusted the way a person's HTTP call was,
with neither the review gate nor the ability to say who approved what.

**Why this shape fixes it.** The fix moves the write out of the tools and behind a reviewable transition:

1. the tools **report** a proposal through the executor's `onDraft` seam; the worker persists it as an
   `agent_drafts` row (the tool no longer receives the domain service that writes);
2. the review read diffs the proposal against the live value, with a stored `base_hash` so a changed target is
   detected rather than overwritten;
3. apply goes through an applier that calls **the same domain service method the human HTTP route calls**, with the
   reviewer's `WriteAudit`, and the route enforces the same platform permission plus the document-level Keto check.

A smaller patch — "keep calling create, then mark the task rejected to undo" — does not work for machines (a
definition has no draft status) and cannot answer "what did the agent propose, who approved it, and what changed".

## 2. What was built

| Piece | Where | Notes |
|---|---|---|
| `agent_drafts` table | `packages/server/drizzle/0051_*.sql`, `domains/agent/schema.ts` | kind/status/payload/base_hash/applied_ref + the same audit columns `agent_tasks` uses |
| Apply lease (review round) | `0053_*.sql` | `apply_claim_id` + `apply_claimed_at`: a lease separate from `applied_at`, so a crashed apply is visible and forceable |
| `agent_kill_switches` + `agent_tasks.kill_switch` | `0052_*.sql` | partial unique indexes: one tenant row, one row per agent; CHECK constraints on both shapes |
| Registered-agent type (review round) | `0053_*.sql`, `registered_agents.agent_type` | the catalogue entry the tool ceiling keys off, instead of the user-chosen slug |
| Proposal capture | `draft/ports.ts`, `worker.ts` (`onDraft`), `tools.ts`, three `mastra/tools/generate-*` | the tools return `{ draftId }`; with no sink they return `draft_sink_unavailable` and write nothing |
| Review diff | `draft/diff.ts` | structural, path-named, capped at 200 entries; canonical SHA-256 of the base |
| Apply / approve / reject | `draft/service.ts`, `draft/appliers.ts`, `http/routes/drafts.ts` | CAS transitions, drift conflict (409), owner-scoped lease, evidence audit per transition |
| 8-agent catalogue | `contracts/src/agent.ts` (`AGENT_CATALOGUE`), `GET /api/agents/catalogue` | each agent type declares its draft kinds **and its tool ceiling**, enforced by the worker |
| Kill switches | `kill-switch/*`, `service.ts` (enqueue), `worker.ts` (run start), `http/routes/kill-switches.ts` | stop before a row exists, and again before the job runs; unreadable switch = terminal stop |
| Visibility | task DTO `killSwitch`, registry DTO `paused`, `GET /api/agents/kill-switches` | the stop is visible in the run, the agent and the operator listing |

## 3. Alternatives considered (and why they lost)

**A. Reuse task `output.artifacts` as the draft (no table).** Zero migration, but the artifact is a summary, not a
payload: it cannot carry the full machine definition, has no status, no `applied_ref`, and is not queryable by
kind/task. The RFC already recorded this as the blocker ("drafts live inside task artifacts today").

**B. Keep the live write and compensate on reject.** This is the existing `patchLayoutDraft` behaviour (a live
editor patch with a `revertSpec`). It is correct for *collaborative editing inside an open editor*, where a person
watches the change happen and the revert is the undo. It is wrong for a machine definition: the engine sees it
immediately, and there is no undo if the definition is invalid. Precedent: WordPress separates "save draft" from
"publish" for exactly this reason; GitOps (Argo CD, Flux) separates "diff" from "sync", and calls a live value that
moved after the diff `OutOfSync` — our `drifted` flag is the same idea at a much smaller scale.

**C. One generic `proposals` table for every domain.** Too broad for this lane: apply needs a typed, per-kind
writer, and a generic table would either store an untyped payload with no validation (the same problem as B) or
grow a per-domain adapter anyway. The five kinds are a closed vocabulary (`layout | content | machine | audience |
template`), so an enum plus one applier per kind is smaller and type-safe.

**D. Kill switch as a row in the existing flags table.** Flags are evaluation semantics — rollout percentage,
targeting, a boolean read by the renderer. An operational stop needs a *reason*, an *actor*, a *timestamp*, and a
per-agent dimension; a flag row has none of those, and adding `agent_id` to the flag key would fork a table used by
the edge. Precedent: GitHub Actions lets an operator disable a workflow as a named, audited action, not by editing
a feature flag; AWS/Kubernetes call this a "kill switch" or "scale to zero" and keep it separate from config.

**E. Fail open when the switch cannot be read.** The opposite of what a stop is for. A database outage would
silently resume every stopped agent. The chosen behaviour is fail closed at both gates (enqueue → 503, run start →
job retry, never `running`), with the failed read audited when the audit store is reachable.

**F. Apply with the agent's identity.** The RFC's own rule 1 says the capability check uses the *acting user's*
session. Reusing the agent's token would let an agent approve itself; the target and the reviewer must differ.

## 4. OSS precedent (named)

- **Draft → publish as two capabilities:** WordPress (revisions + pending review), Contentful (draft/published
  versions), Sanity (draft documents in a dataset), Directus (revisions with an explicit promote).
- **Diff-then-apply / drift detection:** Argo CD and Flux (`OutOfSync` = our `drifted`), Kubernetes server-side
  apply + `--dry-run`.
- **Optimistic concurrency:** HTTP `If-Match` / ETag (RFC 9110 §13.1.1) — the human layout route already uses
  `ifMatchUpdatedAt`; the draft's `base_hash` is the same contract at the proposal boundary.
- **Idempotent command replay:** the IETF Idempotency-Key draft, already implemented in
  `domains/capabilities/idempotency.ts`; the draft apply claim is the same "one result per key" idea for a
  read-check-write across two tables.
- **Named operational stop with an actor:** GitHub Actions "disable workflow", LaunchDarkly kill switches, Stripe
  key revocation. All three keep the stop separate from configuration and record who did it.

## 5. Operational procedure

**Stop everything for a tenant**

```
PUT /api/agents/kill-switches  {"scope":"tenant","enabled":true,"reason":"runaway spend"}
```

New runs are refused with `403 AGENT_PAUSED`; a job already queued records `failed` + `kill_switch=tenant` when it
is claimed. Clearing is the same call with `"enabled":false`. Both directions write
`agent.kill_switch.enabled|cleared` to the evidence audit stream.

**Stop one agent**

`{"scope":"agent","agentId":"<uuid>","enabled":true}`. Runs without a registered agent are unaffected; the tenant
switch is the only thing that stops those. `GET /api/agents/registry` shows `paused: true` on the agent row and
`GET /api/agents/kill-switches` is the listing.

**Review and apply a draft**

`GET /api/agents/drafts?taskId=<id>` → `GET /api/agents/drafts/:id` (includes `diff`) →
`POST .../approve` → `POST .../apply` (optionally `{"force":true,"forceReason":"..."}` after an explicit re-review
of drift or a stale lease). `POST .../reject` keeps the draft for editing. Rejecting the **run** rejects its open
drafts (`POST /api/agents/tasks/:id/reject`).

**Register a typed agent**

`POST /api/agents/registry {"slug":"site_builder","label":"Site builder","agentType":"site_builder","allowedTools":["generateLayoutDraft"]}`
— `agentType` names the catalogue entry whose `tools` are the ceiling; `allowedTools` narrows inside it. A typeless
agent keeps its registered list (legacy) and proposes no drafts.

## 6. Migration handoff

The wave's head moved to `0050` before this lane branched, so the range reserved for L8 (`0050–0053`) is used as
**`0051`, `0052` and `0053`**, all generated by `drizzle-kit generate`:

| File | Contents |
|---|---|
| `0051_gigantic_human_torch.sql` | `agent_draft_kind` + `agent_draft_status` enums, `agent_drafts`, three indexes |
| `0052_wonderful_shinobi_shaw.sql` | `agent_kill_switches`, two partial unique indexes, `agent_tasks.kill_switch` |
| `0053_mute_leo.sql` | review round: `agent_drafts.apply_claim_id/apply_claimed_at`, `registered_agents.agent_type`, `(org_id, task_id)` index, the two CHECK constraints |

`meta/_journal.json` and `meta/0051..0053_snapshot.json` are the generated handoff for the integrator;
`drizzle-kit check` is clean.

## 6b. Review round (2026-12-05, after the first commit)

The standards/DDD review found five P1s; the fix moved four structures rather than patching around them.

1. **The apply lease replaced the release-then-claim.** `apply_claim_id` + `apply_claimed_at` (0053) are taken by a
   conditional `UPDATE … WHERE status = 'approved' AND (claim IS NULL OR claim older than the stale window)`; only
   the holder can complete or release. A live claim cannot be stolen, and `force` may only replace one older than
   `APPLY_CLAIM_STALE_MS` (5 min) **and requires a reason**. A forced attempt is a distinct evidence row
   (`agent.draft.applied:<draftId>:<claimId>`), so the audit shows two attempts, not a replay.
2. **Transitions are compare-and-swap.** `updateDraft` carries the expected status (and `unclaimed` for reject);
   a lost CAS returns null and the service answers 409 with `AGENT_DRAFT_STATE_CONFLICT`. Apply now requires
   `approved` — the review is explicit: `draft → approve → apply` (a draft is not applyable).
3. **Parking is resumable.** The worker no longer overwrites `awaiting_approval` with `failed` (it re-reads and
   returns); `resumeFromApproval` is a CAS returning the row, and the tool-approval route re-enqueues through the
   same `enqueueAgentTask` helper `create` uses. The only producer used to be `create`, so park → approve → draft
   could not happen.
4. **The catalogue's tool list is enforced.** `registered_agents.agent_type` (0053) names the catalogue entry; the
   worker intersects the registered allowlist with the entry's `tools`, and `nango_trigger` is now
   `human_approval` (an OAuth action is a side effect). An untyped legacy agent keeps its registered list, which can
   no longer include any auto tool that acts outside the tenant.
5. **Read vs apply permissions split.** Read requires authentication plus any permission that lets a person act on
   some draft kind; apply re-checks the kind's own human-route permission. A machines-only reviewer can review
   machines without a content key.

Also folded from the review: the `approve` route has its descriptor (`agentRouteTable.approveDraft`); draft
evidence carries the writer's actor type through the port (evidence has no `agent` actor, so it maps to `service`
with `writerActorType` in metadata); the evidence projection is best-effort (`noteSwallowed`) because the row is
the system of record — a failed projection must not 500 an already-applied draft; layout update apply passes the
human route's `If-Match`; artifacts carry `draftId` and leave `documentId` unset until applied; rejecting a run
rejects its open drafts; the fail-closed switch path marks the task failed (terminal) instead of leaving it
pending; the blocked-enqueue audit is keyed per org+agent+minute; the document-edit rule lives once in
`kernel/auth/document-edit.ts`; and the integration test covers scoped list, CAS, lease steal, cross-org isolation
(run with `DATABASE_URL`).

**Round 2 (verification P1s).**

- `draft/service.ts` released the claim with `.catch(() => undefined)`, which the error-taxonomy gate bans. It now
  uses `noteSwallowed("agent.draft#release-claim", cause)`; the full `packages/server` suite is the proof.
- The catalogue ceiling collapsed to "all tools" on an empty intersection: `resolveActiveTools` treated `[]` like
  `undefined`. `null` now means unset, `[]` means no tools, and registration validates `allowedTools ⊆
  catalogue.tools` and defaults a typed agent to its catalogue's tools. This is a security-relevant fix: an agent
  registered entirely outside its catalogue used to receive the default toolset.
- Found while pinning `artifacts[].draftId`: the orchestrate-output Zod schema **stripped** the field, so it never
  reached the task output. The schema now carries it; the mock and draft-capture tests assert it.

## 7. Wiring request (bootstrap is the integrator's file)

The kill switches and draft **capture** work with no wiring (the storage is the agent domain's existing Postgres
adapter, extended to implement the draft and kill-switch ports; the sink is built by the worker). Applying a draft
of kind `machine`, `content`, `template` or `audience`, and the Keto document check for an applied update, need the
services the domain does not otherwise receive. One block in `bootstrap.ts`, inside the existing
`createAgentDomain({...})` call (around line 486–514 of the base):

```ts
const agent = createAgentDomain({
  // ... existing fields unchanged ...
  // F1: apply targets — the same services the human routes write through.
  content: docs.service.content,
  machines: machines.engine,
  audiences: audiences.service,
  // F1: the document-level half of the human edit check for an applied update.
  documentAccess: storage,
});
```

`layout` is already passed and is the default walk (create). Until the block lands, `POST .../apply` for those
kinds answers `503` with `kind` in the details — it never falls back to a write without the check.

## 8. Known limits

- Apply for `layout`/`content` **create** writes a draft-status document (the human path's own create). Publishing
  is still the separate publish gate; apply deliberately does not publish.
- Applying a layout **update** (or content update) needs the `documentAccess` wiring for the Keto half, so it is
  503 until the block in §7 lands. Layout **create**, machines, audiences and templates do not need it.
- `patchLayoutDraft` and `updateDraftField` remain live editor operations. They edit a document a person has open,
  with the existing revert-on-reject; they are the collaborative path, not the proposal path.
- `machines.define` takes no audit argument, so a machine apply's trail is the draft row (who approved/applied) plus
  the `agent.draft.applied` evidence row — not a domain write-audit.
- The evidence row is a projection of the draft row, written best-effort after the transition (a failure is
  swallowed-with-metric, never a 500 on an applied draft). The row is the system of record.
- The lease bounds double applies but does not eliminate the slow-holder case: an apply stalled longer than
  `APPLY_CLAIM_STALE_MS` can be force-reclaimed, and if the original then resumes it may write after the reclaim.
  `force` is for an abandoned process (a crash), not a retry button; the reason is recorded.
- **Pre-existing defect outside this lane's paths:** the `agent-reclaim-stale` schedule handler
  (`server/src/routes/schedules.ts`) flips abandoned runs back to `pending` but never enqueues them; the only
  enqueue producers are `create` and the resume route. Fix = call `enqueueAgentTask` for the reclaimed rows in that
  handler (2 lines). Recorded for the integrator; not smuggled into this lane.
- The pre-run switch check is two reads per run (tenant + agent). No cache: a stop that takes five seconds to
  apply is the failure this feature exists to prevent.
