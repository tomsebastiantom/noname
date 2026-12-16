# UX review — workflow identity, naming, and versioned saves

**Status:** proposal for owner approval. **No implementation has been agreed or started.**
**Date:** 2026-12-15. **Author:** lead. **Runtime starting point:** `main @ 934cfe8c`.

## The question

Today a workflow is identified by its **name**, and every save appends a new **version** under that
name. The admin UI then shows each version as a row. That makes three different ideas wear the same
word:

1. the workflow (the thing an operator opens, edits, publishes, and starts);
2. one immutable version of that workflow;
3. the label the operator reads in a list.

The current answer is: **the name is the workflow's identity; `id` is only the `workflow_documents`
row (version) id.** That is why repeated names are refused and why renaming creates a new family.
This document records options for changing that model. It is intentionally not a code change.

## What the code does right now

**Short answer to the question:** yes — a workflow is currently saved **by its name**, and the name is
the workflow's identity. `id` is only the version-row id. Two *separate* workflows therefore cannot
share a name. Worse, typing an existing hand-authored name in "New workflow" does not warn that the
name is taken: the save lands as the **next version of that existing workflow**. The Copy dialog does
refuse duplicates, so the rule is currently applied inconsistently across entry points.

- `workflow_documents` has one row per `(orgId, name, version)`. The row's `id` is a UUID, but it
  identifies **that version**, not the workflow family. The unique index is
  `(org_id, name, version)`; there is no workflow-level table or id.
- The document body also repeats `name`. The grammar validates it with
  `DOCUMENT_NAME_PATTERN` (`/^[a-z][a-z0-9-]{1,63}$/`).
- Saving a draft, saving and publishing, and publishing a draft all create a new version row. A
  published version is immutable; it is not edited in place.
- Name is the family key everywhere:
  - `WorkflowService.createDraft` lets a manual create continue only when the name has no compiled
    rows, and lets a compiled create continue only when the name has no hand-authored rows
    (`WORKFLOW_COMPILED_FAMILY` / `WORKFLOW_HAND_AUTHORED_FAMILY`);
  - the compiled-document list groups by machine/version and by document name;
  - `startWorkflowRun` takes a **name** and resolves the latest published version;
  - a `workflow` step calls a child workflow by **name**;
  - the Copy dialog refuses a name already present in the list.
- Runs pin the version row's `id` and `version`, so old runs do not move when a new version is
  published. But the user-facing start and sub-workflow paths still accept names, which is where the
  identity problem leaks into the UX.
- The current UI shows every hand-written version as a separate table row. The live walk on
  2026-12-15 showed `cart-addtocart-copy` v3 (published), v2 (draft), and v1 (draft) as three rows,
  plus a separate detail panel. That is technically truthful but makes the operator ask "is this
  three workflows or one?" — the question this review answers.

## Why the current model is costing the UX

| Symptom | Cause |
|---|---|
| "New workflow" with a name that already exists fails or is blocked | Name is the unique identity; the database has no separate workflow id. |
| Renaming a workflow loses its history | The family key changes with the name, so the old versions are under a different family. |
| The list shows many rows for one thing | Versions are listed as families; the UI has no family row to open. |
| Duplicate display names are impossible | There is no id to disambiguate two workflows with the same label. |
| Copy has to ask for a unique name | A copy is only distinguishable by name. |
| "Compiled" and "hand-written" can collide | One name can have only one origin, so a generated workflow blocks a hand-written one with that name. |

The visible "Edit as draft", "Publish", and run controls are wired, but they expose this model
directly: the operator has to understand version rows before they can understand the workflow.

## Options

### Option A — immutable workflow id, display name is a label (recommended)

Introduce a workflow (family) identity that is independent of its label:

- a workflow has an immutable `workflowId` (UUID) and a mutable **display name**;
- each save creates a version under that workflow id; the version row keeps its own id, document,
  status, author, timestamps, and provenance;
