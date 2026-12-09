# RFC — WORKFLOW-006: the machine → workflow migration (translator, parity, cutover)

**Status:** **Built (round 3)** on `lane/L28` — translator, parity harness, backfill plan, **and an execution acceptance
test that advances every emitted document through the real runner** (see §0.1 and §10). "Built" means: the documents
execute. It does **not** mean the cutover: commerce still runs on `domains/machines`, nothing reads a translated document
in production, no table is dropped, and §7 is the ordered handoff — now with the three prerequisites round 3 named
(pinned start, engine-actored seam, engine split).
**Date:** 2026-12-08 (round 3: the P0 below; §0.1 records what changed and what is no longer claimed)
**Depends on:** [RFC-WORKFLOW-001](../2026-11-25/RFC-WORKFLOW-001-EXECUTION-MODEL.md) (§6: "ship a mechanical translator") ·
[RFC-WORKFLOW-002](../2026-11-25/RFC-WORKFLOW-002-RUNNER.md) (the run record, the driver split) ·
[RFC-WORKFLOW-004](../2026-11-25/RFC-WORKFLOW-004-VOCABULARY.md) (the grammar the translator targets) ·
[RFC-WORKFLOW-005](RFC-WORKFLOW-005-GOVERNANCE.md) (draft → publish → pin → retire, reused unchanged)
**Backlog row:** A5b ([RFC-BACKLOG-VERIFIED](../2026-12-04/RFC-BACKLOG-VERIFIED.md), row A5)
**Implementation:** `packages/server/src/domains/workflows/translate.ts`, `translate-parity.ts`, `translate-backfill.ts`,
`translate-execution.test.ts`

---

## 0. What is claimed, and what is not

