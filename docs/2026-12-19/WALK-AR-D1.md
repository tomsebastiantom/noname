# W-AR-D1 — workflow `agent` step, explicit wake, approvals and trace

**Date:** 2026-12-20 (run started 2026-12-19)
**Row:** AR-D1 (workstream D, first-slice workflow agent step)
**Merged revision:** `a09b03b1` (`l71-merged`; lane `lane/L71` tip `ba6f120e`, code `439f4f80`; base `d41b19b0`)
**Status:** **BUILT (walk owed — shared Postgres/ClickHouse)** — dual review PASS; coordinator gates pending below.

## Delivered

- New workflow step kind `agent` in grammar/validation/manifest/SDK: `agentType`, literal or `{from}` prompt,
  static or `inputFrom` input, JSONata `outputMapping`, `timeout`, `continueOnDenial`, opt-in
  `retryAfterFailure`; unknown agent type rejected at publish; inline driver rejects blocking step.
- Runner delegates to an `AgentStepHandler` (never runs the model loop); resolves data refs; child
  identity deterministic per `(orgId,parentRunId,stepId,attempt)`; uses B1 production creation path
  (`createAgentService.create` → run-tree authority/delegation → A1 budget envelope, no parent pre-hold);
  link persisted in reserved `__agent` fact before parking; parent parks `waiting` (no polling; wait reason
  projected as `waitingOn`). Workflow runs carry the internal capability ceiling; agent children narrow to
  the catalogue/allowedTools snapshot (fix for first-slice capability loss).
- Explicit push wake: worker terminal hook enqueues deduped `agent-wake` job on existing workflow queue;
  event worker settles parent once via `claimRun` CAS; timed-parent recovery includes agent parents;
  recovery sweep safety net; duplicate/late wake no-op; fast-child not-yet-parked wake returns retryable
  conflict; no `pollIntervalSeconds`.
- Approval via existing `agent_approvals` + review routes: guarded-tool/blocked validation, rejection
  resumes child and loop consumes typed `AGENT_APPROVAL_REJECTED` (correction semantics preserved);
  unguarded/unauthorized rejected; parent advances only on child terminal; timeout default deny/fail with
  typed `agent_timeout`/`agent_approval_timeout`, optional `continueOnDenial`; cancel cascades to child;
  approval rejected at timeout honored by child.
- Child/task state CAS: `claimPending` pending→running, `updateRunning` CAS for completion/failure,
  `parkForApproval` running→awaiting CAS, `failActive` pending/running kill-switch CAS, `cancelActive`
  typed outcome. Duplicate jobs cannot run twice; cancel/timeout cannot be overwritten; kill switch still
  checked before running; terminal notifications gated on CAS. Worker flushes task domain events after CAS
  (webhooks still fire).
- Failure semantics: started child not auto-retried; `retryAfterFailure` opt-in creates fresh attempt child
  only after terminal failure (pre-child retries keep same attempt); `max_steps`/`action_ceiling` → typed
  parent failures; pre-child kill/budget → non-retryable typed errors; transient child-read errors re-park
  preserving link; deadline checks use immutable `finishedAt` and already-terminal start path; bounded
  child output/facts; events do not echo facts; settle/cancel validate deterministic linkage and workflow
  marker; HTTP task input strips reserved workflow keys/maxSteps.
- Trace: run `TraceContext` persisted in `__trace` across steps; step spans + wake spans via E1 `TraceStore`
  (constructed in bootstrap via `composition/trace-store.ts`); queue re-enqueue uses stored child
  `__workflowTrace`; facts/events carry trace refs only. Run-level span and approval spans deferred (approval
  needs guarded toolCallId; recorded in ledger).
- No new run store/approval model; no migration; bootstrap at 984/985 lines (notify hook extracted).

## Review

- Spec/DDD: first FAIL (5 P1: workflow children lost first-slice capabilities; late terminal deadline; child
  read error drops link; duplicate job claim; approval rejection terminalized) → fix `8b78668b`; delta FAIL
  (retry result facts overwritten; parkForApproval CAS race; worker events dropped) → fix `25b4220b`; delta
  final PASS at `a933cbe8`/and after final kill-switch fix.
- Standards: first FAIL (silent catch, raw Error ratchet, CAS/wake/recovery etc.) → fixes through
  `439f4f80`; deltas fixed events/retry/park/kill-switch; final PASS at `ba6f120e`.
- Residual non-blocking: pre-claim kill-switch now failActive CAS; approval rejection during executor setup
  re-read before park; finishedAt ISO validation; remaining run-level E1 span deferral; approval spans
  await C's guarded toolCallId; `agent_tasks` has no cancelled status (cancel/timeout terminalize as failed
  with typed outcomes); shared DB walks owed.

## Coordinator evidence

| Check | Result |
|---|---|
| Lane scoped / affected suites | 162 files passed / 8 skipped; 1209 tests passed / 38 skipped; typecheck 0; platform guards 6 pass; biome clean; bootstrap 984≤985 |
| `pnpm -r typecheck` on merged main | exit 0 |
| `pnpm agent:eval` on merged main | first-slice@1.1.0 passed=13 failed=0 error=0, exit 0 |
| Full `pnpm test` on merged final | pending; see below |
| Shared Postgres/ClickHouse live walk | owed — host unreachable |

Coordinator on merged `a09b03b1`: full `pnpm test` **1000 files passed | 24 skipped (1024); 6809
tests passed | 108 skipped (6917); exit 0**; `pnpm -r typecheck` exit 0; `pnpm agent:eval`
**13 passed / 0 failed / 0 error**. Embedded Postgres 17 walk (`node .dsh/scratch/pgtest/run-b1.mjs`)
— migration exit 0, run-tree + handler-wiring suite **44/44 passed** (includes D1's new
workflow→agent authority delegation integration test). Shared Postgres/ClickHouse still owed.

## Not proved / environment limit

- Shared Postgres `192.168.2.16:30432` unreachable; no actual DB integration walk for `listParkedAgentParents`/
  `cancelActive`/wake job/CAS/authority-delegation migration-free SQL. Coordinator embedded PG walk may cover
  old run-tree tests; D1's new DB-gated tests remain owed. Shared ClickHouse trace step/wake readback owed.
- No live workflow→agent→approval→resume end-to-end walk was run against the shared stack; tests cover unit/
  db-free paths and the lane's integration harnesses.
- Run-level workflow trace span deferred; approval spans await C's guarded toolCallId; C loop/model gateway and
  B3 external grants are separate lanes. Provider/model/tool spans await C. D1 does not implement per-call
  budget enforcement (C owns gateway usage); child budget envelope exists.
