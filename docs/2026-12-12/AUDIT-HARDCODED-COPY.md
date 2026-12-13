# Hardcoded UI copy — one panel fixed, the class measured, the ratchet that stops it

**Status:** `bc252ba7` (one panel), the §5 ratchet, and the first conversion (`FormsAdmin`, §7) are applied: the counted
class is **280 sites in 52 files**, down from 328 in 53. The follow-ups this work opened — the copy inside
`core/components/forms/*` and the two seeded specs that failed full-catalogue validation — are applied too (§10.4,
§10.6). Counts were taken at `d8f210c6` with the patterns in §2.3, so anyone can re-derive them; the allowlist holds
the current numbers.

**Scope:** every non-test `.tsx` under `packages/client/src` (147 files), and the four channels through which copy is
supposed to reach a screen (§4).

This is the copy form of the same disease the other 2026-12-12 fixes treat: **the system decided something and then
also wrote the sentence about it**. A classifier that returns prose cannot be reworded by a store, translated by a
locale, or corrected without editing logic. `bc252ba7` removed one instance; the question this document answers is
how many siblings it has and what stops the next one.

## 1. The instance: a failure panel that explained itself in code (`bc252ba7`)

**Symptom.** In the editor's assistant-failure panel a person read *"Failed during — LLM planner (inferred)"*. That
sentence was assembled by `inferFailurePhaseFromError` from a lowercased error message — a heuristic that had no
business writing English. The panel around it was just as hardcoded: six row labels (`Task`, `Failed during`, `Queue`,
`Executor`, `Model`, `Trace`), the link text `Open in Jaeger`, the disclosure summary `Technical error`, and the
marker `(inferred)` typed onto the `mastra` / `agent` values.

**Mechanism.** Two independent leaks, and they had to be fixed together:

1. the classifier returned a **sentence** (`"Layout collaboration (inferred)"`) instead of an answer to *which stage*;
2. the component rendered **literals**, so even a correct value was framed in English written in TSX.

**Why this shape.** Each layer now answers its own question:

- the classifier returns one of four codes — `layoutCollab | llmPlanner | orchestratorDisabled | orchestrator` — and
  nothing else;
- the sentence is a label (`agentFailurePhaseLayoutCollab` … `agentFailurePhaseOrchestrator`), defaulted in
  `packages/layout-defaults/src/labels.ts`, overridable per store/locale, findable by a translator;
- a **value** stays a value: `executor: "mastra"`, `queue: "agent"`, plus `executorInferred` / `queueInferred`
  booleans; the word `(inferred)` is `agentInferredSuffix` from the same label bundle and is appended by the panel;
- a phase the **orchestrator reported** (`parsed.phase`) is shown as-is, because that is data, not this client's copy.

**Evidence.** `agent-task-diagnostics` 5/5 (codes per stage; no error ⇒ no phase; `JSON.stringify(diagnostics)` contains
no `"(inferred)"` — the marker left the value; guessed vs reported marked separately; server phase passes through).

## 2. The sweep: is it the pattern?

### 2.1 What is there, counted

| class | count | files | examples |
|---|---|---|---|
| JSX English text nodes (`>Text<`) | **288** | 50 | `Or describe it`, `Slug`, `Remove` |
| `placeholder="Letter…"` | **27** | 18 | `"Leave empty for the default closed page"`, `"en-US (optional)"`, `"0 3 * * *"` |
| `title=` / `aria-label=` literals | **13** | 8 | `aria-label="Select every submission on this page"`, `title="Insert video block"` |
| **total sites** | **328** | **53** | |

By area (JSX nodes): `admin/` 202 · `core/` 29 · `editor/` 22 · `components/` 20 · `main.tsx` 8 · `platform/` 5 ·
`auth/` 2.