| Claim | Evidence |
|---|---|
| **The documents execute**: every emitted document of every seeded machine runs through `advance()` and lands on the definition's own target | `translate-execution.test.ts` (6 cases: all 17 documents, 17 transitions; the unhandled-state failure; the guarded transition both ways; a condition-shaped guard both ways) |
| The translation is a **pure function** of the definition: same input, byte-identical output (`canonicalJson`, codepoint ordering) | `translate.test.ts` → "is deterministic and canonical: key order in the definition cannot change the documents", "orders by codepoint, not by the host's collation" |
| Every **seeded** machine translates, and the documents mean what the definition means | `translate-parity.test.ts` → cart **158 assertions**, inventory_reservation **54**, both `PARITY OK` (the harness now also *executes* the effect and guard-params expressions) |
| A construct the target model cannot express is **refused by name**, never dropped | `translate.test.ts` → **18 refusal cases** (actions, guards, targets, ids, limits, names, collisions, a final state with transitions, a condition written in a transform's scope) |
| The harness **fails a naive translation** (the case a publish gate cannot catch) | `translate-parity.test.ts` → "accepts the naive documents as well-formed, then rejects their meaning" (20 mismatches, pinned) |
| Every declared step belongs to a chain (a valid extra step cannot hide) | `translate-parity.test.ts` → "reports a step no chain reaches, even though the document still validates" |
| The backfill is a **dry run by construction**, converges after a crash and plans pinned versions as versions | `translate-backfill.test.ts` (10 cases) |

**Not claimed:** that the translated documents are *production* for commerce. Nothing calls them yet; the cutover, the
pinned start, the guard equivalence's home in the vertical and the split/deletion of `domains/machines` are L29 (§7).
Also not claimed: that a declared guard equivalence is *proven* equal to its TypeScript predicate — the harness checks the
declaration was carried and executes it, and `unproven: true` plus the class table in `translate-test-helpers.ts` says
which predicate classes it drops (§4 D2).

### 0.1 Round 3 — the P0, and what it changed

Rounds 1–2 shipped a translation whose **dispatch selector could never match**. The emitted `when: { "input.state": S }`
is resolved against the runner's switch scope `{ ...input, ...facts }` (`runner.ts` `executeSwitch`), where the path is
top-level; `input.state` resolves to `input.input.state`. Every document therefore fell through to its rejection step and
every run failed with `transform: [object Object]`. **49 green tests and 130/44 parity assertions coexisted with documents
that rejected everything**, because the three reads available were shape (validator), structure (my own extractor, which
re-read the translator's literal) and nothing that ran the thing.

| What was wrong | What changed |
|---|---|
| the selector is a **scope path**, not a field path | emitted as `{ state: S }`; pinned by a shape test *and* by execution (§3.1) |
| the harness could not see dead documents | three reads now: the definition, the documents, and **the runner**; the effect and guard-params expressions are **evaluated**, not compared as strings (§5) |
| a rejected run reported `[object Object]` | `runner.ts` `messageOf` reads a thrown value's own `message` (JSONata's `$error` throws a plain object); asserted on the run's `error` (§10) |
| acceptance was "documents validate" | acceptance is "documents **execute**": `translate-execution.test.ts` is a merge gate for this RFC |

Also folded from round 3: the version/pin gap (§6), the cutover's actor seam and the engine's split (§7), the shadow's
write cost (§4 D6, §8), and ten accuracy/completeness defects in this document's own claims (§2.2, §2.3, §3.1, §5).

**Round 4 (delta review) — three corrections, recorded rather than tidied away:**

| Claim that was wrong | What changed |
|---|---|
| "`MachineTransitionInput.revision` was removed" — it was still declared and exported, with a comment contradicting §6 | **deleted** (the interface, the field and the comment clause); no reader existed. The idempotency story is §6's, unchanged: the machine's revision stays in the machine store, the run id is the occurrence identity, `{runId}:{stepId}` is the per-step key |
| §7 said "steps 1–4 are already expressible today" — step 3 needs a deployment (load harness, p95/write budget) and step 4 needs the commerce call site, and step 4's `startRun` cannot carry a version or a storefront actor | restored to **1–2 today; 3–4 need the deployment and the commerce call site (L29); 5 needs the three seams**, and step 4 now names the shadow's start mechanism (`createRun` + `advance` with the platform actor, as the execution test does, or the actor seam first) |
| the planner's collision text said "neither is planned" while the first identity wins | text and comment corrected: **planned once, deterministically, both identities reported, the collision count gates the migration** |

The P0 class also had a **second door** — a condition-shaped guard written in a transform's scope
(`{ "input.state": … }`) is valid grammar, saturates parity and can never match, because a switch's scope is
`{ ...input, ...facts }`. It is now (a) refused at declaration (`invalid_guard_equivalence`, naming the guard and the
path) and (b) covered by an execution case that proves a condition guard opens and closes the gate in that scope (§10).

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
| Guard | a named, registered server function `{instance, params, definition}` | a declarative condition over the **switch scope** `{...input, ...facts}` (top-level paths); `expr` is refused |
| Effects | `assign`: `context := {...context, ...event.params}` | a step's executor (here: a pure `transform`, whose scope is `{ facts, input }`) |
| Terminal | `final: true` on a state | an `end` step (or the reserved `end` target) |
| Failure | a rejected event throws `ValidationError`; the instance stays put | a step's executor fails → the run is `failed`; there is no `fail` step |

### 2.2 What the embedding cannot carry — and how each one is handled

The disposition matters: **handled** (the embedding represents it), **reported** (representable but lossy, named in
`report.differences`), **refused** (no faithful form, so the definition is rejected by name).

| # | Machine construct | Why it has no *direct* form | Disposition |
|---|---|---|---|
| 1 | **A state with two or more outgoing events** (e.g. `active` has 5) | `await` names one event; there is no "await any of these", so a lifecycle document cannot be resumed by whichever event arrives | **handled** by the embedding: one document per `(machine, event)` (§4 D1) |
| 2 | **The instance itself** (state + context + revision + optimistic concurrency) | a run is not an entity with a state; it has `facts` and a position | **reported** (`run_per_transition`): the current state is input, the merged context is the `effect_<state>` fact, the caller keeps the instance |
| 3 | **A named guard** | the guard is server code (a snapshot parser, a currency normaliser, safe-integer checks); the grammar has declarative conditions only, and `expr` is `feature_not_yet` | caller **declares** an equivalence; **refused** (`unsupported_guard`) if undeclared, **reported** (`guard_declared_not_proven`) when the declaration approximates |
| 4 | **`entry`/`exit`/transition `actions`** | neither engine executes them (`machine-config.ts:81-92` refuses them); an action is a bare name with no target, so there is nothing to map onto a `send` | **refused** (`unsupported_state_actions`) |
| 5 | **"This event does not apply" as an error** | the vocabulary has no `fail` step; `end` reports a *successful* run | **reported** (`rejection_is_a_run_failure`): a `transform` raises `$error(...)`, so the run fails — the closest thing to a thrown `ValidationError` (§4 D3) |
| 6 | **Event spelling** | workflow event names are lower-case (`^[a-z][a-z0-9_.-]{1,127}$`); machine events are `PAYMENT_SUCCEEDED`, `addToCart` | **reported** (`event_renamed`): renamed and listed; representable, but the rename is a contract change for an emitter |
| 7 | **A typed terminal flag** | a document/run has no `final`; `end` carries a free-text `reason` | **reported** (`terminal_state_in_end_reason`): `machine-final:<state>` / `machine-state:<state>` |
| 8 | **A state unreachable from `initial`** | a run can never enter it — but if it has outgoing transitions it is still a **dispatch source**, so its documents exist and parity still sees its targets | **reported** (`unreachable_state_not_translated` names them); reachability is a parity row, not a document feature |
| 9 | **A dead end that is not `final`** | indistinguishable from a final state inside the target model, except by the reason prefix | **reported** (`dead_end_state_not_flagged_final`) |
| 10 | **The engine's self-transition quirk** | the engine reported a self-transition whose params change nothing as a *rejection* (`engine.ts:176-194`, `changed` is false) — engine write-path behaviour, not definition semantics | **reported** (`self_transition_written_as_success`). **Post-cutover this is a caller-visible change, accepted and recorded:** the document takes the declared edge, so `addToCart` with identical params on `active`, or `clear` on an empty cart, answers **200 and commits a revision** where the XState engine answered 400. It is asserted over the real HTTP routes (`cutover-money-path.test.ts`) and in `apps/docs/docs/reference/api/machines.md`. |
| 11 | **A `final: true` state with outgoing transitions** | XState reaches a final state with `status: "done"` and then **ignores every event on it** (verified against xstate v5), so the declared transition is dead config; a document would take it | **refused** (`final_state_with_outgoing_transitions`): the definition contradicts itself and picking either answer would invent behaviour |
| 12 | **Two constructs that slug to one document name** (`a-b` + `a bb` vs `a` + `b-bb`, or two events of one machine) | the name is the document's identity in `workflow_definitions`, so one would overwrite the other | **refused** (`document_name_collision`; the backfill plan reports it as a `collision` and plans only the first) |

Rows 2 and 5–10 are `TranslationDifference`s in `report.differences` when they apply to a definition, and the parity
harness carries that list in the same artifact as the table (§5). A migration that read only the table would know what
survived; a reader of the list knows what did not. Rows 1, 3, 4, 11 and 12 never reach a document: they are either the
embedding itself or a named refusal.

### 2.3 The mapping, one row per source construct

The short form of §3, for the reader checking that nothing was skipped:

| Source construct | Target construct | Fidelity |
|---|---|---|
| `definition.name` | the document names' prefix (`<slug(name)>-…`) + `report.machine` | slugged; reported when it changes |
| `definition.version` | pinned in `description` + `identity: <machine>/v<version>/<event>`; the **pin** itself is the run's `(definition_id, version)` — see §6 | preserved as a row, not as a document field (§6) |
| `initial` | `report.initial`; it is an input `state` value, not a step | preserved |
| a **state** `S` | a `dispatch` case (`when: { state: S }`) and the `effect_S` step | the state is a value, not a run position |
| a **transition** `S --event--> T` | the `dispatch` case's `goto` chain: `effect_S` → `settle_T` | same target |
| several transitions out of one state | **separate documents**, one per event | the run is per transition (§2.2 #1) |
| a **guarded** transition | `guard_S` (effective params) → `check_S` (expression only) → `gate_S` (condition or fact) → `effect_S`; `gate_S`'s default → `rejected` | declared equivalence, `unproven` flagged (§4 D2) |
| **guard params** + event params | `$merge([<canonical guard params>, input.params])` | the engine's exact precedence (§6) |
| the transition's **context effect** (the engine's `assign`) | `effect_S`: `$merge([input.context, input.params])` | same merge, as a fact (§4 D4) |
| **`actions` / `entry` / `exit`** | nothing — refused (`unsupported_state_actions`) | no execution path exists in either engine; there is no "send" to map an action onto, because an action is a bare name with no target |
| a **`final: true` state** `T` | `settle_T` — one step per **target** state, shared by every transition that lands there — with `reason: "machine-final:T"` | classification preserved, in the reason (§4 D5) |
| a **non-final** target `T` | `settle_T` with `reason: "machine-state:T"` | preserved |
| an event **not declared** for the current state, or a **failed guard** | `rejected`: `$error(...)` → the run fails | the machine throws; both leave the state unchanged (§4 D3) |
| a **`final` state with no outgoing transitions** | it only appears as a `settle_T` target; no document of its own | exact (nothing can leave it) |
| the **instance** (`currentState`, `context`) | the run input's `state` / `context`; the merged context comes back as `effect_S` | the caller keeps the instance (§4 D7) |
| `definition` status (draft/published) | RFC-005's lifecycle, one version per event document | unchanged governance |
| an **unreachable** state, a **dead end that is not final**, a **final state with transitions** | reported, reported, refused | §2.2 #8/#9/#11 |

## 3. The translation, precisely

### 3.1 The emitted document (one per `(machine version, event)`)

```
name:        <slug(machine)>-<slug(event)>          e.g. "cart-payment-succeeded"
description: 'Translated from machine definition "cart" v1 (initial: active) for event "PAYMENT_SUCCEEDED". …'
trigger:     { event: <lower-cased event> }

steps:
  dispatch (switch)      one case per source state: { when: { state: S }, goto: edge_S }
                         default                 → rejected
  guard_S  (transform)   only when (S, event) is guarded: $merge([<guard params>, input.params])
  check_S  (transform)   only when the declared equivalence is an expression: its boolean result
  gate_S   (switch)      only when guarded: the declared condition, or { check_S: true }
                         default                 → rejected
  effect_S (transform)   $merge([input.context, input.params])   next → settle_T
  settle_T (end)         reason: "machine-state:T" | "machine-final:T"
  rejected (transform)   $error("Event <event> was rejected in state " & input.state)   next → end
```

**The two scopes, stated once, because conflating them is what round 3 fixed:**

| Step | Scope the executor builds | A path in it looks like |
|---|---|---|
| `switch` (`dispatch`, `gate_S`) | `{ ...input, ...facts }` (`runner.ts` `executeSwitch`) | `state`, `context.amount`, `params.amount`, `guard_S.limit` (fact key) |
| `transform` (`guard_S`, `check_S`, `effect_S`, `rejected`) | `{ facts, input }` | `input.context`, `input.params`, `facts.guard_S` |

The emitted selector is therefore `state`, **not** `input.state`: the latter resolves to `input.input.state` and matches
nothing, so every document would fall through to `rejected` (round 3's P0 — `translate-execution.test.ts` is the read
that catches it).

Step **order** carries no routing meaning: every step is addressed explicitly by `goto`/`next`. The three exceptions are
the grammar's own and are deterministic here: a `switch`'s cases are evaluated in order (first match wins, default last —
the translator emits them sorted), the dispatch's default is last, and a step with no `next`/`goto` falls through to the
following step (the translator never relies on that: every step that continues names its successor).

### 3.2 The input contract (documented, because it is the L29 caller's shape)

```ts
interface MachineTransitionInput {
  state: string;                      // a state of the source definition (the dispatch's `state`)
  params?: Record<string, unknown>;   // merged into the context; params win
  context?: Record<string, unknown>;  // the instance's context
}
```

Output: the merged context is the `effect_<state>` fact; the target state and its terminal classification are the
`end` reason. A caller reads both from the run (`facts` + the `finished` event) — nothing else is needed. A failure is
the machine's rejection: `run.status === "failed"` and `run.error` reads
`transform: Event <event> was rejected in state <state>` (the runner surfaces a thrown value's `message`; round 3 fixed
`messageOf`, which had rendered JSONata's plain-object throw as `[object Object]`).

The machine's `revision` is **not** part of this contract: the document never reads it, and the pin/idempotency lives
where it already does (§6).

### 3.3 The rules that keep it honest

- **No partial mode.** A definition with one unexpressible construct fails wholly (`MachineTranslationError` with a code
  and `constructs` naming each offender); there is no "translate the rest".
- **The translator validates its own output** with `validateWorkflowDocument` and treats a refusal as an internal error
  (`invalid_document`), so it cannot emit a document the publish gate would reject — **and the documents are executed**
  (`translate-execution.test.ts`), because a validator only proves a shape. The declared guard equivalences are validated
  where they are declared (a condition through the published `workflowConditionSchema`; an expression through the runner's
  own parser), so a typo is a named `invalid_guard_equivalence` rather than a late document error.
- **Names are derived, not mangled.** A state name must be usable as a step id *and* a fact path
  (`^[a-z][a-z0-9_]{0,55}$`); a name outside that set is refused by name, because a mangled state makes the document and
  the definition disagree about the name an operator reads. Document names and events are normalised (lower-case,
  `inventory_reservation` → `inventory-reservation`) and every normalisation is reported; a slug **collision** is refused.
- **The order is the codepoint order, not the host's.** Every sorted collection (states, events, transitions, cases,
  settle steps, refusal lists) uses `compareCodepoints`; `String#localeCompare` would make the same definition translate
  into a different fingerprint under a different collation, and the fingerprint is the backfill's idempotency key.
- **Guard params are preserved with the engine's precedence.** The engine calls a guard with
  `{...guard.params, ...event.params}` (`engine.ts:460`); `guard_S` materialises exactly that merge so the declared
  equivalence reads the parameters the predicate would have read — and the harness executes that merge rather than
  trusting the string (§5).
- **The effect is executed too.** Every `effect_S` is evaluated against two probes (`{...context, ...params}` with an
  override, and the empty case); a merge that drops the params or inverts the precedence fails parity.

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

**Precedent.** AWS Step Functions: a state machine is a JSON definition and a callback resumes **one** waiting `Task`
with a task token — a run's arrival point is named up front. Camunda 8: a BPMN process waits at an event-based gateway,
which is a *modelling* construct that names its candidate events up front. Temporal: an execution **can** wait for several
events (signals, and `condition()` loops over them), so the claim is *not* that a general engine cannot model a
multi-event state. The claim is narrower and about **this** vocabulary: a data-defined process whose step *is* the arrival
point (`await` names one event) cannot host a state whose outgoing events are a table. A code-first engine solves it in
code, which is exactly the direction RFC-001 §9 refuses; a data-defined engine solves it with a named candidate set
(Camunda) or not at all (us).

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
(`canonicalJson` equality for a condition; exact string equality for an expression, plus the gate fact it switches on) and
the translator reports `guard_declared_not_proven` whenever the declaration is marked unproven. The cart's guard is
exactly that case: it parses a checkout snapshot, normalises a currency and checks safe integers, so the shipped
equivalence is an approximation — and the classes it **drops** are written down where the declaration lives
(`translate-test-helpers.ts`: an unparsable snapshot, a non-safe-integer amount and snapshot-total precedence are all
lost; currency normalisation is approximated by `$uppercase`). Three inputs prove the declaration *runs* (`true` on a
match, `false` on an amount mismatch and on a currency mismatch); none of them proves it equals the predicate. **The
vertical must own it beside the guard** — the declaration lives in `verticals/commerce` in L29, not in this lane's test
helper.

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
string* in every document — which the harness **executes** against two probes rather than comparing as a string (round 3:
a string comparison moves both sides when the translator's constant changes). `$merge` is left-to-right and tolerates an
absent `context`/`params`, matching a spread of `undefined`.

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
| Cost | backfill (idempotent, §6) + one cutover deploy | double writes on every commerce request; a reconciliation job; two failure modes per request | C's shadow = one extra inline run per transition + a mismatch counter; then A. **Everything a run does is a write**: `createRun` plus a step/event row per executed step (~6–10 writes for a cart transition) and the whole cart context copied into `run.input`. Cheap against a request's existing writes, not free — a measured budget is a §7 prerequisite |
| Blast radius | every machine at once; a semantic gap appears at cutover | every request for the whole window; **two sources of truth for state** — the exact failure the operating contract bans | the shadow writes a completed run row and reads nothing back; zero blast radius on state |
| Rollback | revert the deploy (documents are additive and unread) | must unwind a window of writes and decide which engine's state is real | turn the shadow off; then A's rollback |
| Evidence before cutover | the harness + staging walk | divergence counts, but only after writes happened | **field evidence**: real traffic, real contexts, mismatch count = 0 before cutover |
| Precedent | ASL: a definition is imported as a *new* state machine; nothing is converted in place. Camunda 7 → 8: process-by-process, and running 7 instances must drain — there is no in-place upgrade of a live process model | the classic strangler-fig "dual write" phase — used when there is no other way to compare, and notorious for divergence | the strangler-fig **shadow/parallel-run** phase: run the new path read-only beside the old one, compare, then switch |

**Decision: C, then A.** Dual-write (B) is rejected on the operating contract's own terms — a fix that leaves two
sources of truth is not a fix, and commerce would have two writers of `cart.currentState` for the length of the window.
Shadowing gets the property B was wanted for (evidence from real traffic) without a second writer, and it is cheap in
*state* terms because the document never writes the instance — but it is not free in writes (above), so the cutover's
prerequisite includes a measured cost: p95 latency and write amplification for one shadowed transition on the target
deployment, against RFC-001 §6's load harness. The one-shot backfill (A) is safe because it is **idempotent by
construction**: `planMachineBackfill` reuses a published version whose fingerprint matches, **publishes an authored-only
version instead of re-authoring it** (author → publish is two writes, so a crash can leave v1 authored and unpublished),
and plans a second pinned version as a `new-version` of the same document rather than a second `create` — so re-running it
after a partial failure converges instead of duplicating (§6, §7).

### D8 — What counts as "delivered" for a translator

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| **A. Execution is the acceptance gate: every emitted document is advanced through `advance()` and compared to the definition** (chosen) | one test file + a memory store (17 runs, no I/O) | the lane's merge gate | nothing to roll back — it is a test |
| B. Validation + structural parity only (rounds 1–2) | already paid | **shipped documents that matched nothing**: `when: { "input.state": S }` never matches the switch scope, and 49 green tests agreed | — |
| C. A live browser walk | the coordinator's gate; slow, and it exercises commerce's wiring rather than the translation | the stack | — |

**Precedent.** Every declarative engine's own test suite executes a definition (ASL's `TestState`, Camunda's process
tests, Logic Apps' run history): a definition is a *program*, and a program that never ran is a draft. The repo's own rule
(AGENT-OPERATING-CONTRACT §3: "every test added must fail on the parent") is the same principle one level up — a passing
suite that cannot observe the failure is not evidence.

**Decision: A.** The regression is recorded rather than tidied away: the validator checks shape, the parity harness checks
structure, and only the runner checks *meaning*. A translation change is mergeable when all three are green.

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
| D8 | what "delivered" means | execution through `advance()` is the gate, beside shape and structure | validation + structural parity only: rounds 1–2 shipped documents that matched nothing |

## 6. Version and idempotency fields the translator must preserve

A migration that loses any of these is a different system pretending to be the same one. **Round 3 corrected this
section**: the version is a *row*, not a document field, and "preserved" has to mean something a run can actually be
started with.

| Source field | Where it came from | How it is preserved — and the prerequisite that is still L29's |
|---|---|---|
| `MachineDefinition.version` | `machine_definition_versions`; an instance pins the version it started on (`engine-versioning.test.ts`) | **Not a document field.** A document is a `strictObject`, and the pin in the target model is the run's `(definition_id, version)` (RFC-005 §2). The version travels in (a) the document's `description` and `identity: <machine>/v<version>/<event>` — so a re-translation of a new version is **different content** and becomes a new workflow version — and (b) the backfill plan's `version` per document, which is the machine-version → workflow-version mapping of record. **Prerequisite (L29):** `startRun` resolves the *newest startable* version of a name, so a pinned start must name the definition id, not the name. That is a service seam, not a grammar change (§7 step 4). |
| `published` / status | `machine_definitions` + the draft/published enum | RFC-005's lifecycle, unchanged: author → publish → pin → retire. The **crash window** between author and publish is covered: the backfill's `publish` action recognises a stored version with the right fingerprint that was never published (§7 step 2). |
| `context` merge order | `assign({...context, ...event.params})` (`engine.ts:474-485`) | `effect_S`'s `$merge([input.context, input.params])`: left-to-right, params win — **executed** by the harness against two probes, not compared as a string (§5) |
| guard params precedence | `{...guard.params, ...received.params}` (`engine.ts:460`) | `guard_S`'s `$merge([<canonical guard params>, input.params])`, also **executed** against an additive and an overriding probe |
| `revision` (monotonic, per instance, unique) | optimistic concurrency (`engine.ts:157-161`) **and** the consumer dedupe key `(instanceId, revision)` on `machine_transitions` | **Stays in the machine store.** The document does not read it and no longer claims to (`MachineTransitionInput` has no `revision`; round 3 removed a field that was never read). The workflow analogue of the transition-log key is the **run id** — one run per transition occurrence — plus the per-step idempotency key `{runId}:{stepId}` that a `send`/`export` step already uses (RFC-004 D18). `facts[stepId]` is a *fact*, not a key. |
| `params` of the event | `commitTransition` stores them on the log | `input.params`; the document never invents or drops a param |
| the definition's content itself | `jsonb` document | `fingerprintOf(document)` — the value the backfill compares to answer "already translated?" (`translate-backfill.ts`) |
| the machine's name | `machine_definitions.name` | `report.machine` + the identity; the document *name* is a slug (`inventory_reservation` → `inventory-reservation`) and the normalisation is reported |

**The occurrence guarantee — what it is, and what it is *not* (round 3, P1-3).**
The machine's transition log keys on `(instanceId, revision)`: one row per occurrence, so a duplicate delivery of the same
provider event cannot silently re-run an effect twice. The cutover keeps that guarantee as **exactly one run and one
transition commit per occurrence**, and the port now carries the identity (`TransitionInput`: `orgId`, `instanceId`,
`expectedRevision`, `occurrenceKey = "<instanceId>:<revision>"`) so the computer can record it (`run.input`, a reserved fact)
and so a shadow run is identifiable as *that occurrence* rather than "a run for this event".

**No claim mechanism is needed for the cutover as it stands, and this RFC does not pretend the artifacts have one.** The
reasons are structural:

1. **A translated document has no effect step.** The translator emits `switch` / `transform` / `end` only, and refuses
   actions by name (`§2.2 #3`) — `send` and `export` are grammar steps this translation never produces. So the "two runs
   re-fire a send" scenario is not reachable through a translated document today.
2. **The real side effects are post-commit.** Orders, audience attribution, analytics and notifications run in the
   orchestrator's hook *after* `commitTransition` (the CAS), so they are exactly-once per revision by construction: a second
   computation for the same occurrence cannot commit — the CAS rejects the stale revision — and therefore does not fire the
   hook.
3. **A claim needs a socket the run store does not have**: `EngineStartRunInput` carries no occurrence key, `createRun` has
   no uniqueness, `workflow_runs` has no column for it, and the runner's step keys are `runId`-scoped (`{runId}:{stepId}`).
   Building one is a migration + store-port + runner-key change, i.e. **L30 (or later) work, not this lane's**.

**The trigger to revisit, named:** *the first translated document that emits an effect step* (`send`/`export`, or a
`workflow` step that starts a child with its own effects). At that point the occurrence must be claimed **before** the
effect runs, with a uniqueness the store enforces — a `(org_id, occurrence_key)` unique constraint on `workflow_runs` plus
`createRun` failing on conflict, the claim released/settled by the CAS, and every effect step keyed on the occurrence rather
than the run. The L30 gate becomes *"two runs created for one occurrence produce exactly one effect"* **when that trigger
fires**, not now. The `occurrenceKey` field stays in the port as the identity it will need — recorded as future-proofing,
not as a guarantee this lane can exhibit.

**And a forward risk for whoever writes the document computer (round 3, P2):** the computer must not decide `rejected` vs
`failed` by matching prose. The translated rejection step already carries the marker vocabulary
(`TRANSLATED_REASON_PREFIX.state = "machine-state:"`, `TRANSLATED_REASON_PREFIX.final = "machine-final:"`), so a rejection
should be recognised from a **fact or a prefixed end reason**, and if the existing prefixes cannot express "the machine
refused this event" the computer must add its own marker when it is written — never a `startsWith` on the English sentence,
which the orchestrator already puts in `TransitionResult.error`.

**Resolved in L30 (§13.2).** The computer reads a rejection from the document's **step identity**: the failed run's `failed`
event carries `stepId`, and `TRANSLATED_REJECTED_STEP = "rejected"` is the translator's own step name — so
`stepId === TRANSLATED_REJECTED_STEP` is a rejection and any other failing step is a failure. The English sentence is never
parsed; it is carried to the caller as the engine's `ValidationError` text with the runner's `<step kind>: ` label removed
(the translator emits that step as a `transform`, so the label is the step's own kind, not prose).
## 7. Migration order (the handoff to L30), and rollback

Each step has an explicit owner, a gate and a way back. **The order is: prerequisites (1–2) → publish (3) → shadow (4) →
cutover (5) → deletion (6).** The cost measurement is *part of* step 4 and not before it (round 2, P1-6): the old list asked
for "measure the shadow's cost" as step 3 and only started the shadow in step 4, which is unmeasurable. Steps 5 and 6 keep
their numbers so every reference to them in this RFC, in the lane ledger and in the code comments stays valid.

1. **Move the guard equivalence beside the guard** — `verticals/commerce` (the shipped one is in `translate-test-helpers.ts`
   and is marked `unproven`, with the classes it drops written down). Gate: the equivalence is a pure JSONata expression
   that evaluates to a **boolean** on every corpus shape (round 2, P1-7: it was not total — a non-string currency made it
   throw) and the differential test is green. Rollback: none needed (no consumer yet).
   **Built in L29** — see §12.4: the declaration, the divergence table and the corpus live in
   `verticals/commerce/machines/guard-equivalence.ts`; the differential test runs the real predicate against it, and the
   server test evaluates the shipped string to prove the transcription is not a second source of truth.
2. **Dry-run the backfill** — `planMachineBackfill(sources, targets, { guards })` over every definition **version**
   (not only the head: an instance pins its start version). Read the plan's `create` / `new-version` / `publish` / `reuse`
   counts, its `refused` list and its `collisions` list. Gate: `refused === []`, `collisions === []`, the parity harness
   green for every source, **and the read complete** (round 2, P1-2: a bounded read used to print `GATES OK` over part of
   the estate; `estateComplete` is now a gate). Rollback: it writes nothing (`dryRun: true` is the type). Re-run after a
   partial author/publish failure: it converges (a `publish`, not a second version).
   **Built in L29** — see §12.5: the real read (`createMachineDefinitionVersionReader`), the gates as values
   (`planBackfillOverStores`), the operator's dry run (`plan:machine-backfill`, exit code = gate) and the mapping of record
   (`machineVersionMapping`, keyed by `(orgId, identity)`).
3. **Publish the documents** — publish every document the plan produced through RFC-005's lifecycle. Gate: each version is
   `published`, the plan's identity→version mapping is unchanged by the publish (re-run the plan: `reuse`), and no
   definition refuses/publishes twice. Rollback: none needed — a published version is immutable and unread until step 5.
   **Built in L30** — see §13.1: `--apply --operator <id>` publishes through the definition service under a named human
   operator, refuses on every gate (`refused`/`collisions`/parity/`estateComplete`) before writing, and re-plans to require
   `reuse` everywhere before it exits 0.
4. **Shadow, then measure** — on every commerce transition, run the translated document **inline** with
   `{state, params, context}` and compare its outcome (`effect_<state>` fact + `end` reason + `failed`/`error`) with the
   machine's actual result; count mismatches; act on none. Then measure: p95 latency and write amplification (a run is ~6–10
   writes plus the context in `run.input`; §4 D6) against the RFC-001 §6 load harness.
   **Gates, in this order:** zero mismatches over a bounded window **and** the cost numbers fit the request's budget with no
   load-harness regression. Rollback: stop shadowing (no instance row is touched).
   **Built in L30** — see §13.2–§13.3: the shadow runs beside every `MachineEngine.transition` behind
   `MACHINE_TRANSITION_SHADOW=1` (detached, isolated, counted, no effects), and `pnpm --dir packages/server
   measure:machine-shadow` reports **p95 11.7–15.2 ms, 14.8 rows+events/transition, 0 mismatches, one run per occurrence**
   in-process. The **write amplification is 14.8, not 6–10**; the DB-backed window and the live flag smoke are the
   deployment's (§13.4).

   **The shadow's start mechanism.** `startRun` takes no version and requires a human/`workflow-token` actor holding
   `machines:define`; a storefront transition is neither. Two supported paths: (a) start the run **directly** with
   `store.createRun` + `advance` (the path `translate-execution.test.ts` exercises) — a read-only experiment that needs no
   governance change; or (b) the engine seam added by L29 — `WorkflowService.startEngineRun({definitionId})`, which records
   the platform as the actor on `run_started` and pins the named version (RFC-005 §D9). (b) is the same path step 5 uses.
   **L30 took (a), plus an empty port set** — the document computer creates the run, claims it, advances it with `ports: {}`
   and records `{kind: "engine"}` as the actor, so a shadowed run cannot fire an effect even if a document contained one
   (§13.2). (b) remains the shape for a start composition needs to be governance-visible.

   **The occurrence is the shadow's identity, not a claim** (§6, round 3): a shadowed transition carries
   `"<instanceId>:<revision>"` in the run's input or a reserved fact, so "which occurrence is this run" is answerable. It
   needs no claim here because the shadow executes no effect step (`§6`, reason 1) and its writer is the CAS.
5. **Cut over.** Three named prerequisites, because "call the workflow instead" does not fit the service as it stands:
   - **a pinned start.** `startRun` resolves the newest startable version by name and takes no version input, so a machine
     instance pinned to v1 would execute v2. L29 adds an engine-facing start that names the `definition_id` (RFC-005
     already reads definitions by id) and pins it on the run.
   - **an engine actor.** `start` requires a `human` or `workflow-token` actor holding `machines:define` (RFC-005 §D5);
     a storefront cart transition has no such actor. L29 names the internal seam (the platform as the actor, recorded on
     `run_started`) — a **governance decision**, not a bypass: the shadow has already proven the documents, and the
     actor rule stays for every externally initiated start.
   - **the engine split.** `engine.ts` is not only a transition function: it also owns the rejection log, the CAS commit
     and transition row, the event publish plus the relay marker, the post-commit projection pipeline (orders, audience,
     analytics, notifications) and `replayPersistedTransition`. So "delete `engine.ts`" is two deliverables: the
     **transition computer** (replaced by the inline document) and the **orchestrator** (kept, named, and moved with its
     own gate — the projection/relay behaviour must survive the swap, and its tests are the gate).

   **All three prerequisites are built in L29** — §12.1 (the split and its port), §12.2 (the engine actor, RFC-005 §D9) and
   §12.3 (the pinned start). The cutover itself (this step) is **L31's**, gated on the shadow below: L30 published,
   shadowed and measured, and did not cut over (§13).

   With those, the caller keeps writing the instance and the document computes the transition. Gate: the shadow's
   mismatch count was zero, the scoped tests are green, the orchestrator's projection/relay tests are green, and the
   commerce surfaces pass the live walk (coordinator). Rollback: revert the deploy; the documents remain published and
   unread (harmless), and no instance row was rewritten.

   **Built in L31** (§13.8). `bootstrap.ts` composes the three objects and nothing else reads a definition to compute:
   `createWorkflowPostgresStore(db)` once (shared with the workflows domain), `createMachineDocumentResolver({ sources:
   createMachineDefinitionVersionReader(db), workflowDefinitions, guards })` for the pin, and
   `createMachineDomain({ …, computer: createDocumentTransitionComputer({ store, resolver }) })`. `computer` is **required**
   on `createMachineDomain`/`createMachineEngine` now, so "forgot the wiring" is a compile error and not a silent return to
   the old engine. The shadow was removed **in the same commit** (§13.4's flag, the comparison module, the measurement
   harness, the shadow-run stamp/purge and the `workflows-shadow-retention` schedule), which is what makes this step
   irreversible in practice (§13.8.3).
6. **Delete the transition computer** — the XState **implementation** (`transition-computer.ts`'s actor and
   `xstateTransitionComputer`), the `xstate` dependency from this path, and the default-computer registration in
   `domains/machines/index.ts`. **Not** the port, the orchestrator, the storage, the routes or the tables — see the deletion
   order below and [DECISION-MACHINE-DOMAIN-END-STATE](DECISION-MACHINE-DOMAIN-END-STATE.md).
   Gate: `rg "xstate"` has no engine hit, the machine HTTP routes still answer from the same storage, the orchestrator's
   gates are green, and the last zero-mismatch shadow window is recorded (§13.4).

   **Executed in L31, with one departure from this list, recorded rather than smuggled** (§13.8.2): the **guard registry**
   and `machine-config.ts`'s **normaliser** were listed as survivors in step 0 and are deleted too. After the computer swap
   nothing in production read either: the guard a transition evaluates is a `switch` condition inside the published
   document (RFC-006 §D2), and the only reader of the normalised shape was the XState actor builder. Keeping them would
   have left two sources of truth for the payment rule — the exact class of defect the P0 in §13.5 was. What replaced the
   normaliser is `domains/machines/machine-definition.ts`: the shape check the orchestrator and the document computer
   actually consume (`initial` exists, every target exists, guard reference well formed, no unexecuted `actions`). The
   vertical's predicate survives as the equivalence **oracle** (`verticals/commerce/machines/guard-equivalence.test.ts`);
   the process-global map that held it does not.

**Why this order and not "backfill then flip in one deploy":** the shadow is what makes the cutover a decision rather
than a hope, and it is affordable because the translation is a *pure transition function* — the shadow writes a run, not
the instance. **What is expressible today, and what is not:** steps 1–2 are expressible in this lane's artifacts (move the
guard equivalence; dry-run the plan); **steps 3–4** need a deployment — the commerce call site, the load harness and a
measured p95/write budget; **step 5** needs the three seams (pinned start, engine actor, engine split), which L29 built;
step 6 is the deletion. **Update (L30):** steps 3–4 are now **built and measured in-process** (§13) — the apply path, the
shadow and the harness all exist, and the only part still owed to a deployment is the DB-backed window and the live flag
smoke (§13.4). Steps 5–6 are L31's.

**Rollback of this RFC's own artifacts:** nothing in this lane is read by production, so deleting the four modules and
their tests restores `c7c6f7e8`'s behaviour exactly. No migration, no column, no table.

**Rollback of the deletion (§7 step 6), stated now so it is not improvised later.** The deletion is a commit, and reverting
that commit restores the engine with its orchestrator intact: the instance rows were never rewritten (the cutover writes the
same rows through the same CAS), and the published documents stay published and unread, so the revert redeploys a working
machine path over consistent data.

**Round 2 corrected this rule, because the old version was unfalsifiable** (L30 review P1-10): it said step 6 may be reverted
"only while the shadow's mismatch count is zero", but the cutover **removes the shadow in the same commit**, so after the
cutover there is no count to read. The honest statement:

- **Before the cutover**, the last zero-mismatch window is the evidence, and the revert is a revert of the *cutover* commit.
- **After the cutover**, the cutover is **irreversible in practice**: the documents are the computation, and a revert restores
  a computer over state that the document computer wrote. That is only sound if nothing diverged — which is exactly what the
  last window measured, and nothing measures it afterwards.
- A **reverse shadow** (XState computed beside the document after the cutover, for one deploy) would make the revert
  falsifiable again; it is recorded as rejected for L31 because it keeps the XState dependency the deletion exists to remove.
  A future migration can budget for it.

**Deletion order and scope (§7 step 6), so step 6 is a list and not a hunt.** In this order, each with its own commit. The
order is constrained by three survivals, not by taste: the **relay** goes with the orchestrator (it publishes the outbox the
orchestrator fills); the **definition-version read + the pinned-instance counter stay until step 6.7** — they are what the
version map (§12.5) and the retirement blast radius (RFC-005 §D3b amendment) read; and — round 2 — **step 0 first**, because
the port, the guard registry and the normaliser lived inside the files step 6.1 used to delete, so "delete the transition
computer" would have deleted its own survivors' dependencies (review P1-8).

**L31 executed 0, 1 and the two survivors it kept; 2–7 are annotated with what actually happened** (§13.8.1).

0. **Extract the survivors** (done in L30, round 2; **L31 keeps the port, deletes the other two** — see step 6's departure
   note): `transition-port.ts` (the port, `TransitionInput`, `ComputedTransition`, `RejectionCause`,
   `transitionOccurrenceKey`) · `guard-registry.ts` (`registerGuard`, `ensureGuards`, the registry) · `machine-config.ts` (the
   normaliser `engine.ts` uses).
1. the **XState implementation** (`transition-computer.ts`: the actor builder and `xstateTransitionComputer`) and the `xstate`
   dependency on this path, plus the default-computer registration in `domains/machines/index.ts` — **done in L31**, together
   with the registry, the normaliser and the shadow. `packages/server` no longer depends on `xstate`; the only remaining
   `xstate` in the lockfile is `@automerge/automerge-repo`'s transitive dependency on the client's CRDT path.
2. the **machine HTTP routes + the projection hook composition** — **kept, deliberately**. The task is the *computer*, and the
   routes are the surface the money path is proven on (§13.8.4); the projection hook is the half of the old engine the
   cutover exists to preserve. Their diffs in L31: `createMachineDomain` lost `shadow`/`guards` and gained a required
   `computer`; the route table is unchanged.
3. the **agent-tool normalizer** — **re-pointed, not deleted**: `generateMachineDraft` now validates with
   `assertUsableMachineDefinition` (the same function the engine uses), because the tool's job is to propose a definition that
   the translation pipeline can consume, and that is still a real authoring path. There is no agent tool that speaks the
   *XState* shape.
4. the **`machine.definition.*` domain events** — **kept**: `machine.defined` is published when an authoring path saves a
   definition (seeding and the draft applier both do), and that definition is the input of the translation pipeline. No
   consumer-visible name changed.
5. `domains/machines/adapters/postgres.ts` **except** `createMachineDefinitionVersionReader` and
   `createMachineInstancePinnedCounter` — **kept**: this step is the A5c instance-store move, not the computer's deletion.
6. the **`machine_instances` / `machine_transitions` / `machine_definitions` schema and the instance storage — only per
   [DECISION-MACHINE-DOMAIN-END-STATE](DECISION-MACHINE-DOMAIN-END-STATE.md), which decided they SURVIVE the cutover** and move
   as a separate deliverable (A5c: instance-store ownership, or the D7 flip with a data migration). This step is therefore
   **not part of L31**; the round-2 text replacing "L30's decision, not this RFC's" is that decision.
7. **last, and only when the map stops reading them:** `machine_definition_versions` and its reader + the pinned-instance
   counter. Step 6 does **not** delete them; they go when the machine→workflow mapping becomes a stored row (the §8
   trigger), because until then they are the mapping of record.

**Publisher-class pins** (the events consumers subscribe to) are checked by `pnpm check:contracts` after each step; a step
that changes a consumer-visible event name is out of scope for the deletion.
## 8. What this RFC does not do (recorded, with triggers)

| Not done | Why | Trigger to revisit |
|---|---|---|
| **The commerce cutover and the `domains/machines` deletion** | **done in L31** (§13.8): the document computer is the only production computer, the XState path and the shadow are deleted, and the money path is proven over the real HTTP routes | — (kept so the row's history is readable) |
| A **DB-backed** shadow cost (the deployment's p95, write amplification) | §13.3 measures in-process over **all 18 declared edges** (in-memory ports, the real engine and documents): shadow p95 21 ms, ratio 31.6×, 13.8–14.8 rows+events/transition, 0 mismatches. The deployment's numbers need the Postgres store and a running stack, which a lane may not start | §13.4: the harness takes its store as a dependency, so it is a one-file variant with `createWorkflowPostgresStore(db)`, judged against `deploymentCeilingMs(measuredWriteCostMs)` (`domains/workflows/estate-measure.ts`) |

| A `fail` step in the grammar | D3: a vocabulary change coupled to one migration would be a grammar change for a consumer, not a class | a second consumer needs "fail with a reason", or the `$error` step's `transform:` prefix confuses an operator |
| Cross-field conditions in the grammar (so a guard like the cart's is declarative) | D2: a published-condition-language change, not a translation | a third guard needs a cross-field comparison, or the declared equivalence diverges in the shadow |
| A guard/instance/`state` contract in `@noname/contracts` | the translator consumes `MachineDefinition` (already in the contracts package) and emits `WorkflowDocument`; the condition type now derives from the grammar (`workflowConditionSchema`), so there is no mirror to publish | a consumer outside the server needs the translated input shape |
| Migrating live instances to runs | D7: the translation is a transition function; the instance store is untouched | a decision to make run state the system of record for carts |
| A concrete backfill script with a database reader | **done in L29** (§12.5): `createMachineDefinitionVersionReader` + `planBackfillOverStores` + `pnpm --dir packages/server plan:machine-backfill`, DB-gated test included. A lane may not start a database, so the gated case runs where `DATABASE_URL` exists | — (kept here so the row's history is readable) |
| Moving the migration modules to `domains/workflows/migration/` | they are exported from the domain barrel today; a sub-folder is a rename with no behaviour change | the `domains/machines` deletion (§7 step 6), when the modules are deleted or moved with it |
| An operator-facing "what changes" page | the plan and the parity table are the data; rendering them is client work | the migration is scheduled |
| **Persisting the machine-version → workflow-version mapping** (P2-3, L29) | **decided in L29** (§12.5): the mapping of record is the converging plan — `PlannedDocument.identity` → `.version`, rendered by `machineVersionMapping`. A persisted mapping needs a migration (not this lane) and the machine version cannot be a document field (`strictObject`) | the cutover (§7 step 5) if it needs the mapping without running a plan; then persist it beside the document identity (a definition-level label or a mapping row) |
| **A differential guard gate** (P2-4, L29/vertical) | **gated in L29 by a 19-case differential** (§12.4): the declaration, its named divergence classes and a 19-case corpus live in `verticals/commerce/machines/`, with a differential test against the predicate and a JSONata test of the shipped string (round 2 added the two shapes the first corpus missed and made the expression total) | a third guard, or a divergence class the corpus does not cover |
| P3-class nits from the reviews (wording, naming, comment precision) | non-behavioural | folded where cheap in this lane; the remainder travel with the module move/delete at §7 step 6, so the diff for the cutover stays about behaviour |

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
| **the documents execute**: every emitted document of every seeded machine runs to the definition's own target, with the merged effect fact | `translate-execution.test.ts` → "cart: every document runs to the definition's own target", "inventory_reservation: every document…"; asserts `status === "done"`, the reason against the definition's target, and `facts.effect_<state>` against a JS-computed merge, and that **every transition row of the definition was executed** |
| an unhandled state **fails** the run with the engine's sentence (and not `[object Object]`) | `translate-execution.test.ts` → "an unhandled state fails the run with the engine's sentence" (`run.error` contains `Event <event> was rejected in state <state>`; `runner.ts` `messageOf` reads a plain-object throw's `message`) |
| the guard chain executes and **fails closed** | `translate-execution.test.ts` → "cart: the guarded transition passes on a matching payment and fails closed otherwise" (matching → `machine-state:paid`; wrong amount and wrong currency → failed; `facts.guard_awaiting_payment` and `facts.check_awaiting_payment` asserted) |
| a **condition-shaped** guard is evaluated in the switch's scope (round 4) | `translate-execution.test.ts` → "a condition-shaped guard is evaluated in the switch's scope, and gates the run" (`context.amount` and the `guard_idle` fact drive a pass and a fail); `translate.test.ts` → "refuses a condition written in a transform's scope, because a switch can never match it" (`input.`/`facts.` prefixes refused by name; the correct spelling accepted) |
| the emitted selector is the runner's switch scope (`state`, not `input.state`) (§3.1, round 3 P0) | `translate.test.ts` → "selects the state by its top-level path, which is the runner's switch scope"; `translate-parity.test.ts` → "throws when a dispatch case selects something other than `state`" |
| the emitted shape is the documented one, exactly (§3.1) | `translate.test.ts` → "emits the documented document shape" |
| determinism: key order cannot change the output; the order is codepoint, not collation (§3, §6) | `translate.test.ts` → "is deterministic and canonical: key order in the definition cannot change the documents", "orders by codepoint, not by the host's collation" |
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
| **every unexpressible construct is refused by name** (§2.2 #3/#4/#11/#12, §3.3) | `translate.test.ts` → **17 refusal cases**: entry/exit/transition actions, unknown target, two state-id shapes, unknown initial, undeclared guard, no transitions, an invalid event name, an event-name collision, a **document-name collision**, an over-long document name, an empty/duplicate guard declaration, an invalidity the **grammar or the expression parser** rejects (naming the guard), a **final state with outgoing transitions**, a switch wider than the grammar |
| no partial translation exists (§3.3) | `translate.test.ts` → "never returns a partial result: one unexpressible construct fails the whole definition" |
| **parity over every seeded machine** (§5 artefacts, §10 counts) | `translate-parity.test.ts` → cart **158 assertions**, inventory_reservation **54**, all **eight** rows `ok`, `differences: []`, plus the pinned declared-difference lists |
| the parity table is the evidence a review reads (§5) | `translate-parity.test.ts` → "renders the evidence table a review reads" (asserts the table and the declared list) |
| the declared guard equivalence is executable, not decoration (§D2) | `translate-parity.test.ts` (via `translate-execution.test.ts` on the real run; the helper's class table records what it drops) |
| representative shapes the seeds lack: a guard with params, a self-transition, an unreachable state, a dead end (§2.2 #8/#9/#10) | `translate-parity.test.ts` → "holds for a guarded, self-transitioning machine with an unreachable state and a dead end", "keeps the guard's own params in the document, merged under the event's — and fails if they are dropped" |
| a final state reachable only from an unreachable one is classified correctly (round 3 P1-2) | `translate-parity.test.ts` → "classifies a final state that is reachable only from an unreachable one" |
| the executed checks catch a wrong merge and a dropped guard param (§D2, §D4) | `translate-parity.test.ts` → "catches a merge that drops the params and one that inverts the precedence"; "fails if they are dropped" (a document using `$merge([input.params])` no longer parities) |
| an extra **valid** step cannot hide (§5) | `translate-parity.test.ts` → "reports a step no chain reaches, even though the document still validates" (`step_unexpected`) |
| **the harness fails the naive translation** — valid documents, wrong meaning (the parent-failing case) | `translate-parity.test.ts` → "accepts the naive documents as well-formed, then rejects their meaning": **152 comparisons**, **4 failing rows** (`guards`, `effects`, `terminal_classification`, `rejection`) with **20 named mismatches, pinned exactly**; the naive documents **pass** `validateWorkflowDocument({driver:"inline"})` |
| a single silently-wrong target is caught (§7 step 4) | `translate-parity.test.ts` → "rejects a translation whose target is silently wrong" (`transition_target`, naming event, state and both targets) |
| the extractor refuses an unreadable document rather than returning an empty table (§5) | `translate-parity.test.ts` → "throws rather than returning an empty table", "throws when a dispatch case selects something other than `state`", "throws when two documents claim the same trigger" |
| the backfill is a dry run and idempotent (§D6, §7 step 2) | `translate-backfill.test.ts` → "plans one document per machine event and never writes", "is idempotent: a re-run against the published results reuses everything" |
| **two pinned versions of one machine are two versions of one document** (round 3 P1-1) | `translate-backfill.test.ts` → "plans two pinned versions of one machine as two versions of the same documents, not two creates" (13 create + 13 new-version; versions unique per name and ascending) |
| **a crash between author and publish converges** (round 3 P1-3) | `translate-backfill.test.ts` → "publishes a version that was authored but never published" (17 `publish`, 0 `new-version`; planning twice is identical) |
| a refusal and a collision are carried, never skipped (§7 step 2) | `translate-backfill.test.ts` → "refuses a definition it cannot express, with the code and the constructs", "reports two source constructs that would claim one document name, and plans only the first" |
| the plan prints what an operator reads before anything is written | `translate-backfill.test.ts` → "prints a plan an operator can read before anything is written" |

**Counts on `lane/L28` (round 4):** **66 new cases in four files** (34 translator + 16 parity + 10 backfill + 6 execution),
**212 parity comparisons** over the two seeded machines (158 + 54), 18 refusal cases, 17 documents + 1 condition-guard machine
executed through `advance()`, and the whole `domains/workflows` suite at **358 passed / 12 skipped** (the DB-only
integration files skip without `DATABASE_URL`).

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
9. **The start path gains a pinned-by-id start and an engine actor** (§7 step 5) → the cutover's last two prerequisites
   disappear from the L29 brief; nothing in the translator or the documents changes.
10. **A second migration target appears** (another legacy definition format) → the module is the shape to copy: a pure
    `translate*` + a parity harness + an execution test; the harness and the execution pattern are reusable, the rules
    are not.
11. **`workflowConditionSchema` gains an operator or a cross-field reference** → the translator's declared guard
   equivalences get strictly more expressive, and D2's "declared, not derived" split can be revisited per guard.

---

## 12. L29 — the seams, as built (RFC-006 §7 steps 1, 2 and 5's three prerequisites)

L29 (A5b part 2a) built the seams this RFC's migration order names and **did not cut over**: commerce still runs on
`domains/machines`, nothing was deleted, no migration was applied. Each item below is a mechanism, a decision and a gate.

### 12.1 The engine split — a pure computer and an orchestrator

`domains/machines/engine.ts` was one file doing two jobs, so "delete the XState path" would have deleted the projection
pipeline with it (`§7 step 5, the engine split`). It is now two modules with a port between them:

| Module | Owns | Gate |
|---|---|---|
| `transition-computer.ts` | the **pure** computation: `start(definition, context)` and `compute({definition, currentState, context, event, params})` — a definition and a snapshot in, `{changed, fromState, toState, context}` out. No storage, no bus, no clock, no log. Holds the guard registry (`registerGuard`, re-exported from `engine.ts`) because guards evaluate *inside* the computation; refuses an async guard rather than failing open. | `engine-split.test.ts` → "the pure transition computer, with no storage in scope" (start, merge, unhandled event refuses, guard params precedence, unregistered guard fails closed) |
| `engine.ts` | the **orchestration**: rejection log + `machine.transition.rejected`, CAS commit + transition row, publish + relay marker, the post-commit projection hook with its S11 fail-soft rule, `replayPersistedTransition`. It takes the computer as an option (`MachineEngineOptions.computer`, default `xstateTransitionComputer`), and `createMachineDomain` forwards it. | `engine-split.test.ts` → "transition orchestrator, driven by a fake computer": the fake returns a target the definition does not contain and the orchestrator commits it (so no computation is hiding in the orchestrator), plus the rejection publish, the stale-revision refusal *before* the computer runs, publish/marker with the new revision, the fail-soft hook and replay |

**Behaviour is unchanged**: `engine.test.ts` (XState path end to end, CAS, S11, replay), `engine-versioning.test.ts`,
`transition-relay.test.ts`, `machine-config.test.ts` and the route tests all pass untouched. **Why this boundary:** the
cutover deletes the computer and keeps the orchestrator, so the projection/relay tests stay the gate for the half that
survives. **What it unblocks:** L30 swaps `computer` for a document-executing implementation and every orchestration
behaviour is preserved by construction — the substitutable port is the seam, not a flag. (Round 2 made that claim true
rather than aspirational: the first port was synchronous and carried no instance identity, so the cutover's computer could
not have been plugged in without editing the port *and* the orchestrator. §12.6 records the widening.)

### 12.2 The engine actor — a governance decision (RFC-005 D9)

`WorkflowTransitionActor` gains `engine`; `ACTOR_KINDS_BY_RULE.engine = ["engine"]`; `WORKFLOW_TRANSITIONS.start.actors` is
now `["human", "workflow-token", "engine"]`. `author`/`publish`/`retire` still list `human` only, so the engine cannot make a
lifecycle decision. No credential path produces the kind (`http/caller.ts` is `human`/`agent`/`workflow-token`; `api.ts`
never calls the engine seam), which `engine-start.test.ts` asserts over the source. The run records
`actor: {kind: "engine", id: "engine"}` on `run_started` (`runner.ts`'s first-tick payload) and carries `actorPermissions:
[]`. The full option analysis, precedent (Temporal/Camunda worker principals, Kubernetes ServiceAccounts, OCI GC) and the
recorded `cancelRun` consequence are RFC-005 §D9.

### 12.3 The pinned start

`WorkflowService.startEngineRun(orgId, {definitionId, input?, driver?})` names the exact version and never resolves by name;
`startRun` and the engine path now share `beginRun` (driver validation → create → claim → first tick), so the pin cannot be
right in one path and wrong in the other. A draft is refused (409), an archived version is refused with the existing
`WORKFLOW_RETIRED` code and message (retirement still refuses *new* starts), and the engine-started run carries no
permissions. Gate: `engine-start.test.ts` → "keeps a pinned instance on its version after a later publish — proved by the
document it executes" (v2 adds a `send` step; the v1-pinned run must not execute it), plus the retired/draft/missing/inline
refusals.

### 12.4 The guard equivalence, moved beside the predicate

`verticals/commerce/machines/guard-equivalence.ts` now owns the declaration (`CART_GUARD_EQUIVALENCE`: the exact JSONata
string, `unproven: true`), a verdict function (`declaredCartGuardVerdict`) for callers without an expression engine, a
**named divergence table with directions** (`CART_GUARD_DIVERGENCE_CLASSES`) and the **recorded corpus**
(`CART_GUARD_CORPUS`, 19 cases after round 2). The dropped classes the RFC means by *known false negatives* are derived from that table
(`CART_GUARD_DROPPED_CLASSES`): malformed snapshot, unsafe-integer amount, snapshot-total precedence, unrecognised stored
currency. The one approximation that diverges the other way — `$uppercase` does not trim/validate like `normalizeCurrency` —
is recorded as `stricter`, not as a false negative.

Three tests, one corpus, no layer inversion:

| Test | Proves |
|---|---|
| `verticals/.../machines/guard-equivalence.test.ts` (differential) | the real predicate vs the declaration over the corpus; every divergence is a named class in its stated direction; every class has corpus evidence |
| `server/.../workflows/cart-guard-expression.test.ts` | the **shipped string**, evaluated by the runner's own JSONata compiler, equals `declaredCartGuardVerdict` (no transcription drift) and classifies the same way against the real predicate |
| `translate-test-helpers.ts` | the translator input the parity/execution suites use *is* the composition binding (`packages/server/src/machine-migration.ts`) of the vertical's value |

**The boundary the parity harness is honest about:** `compareTranslation` compares the document to the *declaration*
(`checkExpr === declaration.expr`); it still cannot compare the declaration to the predicate, because the predicate is a
vertical predicate and the harness's second read is the document. That equality is the differential test's job. This is
stated in `translate-test-helpers.ts` and in RFC-006 §8's P2-4 row (now closed).

### 12.5 The backfill over a real read

- `createMachineDefinitionVersionReader` (`domains/machines/adapters/postgres.ts`) reads **every**
  `machine_definition_versions` row for an org, ordered name-then-version (the order the plan's running ledger needs), with
  each row's `version` on the definition it returns (that field is what `PlannedDocument.identity` is keyed by), and a
  `truncated` flag instead of a silent partial estate.
- `domains/workflows/backfill-plan.ts` is the ~20 lines the RFC said L29 owed: read (machines) + read (existing workflow
  definitions, fingerprinted) → `planMachineBackfill` → **gates as values** (`refusedEmpty`, `collisionsEmpty`,
  `parityGreen`, `estateComplete`, `ok`) → `formatBackfillReadResult`. It writes nothing: no writer is imported.
- `scripts/plan-machine-backfill.mts` (`pnpm --dir packages/server plan:machine-backfill -- <orgId>…`) is the operator's dry
  run. Its **exit contract lives in a testable function**, `domains/workflows/backfill-cli.ts`: `0` = a plan was produced and
  every gate passed, `1` = a plan was produced and a gate failed, `2` = no verdict was reached (missing config, no org, or a
  read failure). Two properties are part of that contract because the first version of this script violated them: the
  database pool is **awaited closed on every path** (`finally`) and the process **exits once, explicitly**, with the returned
  code — an open `postgres` pool keeps Node's event loop alive, and a script that only exits on its failure paths hangs on
  success (found by the coordinator's DB run; `backfill-cli.test.ts` locks both properties, and a dead-port run proves the
  process returns with code 2 rather than hanging).
- **Where the machine-version → workflow-version mapping lives:** in the plan, as a projection —
  `PlannedDocument.identity` (`<machine>/v<version>/<event>`) → `PlannedDocument.version`, rendered by
  `machineVersionMapping(plan)`, keyed by **`(orgId, identity)`** (round 2, P1-6: the CLI plans several tenants, and two
  tenants' carts share an identity). It is not a stored row: a persisted mapping needs a migration (not allowed in this
  lane), and the machine version cannot be smuggled into a `strictObject` document (§8). Because the plan **converges** (a
  re-run against the documents it planned returns `reuse` at the same versions — asserted), the mapping is reproducible.
  **A plan is not a lookup**, so round 2 added the lookup the cutover actually calls:
  `domains/workflows/machine-version-map.ts` builds `identity → {documentName, workflowVersion, definitionId | null}`
  from the same two reads, indexes it both ways, caches it per tenant, and is what the retirement blast radius uses
  (RFC-005 §D3b amendment). It yields **name + version**, and fills `definitionId` only when that row exists — an
  engine-started run needs an id, so a caller resolves it from the map and refuses when it is `null` rather than letting
  the service re-resolve by name (the bug the pinned start exists to prevent). The **definition-version read survives
  §7 step 6** (the deletion order says so): it is an input of the map and of the retirement radius, not part of the
  transition computer. Revisit (recorded): if the map must be computed without the machines tables, persist it then,
  beside the document identity.

Gates: `backfill-plan.test.ts` (stores, mapping with its tenant, convergence, refused and estate gates, truncation, the
text), `machine-version-map.test.ts` (forward/backward lookups, `definitionId` present/`null`, the per-tenant cache, the
`null`-vs-`[]` distinction), and `backfill-read.integration.test.ts` (DB-gated): every version read back in order, v1's
definition intact after v2, the bound reported, both versions planned with `refused === []`, `collisions === []`, parity
green and `estateComplete`, the refused gate failing on a real unexpressible row, and the live-instance counter excluding
terminal states.

### 12.6 Round 2 — what the two reviews changed, and what is now closed by construction

Two reviews (Spec/DDD and Standards) accepted the seams as recordable and required five P1s plus smaller items before L30
can be called ordered. All are closed in this lane; none is deferred.

| Finding | What changed |
|---|---|
| **The port could not host the document computer** | `TransitionComputer` is now async, takes `{orgId, instanceId, expectedRevision, occurrenceKey, definition, currentState, context, event, params}`, and answers a **three-way union**: `transitioned` / `rejected` / `failed`. The orchestrator awaits it, logs a `failed` as a computation error (500 `TRANSITION_COMPUTATION_FAILED`, **never** published as `machine.transition.rejected`), and contract-checks the shape (`fromState` must be the persisted state, `toState` must be a state the definition declares — a violation is `ContractError`, not a commit). Gate: `engine-split.test.ts` — async computer, failure-not-rejection, both contract violations, and the `createMachineDomain({computer})` wiring. |
| **Truncation was not a gate** | `BackfillGates.estateComplete` and it is in `ok`; the operator line says `estate TRUNCATED` and `ESTATE INCOMPLETE` instead of a warning under `GATES OK`. Gate: `backfill-plan.test.ts` (truncated read → `ok: false`, exit 1). |
| **A retirement stranded live machine instances** | `RetireResult.machineInstances` — the machine versions the document serves and the live instances pinned to each (`machine-version-map.ts` + `createMachineInstancePinnedCounter`, terminal states excluded), answered **before** the CAS, `null` when the port is not wired, recorded in the evidence chain (`workflow.definition.retired` metadata). RFC-005 §D3b amendment; gate: `retirement-blast-radius.test.ts` + the DB-gated counter case. The HTTP retire projection is deliberately unchanged (a wire/SDK change, recorded). |
| **The mapping did not survive the cutover** | `domains/workflows/machine-version-map.ts` derives `machine + version + event → {documentName, workflowVersion, definitionId} | null` from the two reads, indexed both ways, cached per tenant, and is what the retirement radius uses. `machineVersionMapping` now carries **`orgId`** (round 2, P1-6) so two tenants cannot share an ambiguous identity. `definitionId` is filled when the row exists and `null` when the document is not authored yet — so a caller refuses instead of re-resolving by name. The definition-version **read survives §7 step 6** (stated in the deletion order). |
| **Occurrence idempotency was unowned** | §6 now states the key (`occurrenceKey = "<instanceId>:<revision>"`), the port carries it, and the claim obligation is a named L30 gate with its test ("two runs for one occurrence → exactly one `send`"). |
| **Biome was red on the lane** (Standards P1-5) | All 16 errors fixed (`biome check` over the repo: **exit 0**, the same 7 pre-existing warnings as the base). The ledger's gate table runs `biome check` and records its exit. Note for future lanes: in this sandbox `biome check --write` fails with `Access is denied (os error 5)` on every file; the fixes were applied through `--stdin-file-path` and written back, and the result is byte-identical to what `--write` would have produced (verified by re-running `biome check`). |
| **The class table claimed completeness it lacked** (Standards P1-7) | The shipped expression is **total**: `$type(…) = "number"` on the amount and `$type(…) = "string"` on both currencies, so every shape returns a boolean instead of throwing (`$uppercase` + `and` used to throw on a non-string currency, failing the run closed). Two unnamed shapes are now corpus cases: a **string amount** (was a false negative in the dangerous direction — closed by the type check, kept as a regression lock) and a **non-string provider currency**. The class table says "every class" only after this: the corpus is **19 cases**, of which **8 are divergence cases over 6 classes** — 4 false-negative classes covering 6 cases (`malformed-checkout-snapshot` ×3, `unsafe-integer-amount`, `snapshot-totals-precedence`, `invalid-stored-currency`) and 2 stricter classes covering 2 cases (`currency-normalisation`, `non-string-stored-currency`); the two shapes round 2 closed are agreement cases. |
| **`ENGINE_ACTOR` was mutable**, and `run_started.actor` was `{kind: string}` | Frozen (`Object.freeze`), and typed as the domain's `WorkflowActor` so the timeline cannot record a kind the lifecycle table does not define. |
| **`startEngineRun` 500'd on a malformed id** | The uuid shape is checked before the read: 404, the same answer an unknown id gets (the memory store and the SQL store now agree). |
| **The plan CLI never exited on success** (found by the coordinator's DB run) | Exit contract extracted to `backfill-cli.ts` and tested: `0` ok / `1` gate failed / `2` no verdict; the pool is **awaited closed in a `finally` on every path** and the process exits once, explicitly. Proved end-to-end against an unreachable server: exit 2 in ~8 s instead of a hang. |
| **Smaller items** | `createMachineDomain({computer})` test; an engine-started run's `export` step refuses 403 through the real handler; dead `findGuard` dropped; the `replayPersistedTransition?` test-only type error fixed (test-typecheck error count is **362 at base and 362 at head** — zero delta); RFC paths corrected (`packages/server/src/machine-migration.ts` is the composition binding; the projection hook is composed in `bootstrap.ts` from `routes/machines.ts`); §7 reordered to publish → shadow → measure with the deletion order, scope and rollback added. |

### 12.7 Round 3 — merge-gate findings, closed

The delta review found three P1s (all small) and eight P2s. Closed here; the two doc-only ones are restated rather than
given code they cannot exhibit.

| Finding | What changed |
|---|---|
| **A non-authoritative read had veto power over an emergency retire** (P1-1) | The machines read is **best-effort**: `measureMachineBlastRadius` catches, counts the swallow (`workflows.retire.machine-blast-radius`) and answers `null`, so a machines-table failure no longer stops a retirement. The **workflow store's own reads keep their veto** (the retirement's subject), and a test pins the asymmetry: machines read fails → retired with `machineInstances: null`; workflow-definitions read fails → refused, still published. |
| **The blast-radius answer could be partial or stale while reading as measured** (P1-2) | Two changes: **the per-process cache is gone** (a version defined/published after an earlier retirement was invisible for the process lifetime, and an invisible version answers `[]` — RFC-005 already budgets one read per retire), and **truncation/refusals are first-class**: `forWorkflowVersion` returns `null` when the version read was truncated or any definition in the estate was refused, which the service records as not-measured. Tests: a version published after the first call is visible to the next; truncated → `null`; refused → `null`. |
| **The occurrence guarantee was stated as a gate the artifacts cannot exhibit** (P1-3) | **Restated, not built** (the review's preferred fix, and the honest one): §6 now says *exactly one run / one transition commit per occurrence*, records that **no claim is needed** while translated documents emit no effect steps (`switch`/`transform`/`end`; actions refused) and the real effects run post-CAS, and names the trigger — *the first translated document with an effect step* — plus the socket that will be needed (`(org_id, occurrence_key)` unique on `workflow_runs` + `createRun` conflict + effect keys on the occurrence). `occurrenceKey` stays in the port as the identity it will need. §7 step 4's shadow paragraph and the L30 handoff say the same. |
| `engine.ts` used `in` for the declared-state check (prototype chain) | `Object.hasOwn(states, toState)`. |
| The contract-violation tests did not pin the status | both assert `httpStatus: 500` (CON-03: a server bug must not read as a 400). |
| The ledger named a non-existent `resolveMachineVersionMap` | corrected to `buildMachineVersionMap` + `indexMachineVersionMap` (the map is built and indexed; there is no single "resolve" entry point). |
| RFC units were mixed (cases vs classes) | §12.6's guard row now states **19 corpus cases; 8 divergence cases over 6 classes** (4 false-negative classes covering 6 cases, 2 stricter classes covering 2 cases), with the two round-2-closed shapes as agreement cases. |
| §7 step 6 items 5 and 6 contradicted each other | reordered: the schema can no longer be dropped before its reader; the version table, its reader and the pinned-instance counter are step **6.7**, deleted only when the mapping becomes a stored row. |
| §12.6 implied the retirement radius was live | says **"seam built; not wired"**: nothing in composition constructs `createMachineRetirementBlastRadius` today, so every retirement's answer is `null`/"not-measured" until L30/bootstrap wires it (with `createMachineInstancePinnedCounter`) — which is why the audit field has a "not-measured" value at all. |
| `backfill-plan.ts` claimed structural tenant isolation | reworded: isolation is **keying + one read per tenant**, not a property of the shape. |
| The document computer could decide `rejected` vs `failed` from prose | §6 records the forward risk and the marker vocabulary it must use (`TRANSLATED_REASON_PREFIX` / a fact), never a `startsWith` on the English sentence. |
| The pinned-instance counter has no supporting index | recorded for the wiring commit: add `(org_id, machine_name, definition_version, current_state)` when the counter is composed (it is a migration, so it is not this lane's). |

### 12.8 What this lane did not do (and what L30 inherits)

Not done, deliberately: the **shadow** (§7 steps 3–4: needs a deployment, a load harness and the commerce call site — no
server may be started from a lane), the **cutover** itself, the **deletion** of `domains/machines`, and the **applied
migration**. The exact integration checks and the handoff are in `docs/progress/L29.md`.

## 13. L30 — publish, shadow, measure, as built (RFC-006 §7 steps 3–4)

L30 (A5b part 2b, base `7852cef8`) built the three things this RFC's migration order puts between the plan and the cutover:
the **apply** path, the **shadow**, and the **measurement**. It did **not** cut over and did **not** delete anything —
`createMachineDomain` still defaults to `xstateTransitionComputer`, commerce still runs on `domains/machines`, and the
operating procedure, numbers, L31 brief and rollback are in
[`A5b-PUBLISH-SHADOW-MEASURE.md`](A5b-PUBLISH-SHADOW-MEASURE.md).

### 13.1 The apply path (step 3)

`--apply --operator <id>` on the existing CLI publishes every planned document through **RFC-005's lifecycle**
(`WorkflowService.createDraft` + `publish`) — no writer beside the service — under a **named human operator**, and refuses
before writing when any gate fails (`refused`, `collisions`, `parity`, `estateComplete`). `reuse` plans nothing, `publish`
publishes the stored-but-unpublished version (the author→publish crash window) and `create`/`new-version` author then
publish. Afterwards it **re-plans** and exits 0 only when every document is `reuse` at the same version and the re-plan's
gates pass — RFC §7 step 3's gate as an exit code. The operator name is required because `author`/`publish` list `human`
only: an agent/engine/token actor is refused by the apply *and* by the service.

Gates: `backfill-apply.test.ts` (10), `backfill-cli.test.ts` (14). Files: `domains/workflows/backfill-apply.ts`,
`backfill-cli.ts`, `scripts/plan-machine-backfill.mts`; `BackfillReadResult` now carries the definition rows it read, so the
writer resolves `publish` ids from the plan it just judged instead of re-reading.

### 13.2 The shadow and the document computer (step 4a)

`domains/workflows/document-computer.ts` is the `TransitionComputer` the cutover installs and the shadow runs: it resolves
`(machine, definition.version, event) → definitionId` from the **map** (`createMachineDocumentResolver` in
`machine-version-map.ts`, per-tenant with a TTL and a refresh-on-miss, so a document published after the first lookup is
visible without a restart), creates one run with `{state, context, params, occurrenceKey}`, claims it, and advances it with
an **empty port set**. The answer is read back structurally:

| Run evidence | The computer answers |
|---|---|
| `finished.payload.reason` = `machine-final:<s>` / `machine-state:<s>` | `transitioned` to `<s>` |
| `facts.effect_<fromState>` | the merged context |
| `failed` event's `stepId === TRANSLATED_REJECTED_STEP` | `rejected` (sentence = the run's error minus its `<kind>: ` label) |
| `failed` at any other step | `failed` — never a rejection |
| no published document for the pin | `NoTranslatedDocumentError` — a named wiring/publishing problem, not "nothing happened" |

`domains/machines/transition-shadow.ts` runs it **beside** every live transition: detached (never awaited), wrapped (never
throws into the caller), capped in flight and per-comparison timeout, and compared by `compareTransition` into
`agreement` / `known_difference` / `mismatch` (`state`, `context`, `rejection`) / `shadow_failure` (`no_document`, `error`,
`timeout`, `dropped`). `known_difference` exists for exactly one recorded case: RFC-006 §2.2 #10's no-op self-transition,
which the engine refuses and the document takes — counting it as a mismatch would make "mismatch 0" unreachable, and hiding
it would hide a real translation difference. Composition turns it on with `MACHINE_TRANSITION_SHADOW=1` (`bootstrap.ts`);
the engine's own option is `createMachineEngine(..., { shadow })` and the domain forwards `createMachineDomain({ shadow })`.

Gates: `machine-shadow.test.ts` (14: agreement over the money path incl. the guarded transition, planted-mismatch isolation
— live state, revision, hook and published event unchanged —, failing-shadow isolation, off-by-default, the `known
difference` classification, **no effects**, the **occurrence gate** and its stale-retry case, the budget judge),
`transition-shadow.test.ts` (7: cap, timeout, flush, bounded recorder, the verdict table), `document-computer.test.ts` (10:
every cart target executed, the pin per definition version, the rejection-vs-failure marker, no effect port, one run per
compute).

### 13.3 The measurement (step 4b) — numbers (round 2)

`domains/workflows/shadow-measure.ts` + `pnpm --dir packages/server measure:machine-shadow` (no database: in-memory ports,
the real engine, real translated documents) drives an **edge sweep over every declared `(state, event)` transition of both
seeded machines** (18: 13 cart + 4 inventory — `machineTable`'s own enumeration, each on an instance seeded in its source
state) plus the money path `checkout_reserving → checkout_started → PAYMENT_SUCCEEDED → REFUND_ORDER → REFUND_CONFIRMED`
with its terminal state (`refunded`) asserted per repetition. Budget as a value (`SHADOW_MEASURE_BUDGET`):

```
transitions 460 · coverage 18/18 edges · shadow runs 460 · distinct occurrences 460 · live rejections 0
shadow p50 9.702 / p95 20.992 / max 46.814 ms · live p50 0.327 / p95 0.665 ms
latency ratio p95 31.567× (ceiling 120×) · absolute ceiling 70 ms   [second run: p95 13.615 ms, ratio 26.284×]
writes 13.783/transition = 460 createRun + 460 claim + 1960 saveRun + 3460 appendEvent (budget 16)
mismatch 0 · known difference 0 · shadow failure 0 · dropped 0 · exit 0
```

**Round 2 replaced three things the review found invalid** (L30 review P1-1/2/3):

| Was | Now |
|---|---|
| an absolute 25 ms p95 ceiling — a clean machine missed it at 31.3 ms while the same code measured 9–16 ms here | **`p95(shadow)/p95(live)` ratio** (measured 31.567×, ceiling 120×) with a **70 ms** absolute sanity bound (≥2× the worst observation on the reference class: laptop-class dev machine, Node 24, in-memory stores, quiet process). The docs no longer claim the number is "reproducible anywhere"; only the ratio travels |
| the 25 ms figure derived from `~3 ms × ~8 writes` — the *estimated* write count — while the same file measured 14.8 | the deployment ceiling is a function of the deployment's **measured** write cost: `2 × 14.8 × measuredWriteCostMs` (`deploymentCeilingMs`, now `domains/workflows/estate-measure.ts`), stated once in the module; the in-process gate is the ratio |
| 5 of 18 documents (no inventory, no self-transitions, one version) | **all 18 edges**, gated as `exercised === enumerated` with the missing ones named; the money path asserts `refunded` ×20 and counts live refusals (=0) |

`14.8` is the money-path transition (1 `createRun` + 1 `claimRun` + 4.6 `saveRun` + 8.2 `appendEvent`, 100-transition round-1
run); over the whole 460-transition sweep the average is **13.783** (the short edge documents have fewer steps). **RFC-006 §4
D6's "~6–10 writes" estimate was low by ~50%**, recorded as corrected rather than silently kept. The contended figure (a
detached backlog sharing one event loop: p95 ≈198 ms) is why the shadow is never awaited and why the cutover's capacity stays a
deployment question.

**This is not RFC-001 §6's load harness, and §13.3 does not claim it is:** no checkout load harness exists in this repository,
and a lane may not start a stack. It is an in-process cost measurement over the real runner and the real documents; the
deployment form is §13.4's item 3.

### 13.4 What is still owed to a deployment

1. Publish + converge against the real database (`plan:machine-backfill` dry run → `--apply --operator` → dry run again;
   exit 0 each time, every row `reuse`). **Done on the local DB in L30** (306 documents) and re-checked in the L31 gate below.
2. The DB-gated tests: `backfill-read.integration.test.ts` (5) and `backfill-apply.integration.test.ts` (1, new in round 2).
3. ~~A **Postgres-backed** measurement: the same `measureMachineShadow` with `store: createWorkflowPostgresStore(db)`,
   judged against `deploymentCeilingMs(measuredWriteCostMs)`.~~ **Built in L31 (round 2), corrected in round 3, and run by
   the coordinator — §13.4.1.** The shadow it named is deleted with the XState path, so the command is now
   `pnpm --dir packages/server measure:machine-shadow-pg`, the ceiling's formula lives in `domains/workflows/estate-measure.ts`
   (`deploymentCeilingMs`), and the awaited part is the coordinator's **run and exit code**, not the code.
4. ~~A live smoke with `MACHINE_TRANSITION_SHADOW=1`~~ — the flag and the shadow metrics are deleted with the shadow. The
   live gate is §13.8.6's walk: the money path through the real routes, the guarded payment (both directions) and an invalid
   transition refusing with its named reason.

#### 13.4.1 The Postgres-backed estate measurement (the cutover's gate of record)

The in-process harness measured two computers against each other; after the cutover there is one, so the measurement changed
shape. `packages/server/scripts/measure-machine-shadow-pg.mts` (`pnpm --dir packages/server measure:machine-shadow-pg`) drives
the **production computer** against the **real estate**: `createWorkflowPostgresStore(db)` +
`createMachineDefinitionVersionReader(db)` + the resolver, over every declared `(state, event)` edge of every machine
**version the tenant has**, `--reps` times each, plus a refusal probe per guarded edge (a mismatched payment must be refused).

**Run by the coordinator on 2026-12-08 against the local estate** (org `398655937176469540`), verbatim output and exit code:

```
DATABASE_URL=… pnpm --dir packages/server measure:machine-shadow-pg -- 398655937176469540 --reps 5
estate: org 398655937176469540 · 36 definition version(s) · 324 declared edge(s) · 312 published document(s)
measured write cost 50.71 ms/write (p95 of 30 INSERTs); deleted 30 instrumentation run(s) before counting
transitions 1638 · coverage 324/324 edges · runs 1638 · distinct occurrences 1638 · inserted rows+events/transition 8.37
latency p50 285.81 / p95 522.53 / max 8037.73 ms · measured write cost 50.71 ms/write · ceiling 1501.16 ms
mismatch 0 · unexpected rejections 0 · guard refusals 18 · failures 0 · missing documents 0
ESTATE GATES OK
exit 0
```

Notes of record: the run used `--reps 5` (324 edges × 5 plus 18 guard probes = 1638); the `--reps 20` form is the runbook
default. The 50.71 ms/write is this laptop's NodePort round-trip (the earlier shadow-era run measured ~22.8 ms/write);
the ceiling is the measured-cost formula `2 × 14.8 × 50.71 ≈ 1501 ms`, so the 522 ms p95 passes with headroom and the
`max 8037.73 ms` is a single scheduler outlier, not the population. `rows+events/transition 8.37` is a **row** count and
is not comparable to §13.3's 13.783 **statement** count (which includes updates). The 1638 measurement runs and 12078
events were purged after the run; the estate's own rows were untouched.

| Gate | How it is computed | Honest meaning |
|---|---|---|
| **semantic** | every probe's answer vs its declared edge: `transitioned` to the declared target, and `rejected` for a mismatched guarded payment | **the** gate; a disagreement makes the run fail |
| **wiring** | runs persisted for the counted population == transitions; distinct `occurrenceKey`s == transitions | **true by construction** (the script creates one run per compute); it proves the store persisted each run, nothing about concurrency |
| **cost** | p95 of the whole compute against `2 × 14.8 × measuredWriteCostMs` (`estate-measure.ts` states the formula once) | **the only latency gate for a database run**; the in-process 70 ms bound is *not* applied |

**What this measurement does not claim.** The concurrency property — two attempts racing one occurrence, one commit, two runs
— is not measurable here and is covered by `domains/machines/cutover-attempts.test.ts`, which needs no database. And
`rowsPerTransition` is **inserted rows + events per transition** (a row count); §13.3's `14.8` is a **statement** count (it
includes the `saveRun` updates), so the two are different quantities. The earlier round-2 text in this RFC quoted `13.78` as
if it came from this script: it did not — that figure came from L30's in-process counting store on the pre-cutover harness,
and it is withdrawn here rather than restated.

**The bound, stated correctly:** the 70 ms absolute ceiling in §13.3 is an **in-process** bound (writes are free there). Against
Postgres the p95 is dominated by the write round-trip (the coordinator's pre-cutover run measured ~22.8 ms per write → a
~676 ms ceiling), not by the algorithm — judging a database run against the laptop bound is the mistake
`deploymentCeilingMs` exists to avoid. Everything the script writes carries `occurrenceKey = "measure:…"`
(`"measure-write-cost:…"` for the 30 instrumentation INSERTs, a disjoint prefix that is deleted before counting and never enters
the population), and `--purge` removes the counted rows, so a measurement never becomes production history.

**Pre-cutover evidence, labelled as such.** Before the cutover the coordinator ran a **different** harness against the same
estate (312 published documents, 460 transitions over 18/18 edges) and measured **0 mismatches** between the translated
documents and the XState computer — the cutover decision's evidence of record. That harness was deleted with the XState path,
so its output is not reproducible and is not this script's output; it is kept as the reason the cutover was taken, not as the
gate it is measured by.

### 13.5 Two defects the shadow found, fixed at root cause

1. **The commerce guard was never registered in production** (P0). `createMachineDomain` took an optional `guards` object;
   `bootstrap.ts` passed `commerceStatic.guards` until `52abc684` rewrote that call and dropped the line. After it, nothing
   called `registerGuard`; the computer reads an absent guard as `false`, so every guarded transition was refused as "not
   allowed" and the cart could not be paid for — silently, because a refusal is a legal answer. The shadow found it by
   disagreeing with the document on `PAYMENT_SUCCEEDED`. Fix: the domain registers the guards of the contribution it is
   already handed (`machines/index.ts`); `guard-registration.test.ts` fails on the parent. **Round 2 made that registration
   idempotent and additive** (`guard-registry.ts`): a second `createMachineDomain` in one process skips claimed names instead of
   throwing, and a caller's additions are merged over the contribution's rather than replacing them.
2. **Every transform step re-compiled its JSONata expression.** Measured cost: p50 7.03 → 5.85 ms, p95 13.28 → 12.19 ms for
   one shadowed transition. Fixed with a bounded compiled-expression cache (`expressions.ts`, 500 entries, no shared state
   between evaluations); `expressions.test.ts` locks it.

### 13.6 The L31 handoff

Cut over with `createMachineDomain({ computer: createDocumentTransitionComputer({ store, resolver }) })` — the orchestrator,
relay, routes, storage and projection tests stay the gate for the half that survives — and **remove the shadow in the same
commit**. Pin every start from the map (`buildMachineVersionMap` → `indexMachineVersionMap` → `entry.definitionId` →
`startEngineRun`; the map resolves **published versions only**, so a draft cannot be pinned). Then delete in §7's repaired
order: **step 0 (already done in L30) → 6.1 the XState implementation → 6.2 routes/hook wiring → 6.3 agent-tool normalizer →
6.4 `machine.definition.*` events → 6.5 adapters except the version reader and pinned counter → 6.6 the instance tables,
**which [DECISION-MACHINE-DOMAIN-END-STATE](DECISION-MACHINE-DOMAIN-END-STATE.md) decided survive the cutover** and move as
A5c → 6.7 the version table last, when the map stops reading it.

**The revert rule is corrected:** the cutover removes the shadow, so "revert while the mismatch count is zero" was
unfalsifiable after the cutover. The last zero-mismatch window is the evidence of record; after the cutover the change is
**irreversible in practice**, and a reverse shadow (XState beside the document for one deploy) is recorded as rejected for L31
because it keeps the dependency the deletion exists to remove (§7's rollback paragraph).

### 13.7 Round 2 — what the dual review changed

| Finding | What changed |
|---|---|
| **The latency gate was not reproducible** (P1-1) | ratio gate `p95(shadow)/p95(live)` (120×) + a 70 ms absolute sanity bound, a stated reference class, and the "reproducible anywhere" claim removed from the docs |
| **The ceiling contradicted the measured writes** (P1-2) | `deploymentCeilingMs = 2 × 14.8 × the deployment's measured write cost`, stated once in the module; the in-process gate is the ratio |
| **Coverage was 5 of 18 documents** (P1-3) | the edge sweep drives every `machineTable` edge (`exercised === enumerated` gate), asserts `refunded`, counts live refusals, and the RFC-001 §6 substitution is named |
| **The shadow executed unpublished drafts** (P1-4) | `buildMachineVersionMap` fills `definitionId` only for `published` rows, and `document-computer.ts` refuses a non-published pin (`NoTranslatedDocumentError`); test: stored-unpublished ⇒ `no_document`, visible on publish |
| **The P0 fix was not idempotent** (P1-5) | `ensureGuards` skips names already claimed (logging once); test: two `createMachineDomain` calls in one process do not throw |
| **`guards` replaced the whole set** (P1-6) | renamed `guardAdditions` and **merged** over the contribution's; test: an addition does not unregister commerce's guard |
| **`known_difference` was classified by shape** (P1-7) | `RejectionCause` on the rejected arm (`unhandled`/`guard`/`self_transition`), derived by both computers from the declaration; the shadow excuses a self-edge only when the cause says so |
| **The deletion deleted the survivors' dependencies** (P1-8) | step 0: `transition-port.ts`, `guard-registry.ts` extracted; §7 step 6.1 reduced to the XState implementation |
| **The end state was undecided** (P1-9) | [DECISION-MACHINE-DOMAIN-END-STATE](DECISION-MACHINE-DOMAIN-END-STATE.md): the tables survive, A5c owns the move; A5's wording restated |
| **The revert rule was unfalsifiable** (P1-10) | stated as irreversible, with the last zero-mismatch window as the evidence and the reverse-shadow option recorded as rejected |
| **A shadow window polluted the run ledger** (P1-12) | runs stamped (`__shadow`), excluded from the due queue/claim/lease reclaim, purged by `purgeShadowRuns` on their own schedule (`workflows-shadow-retention`, `SHADOW_RUN_RETENTION_DAYS` default 7) |
| Cheap correctness P2s | the in-flight cap holds the slot until the underlying work settles (bounded `flush`); the vacuous gate (`repetitions ≤ 0`/`NaN`, `transitions > 0`) is refused; the CR-corrupted comment and the two plain `throw new Error` in the document computer are typed errors; `--retire`, operator-id validation and the apply-CLI expansion were **cut by the owner** (cancellation is a one-off operator action on the database, not a product surface) |

## 13.8 L31 — the cutover and the deletion, as built (RFC-006 §7 steps 5–6)

L31 (base `e2c3be6f`) did what the lane was for: **the document computer is the only production computer**, the XState path is
deleted, and the money path is proven over the real HTTP routes with the production composition. The shadow went in the same
commit, so this change is irreversible in practice (§13.8.3).

### 13.8.1 What changed in composition, line by line

`packages/server/src/bootstrap.ts`, replacing the shadow block (12 lines) with the cutover (10 lines):

| Was | Now |
|---|---|
| `machineShadowFromEnv({ MACHINE_TRANSITION_SHADOW: process.env.… }, { store: createWorkflowPostgresStore(db), sources: createMachineDefinitionVersionReader(db), workflowDefinitions: createWorkflowPostgresStore(db), guards })` | **deleted** — the flag, the wiring module, the comparison and its runs are gone |
| `createMachineDomain({ storage, tenantSettings, commerce, ...(shadow ? {shadow} : {}), hooks })` | `createMachineDomain({ storage, tenantSettings, commerce, computer, hooks })` |
| the default computer (`computer ?? xstateTransitionComputer`) | `const machineMap = createMachineDocumentResolver({ sources: createMachineDefinitionVersionReader(db), workflowDefinitions: workflowStore, guards: COMMERCE_GUARD_TRANSLATIONS })` then `computer: createDocumentTransitionComputer({ store: workflowStore, resolver: machineMap })` — **required**, no default |
| `createWorkflowPostgresStore(db)` inside the workflows domain | the same `workflowStore` instance the computer writes through (a stateless factory over one pool) |

**Pinned starts** are the resolver's `definitionId`, not a name: `(machine, machine version, event) → published document id`.
That is the prerequisite §7 step 5 named — `startRun`'s newest-by-name resolution never runs on a machine transition, and a
machine version whose documents are drafts resolves to `null` and fails loudly (`NoTranslatedDocumentError`) rather than
executing a draft.

### 13.8.2 The deletion inventory (14 files, nothing imports them)

| Deleted | Why |
|---|---|
| `domains/machines/transition-computer.ts` (+ `engine-split.test.ts`'s computer section) | the XState implementation of the port and its `startActor`; `xstate` is no longer a `packages/server` dependency |
| `domains/machines/machine-config.ts`, `machine-config.test.ts`, `machine-actions.test.ts` | the normaliser into XState's shape; replaced by `machine-definition.ts` (`assertUsableMachineDefinition`: `initial` exists, every target exists, guard reference well formed, no unexecuted `actions`) |
| `domains/machines/guard-registry.ts`, `guard-registration.test.ts` | the process-global predicate map — no production reader after the swap (the guard is a condition in the document) |
| `domains/machines/transition-shadow.ts`, `transition-shadow.test.ts` | the comparison |
| `src/machine-shadow.ts`, `src/machine-shadow.test.ts` | the flag + wiring |
| `domains/workflows/machine-shadow.test.ts`, `shadow-measure.ts`, `scripts/measure-machine-shadow.mts` | the measurement harness and its CLI |
| `domains/workflows/shadow-run.test.ts` + the stamp/purge machinery | `SHADOW_RUN_MARKER`, `purgeShadowRuns` (port, memory store, Postgres store), the sweep/reclaim exclusions, the `workflows-shadow-retention` schedule and `SHADOW_RUN_RETENTION_DAYS` |
| `kernel/runtime/metrics.ts`: `machineShadowObservations`, `machineShadowDuration` | the shadow's only telemetry |

Proof of "nothing still imports it": `rg 'transition-computer|machine-config|transition-shadow|guard-registry|machine-shadow|shadow-measure|registerGuard|normalizeMachineDefinition' packages/` returns only **comments** (the port's own survival table and the new module's history note) — no import, no test, no script. `rg xstate packages/server` (src + scripts) returns nothing; the lockfile keeps `xstate` only as `@automerge/automerge-repo`'s transitive dependency on the client's CRDT path.

### 13.8.3 The kept-as-data decision, and one departure

[DECISION-MACHINE-DOMAIN-END-STATE](DECISION-MACHINE-DOMAIN-END-STATE.md) §4 is executed as decided: `adapters/postgres.ts`,
`engine.ts`, `schema.ts`, the instance/transition/definition tables, the HTTP routes, `createTransitionHook`,
`transition-port.ts`, `machine_definition_versions` and its reader + the pinned-instance counter all stay. No row moves, no
table drops, no rename; live instances keep their state and their pin (D7).

**The departure** (recorded, not smuggled): the decision lists `guard-registry.ts` and `machine-config.ts` as survivors. After
the swap neither had a production reader, so both were deleted with the computer. The reason is the P0 itself (§13.5): a
registry that nothing evaluates is a **second source of truth for the payment rule**, and the next engineer to "fix" a guard
predicate would ship a change with no effect. The rule now lives in one place — the published document's condition, whose
oracle is the vertical's predicate, proven equal by
`verticals/commerce/machines/guard-equivalence.test.ts` (19-case corpus, named divergence classes) and, at runtime, by the
money-path test below.

**Irreversible in practice** (§7's corrected rule): the commit that removes the shadow is the commit that has no comparison
left to consult. The evidence of record is the last zero-mismatch window (L30: 460/460 transitions, 18/18 edges, mismatch 0)
plus L31's real-endpoint proof; a reverse shadow was rejected with the reasoning in §7.

### 13.8.4 The tests, and what they drive

| Test | Cases | What it proves |
|---|---|---|
| `domains/machines/cutover-money-path.test.ts` | 6 | **the money path over the real HTTP routes**: `POST /api/machines/cart/start` → `POST …/:id/addToCart` → `POST /api/capabilities/commerce.checkout` (two document transitions) → the provider event through `processProviderEventJob` (**the guarded `PAYMENT_SUCCEEDED`, the P0**) → `POST /api/capabilities/commerce.orders.refund` (`REFUND_ORDER`, `REFUND_CONFIRMED`) → `refunded`, with the projection hook observed for `paid`; the **guard refusal** for a mismatched amount (`Event PAYMENT_SUCCEEDED was rejected in state awaiting_payment`, instance unchanged, rejection logged); an **invalid transition over the endpoint** (400 + the same sentence); the provider-event boundary (403 on the cart route); **the no-op self-transition change** (`addToCart` twice with identical params and `clear` on an empty cart are 200s that commit, §2.2 #10); and **the start refusal** when nothing is published (400 naming the backfill) |
| `domains/machines/engine.test.ts` | 8 | the orchestrator over the production computer: start/commit/reload, unhandled rejection, CAS race, S11 + replay, search filters, and the no-published-document failure |
| `domains/machines/engine-versioning.test.ts` | 2 | a **live** instance pinned to v1 executes v1's document after v2 is published; the resolver answers the pinned `definitionId`. |
| `domains/machines/start-pin.test.ts` | 4 | the **start pin** (review P1-4): a new instance pins the newest *fully published* version, not the newest definition row; a later publish moves the pin without a restart; a tenant with nothing published gets the named refusal; a half-published version is not startable |
| `domains/machines/cutover-attempts.test.ts` | 3 | **what an attempt costs** (review P1-7): a race writes two runs for one `occurrenceKey` and commits once; a stale attempt costs no run; a refused attempt writes one run + one log row and changes nothing |
| `domains/machines/machine-definition.test.ts` | 7 | the shape check that replaced the XState normaliser: missing initial, undeclared target, malformed guard, entry/exit/transition actions refused, non-array action list, and **prototype keys are not states** (`Object.hasOwn`) |
| `domains/machines/cutover-boundary.test.ts` | 2 | the deletion stays deleted: no `xstate` dependency in `packages/server/package.json`, no `xstate` import anywhere in its `src/` or `scripts/` |
| `domains/integrations/provider-event-worker.test.ts` | 6 | the worker against the real machine path (delayed settlement, unpaid session, amount mismatch) + the three recovery cases |
| `domains/machines/cutover-test-stack.ts` | — | the in-memory twin of the production composition (one store, one resolver, one start pin, one domain) every test above drives |
| deleted | — | `machine-config.test.ts`, `machine-actions.test.ts`, `guard-registration.test.ts`, `transition-shadow.test.ts`, `machine-shadow.test.ts` (×2), `shadow-run.test.ts`; `engine-split.test.ts` lost its XState section; `registry-ownership.test.ts` lost its guard half |

### 13.8.5 Gates run in-lane (commands → exit)

```
pnpm check (root biome check)                         → 0   (7 pre-existing warnings, none in a file this lane touched;
                                                             packages/server/package.json keeps its trailing newline)
pnpm --dir packages/server typecheck (tsc --noEmit)   → 0   (no XState type can be reached; the `@ts-expect-error` gate in
                                                             domains/machines/index.ts fails this if a default computer returns)
pnpm check:contracts                                  → 0   (331 routes / 311 responders / 18 wire-named interfaces, unchanged)
vitest packages/server packages/verticals packages/contracts → see the lane ledger (551 files, 0 failures)
```

### 13.8.6 The live walk the coordinator must run (after merge, from the merged SHA)

Run it against the seeded tenant used for §13.4.1, **org `398655937176469540`** (a bare host has no org context; every step
below is scoped to it).

0. **Provisioning precondition (round 3, P2-9): nothing publishes a tenant's estate automatically.** A freshly seeded tenant
   has `machine_definition_versions` rows and **no** documents, so its first `POST /api/machines/cart/start` answers **400**
   with `no published translated document set serves any version of machine "cart" … apply the machine backfill` — by design,
   because an instance on an unpublished version would strand on its first event. The provisioning sequence for a new tenant
   is: seed → `plan:machine-backfill -- <orgId>` (dry run, `GATES OK`) → `--apply --operator <id>` (publish) → dry run again
   (every row `reuse`). Only then can carts start. This is an operator step, not a boot hook: publishing is a governance act
   (RFC-005), and a boot hook would publish whatever the code happened to translate.
1. `pnpm --dir packages/server plan:machine-backfill -- 398655937176469540` → exit **0** (`GATES OK`, every row
   `reuse`): the estate is still published and converged.
2. `pnpm --dir packages/server measure:machine-shadow-pg -- 398655937176469540 --reps 20 --json` → exit **0**
   (`ESTATE GATES OK`: 0 mismatches, the guarded payment refused, p95 within `2 × 14.8 × measured write cost`); paste the
   JSON and the exit code into §13.4.1. Then `… -- 398655937176469540 --purge` and confirm the `measure:%` rows are gone.
3. Restart the stack from the merged SHA. Boot must log **no** `MACHINE_TRANSITION_SHADOW` decision; `/metrics` must expose
   no `noname_machine_shadow_*` series and must still expose `noname_machine_post_commit_hook_failures_total`.
4. Open the storefront in the DSH browser, start a cart, add an item, run checkout. In the DB, for that instance:
   `select current_state, revision, definition_version from machine_instances where id = '<id>'` = `awaiting_payment`;
   `select id, status, input->>'occurrenceKey' from workflow_runs where org_id = '398655937176469540' and input->>'occurrenceKey' = '<id>:<revision>';`
   → at least one run; and for it
   `select name, version from workflow_definitions where id = (select definition_id from workflow_runs where id = '<run>')`
   → `cart-translate…` name with the **same version as `machine_instances.definition_version`** (the pin, not the newest).
   Also `select count(*) from workflow_runs where org_id = '398655937176469540' and input ? '__shadow'` → **0** (the shadow
   left no rows behind; the stamp is deleted).
5. Deliver the provider's payment event **exactly as the test does**: `checkout.session.completed` with
   `payment_status: "paid"`, `amount_total` = the checkout snapshot's `totalMinor`, the cart id in `client_reference_id`, and
   `payment_intent` set — through the signed provider ingress (Nango forwarding), not the cart route (which answers 403).
   Expect: instance `paid`; the order visible in Orders (projection hook fired); one successful `PAYMENT_SUCCEEDED` row in
   `machine_transitions`; `workflow_runs.input->>'machineVersion'` on that run equals the instance's `definition_version`.
   **This is the P0's live proof.**
6. Deliver the same event with a different `amount_total`. Expect: the worker/ingress answers a failure, the instance stays
   `awaiting_payment`, and there is one failed `PAYMENT_SUCCEEDED` row whose `error` is
   `Event PAYMENT_SUCCEEDED was rejected in state awaiting_payment`. **A retry of the same event is safe**: the provider-event
   receipt is left retryable (SRV-C-03 — a completed receipt short-circuits a re-delivery, a failed one does not), and the
   occurrence rule (§13.8.7, one commit per `(instanceId, revision)`) bounds what the retry can write.
7. Refund the order through the Orders admin (or `POST /api/capabilities/commerce.orders.refund` with an `Idempotency-Key`):
   the order reaches `refunded` and the refund's evidence records appear.
8. `POST /api/machines/cart/<id>/addToCart` on the now-`refunded` cart → **400**
   `Validation failed for transition: Event addToCart was rejected in state refunded` (an invalid transition refusing with its
   named reason, over the real endpoint).
9. **The retire answer (round 3, P2-3):** retire a translated document version through the definition service
   (`POST /api/workflows/definitions/:id/retire`, or the lifecycle route the operator uses). The response must carry a
   **measured** `machineInstances` list — the machine versions that document serves and how many live instances are pinned to
   each — not `null`. With live carts pinned, the answer is the runbook: retire only after those instances are terminal or
   drained, because archiving the document makes every future transition of such an instance refuse.
10. Regression `node scripts/verify-ui.mjs` → **6/6**.

**Rollback (state it before running):** the cutover is **irreversible in practice**, and the wording is now the same in both
documents (`A5b-PUBLISH-SHADOW-MEASURE.md` §6.4 carries the identical rule): the commit that removed the shadow is the one
with no comparison left to consult, so the **pre-cutover** zero-mismatch window (the coordinator's 460-transition run over
18/18 edges, §13.4.1's closing note — not the committed script's output) is the evidence of record. If it must be reverted,
revert composition + deletion **together**; the instance rows are consistent because the same CAS wrote them.
`plan:machine-backfill --rollback` is not a revert — it is a no-op by design (the CLI prints that a published estate has no
rollback; retiring versions is an operator action).

### 13.8.7 Round 2 — the dual review's findings, closed

The cutover's first round was accepted with no code P0; six merge-blocking items and a P2 list followed. What changed:

| Finding | What changed |
|---|---|
| **Start pinned the head definition row, not a published document** (P1-4) | `engine.start` now asks a **start pin** (`domains/machines/start-pin.ts`, `composition/machines.ts` wires it from the same version map), which answers the highest version whose **every** declared event resolves to a published document. Nothing startable → `MachineStartRefusedError` (a 400 naming `plan:machine-backfill --apply`), so a fresh tenant fails at the start instead of stranding a cart on its first event. A definition row added by `define` therefore changes nothing for new instances until its documents are published — the published estate is the system of record. Tests: `start-pin.test.ts` (4) and the start-refusal case in `cutover-money-path.test.ts`. |
| **The retirement blast radius was built but not wired** (P1-5) | `createWorkflowsDomain` forwards `machineInstances` to the service, and `composition/machines.ts` supplies `createMachineRetirementBlastRadius({ sources, workflowDefinitions, guards, instances: createMachineInstancePinnedCounter(db) })`. A retire now answers which machine versions the document serves and how many live instances are pinned to each, instead of `null` ("not measured") while archiving a document that carts still need. Runbook sentence added to §13.8.6. |
| **No-op self-transitions changed 400 → 200** (P1-6) | Accepted as an **API change**, recorded in §2.2 #10 and in `apps/docs/docs/reference/api/machines.md`, and asserted both ways over the real routes (`cutover-money-path.test.ts`): the doc takes the edge, the revision advances, the hook runs. The alternative (reject the no-op in the document) was refused: the document cannot know that the merged context equals the old one without a condition the translator would have to invent, and inventing it would make the translation lossy again. |
| **Refusals pay the full run cost, and a CAS loser leaves a second run** (P1-7) | Recorded as a rule with tests (`cutover-attempts.test.ts`): an occurrence is **one commit**, a run is an **attempt** (2 runs for a raced occurrence, 1 commit); a stale attempt costs nothing (the CAS is checked before the computer); a refused attempt costs one run + one log row (~14 rows+events in total, guest-reachable), and the mitigation — a short-circuit for a declared refusal — is recorded as deliberately undone until an effect step exists. The future effect **claim key is `(instanceId, revision)`**, stated here and in RFC §6's obligation. |
| **Root `pnpm check` red / ratchet comment false** | `packages/server/package.json` trailing newline restored (root `pnpm check` → 0). The bootstrap ratchet comment stated a lowering nobody measured; it now states the measurement taken (`1006 -> 992`) and the extraction that produced it: **`composition/machines.ts` landed**, which is what the A5b note owed (D-012). |
| **`machine-definition.ts` had no tests** | `machine-definition.test.ts` (7 cases) ports the deleted normaliser/action suites (missing initial, undeclared target, malformed guard, entry/exit/transition actions, non-array actions) and adds the prototype-key case `Object.hasOwn` exists for. |
| **Docs still said XState was the authority** (P2) | `apps/docs` ADR-0005 marked **superseded** with the superseding change named; the machines concept page rewritten (same path, so links resolve); the machines API reference, system overview, building-blocks, platform-capability map, data-flow, trace-a-feature and verify-a-checkout updated; root `package.json` description, `domains/agent/tools.ts`'s tool description and the `ai-generation` machine prompt re-worded; `CONTEXT.md`'s machines row corrected. A5b's deleted `measure:machine-shadow` command now points at `measure:machine-shadow-pg` (§13.4.1). |
| **The dead `guards` field** (P2) | Removed from `CommerceStaticContribution`/`VerticalManifest` and from `createCommerceStaticContribution`. The predicate survives as the equivalence oracle (`createCommerceMachineGuards()` + `guard-equivalence.test.ts`), which is the only consumer — so "one source of truth" is now true by construction, not by assertion. |
| **`RejectionCause` had no consumer** (P2) | Deleted from the port, the document computer and the two tests that asserted it; a rejection now carries the sentence the caller sees and nothing else. |
| **Misc P2s** | The phantom `transition-port.test.ts` reference is gone; the ledger/RFC counts are corrected (44 files, 7 suites deleted, 551 files in the scoped run); "`rg xstate` → 0" now reads "no import or dependency" (the lockfile keeps `xstate` only as `@automerge/automerge-repo`'s transitive client dependency); the rollback wording is identical in this RFC and A5b §6.4; `plan:machine-backfill --rollback` is described as the no-op it is. Two new gates keep the deletion from growing back: `cutover-boundary.test.ts` (no `xstate` dependency or import) and the `// @ts-expect-error` call to `createMachineDomain` without `computer` in `domains/machines/index.ts` (a restored default fails `pnpm typecheck`). |

The measurement this round produced is §13.4.1 — the P0-1 gate: **0 mismatches over 18/18 edges on the real estate**, with the
latency judged against the deployment ceiling rather than the laptop bound.

## Appendix — files

```
packages/server/src/domains/workflows/
  translate.ts                # the pure translator: read → validate → documents + report; typed refusals
  translate.test.ts           # 34 cases: the shape, the selector's scope, determinism, guards, effects, 18 refusals
  translate-parity.ts         # machineTable / extractTranslatedTable / compareTranslation (async, executed) / formatParityReport
  translate-parity.test.ts    # 16 cases: the seeded machines, representative shapes, executed checks, step shape, the naive failure
  translate-backfill.ts       # planMachineBackfill / formatBackfillPlan: a dry run by construction, a running ledger
  translate-backfill.test.ts  # 10 cases: create / new-version / publish / reuse / refused / collision / pinned versions
  translate-execution.test.ts # 6 cases: every document through advance() + a condition guard — the read rounds 1–2 were missing
  translate-test-helpers.ts   # the composition binding of the commerce guard declaration + a definition-row helper (L29)
  index.ts                    # the domain barrel re-exports the migration surface
  backfill-plan.ts            # L29: the dry run over real stores — gates as values, the mapping, the text
  backfill-plan.test.ts       # L29: stores, mapping, convergence, the refused/estate gates, truncation
  backfill-cli.ts             # L29 round 2: the dry run's exit contract (0/1/2) + the always-awaited pool close
  backfill-cli.test.ts        # L29 round 2: all three codes, close-on-every-path, --rollback; L30: the --apply contract
  backfill-apply.ts           # L30: publish the planned documents through RFC-005's lifecycle, converging; refuse on any gate
  backfill-apply.test.ts      # L30: refusal before write, non-human actor, the crash window, convergence, the text
  document-computer.ts        # L30: the TransitionComputer that executes the pinned document — the ONLY production computer since L31
  document-computer.test.ts   # L30: every cart target, the version pin, rejection-vs-failure by step identity, no effects
  shadow-measure.ts           # L30: the harness (edge sweep + money path, p95/ratio, write amplification, mismatch) + budget — DELETED in L31 (§13.8.2)
  shadow-measure.test?        # (its gates lived in machine-shadow.test.ts: coverage, ratio, vacancy, terminal state) — DELETED in L31
  backfill-apply.integration.test.ts # L30 round 2 (DB-gated): publish + converge over the real store
  shadow-run.test.ts          # L30 round 2: the shadow stamp — sweep/claim/reclaim exclusion + purgeShadowRuns — DELETED in L31
  expressions.ts              # L30: the bounded compiled-JSONata cache (measured p50 7.03 -> 5.85 ms per transition)
  expressions.test.ts         # L30: the cache's identity, statelessness and bound
  backfill-read.integration.test.ts # L29 (DB-gated): every version read, planned, parity-green, instance counts
  machine-version-map.ts      # L29 round 2: identity → document map, derived; the retirement blast radius port; L31: the production pin
  machine-version-map.test.ts # L29 round 2: forward/backward lookups, definitionId resolution, cache, tenant key
  retirement-blast-radius.test.ts   # L29 round 2: the retire answer (null vs [], before the CAS) + audit metadata
  cart-guard-expression.test.ts     # L29: the shipped JSONata string vs the declaration and the predicate, and its totality
packages/server/src/domains/machines/
  transition-port.ts          # L30 round 2 (step 6.0): the port, the occurrence key — SURVIVES; L31: the only port (no RejectionCause)
  machine-definition.ts       # L31: the shape validation the orchestrator and the document computer consume (replaces the normaliser)
  start-pin.ts                # L31 round 2: the start pin port + `MachineStartRefusedError` (P1-4)
  index.ts                    # L31: `createMachineDomain({ computer, startPin })` — computer REQUIRED (ts-expect-error gate), no shadow
  engine.test.ts              # L31: the orchestrator over the production computer (was "XState execution")
  engine-versioning.test.ts   # L31: a live v1 instance executes v1's document after v2 is published
  start-pin.test.ts           # L31 round 2: newest fully published version, publish-moves-the-pin, the named refusal, half-published
  cutover-attempts.test.ts    # L31 round 2: one occurrence/one commit under a race, stale costs nothing, the cost of a refusal (P1-7)
  cutover-boundary.test.ts    # L31 round 2: no xstate dependency or import in packages/server
  cutover-test-stack.ts       # L31: the in-memory twin of the production composition (store, resolver, start pin, domain)
  cutover-money-path.test.ts  # L31: the money path over the real HTTP routes — guarded payment, refusal, refund, no-op self-edge, start refusal
  guard-registry.ts           # L30 round 2 (step 6.0) — DELETED in L31 (§13.8.3: it had no production reader)
  machine-config.ts           # L29 normaliser — DELETED in L31, replaced by machine-definition.ts
  transition-computer.ts      # L29 XState implementation — DELETED in L31 (step 6.1)
  engine.ts                   # L29: the orchestrator, computer injected as a port; L31: computer + startPin REQUIRED, no shadow
  engine-split.test.ts        # L29: the orchestrator driven by a fake computer (its XState section was deleted in L31)
  transition-shadow.ts        # L30 comparison — DELETED in L31 (§13.8.2)
  transition-shadow.test.ts   # L30 primitives — DELETED in L31
  memory-storage.ts           # L30: in-memory MachineStorage for the tests and the harnesses (repo precedent)
  guard-registration.test.ts  # L30 P0 test — DELETED in L31; the P0 is now proven through the document (cutover-money-path.test.ts)
packages/server/scripts/
  plan-machine-backfill.mts   # L29 dry run; L30: --apply --operator publishes and re-plans to convergence
  measure-machine-shadow-pg.mts # L31 round 2: the Postgres-backed estate measurement (§13.4.1); `--purge` removes its rows
  measure-machine-shadow.mts  # L30 shadow measurement — DELETED in L31 (§13.8.2)
packages/server/src/
  composition/machines.ts     # L31 round 2: the machines composition (store + map + start pin + document computer + blast radius)
  machine-shadow.ts           # L30 round 2 flag + wiring — DELETED in L31
  machine-shadow.test.ts      # L30 round 2 — DELETED in L31
packages/verticals/src/commerce/machines/
  guard-equivalence.ts        # L29: the declaration, the named divergence classes, the corpus
  guard-equivalence.test.ts   # L29: the differential test against the real predicate
```

One change outside the migration modules: `runner.ts`'s `messageOf` now reads a thrown value's own `message`, so a failed
step's `error` explains itself (`transform: [object Object]` was what a JSONata `$error` produced). It is in this RFC
because the translator's rejection step depends on it, and it is asserted by `translate-execution.test.ts`.

No new table, no column, no migration, no wire-contract change: a translated document is a `WorkflowDocument`, which is
what RFC-004 already publishes and RFC-005 already governs. Two additive grammar exports (`workflowConditionSchema`,
`WorkflowCondition`, `WorkflowConditionValue`) let the translator's condition type derive from the published grammar
instead of mirroring it.
