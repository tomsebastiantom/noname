# ANALYSIS — decision models as a generator for JSON UI and machine definitions

**Status:** analysis only — **no code written, no architecture change approved.** Recommendations in §5–6,
one proof plan in §7; both need an owner decision before anything is built.
**Date:** 2026-12-05
**Question:** can a "decision model" — the 2026 Jev/TypeSafe sense — generate (a) our json-render UI specs and
(b) the JSON state machine?
**Scope note:** the brief calls the second artifact "JOSM". That token does not exist anywhere in this tree
(ripgrep, 2026-12-05), so this note reads it as the JSONB machine definition executed by `domains/machines`
(states, transitions, guards; XState v5). If "JOSM" was a typo for **JDM** (GoRules' JSON Decision Model), §3.5
covers that family and the conclusion is the same: a JDM graph is a stateless value graph, not a state machine.
If it means a different format, the state-machine half of this note does not apply.

---

## 0. The answer

**No to "generate"; yes to "select and assemble".** The model never creates the JSON. It chooses among typed
options; a deterministic assembler turns those choices into a Spec, and a validator proves the types before
anything renders. A probabilistic model can also answer atomic judgments; a deterministic DMN/JDM model
evaluates rules. Neither authors the artifact. The only shape with evidence behind it is: **code owns
composition and control flow; the model answers narrow questions inside it.** json-render has already built
exactly that for UI (`experimental_composeSpec` with Jev), and the best public state-machine write-up uses
exactly that at the transition branch. Everything beyond it is extrapolation.

| Claim | Evidence | What it actually licenses |
|---|---|---|
| "A decision model can generate JSON UI" | json-render's Jev composer: the model selects candidates, **the composer builds and validates the Spec** | selecting/ordering prepared components; schema validity, **not semantic correctness** |
| "A decision model can generate a state machine" | **no source found**, primary or blog, where the model emits a machine definition; every write-up authors the graph and lets the model pick an enabled branch | runtime judgment among legal transitions, not definition generation |
| "Its confidence is calibrated" | vendor claim; independent measurements show distribution-dependent calibration (ECE 6.4–9.95% on a 77-way task) | a score to threshold per action, after validation on our data |
| "A DMN/JDM model can drive UI and machines" | Open Forms evaluates DMN tables for form logic; DMN/JDM are stateless rule graphs | rules and branches; state, time and side effects must still be modelled elsewhere |

### 0.1 The mechanism: the model chooses, the assembler writes the JSON

The sentence "the model generates the UI" is false in two places, and the distinction is the whole finding:

| Layer | Owner | What it guarantees | What it does not |
|---|---|---|---|
| JSON types / schema | static catalog (Zod) | every node, prop and action has a known shape; an unknown type cannot be constructed | that the chosen shape fits the request |
| Candidate set | per request and tenant: `catalog ∩ entitlement ∩ locale ∩ context` | only available, entitled options reach the model | that the options cover what the customer asked for |
| Judgment model | probabilistic | one choice per question, with a probability; never JSON, prose, or a component outside the list | that the choice is the right one |
| Assembler | deterministic code | builds the typed Spec: parent/slot, order, bindings | semantic correctness |
| Validator + renderer | deterministic | rejects an invalid Spec, renders the accepted one | intent |

So the JSON is the **assembler's output**, not the model's. The model's output is a set of choice ids; the
assembler turns them into typed JSON; the validator proves the types before anything renders. "The model
cannot hallucinate" is true only at that layer: it cannot emit malformed JSON, an unknown component, or an
off-schema prop. It can still pick a legal-but-wrong option.

This is also the expressiveness boundary. The UI the customer describes is assembled **from the options that
exist**; if the description needs a component, layout or feature that is not in the candidate set, the system
must fall back to the nearest template, ask the customer, or refuse. It cannot invent the missing option. The
candidate set is the product's design boundary, not a prompt detail.

---

## 1. "Decision model" names two incompatible things

The phrase is overloaded in 2026, and the two families fail in different ways. The distinction is the first
decision in any design here.

| | **Probabilistic judgment model** (Jev/System One) | **Deterministic decision model** (DMN, JDM/Zen) |
|---|---|---|
| Output | one label from a closed option set, a score, or a truth probability; **never a string** | values/labels computed by tables or a graph, exactly |
| Certainty | probability distribution + `confidence` | none — same input, same output |
| Input | free-form state (text/JSON) + typed questions | named input variables |
| What it is good at | interpreting unstructured state: "is this an unauthorized charge?", "which of these 12 layouts fits?" | auditable business rules: eligibility, pricing, routing tables |
| What it cannot do | invent structure, copy, or a value outside the options | represent state, events, time, retries, concurrency, side effects |
| Evidence | vendor docs + independent harness write-ups; calibration is contested | an OMG standard for over a decade; production engines in several languages |
| Failure mode | confidently picking the wrong option; distribution shift | a rule that is wrong, and reproducibly wrong |

An LLM is the third thing: it *can* author a whole Spec or machine definition, which is why the current
pipeline uses one. It is also the only one of the three that can invent the copy and structure. That is the
trade the recommendation has to preserve, not erase.

---

## 2. What the platform has today

### 2.1 Three generation paths, one shape: prompt in, JSON out, validate after

| Artifact | Current path | Validation | Gate |
|---|---|---|---|
| Layout | `AIPipeline.generateLayout` → one LLM call → `extractLayoutSpec` → draft | catalog/spec validation **after** the model answers | human review, then the normal publish path |
| Content | `generateContent` → draft | content schema | human review |
| Machine | `generateMachine` → `extractMachineDefinition` → `normalizeMachineDefinition` → draft | `normalizeMachineDefinition` rejects a graph the engine cannot run | human review; apply calls `define` |

Anchors: `packages/server/src/domains/ai-generation/ports.ts:29-35` (three targets),
`.../ai-generation/service.ts:18-44,83-93` (one `callLLM` per target),
`.../agent/mastra/tools/generate-layout-draft.ts:43-50` and `.../generate-machine-draft.ts:43-53`
(extract → normalize → draft; the draft, not a live row). The governing rule is already written down:
[RFC-FORM-004 D1](../2026-11-23/RFC-FORM-004-AI-AUTHORING.md) — *the model proposes, the schema disposes*;
always a draft, validated before the operator sees it, no tenant data in the prompt.

This matters for the question: **there is no candidate enumeration anywhere in the current path.** The model
is asked to author the artifact; validation is a filter, not a constraint on what it can emit. A decision
model would invert that: the options are enumerated first, so an **invalid artifact** is impossible by
construction. That is a schema guarantee, not a semantic one — a valid tree can still be the wrong tree (§4.1).

### 2.2 The UI artifact

The platform's layout vocabulary is wider than json-render's current composer accepts. The documented
expression set includes `$state`, `$bindState`, `$cond`, `$template`, `$computed` and `watch`
([RFC-FORM-002 §json-render expressions](../2026-11-23/RFC-FORM-002-LOGIC-AND-COMPUTE.md), line 42; the
[layout catalogue RFC](../2026-11-16/LAYOUT-CATALOGUE-RFC.md) owns the catalogue side). The Jev composer's v1
subset is **literal, `$state`, `$bindState`, and state-based visibility only**; repeats, watches, computed
values, templates and conditional props are explicitly unsupported (json-render docs, read 2026-12-05). So a
composer-generated Spec is not automatically a Spec this platform can render with its full vocabulary.

Version gap, measured 2026-12-05: the client declares `@json-render/core` / `react` **^0.20.0**
(`packages/client/package.json:19-22`, lockfile 0.20.0), the server declares core **^0.19.0**
(`packages/server/package.json:37-38`, lockfile 0.19.0), and the Jev composer exists **from 0.21.0**; npm's
current is **0.23.2**. Adopting it is an upgrade of all renderer packages to one exact version, not an additive
import.

### 2.3 The state machine artifact

`machine_definitions` is JSONB, versioned, and instances pin the version they started on
(`packages/server/src/domains/machines/schema.ts:32-72`). The definition is a small state graph — the seeded
cart has 9 states and guards named `commerce.payment.matches-checkout`
(`packages/verticals/src/commerce/machines/cart.json`). Guards are registered code, one implementation per
name, refusing a second claimant (`machines/engine.ts:25-36`; `machines/ports.ts:127-163`). Transitions are
committed with optimistic concurrency and an append-only transition log.

Two facts change the calculus:

1. **The machine engine is slated for removal.** [ANALYSIS-XSTATE-DEPENDENCY-MAP](../2026-11-26/ANALYSIS-XSTATE-DEPENDENCY-MAP.md)
   sets the order: cart to the workflow inline driver, then tables dropped, then `domains/machines` deleted.
   The strategic execution model is a **workflow document** of steps with `switch`/`wait`/`await`
   ([RFC-WORKFLOW-001](../2026-11-25/RFC-WORKFLOW-001-EXECUTION-MODEL.md)). Investing in *machine-definition
   generation* is investing in a surface with a deletion criterion.
2. **A guard is a policy hook, not a decision record.** It returns `passed`/`reason`; it does not record
   probabilities, model versions or thresholds. Any probabilistic input would need a new evidence shape, not
   just a guard body.

### 2.4 Existing "decision" surfaces are separate and deterministic

Audiences resolve rules, flags evaluate conditions, forms evaluate logic — each owns its own vocabulary and
none shares a decision catalogue with layouts or workflows. A new "decision model" layer would be a **fourth**
source unless it replaces one of these. That is the main architectural risk in the idea, and §4.3 addresses it.

---

## 3. What the evidence actually shows

### 3.1 The one documented JSON-UI integration is a selector, not a generator

json-render ships `experimental_composeSpec` + `experimental_createEvaluator` in `@json-render/core` from
v0.21.0. The application supplies **atomic element candidates** — a configured component instance, concrete
props, state bindings, allowed action bindings — and Jev selects which to include, their order, and their
placement. The composer then builds a normal flat `Spec`, validates props/actions against the catalog, and
streams snapshots. The docs are explicit about the boundary:

- "open-ended string props and data still need values … **Jev cannot invent missing prose or data**";
- "the composer never executes actions";
- v1 does not support repeats, watches, `$computed`, `$template`, conditional props;
- "confidence … is not a calibrated quality threshold";
- "a complete event can contain a partial spec … **completion is not a correctness guarantee**."

The source is blunter than the docs: *"Jev does not author the serialized JSON; code assembles it from the
choices"* (`apps/web/lib/jev/README.md`), and the playground's grammar caps composition at 14 elements. The
model's contribution is a handful of finite choices; every structural guarantee comes from the catalog and the
validator.

This is the strongest existence proof for the user's premise, and it is simultaneously the strongest limit:
the model chooses, the composer composes. The same write-up (Frainer, 2026-09-19) warns to pin the
`experimental_*` versions, validate every Spec, cap `maxElements`/`maxSteps`/`maxDepth`, and keep a fixed
fallback.

### 3.2 The vendor itself rejects "decision model"

TypeSafe's own post is titled **"Don't Call It a Decision Model"** (2026-11-03): "Jev makes **judgments**,
code makes **decisions**." It argues against one big `Choice` with prose-stuffed criteria — "prompt
gymnastics" — and for atomic questions feeding a hand-authored logic path. Its build guide repeats the rule:
"Jev does not generate code or choose its own next action"; keep control flow, deterministic rules and side
effects in code; ask independent questions together and compose the answers in code.

That is not a marketing distinction. It predicts exactly where a "generate the whole artifact" attempt fails:
the model sees a closed option set, so any structure not in the set cannot be produced; and the criteria are
unvalidated prose, so a wrong option is still a confident option.

### 3.3 The state-machine precedent is authored graph + model at the branch

The best public write-up is StackToHeap's **"Jev at the Branches: The State Machine Is the Agent"**
(2026-09-21). The machine definition is authored and serializable; Jev is called only at states with several
enabled branches. Guards run **before** the choice list is built — "Jev cannot select a transition it never
receives"; a one-choice branch bypasses the model entirely; a disabled answer throws; low confidence pauses
before effects. In 72 synthetic canary runs, clear regressions chose `ROLLBACK` 9/9; noise produced low
confidence and nothing executed; after numeric trajectories were added, `HOLD` was 9/9 at 0.80–0.86, but the
subsequent `PROMOTE` at 0.42–0.57 was blocked by the 0.60 gate, so promotion never completed. The author calls
it "not a deployment benchmark" and warns that lowering the threshold after seeing the results would be
tuning against the test set.

That is the pattern to copy if anything is built: **legal transitions are enumerated by code; the model picks
one; a risk-specific gate decides whether to act; the engine commits.** It is not a generated state machine.

### 3.4 Confidence is a score, not a safety property

- TypeSafe's docs define `confidence` as a transform of the chosen option's probability; they recommend
  thresholds per action and risk, and say the right values depend on the domain and must be tested on your data.
- Independent measurements are less kind: a 77-way classification task measured ECE **9.95%** (definition-only)
  and **6.44%** (with examples), i.e. still overconfident; a 240-case tool-call audit found the 0.90–0.99 band
  averaged 0.970 confidence and was right 87.7% of the time. Alex Molas argues calibration is a property of the
  model *and the data distribution*, so a model calibrated on its training distribution need not stay calibrated
  on ours.
- The practical reading: use probabilities for ranking and triage; **recalibrate on our own labelled cases**
  before a threshold guards money or an irreversible transition; never treat "confidence 0.95" as authorization.

### 3.5 Deterministic decision models: rules, not state

DMN 1.5 is an OMG standard for decision tables and decision-requirement graphs, evaluated over input variables
with FEEL expressions. A table's hit policy matters: the default `UNIQUE` treats two matching rules as a
*model violation*, not a first-wins race. The metamodel has no state, event, timer, sequence, persistence or
side-effect construct — OMG positions DMN as usable *alongside* BPMN, which is where process and state live.
Camunda evaluates DMN inside Zeebe; Drools evaluates it on the JVM and keeps events/time in its CEP half; both
are production-grade and both are stateless evaluators.

JDM is GoRules' JSON decision graph — `nodes`, `edges`, decision tables, ZEN expressions — with an MIT-licensed
Rust core and SDKs for a dozen languages. It is the closest OSS match to "a JSON decision model", and it is
still a value-flow graph, not a UI tree and not a state machine.

The OSS field is broad but unanimous on the one question that matters:

| Project | Format / execution | State? | Fit here |
|---|---|---|---|
| DMN 1.5 (Camunda 8, Drools) | XML decision tables/DRD; FEEL; Camunda evaluates in Zeebe, Drools on the JVM | no | rules, guards, eligibility; Camunda's BPMN process is the state machine |
| GoRules Zen / JDM | JSON `nodes`+`edges`, decision tables, ZEN; Rust core, MIT | no | closest JSON decision graph; still a value DAG |
| json-rules-engine | JSON conditions → event payload; ISC; no `eval()` | no — the event is a payload, not a transition | guard conditions |
| JsonLogic | JSON AST predicates; MIT; no loops, setters or side effects by design | no | safest embeddable predicate DSL |
| Open Forms DMN | DMN as a form-logic **action**: input mapping → evaluate → output mapping writes form variables | partial — outputs mutate variables, including step applicability | direct precedent for decision→form wiring; the form schema still owns fields/steps |
| Jev / Laya / Clef / pplx-decider / Winnow | typed choice/score/noul; Jev hosted, Laya Apache-2.0 and self-hostable | no | routing, triage, branch selection; never the graph |

Open Forms is the useful UI precedent, and it is precise about the boundary: the DMN action maps form variables
into DMN inputs, evaluates a Camunda 7 decision, maps outputs back into form variables, and those variables can
feed further logic. The same logic menu contains "block next step", "change field attributes
(required/hidden/disabled)" and "mark step not applicable" — the UI mutations a real flow needs, none of which
come from DMN. **It proves a decision model can drive values and branch predicates in a form flow; it does not
generate the form.**

That is the correct scale for a deterministic model: a rule call inside a flow, not the flow's definition.

### 3.6 Demonstrated vs extrapolated

| Demonstrated (measured or implemented) | Extrapolated (no evidence found) |
|---|---|
| catalog-constrained Spec composition from prepared candidates, with schema validation | a decision model authoring a novel page structure or copy |
| transition selection among guard-filtered legal edges, with confidence gates | a decision model emitting a machine/workflow definition |
| tool-call risk gating and model routing in a harness | a decision model owning control flow end to end |
| decision tables evaluating form/business rules deterministically | DMN/JDM producing state, timers, retries or side effects |

The absence of a state-machine-generation example is itself evidence: the people closest to the model
(json-render, TypeSafe, LangChain, StackToHeap) all keep the graph in code.

---

## 4. Analysis by artifact

### 4.1 JSON UI: composition yes, authoring no

**What maps cleanly.** The customer's description is the *state*; the catalogue is the *option space*; the
model's only job is to map one to the other. Selecting a component from the catalogue, choosing a variant,
ordering sections, choosing a slot, deciding whether a field is shown, and binding an already-declared action
are all closed choices. They fit a `Choice` question and a deterministic composer. This is exactly what
json-render implements, and it fits the platform's catalogue + flat-props model better than free-form
generation does: the catalogue is already the option space.

**What does not map.**

- **Copy and data.** Jev cannot invent a headline, a product description or a tenant's localized label.
  Something must prepare those values (an LLM, the CMS, a locale file, or the operator). A UI made only of
  Jev choices is a layout of empty slots.
- **New structure / out-of-set requests.** A component not offered as a candidate cannot appear. If the
  description needs a component, layout or feature that is not in the option set, the system must fall back to
  the nearest template, ask the customer, or refuse — not invent it. A page that needs a new component type is
  a code change, which is correct, but it means "generate any page" is false and the candidate set is the
  product's design boundary.
- **The platform's expression set.** `$cond`, `$template`, `$computed` and `watch` are outside the composer's
  v1 subset. A composed Spec would either avoid them (a narrower product) or need a post-processing pass that
  reintroduces the free-form generator.
- **Multi-tenancy and permissions.** Candidates must be tenant-scoped, and action handlers must still
  authorize. The composer "never executes actions" is a safety property to preserve, not a limitation to work
  around.

**What still fails after the schema guarantee.** Schema validity is not correctness. Four failure classes remain:

1. **Wrong element** — it picks `Card` where the page needed `Stack`, and both are legal.
2. **Wrong order or grouping** — every element is valid; the hierarchy is not what was asked for.
3. **Valid-but-inert props** — a prop the component accepts but does nothing with in this context.
4. **Free-text props** — `title`, `description`, `alt`, custom classes: the one genuine generation seam.

The last is where "the UI the customer described" actually bites. The containing rule is: **customer-supplied
text is content, not design.** Extract it literally (quoted text in the prompt, or a customer-side field) and
inject it as a leaf value; never let the model paraphrase it. If model-authored copy is allowed at all, isolate
it in a separate call with its own confidence threshold and mark the prop as generated so review surfaces it.
Then the model's job is purely "which option", and no output becomes a string the customer did not supply.

**Verdict.** Use it for bounded, catalogue-complete surfaces — admin settings, forms, dashboards assembled
from known widgets — and only as a **second stage** after copy/candidates exist. Do not replace
`generateLayout` for open-ended marketing pages with it. The realistic split is: LLM proposes copy and a
candidate set; Jev selects/arranges; the composer validates; the draft gate stays. In one line: the model
answers a multiple-choice question whose answer key is the UI grammar — it does not write the page.

### 4.2 State machine: runtime judgment yes, generation no

**Generation is the wrong layer.** A machine definition is a graph of states and transitions; Jev cannot emit
one because it returns a label, not a string, and because any state not in its option set cannot be invented.
A grammar walk (ask "add state / add transition / stop" repeatedly) could in principle assemble a graph from
productions, but each step needs a growing candidate list, the result is only as good as the grammar, and the
platform is deleting this engine. There is no evidence anyone does it, and a strong reason not to.

**Runtime selection is the right layer.** At a given instance state, the engine already knows the legal
events. The model can answer atomic judgments that decide between them:

- "Does this payment match the checkout?" (the existing guard's question);
- "Is this refund eligible under the policy as written?";
- "Is this message a cancellation or a complaint?" (which event to feed);
- "Which of these three allowed recovery actions fits?".

The code path stays deterministic: enumerate legal events → ask → apply the risk threshold → commit with the
existing revision check and transition log. A low-confidence answer escalates; it never bypasses the graph.
For the workflow engine, the same shape is a `switch` over a judgment step, not a new engine.

**Do not make the guard probabilistic silently.** A guard that calls a model changes replay semantics: two
replays of the same transition could disagree, and the transition log's `guardResult` has no field for
probability or model version. If this is built, the decision must be recorded as evidence (question ids,
chosen option, probability, threshold, model id/version) before the transition, and the engine should accept a
*chosen event*, not re-run a model inside `commitTransition`.

**Deterministic decision model as a generator?** A DMN/JDM graph can produce the *rules* a guard or `switch`
uses, and can be compiled into a screen flow when a decision table's outputs select the next step. It cannot
produce the state/time semantics; those stay in the workflow document. That is a useful compiler, not a state
machine generator.

### 4.3 One model for both: only as an authoring IR, with a high bar

The appealing version of the idea is a single authored decision graph whose nodes are judgments, whose facts
come from code, and whose outcomes map to **both** a screen and a transition. Compiled by code, it would emit
the Spec and the workflow/machine definition from one source.

It is coherent, and it is the only version in which "one decision model generates both" is literally true.
But:

- it adds a **third source of truth** beside `documents` and `workflows`; unless it *replaces* them, the
  platform now has to keep three representations aligned;
- the mapping is only lossless when the same decision genuinely drives both the screen and the transition
  (refund eligibility is a good candidate; "which hero variant" is not);
- the compiler, not the model, would be doing the generation; the model would only fill judgment nodes.

**Recommendation:** do not build the IR now. Keep UI and execution as separate artifacts, share the **decision
catalogue** (question ids, thresholds, evidence schema) rather than the artifacts. Revisit only when two real
features need the same decision in both places and the duplicate logic has caused a defect.

---

## 5. Options

| # | Decision | Options considered | Recommended | Why |
|---|---|---|---|---|
| D1 | Which "decision model" | Jev/System One · DMN/JDM · LLM judge · no model | **Jev-style judgment layer**, rules stay deterministic | It is the only one that reads unstructured state; DMN/JDM cannot, an LLM judge adds the same non-determinism as the generator |
| D2 | UI generation shape | replace `generateLayout` · Jev composer as second stage · status quo | **second stage, feature-flagged**, on a supported json-render version | Evidence exists only for candidate selection; copy still needs an author; the draft/publish gate is unchanged |
| D3 | State-machine use | generate definitions · runtime transition selection · no integration | **runtime judgment only**; target the workflow `switch`, not the retiring machine engine | No evidence for generation; the engine has a deletion criterion; selection is the documented pattern |
| D4 | Shared model | new decision IR · shared catalogue · separate artifacts | **separate artifacts + shared catalogue** | Avoids a third source of truth; the IR is only justified by a proven duplicate decision |
| D5 | Provider | TypeSafe direct · Vercel AI Gateway · OSS Laya | **Gateway if the renderer is upgraded** (one key, same adapter); direct otherwise; **Laya** as the residency/OSS fallback | json-render's adapter expects Gateway; direct is a smaller dependency; Laya is Apache-2.0 and self-hostable but heavier (≈1.7 GB fp32) |
| D6 | Confidence policy | global threshold · per-action · ignore | **per-action, recorded**, with act/confirm/escalate bands | Vendor and independent evidence both say one number is wrong; risk varies by action |
| D7 | Evidence | prompt/response log only · decision record | **decision record** reusing `ai-generation` persistence + transition/draft evidence | Without it a wrong outcome cannot be attributed to the judgment or the rule |

Rejected outright: auto-publish generated artifacts; a model-selected transition that the engine does not
validate; sending tenant data or raw submissions in `state`; a new decision service that owns control flow.

---

## 6. Recommended architecture (no code)

```
AUTHORING (bounded surfaces)
  catalogue + prepared copy/data ──► candidates ──► [judgment model] ──► deterministic composer
                                                          │                    │
                                                   choices + probs      validates schema/actions
                                                                               │
                                                                          Spec (draft) ──► review ──► publish

RUNTIME (stateful surfaces)
  instance/workflow context ──► facts (code) ──► legal events (code) ──► [judgment model]
                                                                               │
                                                                    choice + probability
                                                                               │
                                                                    policy (code): act / confirm / escalate
                                                                               │
                                                                    engine validates + commits + records evidence
```

Seven rules make it safe:

1. **Code owns control flow.** The model never chooses its own next action, never executes an action, never
   writes state.
2. **Enumerate before asking.** A candidate list or a legal-event list is built by code; the model cannot pick
   something outside it. One option means no model call.
3. **Validate after.** Schema, catalog, permissions, revision — the existing gates stay, unchanged.
4. **Risk-specific gates.** Irreversible or money-moving actions need a higher probability and/or a human;
   low confidence escalates, it does not round to a choice.
5. **Record the judgment.** Model id/version, question ids, chosen option, probability, threshold, composer
   version. Reuse `ai-generation` persistence for drafts; add decision evidence to the transition/draft payload,
   not to a log line.
6. **Compute the candidate set per tenant.** `catalog ∩ plan entitlement ∩ locale ∩ existing spec context`.
   An option the plan or locale does not permit must never be in the set — then it is unrepresentable, not
   rejected after the model picked it. The same prompt on two tenants may legitimately yield different options.
7. **Own the assembled artifact, not the prompt.** Selection is probabilistic, so re-running a prompt can
   produce a different tree. Store, version and diff the JSON; treat generation as a one-time compiler pass
   after which the visual editor or the operator owns the result. json-render's follow-up protocol
   (`add`/`replace`/`remove`/`move`, preserving unchanged elements and versions) is the shape to copy.

**Failure policy.** Validate before streaming; on an invalid combined layout keep the last valid preview and
report failure rather than emitting a broken tree. Threshold the *structural* choices; below the threshold,
fall back to a nearest template or ask the customer to choose the root. Log the candidate set alongside the
chosen ids — then a mis-selection is reproducible and fixable by editing the catalog description, not by
re-prompting blindly.

For the UI half specifically, this means: keep `generateLayout` for copy and novel structure; add a
composer-shaped path for surfaces whose components and copy are already bounded. Do not present the composer
as "AI builds the page"; present it as "AI arranges the page from your catalogue".

---

## 7. Proof plan before any code

No implementation is justified by this note. Three cheap experiments would decide it; each has a fail condition.

| # | Experiment | Measure | Pass condition |
|---|---|---|---|
| E1 | 20 admin/settings/form screens from a curated candidate library (two-stage: prepared copy + Jev selection) | schema-valid first pass; semantic mis-selection (wrong element/order); expression features required; human edit distance; p50 latency and cost per screen vs the current one-shot LLM | ≥90% valid first pass; mis-selection ≤10%; no screen needs `$cond`/`$template`/`$computed`/`watch`; ≤1 human edit per screen; latency/cost not worse than the current path |
| E2 | Replay the cart/provider-event corpus; at each state, let Jev choose among the legal events, gate by probability | illegal choices (must be 0 by construction); agreement with the deterministic guard; escalation rate; replay determinism | 0 illegal; ≥95% agreement on the easy cases; escalation <10%; every decision reproducible from its evidence row |
| E3 | Ask Jev to propose a machine definition from a template library (the generation hypothesis) | valid definitions; novelty beyond the templates; review time | Only useful if it produces a valid definition not in the library; expected fail — record it so the question is closed |

Gates before E1: json-render packages upgraded to one exact ≥0.21 version and the existing suite green;
the composer behind a flag; no change to the publish path; no tenant data in `state` (use synthetic fixtures).
E2 must not run against production transitions; use the existing replay/seeded corpus.

---

## 8. Risks

| Risk | Signal | Mitigation |
|---|---|---|
| "Decision model" in product copy implies autonomy the system does not have | a demo where the model "builds" a page but a human authored every candidate | call it judgment/selection internally; the user-facing claim is "arranges your catalogue" |
| Experimental API churn | `experimental_*` renamed or removed in a minor | pin exact versions; wrap the adapter; keep the current path as fallback |
| Calibration drift on tenant data | thresholds that were right in the harness fail on real traffic | recalibrate per use case; start conservative; record outcomes |
| Composer output is a narrower Spec than the renderer supports | a generated page uses none of the platform's conditional/template features, or a post-pass adds them | decide the supported subset up front; do not silently post-process |
| Schema-valid but semantically wrong tree | a page passes validation and still needs a full rework (wrong element, order or grouping) | measure mis-selection in E1; keep the last valid preview; fall back to a template on low confidence |
| Two models, two costs, two failure modes | LLM for copy + Jev for selection per screen | batch questions; only for bounded surfaces; measure cost per screen |
| Probabilistic guard breaks replay | two replays of one transition disagree | decision happens before the transition; evidence recorded; engine never calls the model inside commit |
| Machine-engine work is stranded | the engine is deleted before the feature ships | target the workflow `switch`/decision step, not `domains/machines` |
| New IR becomes a third source of truth | UI and workflow drift from the decision graph | do not build it; share a catalogue, not artifacts |

---

## 9. What this note does not decide

It does not choose a vendor, approve an upgrade, add a step type, or change the draft/publish gate. It does
not claim a measured quality number for Jev — no such measurement was run here. It does not cover image/box
questions or a hosted UI; the UI analysis is about the json-render Spec pipeline in this repo.

**What would change this verdict:** a decision model that emits a *constrained structured artifact* against a
supplied schema — not a label from a list — with the same type-safety guarantees. None of the systems read here
does; Jev's own documentation says "no text generation, no parsing", and json-render had to write a composer to
turn its labels into a Spec. If that changes, re-run §7 with the new artifact type.

**If the owner wants to proceed**, the order is: (1) D1/D2/D3 decision; (2) E1 and E2 as throwaway spikes
behind flags; (3) only then an RFC with the measured numbers. If the answer is no, the useful residue is the
negative finding: **a decision model is a selector/judge, and the graph, the schema and the control flow stay
in code.**

---

## 10. Sources (observed 2026-12-05)

**Primary — vendor / specification**

1. TypeSafe, *Introducing System One Models & Jev* (2026-09-15) — typed decisions, no strings, 70–500 ms,
   $0.042/Mtok input, 255-option choice limit.
   https://typesafe.ai/blog/introducing-system-one-models-and-jev
2. TypeSafe docs, *Introduction* — choice/score/noul/box; probabilities; atomic questions; code composes.
   https://docs.typesafe.ai/introduction
3. TypeSafe docs, *Choice* — request/response shape, up to 255 options, probabilities, confidence.
   https://docs.typesafe.ai/primitives/choice
4. TypeSafe docs, *Confidence* — confidence is derived from the distribution; thresholds scale with risk.
   https://docs.typesafe.ai/confidence
5. TypeSafe docs, *How to build with System One* — "does not generate code or choose its own next action";
   keep control flow in code.
   https://docs.typesafe.ai/concepts/how-to-build-with-system-one
6. TypeSafe, *Don't Call It a Decision Model* (2026-11-03) — "Jev makes judgments, code makes decisions";
   the anti-pattern is one big Choice with prose criteria.
   https://typesafe.ai/blog/dont-call-it-a-decision-model
7. TypeSafe, *Pricing* — $0.042/M input, free output. https://typesafe.ai/pricing
8. json-render docs, *Jev (Experimental)* — `experimental_composeSpec` from 0.21.0; candidates; v1 limits;
   "cannot invent prose or data"; "confidence is not a calibrated quality threshold".
   https://json-render.dev/docs/jev
9. GoRules docs, *JDM Standard* — JSON decision graph (`nodes`, `edges`), portable/versionable; deterministic.
   https://docs.gorules.io/developers/jdm/standard
10. OMG, *Decision Model and Notation* — the DMN standard. https://www.omg.org/dmn/
11. Open Forms docs, *Decision Modelling Notation* — a DMN module evaluates decision tables with input values
    and returns output values (Camunda 7 plugin); it does not generate the form.
    https://open-forms.readthedocs.io/en/4.0.1/developers/backend/plugins/dmn.html

**Primary — independent experiments / practitioner write-ups**

12. StackToHeap, *Jev at the Branches: The State Machine Is the Agent* (2026-09-21) — authored machine,
    guard-filtered legal events, one-choice bypass, confidence gates, 72 canary runs and caveats.
    https://stacktoheap.com/blog/2026/09/21/the-state-machine-is-the-agent/
13. Frainer, *Generative UI Gets Practical with json-render and jev* (2026-09-19) — catalog-constrained Spec,
    `experimental_composeSpec`, pin/validate/cap/fallback warnings.
    https://www.fraineralex.dev/blog/jev-generative-ui
14. LangChain, *Building a Harness with Jev* (2026-09-17) — model routing and pre-execution tool-call gating;
    Jev is "not a drop-in replacement for an LLM".
    https://www.langchain.com/blog/building-a-harness-with-jev
15. StackToHeap, *Jev: Attack of the Classifiers* (2026-09-22) — 77-way classification, ECE 9.95% → 6.44%,
    still overconfident; confidence ≠ correctness.
    https://stacktoheap.com/blog/2026/09/22/jev-attack-of-the-classifiers/
16. Alex Molas, *Jev can't be calibrated* (2026-09-23) — calibration depends on the distribution; treat
    outputs as scores and recalibrate.
    https://www.alexmolas.com/2026/09/23/jev-cant-be-calibrated.html
17. webofmike, *Is Jev Actually Calibrated?* — 240 tool calls; 0.90–0.99 band was right 87.7% of the time.
    https://webofmike.com/jev-calibration/
18. distil labs, *Jev or a fine-tuned small model?* — multi-hop decisions 0.79 vs 0.98 for a fine-tuned 4B;
    "Jev returns a choice, a score or a probability, never a string".
    https://www.distillabs.ai/blog/jev-or-a-fine-tuned-small-model-we-built-a-pipeline-with-both-to-see-the-real-difference/
19. Thoughtworks, *Jev and the rise of decision models* (2026-10-12) — category framing, confidence gate,
    evaluative guardrail; vendor-adjacent, not an independent benchmark.
    https://www.thoughtworks.com/en-us/insights/blog/generative-ai/jev-decision-models-what-need-know-why

**Repo evidence**

20. `packages/server/src/domains/ai-generation/ports.ts:29-35`; `.../service.ts:18-44,83-93` — three targets,
    one LLM call, persistence.
21. `packages/server/src/domains/agent/mastra/tools/generate-layout-draft.ts:43-50`;
    `.../generate-machine-draft.ts:43-53` — extract → normalize → draft; review before apply.
22. `packages/server/src/domains/machines/schema.ts:32-72`; `.../engine.ts:25-36`;
    `.../ports.ts:127-163`; `packages/verticals/src/commerce/machines/cart.json` — definitions, guards,
    transition log.
23. `docs/2026-11-26/ANALYSIS-XSTATE-DEPENDENCY-MAP.md` — the deletion order for `domains/machines`.
24. `docs/2026-11-25/RFC-WORKFLOW-001-EXECUTION-MODEL.md` — workflow document, `switch`, one model.
25. `docs/2026-11-23/RFC-FORM-004-AI-AUTHORING.md` — "the model proposes, the schema disposes".
26. `packages/client/package.json:19-22` (json-render ^0.20.0), `packages/server/package.json:37-38`
    (^0.19.0); npm view on 2026-12-05 returns 0.23.2. The composer needs ≥0.21.0.
27. `docs/2026-11-23/RFC-FORM-002-LOGIC-AND-COMPUTE.md:42` — `$cond`, `$template`, `$bindState`, `$computed`,
    `watch` are part of the platform's documented layout vocabulary.

**Additional OSS sources**

28. OMG, *DMN 1.5* (formal/24-01-01) — scope, DRD, decision tables, FEEL; no state/event/time constructs.
    https://www.omg.org/spec/DMN/1.5/PDF
29. Camunda 8, *Decision table hit policy* and *Business rule tasks* — hit policies, `UNIQUE` violation, the
    DMN engine inside Zeebe, decision versioning.
    https://docs.camunda.io/docs/components/modeler/dmn/decision-table-hit-policy/ ·
    https://docs.camunda.io/docs/components/modeler/bpmn/business-rule-tasks/
30. Apache KIE / Drools README — "rule engine, DMN engine, and CEP engine", Apache-2.0.
    https://github.com/apache/incubator-kie-drools
31. `CacheControl/json-rules-engine` — JSON conditions/events, ISC; `event` is a payload, not a transition.
    https://github.com/CacheControl/json-rules-engine
32. JsonLogic — JSON predicate AST, no loops/setters/functions, deterministic, no side effects.
    https://jsonlogic.com/ · https://github.com/jwadhams/json-logic-js
33. Laya (Apache-2.0, Jev-compatible) and ollaya (self-hosted Jev-compatible server, 29 model families).
    https://github.com/NandhaKishorM/laya · https://github.com/ollaya-dev/ollaya
34. `vercel-labs/json-render`, `apps/web/lib/jev/README.md` and `grammar.ts` — "does not produce free-form JSON
    or prose"; "Jev does not author the serialized JSON; code assembles it from the choices".
    https://github.com/vercel-labs/json-render/tree/main/apps/web/lib/jev