| file | JSX | placeholder | attr | total |
|---|---|---|---|---|
| `admin/components/forms/FormsAdmin.tsx` | 40 | 7 | 1 | 48 |
| `admin/components/workflows/RunHistory.tsx` | 33 | 1 | 0 | 34 |
| `components/rich-text/RichTextTipTapEditor.tsx` | 18 | 1 | 5 | 24 |
| `admin/components/platform/PlatformTenantsAdmin.tsx` | 21 | 3 | 0 | 24 |
| `admin/components/workflows/ParamEditor.tsx` | 19 | 1 | 0 | 20 |
| `admin/components/workflows/WorkflowBuilder.tsx` | 17 | 1 | 0 | 18 |
| `admin/components/workflows/WorkflowsAdmin.tsx` | 15 | 1 | 0 | 16 |
| `admin/components/layout/LoginBrandingForm.tsx` | 14 | 1 | 0 | 15 |
| `admin/components/schedules/SchedulesAdmin.tsx` | 14 | 1 | 0 | 15 |
| `core/components/forms/FormRetentionPanel.tsx` | 11 | 0 | 0 | 11 |

### 2.2 It is not the pattern the first read suggested

The 2026-08-07 audit named specific offenders — `PageEntryAdmin`/`LayoutEntryAdmin` headers, `AccountSecurityForm` MFA
copy, `ReferenceFieldInput` — and those four files now contain **zero** of the three classes; they were converted in
the months since. The class did not stay where it was found; it **regrew in panels written afterwards** (forms,
workflows, platform, schedules), because nothing checks.

The more uncomfortable finding was in `FormsAdmin`. Its label table exists — `formsAdminLabels`, 33 keys — every key is
a required flat prop in the catalog schema, the spec passes them, and the component consumes all 33. It *still*
hardcoded 40 JSX literals (48 sites once its 7 placeholders and one `aria-label` were counted): 19 of its 26 `<Label>`
texts were typed rather than passed, 4 of its 10 column headers were typed, and `Back to fields` existed in **no**
document, no schema and no label table. Partial adoption is the normal state, and it is invisible: a half-migrated
panel looks exactly like a half-migrated panel from the outside. (§7 records the conversion that closed it.)

### 2.3 The exact patterns (so the number is reproducible)

```
JSX text node     >\s*[A-Z][A-Za-z][^<>{}]{2,60}<
placeholder       placeholder="[A-Za-z]
accessible name   (aria-label|title)="[A-Za-z]
```

Test files (`.test.tsx`) are excluded; the scan root is `packages/client/src`, so nothing outside the shipped tree is
counted.

### 2.4 What the count is, and is not

This is a **proxy metric**, and the same admission as `packages/client/tools/boundary-casts.ts`: it counts rendered
literals, not "copy that matters". Concretely:

- **Copy a translator must see** — the majority of the 288: headings, buttons, column headers, hints
  (`Leave empty for the default closed page`), prompts (`What should change here?`), the 13 `title`/`aria-label`
  strings (accessibility copy, which a locale wants even more than a heading).
- **Format examples** — most of the 27 placeholders: `0 3 * * *`, `00000000-0000-0000-0000-000000000000`,
  `release uuid`, `com.example.web`, `en-US (optional)`, `owner@example.com`, `/about`, `30`. Still props per the
  house rule ("no user-visible text in React"), but their *value* may legitimately be identical in every locale; the
  defect is the component inventing them, not the string being untranslated.
- **Data, never counted** — server error text, task/run ids, timestamps, values an admin typed. Moving any of these
  into a label table would be the same mistake in reverse: `bc252ba7` keeps a server-reported `phase` verbatim for
  exactly this reason.

Known imprecision: the JSX pattern can in principle match a `>` comparison followed by a capitalised token and a
`<`. No such false positive was found in the 53 files read for this inventory; the ratchet freezes today's numbers, so
an imprecision cannot make the gate louder over time.

## 3. Why the panel could ship at all (the blind spot)

The pipeline validates **documents**, never **components**:

