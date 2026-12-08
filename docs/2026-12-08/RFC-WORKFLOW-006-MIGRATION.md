# RFC — WORKFLOW-006: the machine → workflow migration (translator, parity, cutover)

**Status:** **Built** on `lane/L28` — the translator, the parity harness, the backfill plan and their tests exist and
pass (see §10). The **cutover itself is not in this lane**: commerce still runs on `domains/machines`, nothing reads a
translated document in production, and no table is dropped. §7 is the ordered handoff to L29.
**Date:** 2026-12-08
**Depends on:** [RFC-WORKFLOW-001](../2026-11-25/RFC-WORKFLOW-001-EXECUTION-MODEL.md) (§6: "ship a mechanical translator") ·
[RFC-WORKFLOW-002](../2026-11-25/RFC-WORKFLOW-002-RUNNER.md) (the run record, the driver split) ·
[RFC-WORKFLOW-004](../2026-11-25/RFC-WORKFLOW-004-VOCABULARY.md) (the grammar the translator targets) ·
[RFC-WORKFLOW-005](RFC-WORKFLOW-005-GOVERNANCE.md) (draft → publish → pin → retire, reused unchanged)
**Backlog row:** A5b ([RFC-BACKLOG-VERIFIED](../2026-12-04/RFC-BACKLOG-VERIFIED.md), row A5)
**Implementation:** `packages/server/src/domains/workflows/translate.ts`, `translate-parity.ts`, `translate-backfill.ts`

---

## 0. What is claimed, and what is not

| Claim | Evidence |
|---|---|
| The translation is a **pure function** of the definition: same input, byte-identical output (`canonicalJson`) | `translate.test.ts` → "is deterministic and canonical: key order in the definition cannot change the documents" |
| Every **seeded** machine translates, and the documents mean what the definition means | `translate-parity.test.ts` → cart **130 assertions**, inventory_reservation **44**, both `PARITY OK` |
| A construct the target model cannot express is **refused by name**, never dropped | `translate.test.ts` → 14 refusal cases (actions, guard, targets, ids, limits, names) |
| The harness **fails a naive translation** (the case a publish gate cannot catch) | `translate-parity.test.ts` → "accepts the naive documents as well-formed, then rejects their meaning" |
| The documents run on the **inline** driver (what commerce needs) | `translate.test.ts` → "produces documents both drivers accept, including the inline driver commerce will use" |
| The backfill is a **dry run by construction** and idempotent | `translate-backfill.test.ts` (8 cases) |

**Not claimed:** that the translated documents are *production* for commerce. Nothing calls them yet; the cutover, the
guard equivalence's home in the vertical, and the deletion of `domains/machines` are L29 (§7). Also not claimed: that a
declared guard equivalence is *proven* equal to its TypeScript predicate — the harness checks the declaration was carried,
and `unproven: true` says so in the artifact (§4 D2).

## 1. The gap this RFC closes

