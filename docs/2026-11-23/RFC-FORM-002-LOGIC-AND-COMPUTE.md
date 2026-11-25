# RFC-FORM-002 — Logic and computation: one form, many paths, one server-side truth

**Status:** Draft — **two decisions requested** (D1 visibility is re-derived on the server from the *submitted data*,
not echoed by the client; D2 computation is a declarative AST over form fields, never code).
**Date:** 2026-11-23
**Baseline:** `43d4a6e`
**Series:** [RFC-FORM-000](RFC-FORM-000-PROGRAM.md) · **this is L2** · [RFC-FORM-001](RFC-FORM-001-BASE.md) (prerequisite) ·
[RFC-FORM-003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) · [RFC-FORM-004](RFC-FORM-004-AI-AUTHORING.md)
**Evidence:** [FORM-BUILDER-MARKET-STUDY](FORM-BUILDER-MARKET-STUDY.md) §3 (logic block), §5 (the paid line is computed
answers, not show/hide)

---

## 1. The problem this RFC exists for

Every form builder in the study ships conditional show/hide; it is free at Tally, Google and Microsoft, and it is the
first thing an operator tries. So "add logic" is not the feature. **The feature is the set of things that break when
logic is client-only:**

1. A payload can carry an answer to a question the visitor never saw.
2. A form edited between render and submit can be validated against rules that no longer match the screen.
3. `required` is ambiguous once visibility exists — required *when visible*, or required, period?
4. A total, a score or a price shown to the visitor can disagree with what the server records.
5. Multi-step forms lose the answer to "which step was this submission abandoned on?" if steps are only a UI concern.

This RFC fixes those five, and in doing so delivers the market's logic feature set as a consequence rather than as a
checklist: conditional fields, branching, multi-step, cross-field rules, calculations, scoring, answer piping and
multiple endings.

**What it does not do:** add field types, storage or distribution. It extends the `form` document's `fields`/`settings`
shape and the `forms.submit` handler from [RFC-FORM-001](RFC-FORM-001-BASE.md). It adds **no new tables**.

---

## 2. What already exists, and exactly how far it goes

| Piece | Where | What we can reuse | What does **not** fit |
|---|---|---|---|
| A validated condition tree | `domains/audiences/rules.ts:20–73` (`validateCondition`: `all`/`any`, ≤32 clauses per group, depth ≤8, ≤64 nodes) | the node shape and its limits are exactly right for field visibility | it validates against a **registered activity field map**, not against a form's own field keys |
| A condition evaluator | `audiences/rules.ts:149–215` (`evaluateCondition`; operators `equals`, `notEquals`, `in`, `gt`, `gte`, `lt`, `lte`, `exists`; dotted field paths; type-aware `compare`) | the evaluation semantics (date/number/boolean/string, `in`, `exists`) | dotted paths are for `payload.cart.total`; a form needs to read its own answer map, and there is no cycle check because audience conditions are flat facts |
| An activity type registry | `audiences/activity-registry.ts` (`register`, `get`, type/version validation, duplicate rejection) | the pattern for registering `forms.submitted` with typed fields | irrelevant to form-internal logic |
| json-render expressions | [SPEC-DRIVEN-UI](../2026-07-25/SPEC-DRIVEN-UI.md) (`$cond`, `$template`, `$bindState`, `$computed`, `watch`) | client-side *presentation* of a condition and of piped answers | `$computed` is client-side and resolves in the renderer — it cannot be the source of truth for a stored value |
| Step-capable state machines | `domains/machines` (versioned definitions, guards, idempotent transitions) | persistence across sessions for long applications, if a vertical needs it | a five-step form is not a state machine; introducing one would make every form a machine instance |

**The honest finding:** the rule *engine* is not the work. The work is (a) a **form-scoped** condition validator that
enforces forward references, (b) making the **server** re-derive what the client showed, and (c) a **safe arithmetic
expression** for totals and scores. Those are the three things no shared module exists for.

---

## 3. Decision D1 — visibility is re-derived on the server, never trusted

