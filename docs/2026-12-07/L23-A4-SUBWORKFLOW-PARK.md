# A4 — the parking sub-workflow, closed (`subworkflow-park`)

**Date:** 2026-12-07 · **Lane:** L23 `subworkflow-park` · **Base:** `a7e98d60` · **Branch:** `lane/L23`
**Workstream:** A4 — RFC-004 §7's second follow-up (the first, `wait` inside `foreach`, closed by L4 `675702f1`).
**Change:** `packages/server/src/domains/workflows/{runner,service,ports,store,memory-store,document,capabilities}.ts`,
`packages/server/src/kernel/run/status.ts` (one exported terminal-status predicate, SRV-EX-01), and the
`workflows-resume` schedule preview in `packages/server/src/routes/schedules.ts`; tests
`subworkflow-park.test.ts`, `store.integration.test.ts` (DB-only), `runner.test.ts`, `service.test.ts`,
`subworkflow-retry.test.ts`, `store.test.ts`, `http/api.test.ts`.
**Migration:** none (the run row already carries both directions of the link, see §5).

---

## 1. What RFC-004 §7 recorded, and what L4 left behind

> - **A sub-workflow cannot park.** A parent that must wait on a child needs "resume the parent when the child finishes",
>   which is a parent-link query on the child's terminal transition. The child link exists (`parent_run_id`,
>   `parent_step_id`), so this is a follow-up on the same data model, not a redesign.

L4's design note ([L4-A4-FOREACH-WAIT](2026-12-05/L4-A4-FOREACH-WAIT.md) §3) named what the second gap still needed: a park
representation meaning "waiting on child run X", a transition on the **child's** terminal move that advances the parent
under the parent's lease, and a failure path for a child that is cancelled or gone. That note is the specification this
change implements.

## 2. Root cause — the mechanism the old code proved

| Where | What it did | Consequence |
|---|---|---|
| `service.ts` `runSubWorkflow` | validated the callee with `validateWorkflowDocument(callee.document, { driver: "inline" })` | any callee containing `wait`/`await` was refused **at call time**, before a child run existed |
| `service.ts` `createRun` (child) | `driver: "inline"` | the child was declared unable to park — the durability it actually needed was denied to it |
| `runner.ts` `workflow` executor | `if (result.status === "waiting") return { kind: "fail", error: '… parks; a blocking sub-workflow is not supported yet' }` | a parked child failed its parent instead of parking it |
| run row | `parent_run_id`/`parent_step_id` are **child → parent** | there was no parent → child pointer, so nothing could find the parent park from the child's terminal write |
| resume machinery | `listDueRuns` only looks at `status = 'waiting' AND next_step_at <= now` | a parent parked on a child has no meaningful deadline; it would have to poll |

So the gap was not "a missing flag". It was: no park representation, no second writer for the parent that respects the
parent's lease, and no crash story for the window between the child's terminal write and the parent's advance.

## 3. What was needed, and what was deliberately not

1. **A park that never polls.** `waiting` + `next_step_at = null` + `awaited_event = null`, with the child named in the
   run's facts and on the timeline. The due-run scanner cannot see it (`next_step_at` null), and that is the point.
2. **The child as the unit that parks.** A durable parent's child runs as `driver: "durable"`; its own `wait`/`await`
   parks it, and it is resumed by the machinery that already resumes every durable run (sweep deadline, event intake).
3. **A second writer of the parent that respects the parent's lease.** The child's terminal transition claims the parent
   with the existing `claimRun` CAS (one conditional `UPDATE … WHERE status = 'waiting'`) and then advances it. Of the push
   path, a second push, a concurrent sweep and a recovery pass, exactly one can win the claim.
