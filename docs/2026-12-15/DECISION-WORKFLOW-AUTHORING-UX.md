# Workflow authoring UX: provenance, grouping, dialogs, canvas, AI proposals — 2026-12-15

**Status:** accepted; implemented in this round.
**Owner:** lead.
**Decision date:** 2026-12-15 (America/New_York).
**Recorded at:** `993b0ccc` (`main`).
**Supersedes:** nothing. **Related:** RFC-WORKFLOW-005 (lifecycle), RFC-WORKFLOW-008 (publish compiles),
`DOCS/2026-11-25/RFC-WORKFLOW-003-LANDSCAPE.md` (OSS comparison).

## Problem

`GET /api/workflows/definitions` returns every published workflow document at the same level. Publishing one
state-machine version compiles **one document per event**, so the admin list showed 16 unrelated-looking rows
(`cart-addtocart`, `cart-payment-succeeded`, …) that are really the events of two state machines, plus the
hand-authored `welcome-series`. Two defects follow:

1. **No lineage.** `workflow_documents` has no column saying a row was compiled from `cart` v1 event
   `PAYMENT_SUCCEEDED`; the contract has no field to render. Deriving it on read (the compiler plan) would
   compile every machine on every list read, and cannot distinguish a compiled row from a hand-authored row
   that reuses a name — and cannot survive a refused machine.
2. **"Edit as draft" on generated rows.** A hand-edited compiled fragment becomes a new version of a name the
   compiler also owns. The next publish of the machine plans from the definition and overwrites/conflicts with
   that edit; two sources of truth for one artifact.

The builder itself is a flat list plus inline right-hand field set; add/validate/publish controls are scattered
inline. There is no visual graph and no AI assistance for workflow drafts (forms have both an AI proposal path
and a dialog-driven editor).

## Options for lineage

| Option | What | Cost / rollback | Verdict |
|---|---|---|---|
| A — store provenance (chosen) | Three nullable columns on `workflow_documents`: `source_state_machine`, `source_state_machine_version`, `source_event`; `NULL` = hand-authored. Written only by the compile path (`applyCompilation` → `service.createDraft(..., { source })`). | One generated migration (0001, additive nullable columns); no backfill because the project is pre-production — the dev database is dropped/recreated and reseeded. Rollback: drop the columns and the reads. | **Chosen.** Exact lineage per version, O(1) list read, no compile on read, and the row is the historical fact. |
| B — derive on read | Recompute `state-machine-version-map` per list request. | No migration, but compiles the tenant's machines on every list read; incomplete when a machine is refused or truncated; cannot tell hand-written from compiled, or a hand-edited compiled name from a generated one. | Rejected. |
| C — put provenance in `document` JSON | A `source` field inside the body. | Breaks the strict document grammar, changes every fingerprint (recompiles everything), and mixes runtime input with catalog metadata. | Rejected. |

## Decisions

- **D1 — Provenance columns (Option A).** `workflow_documents` gains `source_state_machine text`,
  `source_state_machine_version integer`, `source_event text`, all nullable. Domain type is an atomic
  `source: WorkflowDocumentSource | null` (all three or none). No backfill; the dev DB is reset and reseeded.
  Evidence: AWS Step Functions/Camunda keep a process-definition version as the versioned artifact and derive
  executions from it; n8n keeps the workflow as the unit and shows sub-executions as run history, not as
  editable sibling workflows. The owner (2026-12-15) chose A and authorised dropping the dev DB.
- **D2 — One origin per workflow name.** `service.createDraft` is the single write path and refuses a manual
  create when the name has any compiled version (`WORKFLOW_COMPILED_FAMILY`), and a compiled create when the
  name has any hand-authored version (`WORKFLOW_HAND_AUTHORED_FAMILY`). A fork is a **new name** with
  `source: null` ("Copy as workflow"). Service-enforced, so HTTP, seeds and in-process callers share the rule.
- **D3 — Grouping UI.** The definitions tab groups compiled documents under one header per state machine
  (`Generated from cart · v1 · 13 events · read-only`) with events collapsed underneath, and shows hand-authored
  flows in a separate group. The contract's `source` drives both. Grouping is a pure client model function
  (`core/workflows/grouping.ts`) so it is testable without a DOM.
- **D4 — Compiled documents are read-only.** No "Edit as draft", no manual publish, no manual "Start run" on a
  compiled row. View shows steps (and the canvas) read-only; selecting a step or node inspects its parameters
  without opening an edit dialog. A hand-authored flow keeps its authoring surface. The
  rule is also enforced in `WorkflowService.publish`: a compiled draft is published only by the compile path naming
  its exact source, and a hand-authored draft cannot be adopted by a compile, so the HTTP route or an in-process
  caller cannot bypass the panel's hidden button.