- every reference — start run, sub-workflow step, HTTP route, publish, provenance, audit — uses the
  workflow id (plus a version where a version is required), never the name;
- **display names may be duplicated**; the UI disambiguates by id, last edited, status, or a short
  id suffix. A warning can say another workflow uses the name, but it does not block the save;
- rename changes only the display name and never touches history;
- Copy creates a new workflow id, with a default display name such as `X (copy)`; a duplicate name
  is allowed and is not an error.

This matches how workflow products separate a workflow's identity from its editable label. n8n has
workflow ids and a separate workflow history with restore/clone actions; Zapier has drafts and
version rollback on the same Zap; Make keeps previous scenario versions. The exact identity field
names differ, but the product rule is the same: the operator edits a workflow, and versions are
history inside it, not separate list items. See references below.

**Cost:** the largest change. It touches schema, contracts, routes, SDK, service family checks,
compiled-document planning and reuse, start resolution, sub-workflow calls, seed data, and tests.
It is still the cleanest long-term model because it removes name-keyed identity everywhere at once.

**Rollback:** a migration can be additive (`workflow_id` alongside the existing name/version
columns) while the code moves to id-based reads and writes. Dropping the new id and constraints
restores the old model only if the data was not relied on in the meantime; a pre-production reset
is the clean rollback.

### Option B — keep name as identity; improve the presentation only

Keep name+version as the model and make the UI group versions under one row, with a version history
panel. Names stay unique; rename still means a new family; duplicate names stay impossible; the
existing APIs keep working.

**Cost:** small and local to the client. **Limit:** it makes the list clearer but leaves the root
problem: a label is still the identity, and naming mistakes are structural. This is useful as a
short-term UI improvement, not a long-term answer.

### Option C — immutable id plus a unique human slug

Option A, but the workflow also has a human-readable, unique slug (or "key") separate from its
display name. The display name is free-form; the slug is stable and unique per org for APIs and
links. Renaming the display name is free; changing the slug is an explicit, rare operation.

**Cost:** Option A plus a slug field and its collision UX. **Benefit:** external APIs and
deep links remain human-readable without giving the label identity. **Risk:** it reintroduces a
second naming rule unless the product has a clear use for stable human routes. It can be added
later to Option A without changing the identity model.

## Comparison

| | Option A: UUID + free display name | Option B: name is identity | Option C: UUID + unique slug |
|---|---|---|---|
| One row per workflow in the list | Yes | Only if UI groups it | Yes |
| Rename keeps history | Yes | No | Yes |
| Duplicate display names | Allowed | No | Allowed |
| Human-readable API key | No (use id) | Yes, but coupled to identity | Yes, separate from name |
| Existing API compatibility | Needs an id-based route plan | Keeps name routes | Needs both |
| Migration size | Large | None | Large + slug |
| Root cause removed | Yes | No | Yes |
| Recommendation | **Chosen for review** | Short-term UI only | Optional later |

## What Option A means for the admin UX

The details are part of the approval review, not yet implemented.

1. **Definitions tab**: one row per workflow. Show the display name, a status that describes the
   current state (for example "Not published", "Live v3", "Live v3 · draft v4"), steps, and last
   published time. The row opens the editor. Versions appear in an in-editor **Version history**
   panel, not as sibling rows.
2. **Editor**: edit the current draft (or "Edit live version" creates the next draft — the exact
   button wording can be decided with the layout copy owner). Version history can preview, restore
   a previous version as a **new draft**, or open a version read-only. A restore never rewrites
   history.
3. **Create**: ask for a display name; do not reject duplicate labels. If the name is taken, show
   a gentle warning and keep the id-based identity visible in the list. Copy creates a new
   workflow, not a new version of the original.