The client knows what it rendered. The server must not care. On every submit, the handler recomputes the visible set
from the **submitted data itself** and applies these rules:

| Situation | Server behaviour | Rationale |
|---|---|---|
| Key present in `data`, but its `visibleIf` evaluates **false** against `data` | **reject** `{ code: "hidden_field_answered" }` (default); tenant setting `hiddenFieldPolicy: "drop"` discards it instead | an answer to an unseen question means a stale client, a hand-rolled POST, or a bot — in all three cases the row is untrustworthy |
| Visible field missing, `required` true | reject `{ field, code: "required" }` | |
| Visible field missing, `required` false | accept | |
| Field hidden, `required` true | **not** required | `required` means "required when visible"; the alternative makes branching unusable |
| Field with `requiredIf` whose condition is false | not required | same rule, one level down |

**Forward-reference rule (this is what removes the cycle problem).** A field's `visibleIf` may only reference fields
declared **before it** in `fields[]`. Validation at publish time rejects a reference to a later field, to itself, or to
an unknown key. A condition graph built this way is acyclic *by construction* — no cycle detection, no topological sort,
no "unexpected loop" class of bug. It is a smaller language than the audience engine's, and deliberately so: audience
rules read facts assembled from many events; a form reads an ordered list of its own answers.

The same ordering rule applies to steps, endings and computed values, which is what makes a single linear pass over
`fields[]` a complete evaluation.

### 3.1 The condition shape (reused vocabulary, new scope)

```jsonc
// on a field
"visibleIf": { "all": [
  { "field": "topic",     "operator": "in",      "value": ["studio", "tuition"] },
  { "field": "startDate", "operator": "exists" }
]},
"requiredIf": { "all": [ { "field": "topic", "operator": "equals", "value": "tuition" } ] }
```

- The node shape, limits (≤32 clauses/group, depth ≤8, ≤64 nodes) and operator set are **the audience engine's**, copied
  in validation, not re-invented — so an operator who has built an audience rule recognises a form rule.
