# Decision — the end state of `domains/machines` (what survives the cutover)

**Status:** decided 2026-12-08 by lane L30 (A5b part 2b, round 2), for L31 to execute. **Scope:** the **instance store** and the
schema, not the transition computer (that deletion is RFC-006 §7 step 6.1 and is settled).
**Supersedes:** the ambiguity the reviews found — round 1's RFC attributed the decision to L30 ("L30's decision, not this
RFC's") while L30 deferred it to L31, so nobody owned it (review P1-9).

---

## 1. The question

RFC-006 §7 step 6 deletes the **transition computer** (`transition-computer.ts`, `machine-config.ts`'s XState half, the
`xstate` dependency). It then lists, as step 6.6:

> the `machine_instances` / `machine_transitions` / `machine_definitions` schema and the orchestrator's storage, once the
> instance store is the system of record elsewhere (L30's decision, not this RFC's) — the instance and transition rows are
> live data, not just code.

That sentence names a decision and assigns it to a lane that never took it, and it couples two different things: deleting the
*computer* (safe, gated by the shadow) and **relocating live data** (a different deliverable with a different gate). The
question to answer: after the cutover, what owns `machine_instances`, `machine_transitions`, `machine_definitions` and the
orchestrator's storage?

## 2. Options

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| **A. The tables and their owner stay; `domains/machines` is reduced to a storage + orchestrator + routes domain** (chosen) | zero data movement: the orchestrator and storage are what §6.1 *keeps*; the domain shrinks by deleting the computer | the computer only — which the shadow has proven | revert the deletion commit while the last window was clean |
| B. Move the instance store and orchestrator into a new domain (e.g. `domains/carts`) as part of L31 | a new domain, its ports, its composition, its test migration; the machine HTTP routes and the agent-tool normalizer move with it | every commerce write path, in the same round as the cutover | two changes at once: a revert restores both the computer and the move |
| C. Delete the instance tables and make `workflow_runs` the system of record | a state-store migration for every live cart, a projection for every read, a drain window | every open cart/order; irreversible once reads move | not cleanly reversible |
| D. Keep everything as it is (no cutover) | zero | none | — (this is the status quo the cutover exists to leave) |

## 3. Why A

1. **It is the only option that keeps the cutover a single, reversible question.** §6.1's change is one line of composition;
   the orchestrator, the CAS, the projection pipeline, the relay and the storage are already the half that survives
   (RFC-006 §12.1). Moving them in the same round would make the cutover two migrations with one revert button.
2. **The deletion is about the *computer*, not the data.** RFC-006 D7 already decided that live instances are **not**
   migrated: the translation is a transition function, and `machine_instances` remains the system of record. Nothing about the
   computer's deletion changes which table owns the instance.
3. **The step-6.6 condition is not met and will not be met by L31.** "Once the instance store is the system of record
   elsewhere" describes option B or C; neither is L31's work, and both need their own RFC — B because it is a domain move, C
   because it is a data migration D7 refuses without a product decision.
4. **Precedent.** The repo already treats a domain factory as a *composition* bundle, not a service: `domains/machines`
   exposes storage, engine, routes and relay as one factory (`createMachineDomain`). Reducing what is inside is a normal
   change; re-homing it is a new ownership boundary and belongs with the domain that will own it.

## 4. The decision

> **L31 executed this, with one departure it records rather than assumes** (2026-12-08, RFC-006 §13.8.3): the list below
> names `guard-registry.ts` and `machine-config.ts` as survivors. After the computer swap neither had a production reader —
> the guard a transition evaluates is a condition inside the published document, and the only reader of the normalised shape
> was the XState actor builder — so **both were deleted with the computer**, and `machine-definition.ts` (a shape check, not
> a translation) took the normaliser's place. A registry nothing evaluates is a second source of truth for the payment rule,
> which is the defect class the L30 P0 belonged to. Everything else below holds exactly as decided, including the tables.

1. **L31 deletes the transition computer** (RFC-006 §7 step 6.1) and **keeps**, in `domains/machines`:
   - `adapters/postgres.ts` — every instance/transition/definition write path, plus `createMachineDefinitionVersionReader` and
     `createMachineInstancePinnedCounter` (which step 6.5/6.7 protect);
   - `engine.ts` — the orchestrator;
   - `schema.ts` and the tables `machine_instances`, `machine_transitions`, `machine_definitions`, `machine_definition_versions`;
   - the HTTP routes and the agent-tool normalizer until their own steps (6.2, 6.3);
   - `transition-port.ts`, `guard-registry.ts`, `machine-config.ts`.
2. **No data moves, no table is dropped, no rename.** The cutover writes the same instance rows through the same CAS.
3. **Moving the instance store / orchestrator is a new deliverable (A5c)**, itself needing an RFC: either "the machines domain
   is renamed and re-homed" (mechanical, low risk) or "runs become the system of record" (RFC-006 D7's flip, a data migration).
   The coordinator owns adding that row; L30 does not create backlog rows outside its lane.
4. **`machine_definition_versions` and its reader survive all of L31** (step 6.7): they are the mapping of record
   (`machine-version-map.ts`) until the mapping becomes a stored row (RFC-006 §8's trigger).

**Recorded consequence for the backlog row A5:** "delete `domains/machines`" is, precisely, *delete the transition computer and
the dead half of the domain*; the instance store survives and its move is A5c. The A5 row's wording is corrected in
`docs/2026-12-04/RFC-BACKLOG-VERIFIED.md` to say so.

## 5. What would reopen this

- A decision to make `workflow_runs` the system of record for carts (option C): then the instance store is drained and the
  tables go, with a data migration and a product decision behind it.
- The instance store needing to be written by something other than the machines domain (e.g. a second vertical owning carts):
  then B becomes the cheap option, because the move would be forced by ownership rather than invented.
- A schema change that the machines tables cannot carry (a cart state the columns cannot represent): the same as C.