4. **A crash story.** The push runs *after* the child's terminal write, so a worker can die in between. Three cover:
   - `resumeDue` reconciles parked parents whose linked child is terminal (or **gone**) — a bounded, indexed query, not a
     poll of the child;
   - `reclaimExpiredLeases` now sets `next_step_at = coalesce(next_step_at, now)`, so a worker that dies *during any tick*
     (it clears `next_step_at` on entry) is retried instead of being stranded forever;
   - **every entry point claims before it advances** (`claimRun` now accepts a `pending` run). Before this, `startRun` and
     a `workflow` step's inline child wrote `status='running'` with `lease_token = null`; a crash there was invisible to
     the reclaimer (it needs an expired lease), un-purgeable (retention only takes terminal rows), and the parent's retry
     hit an old "already has a running child run" refusal — unrecoverable. With the claim, the same crash leaves a leased
     row the reclaimer takes, and `reclaimExpiredLeases` also recovers a legacy `running` row that holds no lease at all.
   (`run_started` is now decided by `attempt === 0` rather than by the row status, because a claimed first tick is already
   `running`; the event vocabulary and its tests are unchanged.)
5. **A named failure for a child that no longer exists.** The recovery query keeps a parked parent discoverable when its
   child row is purged/deleted; the parent then fails with `Child workflow run not found: <id>` instead of waiting forever.

## 4. Decisions, alternatives and why they lost

**Chosen: child → parent via the existing columns, parent → child via a reserved facts key, push settlement + recovery
scan, no migration.**

| Option | Cost / blast radius / rollback | Why it lost |
|---|---|---|
| **A. New column `waiting_on_run_id` + index + migration** | one migration, schema + journal, every `WorkflowRunRow` shape and both stores | The link already exists in both directions: the child carries `parent_run_id`/`parent_step_id`, and a parent-side pointer fits the run's `jsonb` facts exactly as L4's foreach cursor does. A migration is a deploy-coupled change for zero new information. |
| **B. Reserved facts key + push + recovery (chosen)** | domain-only; no schema; rollback = revert the domain files | Matches the repo's existing park pattern (`__foreachCursor`), keeps one writer protocol (`SubWorkflowHandler`), and the key is stripped from every read view. |
| **C. Park the parent with a short deadline and re-check the child each tick** | trivial write, no settlement code | This is polling: the parent wakes every N seconds for the life of a long child (up to 30 days), and the RFC/task explicitly forbid it. It also turns "the child finished" into "the child finished at most N seconds ago". |
| **D. Callback job on a queue (BullMQ) per child completion** | a new producer/consumer; a lost job = a stranded parent | The DB is the source of truth here; an at-most-once in-memory job cannot be the only mover of a durable run. The event worker already exists for `await` events and is retried, but the parent's park would still need a reconciliation query — i.e. B's recovery half anyway. |
| **E. Re-run the child inline on every parent tick (idempotent replay)** | no park representation at all | Would re-execute the child's already-performed effects (sends) on every tick; the child's own idempotency keys would have to carry the whole burden, and a child waiting on an event would spin a worker. |

**Second decision: settlement is a *mode*, not a retry.** `SubWorkflowRequest` is a discriminated union,
`mode: "start"` or `mode: "settle"` with a required `childRunId`. A saved link makes the step settle that exact child and
**never** create one; a fresh entry (no link) is the only path that can create. That is what makes "one child per step"
structural rather than a check: a resumed parent cannot fork the call, a settle request without a child is unrepresentable
in the type, and a corrupt link fails the step instead of being read as "no child" (which would start a second one).

**Third decision: the link is spent when the step produces an outcome.** The runner drops `__subWorkflow[stepId]` for any
non-`park` result, before the retry/catch branches. A retried `workflow` step therefore starts a **fresh** child (v1 retry
semantics preserved: "a failed child is a deliberate retry"), while a settled success continues and leaves no bookkeeping.

