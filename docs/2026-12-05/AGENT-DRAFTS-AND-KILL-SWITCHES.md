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
| `agent_kill_switches` + `agent_tasks.kill_switch` | `0052_*.sql` | partial unique indexes: one tenant row, one row per agent |
| Proposal capture | `draft/ports.ts`, `worker.ts` (`onDraft`), `tools.ts`, three `mastra/tools/generate-*` | the tools return `{ draftId }`; with no sink they return `draft_sink_unavailable` and write nothing |
| Review diff | `draft/diff.ts` | structural, path-named, capped at 200 entries; canonical SHA-256 of the base |
| Apply / approve / reject | `draft/service.ts`, `draft/appliers.ts`, `http/routes/drafts.ts` | drift conflict (409), one-shot apply claim, evidence audit per transition |
| 8-agent catalogue | `contracts/src/agent.ts` (`AGENT_CATALOGUE`), `GET /api/agents/catalogue` | each agent type declares the draft kinds it may propose; `create` enforces it |
| Kill switches | `kill-switch/*`, `service.ts` (enqueue), `worker.ts` (run start), `http/routes/kill-switches.ts` | stop before a row exists, and again before the job runs; unreadable switch = stop |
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

`GET /api/agents/drafts?taskId=<id>` → `GET /api/agents/drafts/:id` (includes `diff`) → `POST .../apply`
(optionally `{"force":true}` after an explicit re-review of drift). `POST .../approve` exists for a two-step
review; `POST .../reject` keeps the draft for editing.

## 6. Migration handoff

The wave's head moved to `0050` before this lane branched, so the range reserved for L8 (`0050–0053`) is used as
**`0051` and `0052`**, both generated by `drizzle-kit generate`:

| File | Contents |
|---|---|
| `0051_gigantic_human_torch.sql` | `agent_draft_kind` + `agent_draft_status` enums, `agent_drafts`, three indexes |
| `0052_wonderful_shinobi_shaw.sql` | `agent_kill_switches`, two partial unique indexes, `agent_tasks.kill_switch` |

`meta/_journal.json` and `meta/0051_snapshot.json` / `0052_snapshot.json` are the generated handoff for the
integrator; `drizzle-kit check` is clean. `0053` is unused (spare).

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
- `patchLayoutDraft` and `updateDraftField` remain live editor operations. They edit a document a person has open,
  with the existing revert-on-reject; they are the collaborative path, not the proposal path. Recorded here so the
  distinction is a decision, not an oversight.
- The apply transition is not a distributed transaction: the claim prevents a double apply, and a crash between the
  domain write and the row update leaves the draft claimed (visible, retryable with `force`). The audit stream and
  the applied row are written in the same call; a crash after the domain write but before the audit row is the one
  window, and it is recorded as a limit rather than papered over.
- The pre-run switch check is two reads per run (tenant + agent). No cache: a stop that takes five seconds to
  apply is the failure this feature exists to prevent.