RFC-001 §6 ordered the migration in five steps and stopped at step 2: *"ship a mechanical translator `machine
definition → workflow document` (states → steps, guards → `switch`, `initial` → first step)"*. Nothing shipped. The
consequences, on `c7c6f7e8`:

| Fact | Evidence |
|---|---|
| Commerce's lifecycle still runs on XState through `domains/machines`: `start`, `transition`, a stored `currentState`, a `context` merge, and a `machine_transitions` log. | `machines/engine.ts:154-260`, `machines/machine-config.ts:19-74` |
| There is no code path from a `MachineDefinition` to a `WorkflowDocument`. Nothing in `domains/workflows` mentions a machine. | `rg "MachineDefinition" packages/server/src/domains/workflows` → no hits before this lane |
| So "delete `machines`" is blocked not by the engine's quality but by the absence of a **mapping**: without one, deleting the old engine changes what commerce means. | RFC-001 §6 step 4 |

The mechanism, in one paragraph: **the two models are not isomorphic, and the migration was blocked on saying how they
differ rather than on writing an adapter.** A machine is an event-multiplexed transition table over a persisted state; a
workflow document is a linear process started by one event. A translator is therefore a *choice* of embedding plus an
inventory of what the embedding cannot carry — and a parity harness is what turns "we chose an embedding" into "the two
sides compute the same transitions, guards, effects and terminal states". This RFC is that choice, that inventory, and
that harness; §7 is what is left for the lane that cuts over.

## 2. The two models, and what cannot be expressed

### 2.1 What each side is

| | Machine (`domains/machines`) | Workflow document (`domains/workflows`) |
|---|---|---|
| Unit | one **instance** with `currentState` + `context`, mutated by events | one **run**, started by one trigger event, advancing through steps |
| Transition | `(currentState, event, params) → target`, params merged into `context` | a step's `next`/`goto` edge, chosen by that step's own executor |
| Branch | a transition is selected by the event name | `switch` branches on **facts/input**, not on "which event arrived" |
| Waiting | none: a transition is synchronous | `wait`/`await` park a run; `await` names **exactly one** event |
| Guard | a named, registered server function `{instance, params, definition}` | a declarative condition over `{...input, ...facts}`; `expr` is refused |
| Effects | `assign`: `context := {...context, ...event.params}` | a step's executor (here: a pure `transform`) |
| Terminal | `final: true` on a state | an `end` step (or the reserved `end` target) |
| Failure | a rejected event throws `ValidationError`; the instance stays put | a step's executor fails → the run is `failed`; there is no `fail` step |

### 2.2 What the grammar cannot express (each one handled explicitly)

| # | Machine construct | Why it has no direct form | What the translator does |
|---|---|---|---|
| 1 | **A state with two or more outgoing events** (e.g. `active` has 5) | `await` names one event; there is no "await any of these", so a lifecycle document cannot be resumed by whichever event arrives | **one document per `(machine, event)`**: the document computes *one transition*. This is the embedding, not a workaround (§4 D1) |
| 2 | **The instance itself** (state + context + revision + optimistic concurrency) | a run is not an entity with a state; it has `facts` and a position | the current state is **input** (`input.state`), the merged context is **output** (`effect_<state>` fact); the caller keeps the instance |
| 3 | **A named guard** | the guard is server code (a snapshot parser, a currency normaliser, safe-integer checks); the grammar has declarative conditions only, and `expr` is `feature_not_yet` | the caller **declares** an equivalence per guard (`condition` or pure JSONata `expression`); without one the definition is refused (`unsupported_guard`) |
| 4 | **`entry`/`exit`/transition `actions`** | neither engine executes them (`machine-config.ts:81-92` refuses them) | refused (`unsupported_state_actions`), naming each location |
| 5 | **"This event does not apply" as an error** | the vocabulary has no `fail` step; `end` reports a *successful* run | a `transform` that raises `$error(...)`, so the run **fails** — the closest thing to a thrown `ValidationError`. Precedent: ASL's `Fail` state, which we do not have (§4 D3) |
| 6 | **Event spelling** | workflow event names are lower-case (`^[a-z][a-z0-9_.-]{1,127}$`); machine events are `PAYMENT_SUCCEEDED`, `addToCart` | the event is **renamed** (`payment_succeeded`, `addtocart`) and every rename is listed in the report |
| 7 | **A typed terminal flag** | a document/run has no `final`; `end` carries a free-text `reason` | the reason carries the classification: `machine-final:<state>` / `machine-state:<state>` |
| 8 | **Unreachable states** | no document node can be reached by any run | not emitted; **reported** (`unreachable_state_not_translated`, naming them) |
| 9 | **A dead end that is not `final`** | indistinguishable from a final state inside the target model, except by the reason prefix | reported (`dead_end_state_not_flagged_final`) |
| 10 | **The engine's self-transition quirk** | the engine reports a self-transition whose params change nothing as a *rejection* (`engine.ts:176-194`, `changed` is false) — engine write-path behaviour, not definition semantics | the document always computes the target; reported (`self_transition_written_as_success`) |

Every row above is a `TranslationDifference` in `report.differences` when it applies to a definition, and the parity
harness carries that list in the same artifact as the table (§5). A migration that read only the table would know what
survived; a reader of the list knows what did not.

### 2.3 The mapping, one row per source construct

The short form of §3, for the reader checking that nothing was skipped:

| Source construct | Target construct | Fidelity |
|---|---|---|
| `definition.name` | the document names' prefix (`<slug(name)>-…`) + `report.machine` | slugged; reported when it changes |
| `definition.version` | pinned in `description` + `identity: <machine>/v<version>/<event>` | preserved (§6) |
| `initial` | `report.initial`; it is an `input.state` value, not a step | preserved |
| a **state** `S` | a `dispatch` case (`when: { "input.state": S }`) and the `effect_S` / `settle_S` step pair | one step per state per event document; the state is a value, not a run position |
| a **transition** `S --event--> T` | the `dispatch` case's `goto` chain: `effect_S` → `settle_T` | same target |
| several transitions out of one state | **separate documents**, one per event | the run is per transition (§2.2 #1) |
| a **guarded** transition | `guard_S` (effective params) → `check_S` (expression only) → `gate_S` (condition or fact) → `effect_S`; `gate_S`'s default → `rejected` | declared equivalence, `unproven` flagged (§4 D2) |
| **guard params** + event params | `$merge([<canonical guard params>, input.params])` | the engine's exact precedence (§6) |
| the transition's **context effect** (the engine's `assign`) | `effect_S`: `$merge([input.context, input.params])` | same merge, as a fact (§4 D4) |
| **`actions` / `entry` / `exit`** | nothing — refused (`unsupported_state_actions`) | no execution path exists in either engine; there is no "send" to map an action onto, because an action is a bare name with no target |
| a **`final: true` state** `T` | `settle_T` with `reason: "machine-final:T"` | classification preserved, in the reason (§4 D5) |
| a **non-final** target `T` | `settle_T` with `reason: "machine-state:T"` | preserved |
| an event **not declared** for the current state, or a **failed guard** | `rejected`: `$error(...)` → the run fails | the machine throws; both leave the state unchanged (§4 D3) |
| a **`final` state with no outgoing transitions** | it only appears as a `settle_T` target; no document of its own | exact (nothing can leave it) |
| the **instance** (`currentState`, `context`, `revision`) | `input.state` / `input.context` / `input.revision`; the merged context comes back as `effect_S` | the caller keeps the instance (§4 D7) |
| `definition` status (draft/published) | RFC-005's lifecycle, one version per event document | unchanged governance |
| an **unreachable** state or a **dead end that is not final** | no node; reported | §2.2 #8/#9 |

## 3. The translation, precisely

### 3.1 The emitted document (one per `(machine version, event)`)

```
name:        <slug(machine)>-<slug(event)>          e.g. "cart-payment-succeeded"
description: 'Translated from machine definition "cart" v1 (initial: active) for event "PAYMENT_SUCCEEDED". …'
trigger:     { event: <lower-cased event> }

