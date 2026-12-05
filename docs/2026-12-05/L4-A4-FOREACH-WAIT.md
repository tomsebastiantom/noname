# A4 — `wait` inside `foreach` (closed), and why a parking sub-workflow is not

**Date:** 2026-12-05 · **Lane:** L4 `workflow-consumer` · **Base:** `675702f1` ·
**Workstream:** A4 — the two RFC-004 §7 follow-ups.
**Change:** `packages/server/src/domains/workflows/{document,runner}.ts`; tests
`foreach-wait.test.ts`, `document.test.ts` (foreach case).

---

## 1. What RFC-004 §7 recorded

> - **A `foreach` cannot contain a wait.** The loop runs inside one tick; a per-item cursor on the run is the missing
>   piece, and it is the same piece a blocking `await` inside a loop would need.
> - **A sub-workflow cannot park.** A parent that must wait on a child needs "resume the parent when the child
>   finishes", which is a parent-link query on the child's terminal transition. The child link exists
>   (`parent_run_id`, `parent_step_id`), so this is a follow-up on the same data model, not a redesign.

The RFC named the missing piece for the first gap precisely: **a per-item cursor**.

## 2. Decision — close the first gap completely; record the second as not-done

**Chosen: `wait` inside `foreach`, implemented end to end.** The cursor lives in the run's `facts` under one reserved key
(`__foreachCursor`, `{ <stepId>: cursor }`), because:

- `facts` is `jsonb` and already durable on the run; **no schema migration** (this wave has one migration lane and it is
  not L4). A run row is the unit that survives a restart, so the cursor is exactly as durable as the park.
- The reserved key cannot collide with a step id: ids match `^[a-z][a-z0-9_-]{0,63}$`, so a leading `__` is impossible.
  A nested step's scope is built from the run facts **minus** that key (`withoutCursor`), so a transform or a `to` path
  cannot observe the runner's bookkeeping.
- The cursor is `{ index, next, total, fingerprint, results, iterationFacts, collected }`: which item, which nested step
  to run next, the list's length and identity, the completed item results, and the in-progress item's scope and outputs. A
  resume re-enters `executeForeach` at the same place, so an interrupted loop yields the **same facts** as an uninterrupted
  one — the property that makes the feature testable rather than plausible.
- **Identity, not an index.** `total` + `fingerprint` (FNV-1a over `canonicalJson`, so object key order cannot cause a false
  mismatch) is what a resume checks. An index-range check cannot tell "the same list, still at item 2" from "a rebuilt list
  of the same length", and resuming into that would send to the wrong person; a shorter list would skip the tail silently.
  A cursor that cannot be **read** fails the step instead of being treated as absent (which would silently restart at item
  0 and repeat effects); the three states — absent, unreadable, ok — are answered differently.
- A park inside the loop holds the enclosing step (`holdStep`), and the wait completes by elapsing (`next = nested+1`),
  the same rule as a top-level `wait` (RFC-002 §10, deviation 2). The `parked` event carries
  `foreach: { item, itemCount, nextNestedStep }` with `itemCount` = the list length, so "item 0 of 2" is what the timeline
  says. The cursor itself is stripped from the read view (`GET /runs/:id` shows facts, not engine state).

**Grammar.** `wait` moved into the nestable tier (`FOREACH_STEP_VARIANTS`) rather than being added as a second list:
`defineForeachStep` derives both the top-level schema and the nested schema from one parameters schema, so the two tiers
cannot drift. The step-type order the capability manifest publishes is unchanged (`send, resolve, transform, wait …`).
The inline driver still refuses it, at **publish**, with the nested path (`steps[i].params.steps[j]`) — an inline run
cannot park, and a nested wait is still a park (RFC-002 acceptance 7).

**Limits unchanged:** 1–10 nested steps, ≤ 100 items, worst case ≤ 200 executions (items × nested steps) — the tick
budget the ceiling encodes. A `wait` counts as a nested step like any other; the run's step budget counts the loop once.

**What it does not do:** an `await` inside a loop is still refused. It would need a correlation key per item *and* a
per-item awaited-event identity on the run row; the cursor can name the item but `awaited_event` is a single column. That
is a run-state change, not a cursor, and half-building it would resolve the wrong item's wait.

## 3. Why the parking sub-workflow was not half-built

A parent that must wait on a child needs, at minimum:

1. a park representation meaning "waiting on child run X" (today `awaited_event` is an event name + correlation key);
2. a transition on the **child's** terminal move that finds the parent (`parent_run_id` is indexed) and advances it — i.e.
   a second writer of the parent run, which must respect the parent's lease (SRV-EX-04 / H1) or two workers can advance
   the same parent;
3. a failure path for "the child was purged/retention-deleted while the parent waited" and for cancel-in-flight.

Those are one design, and the RFC itself calls it "the next design". Shipping the data-model half (a parent row that
parks on a child nobody resumes) would be the Logic Apps failure RFC-004 D16 exists to prevent: a run that looks alive
and never moves. The v1 behaviour is unchanged and explicit — a `workflow` step whose callee parks **fails the step**
with `"… parks; a blocking sub-workflow is not supported yet"`, and `service.runSubWorkflow` validates the callee with
the inline driver so a parking callee is refused at call time.

**Follow-up (recorded, owner: the next automation lane):** `subworkflow-park` — park representation + parent-resume on
the child's terminal transition + lease-safe claim; unlock: the first operator flow that needs "do this, then when the
child is really done, do that".

## 4. OSS precedent

- **Temporal** runs a `foreach` with a timer as an in-workflow loop whose history makes each iteration's position durable
  (a replay reads the loop index from history, not from a separate table). The cursor-in-run-state shape here is the same
  idea on a `jsonb` fact instead of an event history.
- **Cadence/Temporal child workflows** have a *parent close policy* and a completion callback — proving the second gap is
  a distinct mechanism, not a flag on the first. (Temporal's `ParentClosePolicy` governs abandonment; resuming a parent
  on child completion is an explicit `await` on the child, i.e. run-state.)
- **AWS Step Functions** `Map` state cannot contain a Wait when it runs in "inline" mode and *can* when it runs in
  distributed mode — the same split this change makes: the inline driver refuses, the durable driver parks.

## 5. Evidence

| Gate | Command | Result |
|---|---|---|
| grammar | `npx vitest run packages/server/src/domains/workflows/document.test.ts` | nested wait accepted (durable), refused inline with the nested path, nested `await` still refused |
| runner | `npx vitest run packages/server/src/domains/workflows/foreach-wait.test.ts` | parks once per item, one send per item, distinct idempotency keys, cursor cleared on completion, changed-list *and* unreadable-cursor failures |
| consumer | `npx vitest run packages/server/src/domains/workflows` | 19 files / 143 tests green |
| contracts | `pnpm check:contracts` | wire-named interfaces 18 (baseline 18) |

The named cases that fail on `675702f1`: `accepts a bounded foreach … (nested wait)` in `document.test.ts`, and every
case in `foreach-wait.test.ts`.
