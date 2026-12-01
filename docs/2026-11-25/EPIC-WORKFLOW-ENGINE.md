# EPIC — WORKFLOW ENGINE

**Status:** **Active — P0, P1 and P2 are built; P3 (first consumer) is next.** The grammar, the derived manifest, the
publish gate, the run tables, `advance()` with both drivers, event intake, the `await` deadline branch, the resume
sweep, and all four v1.1 features (`transform`, `retry`/`catch`, `foreach`, sub-workflows) exist and are green,
including a restart-survival proof and a live child-run link. [BUILD-STATUS](../2026-11-26/BUILD-STATUS.md) carries
the rows. Remaining DoD: commerce on the inline driver and `domains/machines` deleted (4), and one real comms flow
live (6) — P3+. Corrected 2026-11-26.
**Design of record:** [RFC-WORKFLOW-001](RFC-WORKFLOW-001-EXECUTION-MODEL.md)
**First consumer:** [RFC-COMMS-005](RFC-COMMS-005-WORKFLOWS.md) (comms workflows)

---

## 1. Goal

A tenant describes a process in steps; the platform runs it durably, under the tenant's permissions,
and can explain every run. The description is **JSON**; the platform supplies the verbs; no tenant code
runs inside the platform.

## 2. Non-goals

- Hosting tenant code (explicitly last — [RFC-WORKFLOW-007](RFC-WORKFLOW-007-TENANT-CODE-SANDBOX.md) records the sandbox decision and its price; it is gated on demand, not on the roadmap).
- A canvas editor before a step list exists and is used.
- Replacing Nango: external reach stays Nango's job.

## 3. The principle that prevents the "unsupported wall"

The failure mode to design against is the Logic Apps one: a tenant describes something reasonable, the
builder accepts it, and it fails at run time — or worse, silently does nothing.

> **The vocabulary is a published contract.** Anything a tenant can describe either compiles, or is
> rejected at publish with a message naming the closest supported shape. There is no silent fallback,
> and no feature that exists in the editor but not the runner.

Enforced by two artefacts:

1. **Capability manifest** — `GET /api/workflows/capabilities` returns the schema, the step list, their
   parameters, and an explicit `notYet: []` list. The builder and the agent both read it; neither can
   offer a step the runner does not implement.
2. **Publish-time validation** — a definition is validated against that same schema. An unknown step, a
   missing parameter or an unsupported expression is a rejected draft.

## 4. The RFCs

Each RFC is shippable and independently reviewable. Two can run in parallel once 001's vocabulary is
agreed.

| RFC | Scope | Depends on | Status | Est. |
|---|---|---|---|---|
| [001](RFC-WORKFLOW-001-EXECUTION-MODEL.md) | Execution model: vocabulary, drivers, migration, authoring split | — | **proposed** | — |
| [002](RFC-WORKFLOW-002-RUNNER.md) | Runner: tables, `advance()`, inline + durable drivers, resume, budget | 001 | **proposed** | 1 wk |
| [003](RFC-WORKFLOW-003-LANDSCAPE.md) | Cloud landscape and the derived feature set (workflow + comms) | — | **reference** | — |
| [004](RFC-WORKFLOW-004-VOCABULARY.md) | Vocabulary surface v1: the six-step grammar, the derived capability manifest, publish-time validation. v1.1 (`transform`, `foreach`, `retry`/`catch`, sub-workflows, JSONata `expr`) is deferred **with reasons** in the manifest's `notYet` | 001, 002 | **implemented — v1 (P0)** | 1 wk |
| 005 | Governance: draft → publish, agent drafts, version pinning, retention | 002 | not written | 1 wk |
| 006 | Migration: cart's synchronous rules to the inline driver, `machine → workflow` translator, delete `domains/machines` | 002, 004 | not written | 1 wk |
| [COMMS-005](RFC-COMMS-005-WORKFLOWS.md) | First consumer: comms steps, gate interaction, acceptance | 004 | **design** | 1 wk |
| [007](RFC-WORKFLOW-007-TENANT-CODE-SANDBOX.md) | Tenant code execution: the sandbox decision — one host (workerd), one unit in v1 (`js@1`), compute named as the next unit but not a schema value, bought compute, plus the swappability kit that makes the host a config change | 002–005 | **proposed — decision recorded, not scheduled** | ~1.5 wk when triggered |