**Fourth decision: cancelled children cancel parents, and cancelled parents cancel children.** A cancellation is a terminal
state like any other, so the child → parent rule applies. The reverse (parent → child) is a cascade this feature would
otherwise create a hole for: a cancelled parent parking a live child that later tries to settle a dead parent. The
`cancelled` event has **one payload shape** — `{ reason }` plus the cause that explains it (`stepCount`, `parentRunId`,
`childRunId`) — and the step id is captured *before* the CAS, because cancelling clears `current_step` (that was a
pre-existing defect in the operator cancel path too).

**Fifth decision: a running child is parked on, not refused.** `decideChildRun` has no `refuse` arm any more. Under the
child-driven model a `running` child means another tick is advancing it (a crash-recovery re-entry); parking on it is
correct and cannot duplicate the call — the child's terminal transition settles the parent. The old refusal was a v1 rule
from when a child could only be running inside its parent's own tick.

**Sixth decision: the recovery query does not recover an absent-at-step link.** The SQL adds
`p.facts->'__subWorkflow'->p.current_step is not null`: an entry that is present but unreadable is returned so the executor
can fail it safely ("refusing to start a second child"), while an entry *absent* at the current step is left parked — a
settlement would re-enter the step in `start` mode, the one path that can create a child. That row is a corrupt-data case
that needs an operator, and it is listed in §9.

**Seventh decision: the backlog names the child-driven wait.** `backlog()` gains `parkedOnChild` (waiting, no deadline, no
awaited event, link present), and the `workflows-resume` schedule's **dry-run preview** now adds the stranded parents
`resumeDue` will settle. Without that, the pre-enable "is anything stuck?" view cannot see a parent at all: it is `waiting`
but never `due`.

**Inline parents are unchanged.** A child of an `inline` parent must finish inside the parent's request, so it is still
validated with the inline driver at call time and a parking callee is refused there (RFC-002 acceptance 7). The callee's
document is only knowable at call time, which is why `workflow` stays `blocking: false` in the grammar with the
conditional refusal documented in the capability manifest.

## 5. The link, stated exactly (no migration)

- **child → parent** — `workflow_runs.parent_run_id`, `workflow_runs.parent_step_id` (existing, indexed by
  `workflow_runs_parent`). This is how the child's terminal transition finds the parent.
- **parent → child** — `workflow_runs.facts->'__subWorkflow'->$currentStep->>'childRunId'` (new reserved key, same shape
  as `__foreachCursor`; step ids cannot start with `_`). This is what a parked parent is waiting for, and what the
  recovery query compares against the terminal child it joins to.
- Both are also on the timeline: the parent's `parked` event payload carries
  `subWorkflow: { runId, name }` and `nextStepAt: null`, and a settled resume is `resumed` with `reason: "child"`.
- The reserved key is stripped from `GET /runs/:id` (`publicRunFacts`), as the foreach cursor is: it is engine state. The
  readable link today is the **API timeline** (`parked.subWorkflow`) plus the child run's own
  `parentRunId`/`parentStepId`; the admin run panel does not render either yet, so an operator looking at the parent panel
  sees "waiting, with no deadline recorded" and cannot navigate to the child. That is a client gap, recorded as D-018 —
  the lane's scope excludes the client, so §9 states it rather than claiming an operator UI.
- **What a template author reads on success:** the parent's fact under the step id is `{ runId, status, facts }`, where
  `facts` is the child's recorded (public) facts. A later `send` variable or `switch` path uses
  `facts.<stepId>.facts.<childStepId>`, and the child's run id is `facts.<stepId>.runId` for cross-referencing.

## 6. OSS precedent

- **Temporal child workflows.** Starting a child returns a handle and the parent awaits its completion; the child's
  completion is a durable history event that reschedules the parent's workflow task — the parent does not poll. Cancellation
  propagates through a parent-close policy; a failed child surfaces its own failure to the awaiting parent. The shape here
  is the same on a relational run row instead of a history shard: the link is data, the terminal transition is the mover.