- One new operator relative to `rules.ts`: **`eq`** ("the same value as another field"). `equals` compares to a literal;
  `eq` compares field to field and is needed by `requiredIf` (e.g. "required when `country` is the same as
  `billingCountry`" is rare; "required when `topic` equals `other`" is a literal and already covered — so `eq` ships
  only if a vertical's acceptance test needs it; see §9 falsifier 2).
- **`visibleIf` is evaluated against `data` only** — never against `meta`, never against the visitor's identity. A
  question's visibility must be reproducible from the submission row alone, years later.

### 3.2 What the response and the row record

`data` stores the respondent's answers, and **only for fields that were visible** under §3. Alongside it the handler
writes a derived, non-authoritative record of what the server believed it rendered:

```jsonc
"data":      { "topic": "tuition", "startDate": "2026-12-01", "amount": 2400 },
"computed":  { "deposit": 600, "score": 42 },        // server-evaluated, see §4
"visible":   ["topic", "startDate", "amount", "deposit"],  // reconstruction aid, not authority
"ending":    "tuition-track"
```

`visible` exists so the admin can show "what this respondent saw" without re-running logic against an old version. It
is **stored, never read back for validation** — validation always re-derives. That distinction is what keeps it honest.

---

## 4. Decision D2 — computation is a declarative AST, never code

Totals, deposits, scores and quiz results are the market's actual paid line
([FORM-BUILDER-MARKET-STUDY](FORM-BUILDER-MARKET-STUDY.md) §5). They are also the easiest place to accidentally build a
scripting language, then a sandbox, then an escape hatch. This RFC does not.

```jsonc
"computed": [
  { "key": "deposit", "label": "Deposit due",
    "expression": { "mul": [ { "field": "amount" }, 0.25 ] },
    "format": { "type": "money", "currencyField": "currency" },
    "showToRespondent": true },
  { "key": "score", "label": "Score",
    "expression": { "sum": [
      { "map": { "field": "answers", "table": { "yes": 2, "no": 0, "maybe": 1 } } },
      { "field": "bonus" }
    ] },
    "showToRespondent": false }
]
```

**The AST, in full** (adding an operator is an RFC change, not a config value):

| Node | Arity | Semantics |
|---|---|---|
| `const` | — | number or string literal |
| `field` | — | numeric value of a field (error if the field is not numeric/visible) |
| `add`, `sub`, `mul`, `div` | 2 | arithmetic; `div` by zero → validation error at publish if the divisor is a literal, otherwise the computed value is `null` and the ending falls through |
| `sum`, `min`, `max`, `avg` | n | aggregate over numbers |
| `round` | 2 | `round(x, places)`, places 0–4 |
| `count` | 1 | number of **visible** answered items in a multiselect/array field |
| `length` | 1 | string length (trimmed) |
| `map` | 2 | lookup `field` value in a literal table (score tables, price tables) |
| `if` | 3 | `if(condition, then, else)` — the condition is a §3.1 condition node |

Limits, all enforced at publish: ≤20 computed values per form, expression depth ≤10, no reference to another computed
value declared later (same forward-reference rule), no string concatenation (that is presentation — use
`$template`/piping), no date arithmetic in v1 (dates compare via conditions, they do not add).

**Why an AST and not a sandboxed expression language.** `eval`, `new Function` and a JS-subset interpreter all fail the
same way: the moment one operator needs a function call, the sandbox needs an escape hatch, and an escape hatch on a
public write path is a remote-code-execution review. A closed AST can be validated completely at publish, evaluated in
microseconds, and reasoned about by an auditor. The cost is that "sum the row of a repeating table" is a `map`, not a
`reduce` — acceptable, and [RFC-FORM-003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) adds `repeater` semantics if a vertical
needs them.

### 4.1 One evaluator, two importers

The evaluator is a pure function module in a shared package (proposed `@noname/forms-core`, no DOM, no fetch):

```ts
evaluateForm(input: {
  fields: FormField[];            // pinned version
  data: Record<string, unknown>;  // submitted answers
  mode: "validate" | "preview";   // preview tolerates partial data
}): {
  visible: string[];
  errors: FieldError[];
  computed: Record<string, number>;
  ending: string | null;
  nextStep: number | null;
};
```

- The **submit handler** calls it once, before the insert. This is the authority.
- The **renderer** uses `$cond` for instant feedback and shows computed values as the visitor types, but a computed
  value **shown** to the visitor is always re-derived by the server — if they disagree, the server wins and the
  response returns the authoritative figure.
- The **admin preview** calls it in `preview` mode so an operator can see the branches without submitting.

One module, one behaviour, no client/server drift. This is the same discipline [RFC-FORM-001](RFC-FORM-001-BASE.md)
applied to validation.

---

## 5. Multi-step, endings, piping

### 5.1 Steps

```jsonc
"steps": [
  { "key": "about",  "title": "About you",  "fields": ["name", "email"] },
  { "key": "topic",  "title": "What you need", "fields": ["topic"],
    "visibleIf": { "all": [ { "field": "interest", "operator": "equals", "value": "enrol" } ] } },
  { "key": "details","title": "Details",    "fields": ["startDate", "amount", "notes"] }
]
```

- Every field belongs to **exactly one** step, or to none (rendered before step 1). Validated at publish.
- A step with `visibleIf` skipped-false is removed from the visit, and its fields are not required — the same rule as
  §3, applied one level up.
- Steps are **presentation**, not persistence. They live in the form version; resumption across sessions needs a
  partial row and a link, which is [RFC-FORM-003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md). This RFC stores
  `meta.lastStep` on a partial only if 003 is installed; without it, a multi-step form is one sitting.
- A **long, stateful** form (application, quote with an underwriter, multi-day intake) is the one case that becomes a
  `machines` instance — a definition generated from the step list and executed by the existing engine, exactly as
  [WORKFLOW-BUILDER](WORKFLOW-BUILDER.md) §4 argues for automations. Do not build a second state engine for a
  five-question newsletter form.

### 5.2 Multiple endings

```jsonc
"endings": [
  { "key": "tuition-track", "title": "Your tuition estimate",
    "visibleIf": { "all": [ { "field": "topic", "operator": "equals", "value": "tuition" } ] },
    "redirectPath": "/tuition" },
  { "key": "thanks", "title": "Thank you", "default": true }
]
```

First matching ending wins; `default` must exist and must be last. The chosen ending is stored on the row (`ending`) so
an operator can report "which outcome did respondents reach" without re-running logic — and so a later edit to the
endings does not rewrite history.

### 5.3 Answer piping

Piping is **presentation only** and therefore client-side: `{ "$template": "Thanks ${/form/name}, we'll call you at ${/form/phone}." }` in the ending's props ([SPEC-DRIVEN-UI](../2026-07-25/SPEC-DRIVEN-UI.md) §json-render patterns).
No server work, no stored value, no new field. The rule: **piping may read only fields the visitor has already
answered**; the renderer resolves `$state` and an unanswered path renders empty. Nothing about a piped value is
trusted by the server, which is why it is free.

---

## 6. Effort and sequence

| # | Workstream | Days | Depends on | Ships |
|---|---|---|---|---|
| L1 | `@noname/forms-core`: condition types + form-scoped validator (forward refs, limits) + `evaluateForm` skeleton returning `visible` | 1.5 | 001 B1 | visibility is computable |
| L2 | Submit-handler integration: re-derive visible set, hidden/required rules, `visible` on the row | 1 | L1, 001 B4 | an honest submission |
| L3 | Client: `FormBlock` consumes the evaluate result shape for progressive show/hide via `$cond`; no new block types | 1 | L1 | fields appear/disappear |
| L4 | Steps: `steps[]` schema + publish validation + step renderer + `nextStep` | 1.5 | L2, L3 | a multi-step form |
| L5 | Computed AST: schema, publish validation, evaluator, `computed` on the row, formatted display | 2 | L2 | totals and scores |
| L6 | Endings: schema, evaluation, redirect, admin picker | 1 | L2 | outcome pages |
| L7 | Scoring convenience (map tables + score→outcome bands) on top of L5 | 1 | L5 | quiz outcome |
| L8 | Admin: condition builder UI (field picker, operator, value) + computed builder + test cases table | 2.5 | L4–L6 | an operator can author logic without JSON |
| | **Total** | **≈9–13 d** | | |

**Acceptance — one operator, no JSON, no developer:**

1. Build a 3-step form where step 2 only appears for one answer, and one field is required only when another is
   answered.
2. Submit it as a visitor along the branch that hides two fields; the submission shows only the fields that were seen.
3. POST the same payload with an answer to a hidden field (using devtools); the server rejects it.
4. A total appears as the visitor types and matches the stored `computed.deposit` to the cent.
5. Two different respondents reach two different endings, and the submissions record which.
6. Edit the form's logic after ten responses; each of the ten still displays and exports with the logic of its own
   version.
7. The admin's **logic test cases** table (a small, add-only list of `{data → expected visible/ending}` fixtures) passes
   for both versions.

---

## 7. Options

| Option | What it is | Cost | Verdict |
|---|---|---|---|
| **A. This RFC** | shared evaluator, forward-reference conditions, closed AST | ≈9–13 d | **Recommended.** One behaviour on both sides, auditable, no sandbox. |
| **B. Client-only logic, server validates "required" only** | faster by ~3 d | — | **Rejected.** §1 problems 1, 2 and 4 stay; a public form would accept answers to invisible questions, and a computed total would be a claim, not a fact. |
| **C. Add a JS expression sandbox** (`expr-eval`, `jsonata`, `new Function`) | richer expressions, less code | ~2 d less | **Rejected.** A public write path with an expression evaluator is a security review, and an operator who can write `jsonata` is a developer — the buyer in [WORKFLOW-BUILDER](WORKFLOW-BUILDER.md) §1 is not. |
| **D. Every multi-step form is a `machines` instance** | reuse a mature engine, get resumption free | +4 d and a new failure surface per form | **Rejected as the default.** Adopted only for forms that genuinely persist across sessions (§5.1). |

**Falsifiers:**

1. If `evaluateForm` cannot be imported by both the client bundle and the server without dragging a Node-only module
   into the client, the shared-package boundary is wrong — fix the package, do not fork the evaluator.
2. If `eq` (field-to-field comparison) is needed by *no* acceptance test after L2, **do not ship the operator**. It is
   the one addition to the audience vocabulary, and additions should earn their place.
3. If authoring a condition in the admin needs more than two clicks per clause, the logic builder is wrong even if the
   engine is right — L8 is the feature, L1–L7 are plumbing.

---

## 8. Non-goals

| Not building | Why | Where it goes |
|---|---|---|
| A visual node-graph for branching | step list + conditions covers the buyer; a canvas serves developers | [WORKFLOW-BUILDER](WORKFLOW-BUILDER.md) for automations |
| Arbitrary scripting / custom functions | §7 option C | — |
| Date arithmetic in computed values | no vertical asked; date *comparison* is covered | add as an AST node later if one does |
| Pricing sync with a product catalogue | money belongs to commerce | [RFC-FORM-003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) routes payments through `commerce.checkout` |
| Server-side rendering of conditional pages for SEO | a form is interactive; the page around it is indexed | — |
| Resume across sessions | persistence, not logic | [RFC-FORM-003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) |
| Localized conditions | conditions compare values, not copy | labels are localizable per field ([001](RFC-FORM-001-BASE.md)) |

---

## 9. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| **Client and server disagree** on a branch (a rounding difference, a locale-ordered compare) | medium | §4.1 one evaluator, imported by both; the server's value is authoritative and returned in the response |
| **A computed value is used for a business decision** (a price) without re-validation | medium | computed values are derived, never inputs; payments always re-price server-side ([003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md)) |
| **Conditions become unreadable** to the operator who wrote them | medium | L8 condition builder + the test-cases table; a condition is displayed as a sentence, not a tree |
| **Forward-reference rule surprises an author** ("why can't I reference a later field?") | low | the admin field picker only offers earlier fields, so the rule is felt as a UI constraint, not an error |
| **Step validation punishes a stale client** mid-edit | medium | the drift policy from [001](RFC-FORM-001-BASE.md) §5.2 applies to steps too: a client pinned to an older version is validated against that version's steps |
| **`evaluateForm` becomes the second rules engine** the platform warned about | low | it is form-scoped and imports the audience vocabulary; any *new* operator is an RFC change |

---

## 10. Open questions

1. **Is "reject an answer to a hidden field" too strict for a stale tab?** Recommendation: reject by default with a
   `form_changed` style code the client can recover from, and offer `hiddenFieldPolicy: "drop"` per form for tenants
   who prefer tolerance.
2. **Should `visible` be stored at all?** Recommendation: yes, as a reconstruction aid (§3.2); it costs ~100 bytes and
   saves the operator from asking "why is this blank" years later.
3. **Do computed values belong in `data` or a sibling `computed`?** Recommendation: sibling — `data` is what the person
   typed; mixing derived values makes an export lie.
4. **Where do scoring tables live** — in the form document, or in a content type so a tenant can reuse them?
   Recommendation: in the form document in v1; promote to a content type only when two forms share one table.

---

## 11. Sources

**Repo (read at `43d4a6e`):** `domains/audiences/rules.ts` (`validateCondition`, `evaluateCondition`, operator set),
`domains/audiences/activity-registry.ts`, `domains/machines/*`, `packages/catalog/src/core.ts`,
`skills/spec-driven-ui/SKILL.md` (json-render expressions), `docs/2026-07-25/SPEC-DRIVEN-UI.md`.

**Internal:** [RFC-FORM-000](RFC-FORM-000-PROGRAM.md) · [RFC-FORM-001](RFC-FORM-001-BASE.md) ·
[RFC-FORM-003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) · [FORM-BUILDER-MARKET-STUDY](FORM-BUILDER-MARKET-STUDY.md) ·
[WORKFLOW-BUILDER](WORKFLOW-BUILDER.md).