4. **Generated workflows**: one generated workflow per `(state machine event)` with stable identity
   across state-machine versions. A state-machine version is **provenance** of a generated version,
   not another workflow. The generated read-only rules stay: no Edit, no manual Publish; Copy
   creates a new hand-written workflow with a new id. The grouping layout (by state machine and
   version, events inside) should be reviewed against this rule so "v1" in the generated section
   reliably means a state-machine version, not a workflow version.
5. **Run**: the UI starts the chosen workflow id (latest published version by default). The run
   detail keeps the pinned version. A sub-workflow step selects a workflow by id; its display name is
   for the operator only.
6. **Naming**: no more "name is already used" dead ends. The user can name two workflows alike and
   tell them apart by id/status; if the owner prefers a soft warning, we can add one without making
   it a constraint.

## Data and migration consequences (for the implementation round)

- Add a stable workflow id to the model (a `workflows`/family row, or a `workflow_id` column with
  a uniqueness rule on `(org_id, workflow_id, version)`). Keep the version row id so runs can keep
  pinning it.
- Backfill old rows by `(org, name)` into one family, preserving version order and row ids. A
  compiled family is also grouped by name today; provenance still records the state-machine version
  and event. A pre-production reset/reseed remains the fallback if the owner prefers it.
- Move every name lookup to the id: routes, DTOs, SDK, start, `workflow` steps, copy, publish,
  service guards, compile plan/reuse matching, state-machine mapping, seeds, and tests.
- One-origin-per-family must be enforced by workflow id, not name. The compile-only publish guard
  stays unchanged in intent.
- Keep the old name-based routes only if a compatibility decision is made; the recommended
  boundary is id-based internal references, with a display name for humans.
- Add a test for: rename keeps history; two workflows can share a display name; a run started
  before a new version stays pinned; a sub-workflow reference follows the id; compiled provenance
  and reuse work across machine versions.

## Open questions for the owner

1. Allow duplicate **display names** outright (recommended), or keep a soft warning? The model should
   not require uniqueness either way.
2. Do we want an optional unique **slug** for external links/APIs (Option C), now or later? My
   recommendation is later, only when there is a concrete external-link need.
3. For generated workflows: keep the generated section grouped by state machine **version**, with
   events underneath, while making each event's workflow identity stable? That preserves the
   current list shape but changes what "v1" means in the row label; I would make that distinction
   explicit in the heading.
4. API compatibility: are any external callers using name-based endpoints today? If not, move the
   internal routes to ids in one change.

## References

Local:
- `docs/2026-12-15/DECISION-WORKFLOW-AUTHORING-UX.md` (the implemented authoring UX, D1–D8)
- `docs/progress/lead-workflows-ux.md` (implementation and live-walk evidence)
- `CONTEXT.md` → **workflow document** / **workflow run**
- `packages/server/src/domains/workflows/schema.ts` (one row per name/version)
- `packages/server/src/domains/workflows/service.ts` (save and family rules)

External, product precedents (accessed 2026-12-15):
- n8n — [Save and publish workflows](https://docs.n8n.io/build/understand-workflows/save-and-publish-workflows):
  edits stay draft; publishing locks a version; production executions use the published version.
- n8n — [View change history](https://docs.n8n.io/build/manage-workflows/view-change-history):
  restore a previous workflow version, clone it to a new workflow, or name a version.
- Zapier — [Restore your Zap to a prior version](https://help.zapier.com/hc/en-us/articles/14094586364941-Restore-your-Zap-to-a-prior-version-with-version-rollback):
  drafts and version rollback on one Zap.
- Make — [Restore a previous scenario version](https://www.help.make.com/en/help/scenarios/how-to-restore-a-previous-scenario-version).
- Camunda — [Process instance creation](https://docs.camunda.io/docs/components/concepts/process-instance-creation/):
  a process is addressed by its process-definition key/name, with versions as definition history.

## Decision gate

**No implementation until the owner chooses an option and answers the open questions.** On approval,
the next round writes the implementation plan and change set for that option; until then this
document is the only artifact and the working tree stays at `934cfe8c`.