- `validateLayoutSpec` (and its test over every seeded layout) checks a spec against the catalog's zod props — a
  *missing required prop* is a seed failure, so the document cannot silently lose a string;
- a literal in TSX is invisible to that check: the schema only knows the props it declares, and a document cannot
  know that a component ignored them;
- the only shipped guard about label housing is `packages/server/src/label-single-source-guard.test.ts` — it prevents
  the same table living in `labels.ts` and `specs.ts` at once (LAY-06), not a component bypassing the table;
- `no-permission-literals.test.ts` shows the shape a working guard takes (walk `src`, expect `[]`), and `CLI-02` is
  the precedent: a class that reached zero once a test held it there.

The 2026-08-07 audit wrote the diagnosis down — *"there's no lint rule or test that would catch a new violation being
added today"* — and it stayed true for four months. `bc252ba7` is what that costs: every review is a hope. §5 is the
gate that sentence was asking for.

## 4. Where labels come from (the four channels)

The rule is flat props, no `config`/`labels` split, and **a rendered word is either a prop supplied by a document or
server data** — a third source (the component's own literal) is the defect.

| surface | schema | defaults | document | reaches the component |
|---|---|---|---|---|
| editor chrome | `editorShellLabelsSchema` (`packages/catalog/src/editor-components.ts`) | `visualEditorShellLabels` (`layout-defaults/src/labels.ts`) | `visual_editor` spec props (`specs.ts:167`) | `GET /api/edge/schema` → `loadEditorShellLabels` |
| admin panels | per-panel flat props (`catalog/src/admin-components.ts`) | `formsAdminLabels`, `…` (`layout-defaults/src/labels.ts`) | `admin*Spec` (`layout-defaults/src/specs.ts`) → documents seed | edge schema → component props |
| public/core | core component props | label table / tenant settings | layout doc; login branding overlays `props.messages.errors` | edge schema → component props |
| host-level | — none — | — | — | **literal today** (`main.tsx` "Loading page", `auth/callback-page.tsx`) |

Two properties worth keeping when adding keys:

1. **required, no zod default** — a required string prop fails the seed if a document lacks it, which is what makes
   the document the single source. (The failure-panel keys are the exception, and deliberately so: added to an existing
   schema, a document written before the key existed would fail `safeParse` and the client treats the whole editor shell
   as missing — `parseShellFromSpec` returns `labels: null`. The `.default(...)` keeps old documents usable, at the cost
   of an English sentence they cannot yet reword until `pnpm layouts:reconcile` writes the key.)
2. **the shipped sentence lives in `layout-defaults/src/labels.ts`, not in the schema** — a schema `.default` is a
   migration fallback for documents written before a key existed (which is why the failure-panel keys still render on
   an unreconciled store), not a home. Order of truth: document override → label table → schema default.

## 5. The ratchet (landed)

The repo already uses this instrument twice: `boundary-casts.allow.json` (a per-file count that can only fall) and
`no-permission-literals.test.ts` (walk the tree, expect `[]`). The copy class takes the first shape, because it starts
at 328 and a `[]` gate would fail on day one.

**Where it lives** (the boundary-casts layout, because the counter is a Node tool outside the client's `rootDir`):

| file | role |
|---|---|
| `packages/client/tools/no-hardcoded-copy.ts` | the counter — `countInSource`, `countCopy`, `compareCopy`, allowlist read/write |
| `packages/client/src/lib/no-hardcoded-copy.allow.json` | the snapshot: seeded at 328 sites in 53 files; after §7, **280 in 52** (`248 jsx / 20 placeholder / 12 accessible`) |
| `packages/server/src/no-hardcoded-copy.test.ts` | the guard — 8 tests: exact match, total, a fixture proving all three patterns fire, five comparator cases |
| `scripts/no-hardcoded-copy.mts` | `--write` seeds or lowers after a conversion; without it, print the issues and exit 1 |

**Gate semantics**

| situation | result |
|---|---|
| file count differs from the entry, any class, in **either** direction | **fail** — grew: `copy grew: X jsx 2 → 3`; fell: `lower the allowlist: X jsx 3 → 2` |
| file has copy, no entry | **fail** — `new copy site: …` |
| entry for a file at 0 | **fail** — `stale allowlist entry: … delete the entry` |
| pattern changed | a **re-baseline**, committed and reported as such |

A decrease failing is deliberate. If a lowered file could keep its old entry, the file could later regrow to that
stale number and the gate would still pass — a snapshot, not a ratchet. A conversion therefore lands with its
allowlist line in the same commit, which is also the reviewable statement of what it removed.

That re-baseline row is the lesson from `boundary-casts.ts`: widening the pattern once saw 94 become 108, and the file
records that this "must not be read as movement". A copy ratchet whose count rises is not progress, and the allowlist
diff is where that shows up in review.

**Why a test and not a script.** `pnpm verify` runs `pnpm test`; a test cannot be forgotten by CI wiring and needs no
new pipeline. Cost is one filesystem walk (~40 ms locally).

**Negative cases (the part that makes it a gate).** Five comparator tests with injected counts — grew, unlisted,
stale, un-recorded decrease, clean match — plus one observed live failure: a temporary
`packages/client/src/__ratchet-probe.tsx` containing one sentence made the suite red with
`new copy site: … (1 jsx, 0 placeholder, 0 accessible)`; deleting the file made it green again. A rule nobody has
watched fail may be checking nothing (the same reason `check-deploy` gives each rule a named negative case).

**What it deliberately does not check:** whether a prop is translated, whether the sentence reads well, whether a
string is copy or data. Those stay review decisions — now only for the file being converted, instead of for the whole
tree.

## 6. Conversion order and the per-file recipe

Worst-first, one panel per commit, with the ratchet lowered in the same commit (otherwise it does not ratchet):

`FormsAdmin` 48 (done, §7) → `RunHistory` 34 → `RichTextTipTapEditor` 24 → `PlatformTenantsAdmin` 24 → `ParamEditor` 20 →
`WorkflowBuilder` 18 → `WorkflowsAdmin` 16 → `LoginBrandingForm` 15 → `SchedulesAdmin` 15 → `FormRetentionPanel` 11.

Per file:

1. list the literals; classify each **copy / format example / data** — data stays;
2. add keys to that panel's label object in `layout-defaults/src/labels.ts` (a locale translator reads this file);
3. add the same keys, required and without a default, to the panel's flat props schema in `catalog/`;
4. pass them from the panel's `adminXSpec` (`panelProps(config, title, description, labels)` already spreads them);
5. replace each literal with the prop in TSX; delete the string;
6. the full-catalogue `validateLayoutSpec` test proves the document supplies them (it did not cover panels until §7);
7. lower the allowlist entry by exactly the number removed; run the client suite and typecheck;
8. commit message carries `before → after` counts and the gate output.

`FormsAdmin` is also the file that proves step 2 must not stop at "the table exists": its 33 keys cover the list and
the submission view, and the residual is concentrated in two pockets the table never described — the form-settings
fields (`Title`, `Description`, `Notify (comma separated)`, `Confirmation trigger`, `Success message`, `Closed
message`, `Close after N responses`, `Close at`, `Password gate`) and the export dialog (`Export`, `Search answers`,
`From`, `To`, `Tag`, `Columns`, `Last N days`, `Save export preset`). The conversion is a copy-authoring task, not a
mechanical substitution, which is exactly why it should not be done 288 strings at a time.

## 7. The first conversion: `FormsAdmin` (48 counted, 85 labels)

Worst-first, `FormsAdmin` was the biggest single file, so it is the worked example for §6's recipe.

**What the metric saw — 48.** 40 JSX text nodes, 7 placeholders, 1 `aria-label`.

**What the metric could not see, and a person still read.** The patterns are deliberately narrow, and this file had
more of the class than they count: sentences longer than 60 characters, strings inside `{...}` expressions, text below
the four-character minimum (`To`, `All`, `Rev`), lowercase status codes, three notice messages returned by
`noticeText`, the AI stale-proposal message set into state, and the validator heading that already existed in
`LogicLabels`. Counting sites therefore does not answer "how many words a person reads"; counting keys is the honest
unit here.

The conversion added **85 keys** (33 → 118) and reached four subcomponents: `Listview`, `EditorView`, `SubmissionsView`,
and `PasswordGateControl`, which now receives `props`. `EditorView` also receives `problemsHeading` from the
`LogicLabels` bag it never read.

**What stayed in code, deliberately.** Wire values, not their words: `{form.slug}`, ids, timestamps, `row.formVersion`,
server errors, and the field-type option list (`text`, `longText`, …) — codes the operator picks or data the row
carries. The five lifecycle statuses did move to words (`statusText` maps a code to a label), because
`awaiting_payment` is not a sentence a translator should have to guess.

**The two pieces of copy outside this file were converted in the same pass.** `dateRangeProblem()` now answers with a
code (`"fromAfterTo"`) and `presetSummary()` became `presetSummaryParts()`, which returns the columns, the status codes
and the kind of window — no sentence. The panel composes the range message and the one-line summary from labels
(`rangeFromAfterToMessage`, `presetLastDaysTemplate`, `presetSummarySeparator`, …). Neither function had another
caller, so the "labels prop on a shared module" worry did not apply: the better shape was to take the copy out of
logic entirely, the same split as `bc252ba7`.

**The deployment step.** New keys are required and have no schema default, so an existing tenant's stored
`admin_forms` document must be refreshed (`pnpm layouts:reconcile`) before the panel shows the new words — the same
delivery step §10.3 records for the editor keys. A document older than this commit renders those props as blanks, not
English.

**The proof is a test that did not exist.** `validate-spec.test.ts` claimed to accept "every seeded tenant layout", but
`tenantEntriesForSurface` filters by `owner` and every admin panel is `owner: "product"` — so it validated **one**
layout. The 26 panels, the surfaces that carry the copy, were unchecked. §7 adds a panel-wide case (now every seeded
entry, once §10.6's two seed gaps were stated): remove one label and it fails with `admin_forms: formsAdmin: invalid
props for "FormsAdmin": describeHeading: Invalid input: expected string, received undefined` (observed, then restored).
That is what proves the document supplies all 118.

**Evidence.** `node scripts/no-hardcoded-copy.mts` → `280 copy sites in 52 files`, with the `FormsAdmin` entry **gone**
(the ratchet fails on a stale entry, so the deletion is enforced, not observed); 118 label keys = 118 required schema
props; layout-defaults 11/11 including the full-catalogue `validateLayoutSpec` case; client admin+platform+core-forms
506/506; editor+catalog+layout-defaults+ratchet 107/107; typecheck 0 for client/catalog/layout-defaults; `pnpm check` 0;
`dateRangeProblem`/`presetSummaryParts` return codes and data (their tests updated), so no sentence is left in
`core/components/forms/*`.
**Not walked in a browser**: the Docker daemon was not answering at the time (`docker ps` failed to reach the pipe), so
the panel is verified through the spec/schema path and the suites, not by a live render. That is a gap in the evidence,
not a claim of one.

## 8. What is deliberately not being done

- **A 288-string sweep in one commit.** Review cannot tell a good label from a bad one at that size, and every panel
  needs a naming decision (§6).
- **Deleting the format examples.** They move to props; whether two locales share `0 3 * * *` is a translator's call.
- **Rewriting the regex until the count looks small.** The number is frozen; correctness of each conversion is
  reviewed.
- **Moving server data into labels.** The orchestrator's reported `phase` stays verbatim.

## 9. Evidence (run at `d8f210c6`, re-run at the conversion commit)

| Gate | Result |
|---|---|
| inventory, baseline (§2.1) | 288 JSX / 27 placeholder / 13 accessible-name, 328 sites in 53 of 147 non-test `.tsx` |
| inventory, after §7 | 248 JSX / 20 placeholder / 12 accessible-name, **280 sites in 52 files** |
| `agent-task-diagnostics` | 5/5 |
| editor + catalog + layout-defaults suites | 98/98 before §7; 107/107 with the ratchet |
| client admin + platform + core/forms suites | 506/506 |
| typecheck `@noname/client`, `@noname/catalog`, `@noname/layout-defaults` | exit 0, 0 diagnostics |
| `pnpm check` | exit 0 (7 pre-existing warnings) |
| copy ratchet | 8/8 (incl. five comparator cases); one live probe file observed failing, then green after deletion |
| full suite | **865 files passed, 5869 tests passed, 68 skipped, exit 0** (5869 includes the two repaired server ratchets and the recorded kernel edge) |
| full-catalogue spec validation | every seeded layout (`35` entries) validates after the two seed fixes; a dropped value was observed failing by name |
| shared-module copy | `dateRangeProblem` returns a code, `presetSummaryParts` returns data — no sentence left in `core/components/forms/*` |
| browser walk of the failure panel or of `FormsAdmin` | **not run** — stack down (Docker daemon unreachable); the failure panel needs an admin session and a failing agent task, and `FormsAdmin` is covered by the spec/schema path and 506 tests |

## 10. Open decisions

1. **Host-level files have no document channel.** `main.tsx` ("Loading page") and `auth/callback-page.tsx` are not
   catalog components, so a prop cannot reach them. Either (a) give them a small labels doc loaded before render, or
   (b) exempt them by name in the allowlist with the reason. Decide before the ratchet is claimed to reach zero.
2. **Two inference mechanisms in one panel.** Phase sentences end with `(inferred)` *inside the label text*
   (`"Layout collaboration (inferred)"`), while executor/queue append `agentInferredSuffix`. A store that rewords the
   phase must retype the marker. Follow-up: default sentences without the suffix and append it in the panel for every
   inferred fact, one mechanism.
3. **Existing tenant documents and the new keys.** The editor keys keep schema defaults so old documents parse; the
   `FormsAdmin` keys are required, so a document older than §7 renders them blank until `pnpm layouts:reconcile` writes
   them. Decide whether the deploy path runs reconcile (it does not today) before a store is told its wording is
   editable.
4. ~~**Copy inside shared core modules.**~~ **Done.** `dateRangeProblem()` returns `"fromAfterTo"` and
   `presetSummaryParts()` returns data; the panel renders both from labels (§7). No sentence is left in
   `core/components/forms/*`.
5. **Seed the allowlist once, reviewed.** The baseline is the only moment the whole class is looked at; after that,
   each commit looks at one file.
6. ~~**Two seeded specs still fail the full-catalogue check.**~~ **Done.** `admin_shell` states `description: null` and
   `activeNav: ""` — it is a template, so the panel supplies the description and the pathname supplies the active nav —
   and `form_page` states `honeypotName: null`, which `FormBlock` documents as "use the built-in name" (`__hp`).
   `validate-spec.test.ts` now validates **every** seeded layout, not the one tenant-owned entry; dropping either
   seed value was observed to fail with the entry and prop named (`admin_shell: … description`, and the panel case
   earlier named `admin_forms: … describeHeading`).

## Resume

Next, in order: (1) `RunHistory` (34 sites) — and while converting it, decide whether status labels stay a per-panel
`statusText` or move into a shared catalog helper, since `FormsAdmin` now has one; (2) decide §10.1 so the host-level
files are not a permanent exception; (3) the §10.4 shared-module copy. Commands: `node scripts/no-hardcoded-copy.mts`
(report), `npx vitest run packages/server/src/no-hardcoded-copy.test.ts`, then
`pnpm --filter @noname/client typecheck`. Start from the commit that converts `FormsAdmin`.