- **AWS Step Functions nested executions (`.sync`).** `StartExecution` with `.sync` makes the parent wait for the child and
  resume on its terminal state, and the parent receives the child's **output or error**. Without `.sync` the parent would
  poll `DescribeExecution`/`GetExecutionHistory` — exactly the design this change refuses. Step Functions also carries the
  child's execution ARN as the explicit link, which is what the `subWorkflow.runId` fact is here.
- **Azure Durable Functions `callSubOrchestrator`.** The orchestrator awaits a sub-orchestration's completion; the failure
  of the sub-orchestration is re-thrown into the parent, and cancellation is a terminal state that propagates up.
- **Cadence/Temporal `ParentClosePolicy`** is the reverse question (what happens to a child when the parent closes); the
  disagreeing answer is why the cascade in §4 is explicit here rather than assumed.

## 7. Invariants preserved

| Invariant | Where it is held now | Test |
|---|---|---|
| self-call refused | grammar (`document.ts`, unchanged) | `still refuses a self-call at publish` |
| depth cap 5 | `runSubWorkflow` guard (unchanged, still an argument of `getRun` hops) | `still refuses the depth-5 limit (the seventh run in a chain)` |
| callee version pinned at call time | child row copies the published version; `settle` never re-resolves | `parks the parent …` (`child.version`) |
| one child per step | link → settle mode; `decideChildRun` reuses every non-terminal state and `done`/`cancelled`, and creates only after `failed` | `refuses a manual resume …`, `recovers a child whose first tick died …`, `subworkflow-retry.test.ts` |
| `wait` inside `foreach` | untouched | `foreach-wait.test.ts` (6/6) |
| inline driver rejects `wait`/`await` (directly, nested, and via a parking callee) | grammar + call-time validation | `keeps the inline driver refusing what parks` |
| a failed step still retries / catches | runner retry/catch untouched; link dropped before them | `keeps a retried call starting a fresh child after the child failed` |
| every advance holds a lease (no unleased `running` row) | `claimRun` before the first tick in `startRun` and `runSubWorkflow`; reclaimer takes a lease-less legacy row | `recovers a child whose first tick died after the claim`, `reclaims a running row that holds no lease` |

## 8. Evidence (all on `lane/L23`, from `a7e98d60`)

| Gate | Command | Result |
|---|---|---|
| domain tests | `npx vitest run packages/server/src/domains/workflows` | **20 files / 173 tests passed, 1 file / 7 skipped** (the DB-only integration file; base was 19/147) |
| new behaviour tests | `npx vitest run …/subworkflow-park.test.ts` | **22/22** passed |
| DB-only recovery test | `DATABASE_URL=… npx vitest run …/store.integration.test.ts` | **not executed in this lane** (no database allowed/available) — the 7 cases are written and skip without `DATABASE_URL`; the coordinator's migrated stack can run them |
| typecheck | `pnpm --filter @noname/server typecheck` | exit 0 |
| lint | `npx biome check packages/server/src/domains/workflows` | exit 0 (no diagnostics) |
| contracts | `pnpm check:contracts` | exit 0 (wire-named 18 = baseline 18) |
| unrelated-suite neighbours | `npx vitest run packages/server/src/routes packages/server/src/domains/schedules` | 7 files / 24 tests passed (the schedule preview now counts stranded parents) |
| **parent failure evidence** | base `a7e98d60` domain files (`git checkout a7e98d60 -- packages/server/src/domains/workflows`), the final test file copied in, and a **temp shim** providing only the two helper exports the file imports (`SUBFLOW_LINK_FACT`, `readSubWorkflowLink`); one run | **19 of 22 failed**, 3 passed. The 3 are the preservation cases (self-call, depth-5, inline-driver refusals), which must pass on both. Failures are assertions, not import errors: first case `expected 'failed' to be 'waiting'`, the link cases throw `no child link on step call`, the backlog case reads `parkedOnChild` as `undefined`. The full case list is in the ledger. |