**Parallel starts.** 002 (runner) and 003 (vocabulary surface) touch different files: the runner owns
execution, the vocabulary owns schema/validation. They can be built side by side against 001's document.

## 5. Definition of done for the epic

1. A tenant can create, validate, publish and run a workflow without writing code.
2. A run survives a restart and resumes within 60 s of its deadline, exactly once.
3. Every run answers: which step, since when, which facts, which branch, why a send was skipped.
4. `domains/machines` is deleted; commerce runs on the inline driver with no p95 regression.
5. The capability manifest and the runner cannot drift — a test asserts every manifest step has an
   executor and every executor is in the manifest.
6. Comms workflows are live with at least one real tenant flow (send → wait → branch on audience).

### 5a. Action item — generalise the run lifecycle (`DurableRun`, `SRV-EX-01`)

Added 2026-12-01. Tracked in the audit register as `SRV-EX-01`; implementation plan in
[`docs/2026-11-28/PLAN-DECIDED-WORK.md`](../2026-11-28/PLAN-DECIDED-WORK.md) (decision section 53). This epic owns the item because
`workflow_runs` already **is** the lifecycle the other run kinds lack.

**Why here.** `workflow_runs` has `status ∈ pending|running|waiting|done|failed|cancelled`, `lease_token`, `lease_expires_at`, `attempt`,
`next_step_at`. Agent tasks, capability executions and scheduled deliveries each re-implement a subset; only workflows can reclaim a crashed
run. The port makes that contract shared instead of duplicating it in three more places.

**Scope**

| adapter | table | change |
|---|---|---|
| workflow | `workflow_runs` | expose through the port; add `trace_id` |
| agent | `agent_tasks` | add `lease_token`, `lease_expires_at`, `attempt`, `next_at`, `trace_id` |
| capability | capability executions | same five columns |
| delivery/schedule | `comms_deliveries`, scheduled sends | adopt the port where the columns already fit |
| machines | — | **excluded**: DoD item 4 deletes `domains/machines`, so no adapter is built for it |

**Vocabulary is borrowed, not invented**: `RunStatus` is the runner's own set; `completed` maps to `done`, and `approved`/`rejected` are
domain *outcomes* recorded alongside the lifecycle, not lifecycle states.

**Acceptance:** one `DurableRunPort` (`claim`, `checkpoint`, `park`, `finish`, `cancel`, `reclaimStale`), one `RunStatus`, the three adapters
above, a backed-off backfill that makes already-stuck `running` agent tasks reclaimable, and a test that kills a claim mid-run and proves the
run is reclaimed exactly once. Additive migrations only; rollback is dropping the new columns.

**Not in scope here:** one physical table (rejected while nothing queries across run kinds), and any change to the machine engine (deleted by
DoD item 4).
## 6. Order of work

```
001 (decision) ──► 002 (runner) ──┬─► 003 (vocabulary) ──► COMMS-005 (consumer)
                                   ├─► 004 (governance)
                                   └─► 005 (migration, deletes XState)
006 only on demand
```

**The build order, with a gate between phases:** [WORKFLOW-BUILD-SEQUENCE](WORKFLOW-BUILD-SEQUENCE.md) —
manifest → runner → vocabulary → comms consumer → operator client → SDK → (gated) code step → (gated) compute.
One phase in progress; nothing below blocks anything above.

## 7. What still depends on XState, and the removal order

Mapped in [ANALYSIS-XSTATE-DEPENDENCY-MAP](../2026-11-26/ANALYSIS-XSTATE-DEPENDENCY-MAP.md): nine
consumers, no client UI, and the correction that **comms does not depend on XState** — nothing in comms
waits for this migration. The map carries the gate list (import rule, translator test, load harness,
production inventory) that must pass before `domains/machines` is deleted.

## 8. Risks

| Risk | Mitigation |
|---|---|
| The vocabulary drifts from what operators ask for | log every "cannot express" request against the four gaps (§14); if the answer keeps being "need code", revisit the model |
| Runner and editor disagree | capability manifest + the manifest/executor test (§5.5) |
| Long waits accumulate unbounded | max wait, max steps, parked-run count on the dashboard |
| Migration breaks commerce | load harness gate before cutover; translator tested against the seeded cart |
| Two engines live too long | "no new timed behaviour in `domains/machines`" rule, and 005 has a deletion step, not just a migration |