- **D5 — Dialog-based editing.** Add step, edit step (schema-driven `ParamEditor`), raw JSON (server-validated
  before it can be saved) and validate/publish summary are modal dialogs. Applying JSON to the editor is a local
  parse; the structured editor refuses a document that re-shaping would silently drop or coerce (unknown keys,
  malformed modifiers) rather than applying a different document than the one typed. The server's publish gate
  then judges it, and Save stays disabled until that verdict is valid.
  Accessibility: `role="dialog"`, `aria-modal`, Escape closes, initial focus on the first control with Tab trapped,
  focus restored. All copy comes from the layout label layer — no
  hardcoded copy (the repo's copy ratchet).
- **D6 — Canvas.** `@xyflow/react` (xyflow, MIT) for the node/edge canvas; a dependency-free layered layout in
  `core/workflows/graph.ts` (no dagre/elk dependency) maps the document grammar (steps, `next`, `switch.goto`,
  `foreach` nested steps, `catch` on any step kind including `switch`, `await.onTimeout`, `end`) to nodes/edges.
  Read-only for compiled documents; for hand-authored
  drafts it is an editing view: select a node opens the edit dialog, dragging a connection sets `next`,
  reordering/removing stays in the dialog. dnd-kit is not needed — React Flow covers canvas drag and the step
  list keeps explicit up/down buttons. The list builder remains the default view; canvas is a toggle.
  Precedent: React Flow is the standard React node/edge editor (node-based UIs documented for workflow
  builders); Rete.js brings its own dataflow runtime (a second execution model we do not want); Drawflow is
  unmaintained for TypeScript-heavy products; Reaflow is read-only; bpmn-js forces BPMN semantics.
- **D7 — AI proposes, human publishes.** `POST /api/ai/generate-workflow` (human session with
  `runtime:define`) asks the existing `ai-generation` pipeline for a complete workflow document, validates it
  with the **same** `validateWorkflowDocument` gate the publish path runs (one bounded retry, mock/live mode
  reported), and returns a proposal — never a saved row. The operator applies it to the editor draft, reviews,
  and saves through the ordinary `POST /api/workflows/definitions` + publish. This mirrors the existing Forms
  AI authoring contract (`generate-form`: proposal, never a write; `mode: "mock"` is a sample, labelled).
  Regeneration against the current draft and "fix validation issues" use the same endpoint with `base` and a
  prompt built from the server's issue list; the model's output is still validated by the same gate. The panel
  stays available inside the editor, so regenerating sends the current draft as `base`, and the "Fix N issues with
  AI" action on an invalid verdict composes the issue list into the prompt.
- **D8 — Verification.** Targeted tests then `pnpm verify` and `pnpm -r build`; standards + spec reviews;
  live DSH-browser walk on the merged stack; evidence in the lane progress file and commit.

## Non-goals

- No change to the engine, runner or document grammar.
- No backfill of pre-existing databases (pre-production, owner-authorised reset).
- No machine-authoring UI (state machines stay JSON/seeded).

## Follow-up from review (same round)

- Origin is enforced atomically: `WorkflowRunStore.createDocumentGuarded` allocates the next version and checks the
  family's existing origins under one Postgres transaction with a `pg_advisory_xact_lock` on `(org, name)` (and
  without an interleaving await in the memory store). A read-then-insert race between a manual and a compiled create
  can no longer mix origins.
- Storage refuses a partial provenance triple with a check constraint (`workflow_documents_source_triple_check`,
  migration `0002_whole_moon_knight.sql`), in addition to the read-path `StorageError`.
- `compile-apply` verifies the stored row's source on both the crash-window `publish` arm and the `reuse` arm.
- The **plan** is provenance-aware as well: `CompilationTarget` carries the stored row's `source`, and a fingerprint
  match is only reused/published when its source triple equals the planned `(machine, machineVersion, event)`.
  Before this, an unchanged event across state-machine versions planned `reuse` of the older compiled row, and the
  apply's source check refused the whole plan; now it is planned as `new-version` with its own provenance.
- AI prompt rejection is target-specific: `/generate-workflow` answers `WORKFLOW_PROMPT_REJECTED` (422), while
  `/generate-form` keeps `FORM_PROMPT_REJECTED`. The injection scan covers the `base` draft as well as the prompt.