The base's own suite (19 files / 147 tests) was green before the change; the two cases that encoded the v1 refusal
(`runner.test.ts` "refuses a sub-workflow that parks or is not configured", `service.test.ts` "refuses a callee that
parks, and one that does not exist") were rewritten to the new contract in the same commit.

**Corrected evidence note (review round 2).** An earlier draft of the ledger said the test file was run "with the
implementation stashed" and reported 10/13; that row was not reproducible as written, because the file imports two
helpers this lane adds (on a plain base checkout the module fails to load rather than failing 3 of 13). The run above is the
reproducible form: base *behaviour* with only the helper **exports** shimmed in, and the exact command is recorded in the
ledger so it can be repeated. The 3 preservation cases passing on the base is now a tested fact, not an inference.

## 9. Known limits (what this does not prove)

- **No live walk.** Lane constraint: no servers, browser or live walk. The lanes return a `GATE REQUEST`; the coordinator
  owns the live `6/6` and the operator walk. The suggested walk is in the ledger (`Handoff`).
- **The admin run panel does not show the link yet.** `RunHistory` renders "Waiting, with no deadline recorded" and ignores
  `parked.subWorkflow`/`parentRunId`, so a child is unfindable from the parent panel until the client change (D-018; client
  is outside this lane's scope). The API timeline is correct today.
- **The link is engine state, not a first-class column.** It is not in the run-list projection; a richer "waiting on"
  column/UI is a client decision, not needed for correctness.
- **Reclaim restarts a `wait`/`await` timeout.** Reclaim cannot restore the original deadline (the tick's entry save
  cleared it), so the awaited step is re-executed and parks with a fresh timeout — up to one full duration late, never
  early. Pinned by `restarts a wait/await timeout when a crashed tick is reclaimed`.
- **A retried `workflow` step starts a fresh child, so a child that already sent can send again.** The child's send keys are
  its own (`childRunId:step:count`), so a fresh child gets fresh idempotency keys; retry is a deliberate new attempt, not a
  replay. Keep `retry.attempts` small on a `workflow` step whose callee has external effects.
- **One child at a time per run.** A run can only be parked on one step, so one live child link. `subWorkflowLinks` exists
  for the cancel cascade and a future `fork`; there is no join semantics here.
- **Parent cancel cancels children; it does not recall an in-flight advance.** The child's next save is dropped by the
  terminal guard, which is the same rule every run obeys.
- **A purged child is a named failure, not a resurrection.** The parent cannot recover a child whose row is gone; the
  failure is explicit, and it is only reachable if retention outlived a parked parent.
- **A link present but *absent at the parked step* is not auto-recovered.** The recovery query excludes it on purpose (§4,
  sixth decision): settling it could create a second child. It stays `waiting` with no deadline until an operator resolves
  it — corrupt-data only, never produced by this code.
- **The DB-only recovery test is not executed in this lane.** No database here; the coordinator runs it against a migrated
  stack. Until then the SQL predicate is proved only by the memory mirror in the unit tests.
- **Inline parents still cannot call parking callees.** Documented in the manifest; making an inline parent durable is a
  driver decision (A5's commerce path), not this lane's.

## 10. Rollback

Reverting the domain files leaves rows this version parked: `status = 'waiting'`, `next_step_at = null`, no
`awaited_event`, a `__subWorkflow` fact. The old scanner only takes `next_step_at <= now`, so those parents would never be
revisited. One statement makes them visible to the old code (which then re-enters the `workflow` step, validates the callee
with the inline driver and fails the parent with the v1 "parks; a blocking sub-workflow is not supported yet" reason — the
honest old behaviour, not a silent park):

```sql
update workflow_runs
   set next_step_at = now()
 where status = 'waiting'
   and next_step_at is null
   and awaited_event is null
   and facts->'__subWorkflow' is not null;
```

Run it once after the revert and before re-enabling the `workflows-resume` schedule.