steps:
  dispatch (switch)      one case per source state: { when: { "input.state": S }, goto: edge_S }
                         default                 → rejected
  guard_S  (transform)   only when (S, event) is guarded: $merge([<guard params>, input.params])
  check_S  (transform)   only when the declared equivalence is an expression: its boolean result
  gate_S   (switch)      only when guarded: the declared condition, or { check_S: true }
                         default                 → rejected
  effect_S (transform)   $merge([input.context, input.params])   next → settle_T
  settle_T (end)         reason: "machine-state:T" | "machine-final:T"
  rejected (transform)   $error("Event <event> was rejected in state " & input.state)   next → end
```

Every step is addressed explicitly (`goto`/`next`), so the list order is not semantics — which is what makes the
document deterministic: the translator emits states, edges and targets in sorted order and nothing depends on the
definition's key order.

### 3.2 The input contract (documented, because it is the L29 caller's shape)

```ts
interface MachineTransitionInput {
  state: string;                      // a state of the source definition
  params?: Record<string, unknown>;   // merged into the context; params win
  context?: Record<string, unknown>;  // the instance's context
  revision?: number;                  // the caller's idempotency identity (not read by the document)
}
```

Output: the merged context is the `effect_<state>` fact; the target state and its terminal classification are the
`end` reason. A caller reads both from the run (`facts` + the `finished` event) — nothing else is needed.

### 3.3 The rules that keep it honest

- **No partial mode.** A definition with one unexpressible construct fails wholly (`MachineTranslationError` with a code
  and `constructs` naming each offender); there is no "translate the rest".
- **The translator validates its own output** with `validateWorkflowDocument` and treats a refusal as an internal error
  (`invalid_document`), so it cannot emit a document the publish gate would reject.
- **Names are derived, not mangled.** A state name must be usable as a step id *and* a fact path
  (`^[a-z][a-z0-9_]{0,55}$`); a name outside that set is refused by name, because a mangled state makes the document and
  the definition disagree about the name an operator reads. Document names and events are normalised (lower-case,
  `inventory_reservation` → `inventory-reservation`) and every normalisation is reported.
- **Guard params are preserved with the engine's precedence.** The engine calls a guard with
  `{...guard.params, ...event.params}` (`engine.ts:460`); `guard_S` materialises exactly that merge so the declared
  equivalence reads the parameters the predicate would have read.

## 4. Decisions

Each decision lists the real options with **cost**, **blast radius** and **rollback**, the OSS precedent, and the one
taken. The summary table is §5.

### D1 — The unit of translation

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| **A. One document per `(machine, event)`, input `{state, params, context}`** (chosen) | 13 documents for the cart; a caller resolves document-by-event; publishing is 13 governance acts per machine version | the workloads domain + the commerce caller | delete the documents (they are additive; nothing reads them until cutover) |
| B. One document per machine, states as steps, transitions as `await` edges | **impossible**: a state with ≥2 outgoing events needs an "await any event" step that the grammar does not have; a state with one outgoing event works, so B "works" for the inventory machine and silently stops describing the cart | a model that is right for half the machines | — |
| C. One document per machine that models the whole instance lifetime | needs the instance's lifetime to be a run: the same await-any gap, plus a run that never ends for a live cart | rewrites the runtime | — |
| D. A new step type (`dispatch`/`transition`) added to the grammar | grammar + manifest + runner + builder + client + SDK regeneration | the published contract, for one consumer | grammar change is not reversible for issued documents |

**Precedent.** AWS Step Functions: a state machine is a JSON definition and a **state machine definition cannot be
resumed by an arbitrary event** — events (callbacks) arrive at a `Task` waiting with a task token, i.e. **one** wait, one
event. Camunda 8: a BPMN process waits at an event-based gateway, which is a *modelling* construct that names its
candidate events up front — a state whose outgoing events are not known at authoring time is not expressible either.
Temporal: an execution is started per input event, with signals for the rest. All three draw the same line: **a run has
one arrival point, not a table of them**.

**Decision: A.** It is the only option that is expressible for every machine in the repository (including the cart's
13 events and its multi-event states) without adding a step type, and it keeps the target a *published* document that
RFC-004's gate, RFC-005's lifecycle and the existing runner already handle. B is rejected by fact, C by blast radius, D
by the rule that a vocabulary grows for a class of workflows, not for one migration.

**Recorded cost:** the machine's identity is now 13 document names instead of one. §6 and §7 make the mapping explicit
(`<machine>/v<version>/<event>`, plus the backfill plan), so "which documents are the cart" is a query, not a memory.

### D2 — Guards: declared equivalence, never a silent rewrite

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| **A. The caller declares one equivalence per guard (`condition` or pure JSONata `expression`); an undeclared guard refuses the definition** (chosen) | a per-guard declaration, owned by the vertical; `unproven: true` where it approximates | the workload's guard table; the harness compares the declaration, not the predicate | delete the declaration and the definition stops translating (loudly) |
| B. The translator re-implements each guard in JSONata itself | the same second implementation, hidden inside the translator | a compiler that thinks it understands `normalizeCurrency` | — |
| C. Drop the guard on an unguarded transition | 0 cost now | **silent semantic change**: `PAYMENT_SUCCEEDED` from `awaiting_payment` would mark any payment paid — the bug the guard exists to prevent (and `cart-definition.test.ts` pins that the guard is present) | — |
| D. Add cross-field conditions to the grammar (`{ "$ref": … }`, functions) | grammar + validator + runner + manifest + client | the published condition language | not reversible for issued documents |

**Precedent.** Camunda 7 → 8: expressions (JUEL) do **not** port; the migration guide says delegates and expressions
must be re-implemented as job workers and FEEL expressions, and the migration tool maps *structure*, not semantics.
AWS Step Functions `Choice` compares JSONPath against literals — like ours, it has no cross-field comparison, and the
workaround in ASL is a `Pass` state that reshapes the input first (our `transform`, D4). Temporal: activities and
signals are rewritten by the adopter; there is no predicate importer.

**Decision: A**, with the honest split recorded in the artifact: the harness compares the gate against the declaration
(`canonicalJson` equality for a condition, string equality for an expression) and the translator reports
`guard_declared_not_proven` whenever the declaration is marked unproven. The cart's guard is exactly that case: it parses
a checkout snapshot, normalises a currency and checks safe integers, so the shipped equivalence is an approximation
(§10 shows it evaluated on three inputs) and **the vertical must own it beside the guard** — the declaration lives in
`verticals/commerce` in L29, not in this lane's test file.

### D3 — How a rejected transition is expressed

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| **A. A `transform` that raises `$error(...)` — the run fails** (chosen) | one step per document; the caller maps `failed` → the machine's thrown `ValidationError` | the caller's error mapping | change the step |
| B. An `end` step with `reason: "rejected"` | cheaper | a rejected event becomes a **successful run** — the caller cannot tell "nothing happened" from "the cart moved"; the silent-no-op class the grammar exists to prevent | — |
| C. Add a `fail` step to the grammar (`{ kind: "fail", params: { reason } }`) | grammar + manifest + runner + builder + client + SDK | the published vocabulary, for a construct only this migration needs today | not reversible for issued documents |

**Precedent.** ASL has a first-class **`Fail` state** (`"Type": "Fail"`) and a `Succeed` state, precisely so a decision
can end a process as a failure; Logic Apps has "Terminate" with a status; Camunda throws BPMN error end events. Every
mature vocabulary has the construct. Ours does not, and inventing it here would couple a grammar change to a migration.

**Decision: A for this lane, with C named as the follow-up.** The rejection expression is
`$error("Event <event> was rejected in state " & input.state)` — the engine's own sentence, produced by the document,
and a throwing transform is what the runner already turns into a failed run (`runner.ts` transform executor). The revisit
trigger is in §11: if a second consumer needs "fail with a reason", `fail` is the right vocabulary addition, and this
step becomes a mechanical substitution (one step per document).

### D4 — The context effect

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| **A. One `transform` per transition: `$merge([input.context, input.params])`** (chosen) | one step; the merged object is a fact under `effect_<state>` | the document; the caller persists the fact | change the expression |
| B. A new `merge`/`assign` step type | grammar + manifest + runner + client | the vocabulary | not reversible |
| C. Fold the merge into the caller (the document ignores the params) | 0 | the effect leaves the definition and lives in commerce's request path — the *definition* would no longer say what a transition does | — |

**Precedent.** ASL `Pass` with `Parameters`/`ResultSelector`, Camunda input/output mappings, Step Functions `ResultPath`
— every declarative engine expresses "reshape the data" as an explicit step, not as a hidden rule of the engine.

**Decision: A.** It is the same merge the engine does, in the one pure evaluator the runner has, and it is the *same
string* in every document, which is what lets the harness assert the effect literally (`effects` row) instead of
inferring it. `$merge` is left-to-right and tolerates an absent `context`/`params`, matching a spread of `undefined`.

### D5 — Terminal classification

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| **A. Encode it in the `end` reason (`machine-final:<state>` / `machine-state:<state>`)** (chosen) | 0 new surface; a consumer parses a documented prefix | the caller reading the run | change the prefix (one constant) |
| B. A fact (`facts.terminal = true`) written by a step before `end` | one extra step per document | the document | — |
| C. A `final` flag on the document/run | schema + store + contract + client | the run model, for a label | — |

**Precedent.** ASL's terminal states are `Succeed`/`Fail` states; BPMN's are end events with a type. Both make the
*ending* carry the classification rather than an attribute on the process. Our `end` step is exactly that, and its
`reason` is the only field it has.

**Decision: A.** It keeps the document's step count minimal and the classification visible in the run timeline
(`finished` event, `payload.reason`), and the constant is exported (`TRANSLATED_REASON_PREFIX`) so no consumer spells the
prefix by hand.

### D6 — Migration strategy: dual-write vs one-shot backfill

Three real options for moving commerce off `domains/machines` **after** these documents exist. The unit of migration is a
*machine definition version* + the *commerce call sites*; instances are not migrated (see D7).

| | **A. One-shot backfill + cutover** | **B. Dual-write** | **C. Shadow, then one-shot (chosen)** |
|---|---|---|---|
| What runs during the window | the old engine | both engines **write** the state | the old engine writes; the inline workflow runs as a **shadow** and its outcome is compared, nothing else |
| Cost | backfill (idempotent, §6) + one cutover deploy | double writes on every commerce request; a reconciliation job; two failure modes per request | C's shadow = one extra inline run per transition (a 3–6 step document, no I/O, no parking) + a mismatch counter; then A |
| Blast radius | every machine at once; a semantic gap appears at cutover | every request for the whole window; **two sources of truth for state** — the exact failure the operating contract bans | the shadow writes a completed run row and reads nothing back; zero blast radius on state |
| Rollback | revert the deploy (documents are additive and unread) | must unwind a window of writes and decide which engine's state is real | turn the shadow off; then A's rollback |
| Evidence before cutover | the harness + staging walk | divergence counts, but only after writes happened | **field evidence**: real traffic, real contexts, mismatch count = 0 before cutover |
| Precedent | ASL: a definition is imported as a *new* state machine; nothing is converted in place. Camunda 7 → 8: process-by-process, and running 7 instances must drain — there is no in-place upgrade of a live process model | the classic strangler-fig "dual write" phase — used when there is no other way to compare, and notorious for divergence | the strangler-fig **shadow/parallel-run** phase: run the new path read-only beside the old one, compare, then switch |

**Decision: C, then A.** Dual-write (B) is rejected on the operating contract's own terms — a fix that leaves two
sources of truth is not a fix, and commerce would have two writers of `cart.currentState` for the length of the window.
Shadowing gets the property B was wanted for (evidence from real traffic) without a second writer, and it is cheap here
precisely because the translated document is synchronous and side-effect-free outside its own run row. The one-shot
backfill (A) is safe because it is **idempotent by construction**: `planMachineBackfill` reuses a published version whose
fingerprint matches, so re-running it after a partial failure converges rather than duplicating (§6, §7).

### D7 — What happens to live instances

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| **A. Instances stay where they are; only the engine changes** (chosen) | 0 data movement: the caller keeps writing `machine_instances.currentState`/`context`, and the document computes the next state | the engine swap only | revert the deploy |
| B. Turn every live instance into a workflow run | a run per instance, a state store migration, a projection back into commerce's reads, a live-data window | every open cart/order; irreversible once reads move | cannot be undone cleanly |
| C. Drain: cancel/complete live instances, start fresh on workflow runs | 0 migration code, but it discards or force-completes live carts | live orders | — |

**Precedent.** Temporal: an in-flight execution keeps its build; adopting Temporal for an existing system is a
per-use-case rewrite and old data is not imported. Camunda 8: has a *process instance migration* API inside Zeebe, but
`7 → 8` instances are not migrated — 7 keeps running until its instances finish. Kubernetes: stored objects survive a
version change; nothing rewrites them eagerly.

**Decision: A.** The translation this RFC ships is a **transition function**, not a state-store migration, so it does not
require one: `machine_instances` remains the system of record and only `engine.ts`'s implementation changes (the port
`MachineEngine.transition` can be served by an inline run behind the same shape). Recorded consequence: "delete
`domains/machines`" in the backlog is about the **engine** (`engine.ts`, `machine-config.ts`) and about moving the tables
to whatever owns commerce; it is not about deleting live rows, and B remains a separate design with its own RFC.

## 5. Decision summary

| # | Decision | Chosen | Main loser, and why |
|---|---|---|---|
| D1 | unit of translation | one document per `(machine, event)`, input `{state, params, context}` | one document per machine: not expressible (no await-any) for the cart's 5-event state |
| D2 | guards | caller-declared equivalence, `unproven` flagged, undeclared → refuse | dropping the guard: marks any payment paid; a translator-side re-implementation: a hidden second implementation |
| D3 | a rejected transition | `transform` raising `$error` → failed run; `fail` step named as follow-up | `end` with a reason: a rejection that looks like a successful run |
| D4 | the context effect | one `transform` with `$merge([input.context, input.params])` | a `merge` step type: vocabulary growth for one consumer |
| D5 | terminal classification | `end.reason` prefix `machine-final:` / `machine-state:` | a `final` flag: run-model change for a label |
| D6 | migration | shadow on live traffic, then idempotent one-shot backfill + cutover | dual-write: two writers of the state = the banned second source of truth |
| D7 | live instances | instances stay; only the engine changes | run-per-instance migration: a data migration this translation does not need |

## 6. Version and idempotency fields the translator must preserve

A migration that loses any of these is a different system pretending to be the same one.

| Source field | Where it came from | What preserves it |
|---|---|---|
| `MachineDefinition.version` | `machine_definition_versions`; an instance pins the version it started on (`engine-versioning.test.ts`) | the document's content pins it in `description` (`…v1…`), and every document carries `identity: <machine>/v<version>/<event>`; a new version therefore produces **different content**, hence a new workflow version (one machine version ≙ one workflow version per event) |
| `published` / status | `machine_definitions` + the draft/published enum | RFC-005's lifecycle, unchanged: author → publish → pin → retire; a run pins `definition_id` + `version` |
| `context` merge order | `assign({...context, ...event.params})` (`engine.ts:474-485`) | `effect_S`'s `$merge([input.context, input.params])`: left-to-right, params win; verified by evaluating the expression |
| guard params precedence | `{...guard.params, ...received.params}` (`engine.ts:460`) | `guard_S`'s `$merge([<canonical guard params>, input.params])` |
| `revision` (monotonic, per instance, unique) | optimistic concurrency (`engine.ts:157-161`) **and** the consumer dedupe key `(instanceId, revision)` on `machine_transitions` | carried in `MachineTransitionInput.revision`; the run id is the occurrence identity and `facts[stepId]` is the per-step idempotency key (the runner's `export`/`send` keys are `{runId}:{stepId}`, RFC-004 D18) |
| `params` of the event | `commitTransition` stores them on the log | `input.params`; the document never invents or drops a param |
| the definition's content itself | `jsonb` document | `fingerprintOf(document)` — the value the backfill compares to answer "already translated?" (`translate-backfill.ts`) |
| the machine's name | `machine_definitions.name` | `report.machine` + the identity; the document *name* is a slug (`inventory_reservation` → `inventory-reservation`) and the normalisation is reported |

## 7. Migration order (the handoff to L29), and rollback

Each step has an explicit owner, a gate and a way back. Steps 1–2 are prerequisites; 3 is the evidence step; 4 is the
cutover; 5 is the deletion.

1. **Move the guard equivalence beside the guard** — `verticals/commerce` (the shipped one is in the parity fixture and is
   marked `unproven`). Gate: the equivalence is a pure JSONata expression that evaluates to a boolean on the three
   shape cases the fixture pins. Rollback: none needed (no consumer yet).
2. **Dry-run the backfill** — `planMachineBackfill(sources, targets, { guards })` over every definition **version**
   (not only the head: an instance pins its start version). Read the plan's `create` / `new-version` / `reuse` counts and
   its `refused` list. Gate: `refused === []` and the parity harness is green for every source. Rollback: it writes
   nothing (`dryRun: true` is the type).
3. **Publish the documents and shadow** — publish each document through RFC-005's lifecycle; on every commerce
   transition, start the translated document **inline** with `{state, params, context, revision}` and compare its outcome
   (`effect_<state>` fact + `end` reason) with the machine's actual result. Count mismatches; act on none. Gate: zero
   mismatches over a bounded window (and the shadow's own run retention is irrelevant — inline runs finish in the same
   request).
4. **Cut over** — serve `MachineEngine.transition` from the inline workflow behind the existing port: the caller keeps
   writing the instance, the document computes the transition. Nothing else in commerce changes. Gate: the shadow's
   mismatch count was zero, the scoped tests are green, and the commerce surfaces pass the live walk (coordinator).
   Rollback: revert the deploy; the documents remain published and unread (harmless), and no instance row was rewritten.
5. **Delete the engine** — `engine.ts`, `machine-config.ts`, the XState dependency from this path, and the
   `domains/machines` bootstrap wiring; move the instance/storage code to its new owner. Gate: `rg "xstate"` has no
   engine hit, the machine HTTP routes still answer from the moved storage, and the A5 row's "load harness" is run.
   Rollback: the commit is self-contained; reverting restores the engine, because no data changed.

**Why this order and not "backfill then flip in one deploy":** the shadow is what makes the cutover a decision rather
than a hope, and it is only affordable because the translation is a *pure transition function* — the shadow costs one
short inline run and writes no state. Steps 1 and 2 are already expressible today; step 3 needs the commerce call site
(L29); steps 4–5 are the deletion.

**Rollback of this RFC's own artifacts:** nothing in this lane is read by production, so deleting the three modules and
their tests restores `c7c6f7e8`'s behaviour exactly. No migration, no column, no table.

## 8. What this RFC does not do (recorded, with triggers)

| Not done | Why | Trigger to revisit |
|---|---|---|
| The commerce cutover, the shadow, and the deletion of `domains/machines` | L29's scope (§7); this lane may not touch commerce or bootstrap | the L29 dispatch |
| A `fail` step in the grammar | D3: a vocabulary change coupled to one migration would be a grammar change for a consumer, not a class | a second consumer needs "fail with a reason", or the `$error` step's `transform:` prefix confuses an operator |
| Cross-field conditions in the grammar (so a guard like the cart's is declarative) | D2: a published-condition-language change, not a translation | a third guard needs a cross-field comparison, or the declared equivalence diverges in the shadow |
| A guard/instance/`state` contract in `@noname/contracts` | the translator consumes `MachineDefinition` (already in the contracts package) and emits `WorkflowDocument` (already there); no new wire type is needed | a consumer outside the server needs the translated input shape |
| Migrating live instances to runs | D7: the translation is a transition function; the instance store is untouched | a decision to make run state the system of record for carts |
| A concrete backfill script with a database reader | this lane's constraint: no applied migration; the **plan** is pure and tested, and the reader is 20 lines in L29 | L29 |
| An operator-facing "what changes" page | the plan and the parity table are the data; rendering them is client work | the migration is scheduled |

## 9. OSS precedent, collected

| System | What it does | What we took | What we did not |
|---|---|---|---|
| **AWS Step Functions (ASL)** | a state machine is JSON; `Choice` branches on JSONPath vs literals; `Pass` reshapes data; terminal states are `Succeed`/`Fail`; a callback resumes one waiting `Task` | one document per process; the effect as an explicit reshape step (D4); terminal classification on the ending (D5); **a `Fail` state is the construct we lack** (D3) | ASL's `Task`/callback model: our `await` is one event per wait, which is exactly why D1's per-event unit is needed |
| **Camunda 7 → 8** | a diagram converter maps *structure*; expressions (JUEL) and delegates do **not** port and must be re-implemented (FEEL, job workers); running 7 instances are not migrated — 7 keeps running until they drain | guards/expressions are declared per construct, never auto-ported (D2); no in-place instance migration (D7); process-by-process cutover (D6) | the "same vendor, two products, a migration tool" situation: we have one engine and a parity harness instead |
| **Temporal** | code-first: adopting it for an existing system is a per-workflow rewrite; in-flight executions keep the build they started on (worker versioning); signals resume an execution | a run keeps the version it pinned (RFC-005), and a definition version is never retargeted under a run (§6) | no replay/history-patching: our definitions are data, which is the whole point |
| **Strangler-fig (Fowler); parallel run** | run the new path beside the old one and compare outputs before switching; never two writers of the same state | the shadow phase of D6, and the refusal of dual-write | no long-lived dual write |
| **Serverless Workflow / Open Workflow DSL** | `switch` + `end` + `wait` as first-class data primitives, close to our grammar | vocabulary sanity: our target shape is mainstream, not bespoke | — |

## 10. Acceptance — the tests that prove each rule

All in `packages/server/src/domains/workflows/`. The **operation** cases cannot exist on `c7c6f7e8` (the modules do not
exist); the parent-failing case is the one that would have passed a publish gate on the parent.

| Rule (RFC section) | Test |
|---|---|
| the emitted shape is the documented one, exactly (§3.1) | `translate.test.ts` → "emits the documented document shape" |
| determinism: key order cannot change the output; a re-run mints nothing (§3, §6) | `translate.test.ts` → "is deterministic and canonical: key order in the definition cannot change the documents" |
| the definition version survives in identity, description and report (§6) | `translate.test.ts` → "preserves the definition version in the identity, the description and the report" |
| the effect is the engine's merge, executed (§D4) | `translate.test.ts` → "writes the machine's context merge as the one canonical effect expression" |
| a rejected transition **fails** the run (§D3) | `translate.test.ts` → "fails the run on a rejected transition instead of ending it successfully" (evaluates the expression and expects it to throw) |
| a guarded transition materialises the effective guard params and gates on the declared condition (§D2, §3.3) | `translate.test.ts` → "materialises the effective guard params and gates on the declared equivalence" |
| an expression equivalence is evaluated by its own step and switched on (§D2) | `translate.test.ts` → "evaluates an expression equivalence in its own step and switches on the result" |
| event renames and document-name normalisation are reported, not silent (§2.2 #6) | `translate.test.ts` → "renames events to the grammar's lower-case vocabulary, and says so", "normalises a machine name the grammar's document-name rule cannot carry" |
| every document passes the **inline** driver's gate (§D1, the commerce target) | `translate.test.ts` → "produces documents both drivers accept, including the inline driver commerce will use" |
| the model differences are reported once each (§2.2) | `translate.test.ts` → "reports every model difference it cannot erase" |
| the naming rules are exported so a caller can predict a name (§3.3) | `translate.test.ts` → "names the naming rules it applies, so a caller can predict a document's name" |
| one event can be translated on demand; an unknown event is refused (§7 step 2) | `translate.test.ts` → "translates one event on demand, and refuses an event the definition does not have" |
| **every unexpressible construct is refused by name** (§2.2 #3/#4/#8, §3.3) | `translate.test.ts` → 14 cases: entry/exit/transition actions, unknown target, two state-id shapes, unknown initial, undeclared guard, no transitions, an invalid event name, an event-name collision, an over-long document name, an empty/duplicate guard declaration, a switch wider than the grammar |
| no partial translation exists (§3.3) | `translate.test.ts` → "never returns a partial result: one unexpressible construct fails the whole definition" |
| **parity over every seeded machine** (§5 artefacts, §10 counts) | `translate-parity.test.ts` → cart **130 assertions**, inventory_reservation **44**, all seven rows `ok`, `differences: []`, plus the pinned declared-difference lists |
| the parity table is the evidence a review reads (§5) | `translate-parity.test.ts` → "renders the evidence table a review reads" (asserts the table and the declared list) |
| the declared guard equivalence is executable, not decoration (§D2) | `translate-parity.test.ts` → "checks that the declared guard equivalence really is executable JSONata" (true on a match, false on an amount mismatch and on a currency mismatch) |
| representative shapes the seeds lack: a guard with params, a self-transition, an unreachable state (§2.2 #8/#9/#10) | `translate-parity.test.ts` → "holds for a guarded, self-transitioning machine with an unreachable state", "keeps the guard's own params in the document, merged under the event's" |
| **the harness fails the naive translation** — valid documents, wrong meaning (the parent-failing case) | `translate-parity.test.ts` → "accepts the naive documents as well-formed, then rejects their meaning": 126 comparisons, **4 failing rows** (`guards`, `effects`, `terminal_classification`, `rejection`) with **20 named mismatches**; the naive documents **pass** `validateWorkflowDocument({driver:"inline"})` |
| a single silently-wrong target is caught (§7 step 3) | `translate-parity.test.ts` → "rejects a translation whose target is silently wrong" (`transition_target`, naming event, state and both targets) |
| the extractor refuses an unreadable document rather than returning an empty table (§5) | `translate-parity.test.ts` → "throws rather than returning an empty table", "throws when two documents claim the same trigger" |
| the backfill is a dry run and idempotent (§D6, §7 step 2) | `translate-backfill.test.ts` → "plans one document per machine event and never writes", "is idempotent: a re-run against the published results reuses everything" |
| a refusal is carried, never skipped (§7 step 2) | `translate-backfill.test.ts` → "refuses a definition it cannot express, with the code and the constructs" (the cart without a guard declaration is refused **and** the inventory machine still plans) |
| an older pinned version is planned, not only the head (§6, §7 step 2) | `translate-backfill.test.ts` → "plans an older pinned version, not only the head" (v1 and v2 of the cart → 26 documents, two different fingerprints per event) |

**Counts on `lane/L28`:** 49 new cases in three files (28 + 13 + 8), 174 parity comparisons over the two seeded machines,
14 refusal cases, and the whole `domains/workflows` suite at **341 passed / 12 skipped** (the DB-only integration file
skips without `DATABASE_URL`).

## 11. Revisit triggers (one list, so this RFC can be re-opened honestly)

1. **A second consumer needs "fail with a reason"** → D3 becomes a `fail` step and the `$error` transform is replaced
   mechanically (one step per document).
2. **The declared guard equivalence diverges in the shadow** → D2: the vertical's declaration is wrong; either fix the
   declaration or add cross-field conditions to the grammar (a published-language change).
3. **A third guard needs a cross-field comparison** → the same grammar question, with two more data points.
4. **A machine with a state that has more than one outgoing event must be a *single* document** → D1 is wrong for that
   consumer; the grammar needs an "await any of" step, which is a different project.
5. **Instances must become runs** → D7 flips; that is a state-store migration with its own RFC, not a translator change.
6. **The document count per machine version becomes an operational problem** (13 governance acts) → a name-level
   publish verb, or a "set of documents" governance object; not a change to the translation.
7. **`domains/machines` is deleted** → the guard equivalence must have moved to the vertical (step 1 of §7) and the
   `MachineDefinition` import in `translate.ts` retargets to whatever owns the shape; the `@noname/contracts`
   declaration is the reason this is one import.
8. **The run model gains a terminal-reason field** → D5's prefix parsing can become a typed read; the constant is the
   single place to change.

---

## Appendix — files

```
packages/server/src/domains/workflows/
  translate.ts             # the pure translator: read → validate → documents + report; typed refusals
  translate.test.ts        # 28 cases: the shape, determinism, guards, effects, rejection, 14 refusals
  translate-parity.ts      # machineTable / extractTranslatedTable / compareTranslation / formatParityReport
  translate-parity.test.ts # 13 cases: the seeded machines, representative shapes, the naive-translation failure
  translate-backfill.ts    # planMachineBackfill / formatBackfillPlan: a dry run by construction
  translate-backfill.test.ts # 8 cases: create / new-version / reuse / refused / older pinned versions
  index.ts                 # the domain barrel re-exports all three modules
```

No new table, no column, no migration, no contract change: a translated document is a `WorkflowDocument`, which is what
RFC-004 already publishes and RFC-005 already governs.
