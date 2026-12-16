# UX review — workflow identity (Option A) and admin UX revamp

**Status:** **approved, all decisions closed.** Owner selected the recommended UX package
(U1, L1, G1, E1, V1, C1) on 2026-12-15, confirmed identity Option A, and on the same day approved
**S1 — one editable working draft per workflow; Publish freezes the next numbered version and makes it
live** (the owner's answer to the S1/S2 question). Implementation is in the same round; the S1/S2
explanation below is kept as the record of why S1 was chosen, not as an open question.
**Runtime at decision:** `main @ 1f2fcbc7`.

## Decision recap (owner-approved)

- A workflow has an **immutable id** (UUID) that never changes and is never shown to the operator as a
  requirement to understand.
- The **name is a display label**: free-form, editable, may repeat. Two workflows can share a name.
- Every **reference** is by workflow id: start a run, sub-workflow call, publish, provenance, history,
  API routes. The label is never an identity.
- A workflow has **versions**; versions and their history live inside the workflow, not as separate list
  rows. Runs keep pinning a version row.
- Copy creates a **new workflow id**; it does not add a version to the original.
- Generated (state-machine) workflows keep one stable workflow id per event across state-machine
  versions; a state-machine version is provenance, not a new workflow.
- **No backfill.** Replace the dev database (reset + migrate + seed). Old options B and C are removed
  from this doc.

## Why the current UX is bad (observed on the merged build)

1. The hand-written table lists `cart-addtocart-copy` **v1, v2, v3 as three separate rows**. The operator
   sees three workflows where there is one workflow with history. The separate detail panel below makes
   it worse: the list and the editor compete on one screen.
2. The editor replaces the list inline, in the same long page: builder, template preview, AI panel,
   "Not available yet" box. "Edit as draft" on a **published** row opens the old content, and Save
   creates another version — there is no single "working draft vs live version" mental model.
3. Step editing is a modal on top of a page on top of a list. The selected step is shown in a side
   card, but editing opens a separate dialog; beside it sits a read-only template preview.
4. Every save mints another version row. The operator must reason about versions to understand what
   they are editing.
5. The top of the page has "New workflow", a collapsed "Generate a draft" box, and "Refresh" — three
   unrelated entry points with no hierarchy.
6. Typing an existing name in "New workflow" silently appends a version to someone else's workflow.
7. The UI exposes the model's seams: "Hand-written workflows", "read-only", "Not published", version
   numbers next to every row.

The identity fix (Option A) removes the name collision. The UX revamp below removes the rest of the
friction. Owner-approved: **U1, L1, G1, E1, V1, C1**. Open: **S1 vs S2** (save model — see the focused
explanation after the options).

---

## UX options to pick from

Recommended choices are marked **(recommended)**. Each is independent unless noted.

### 1. Where the editor lives

| Option | What the operator sees | Trade-off |
|---|---|---|
| **U1 — Dedicated editor page (recommended)** | List is `/admin/workflows`. Clicking a workflow opens its own page, `/admin/workflows/:workflowId`, with a Back link, its name, status, and the editor. Opening edits is a navigation, not a panel swap. | Needs a route/template entry for the detail page (still spec-driven layout). Browser Back works naturally. |
| U2 — Split view | List on the left, editor on the right, selected row highlighted. | Fast switching between workflows; cramped on smaller screens; two scrolling panes. |
| U3 — Inline replace (current style) | Editor replaces the list in the same panel; "Close editor" returns. | Smallest change; keeps the "where am I?" feeling the owner dislikes. |

### 2. The workflow list

One row per **workflow**, never one row per version.

| Option | Layout | Notes |
|---|---|---|
| **L1 — Clean table (recommended)** | Columns: Name (+ status pill), Trigger, Live version, Draft state, Last edited, Actions. Search box and status filter above. | Scales, easy to scan. Duplicate names are distinguished by trigger / status / last edited, not by a raw id. |
| L2 — Cards | One card per workflow with name, status pill, trigger, last run state; click opens the editor. | Friendlier, fewer columns; less dense for many workflows. |
| L3 — Grouped by state | Sections "Live", "Needs attention (draft / unpublished / invalid)", "Retired". | Adds hierarchy; duplicates what filters can do. |

Status that describes the **workflow**, not a version row:
- `Live v3` — has a published version, no newer draft.
- `Live v3 · draft v4` — live version plus a newer working draft.
- `Draft` — never published.
- `Retired` — all versions retired.

Rows never show a document `id`. If two workflows share a name, show a secondary descriptor
(trigger, "edited 2h ago", status) — not a UUID.

### 3. Generated (state-machine) workflows

| Option | What | Note |
|---|---|---|
| **G1 — Separate "Generated" tab (recommended)** | Two tabs at the top: **My workflows** and **Generated**. Generated is grouped by state machine (e.g. "cart · v1 · 13 events"), events collapsed, read-only rows with View + Copy as workflow. | Clear separation; the main list contains only what the operator owns. |
| G2 — One combined list | Generated rows appear in the same table with a "Generated" badge. | Fewer tabs, but mixes read-only and editable rows. |
| G3 — Separate section above the table (current idea) | "Generated from state machines" collapsible section above "Hand-written workflows". | Familiar from the current build; still takes vertical space from the main list. |

Generated "v1" in the group header means a **state-machine version**; each event row shows its
generated workflow's status. Opening a generated workflow is a read-only viewer page (no edit controls).

### 4. Editor layout — the biggest UX decision

| Option | What editing steps feels like | Trade-off |
|---|---|---|
| **E1 — Split-pane with an inline inspector (recommended)** | Left: step list (and a List / Canvas toggle). Right: the selected step's fields **directly editable in the panel** — no modal. Add step opens a small picker; deleting/reordering happens in the list. Header: name, status, Save draft, Publish, Version history. | Removes two layers (page + modal); the customer edits in place. Medium-size client change. |
| E2 — Canvas-first | React Flow canvas fills the page; clicking a node opens the inspector on the right; step list is a collapsible side panel. Add step from canvas or panel. | Matches n8n/Zapier mental model; more work to make it accessible and to keep the step list usable. |
| E3 — Keep dialogs | Current dialog-based editing, cleaned up: dedicated page, single header, no template preview on the same page. | Smallest change; the modal-on-page feeling remains. |

Additional editor rules (all options):
- Header is single-purpose: workflow name (editable, click-to-rename), status, **Save draft** and
  **Publish** (or the chosen save model in §6). No other buttons at the top.
- Template preview and "Not available yet" move into a collapsed **Details** drawer, not the main column.
- AI assist moves behind a single **AI** button in the editor header (panel opens on demand), not a
  permanent card.
- The selected step inspector shows only fields for the chosen step kind; validation errors appear
  inline on the field and in the step list, not only in a dialog.

### 5. Version history

| Option | Where | Note |
|---|---|---|
| **V1 — History tab inside the editor (recommended)** | A "History" tab/button in the header lists versions newest first: Live, Draft, older ones with date/author/status. Click a version to preview it read-only. Actions: **Restore as new draft**, **Copy to new workflow**. | One place; no extra page; aligns with n8n/Zapier history. |
| V2 — Separate full page per workflow history | `/admin/workflows/:id/history`. | Room for diffs later; extra navigation. |
| V3 — Dropdown beside status | Quick switcher listing versions. | Compact; poor for more than a few versions. |

History rows read "v3 · live · 15 Dec 17:33", "v2 · draft · 15 Dec 17:20" — no raw ids.

### 6. Save and publish model (pick with editor layout)

| Option | What "Save" does | Result |
|---|---|---|
| **S1 — One working draft, versions frozen on publish (recommended)** | The workflow has at most one editable **working draft**. Save updates that draft in place (or autosaves). Publish freezes it as the next numbered version and makes it live. Editing a live workflow creates/continues a working draft. | Clean: list shows "Live v3 · draft v4". History has only real published snapshots (plus the draft). Closest to n8n's draft/publish. **This changes the current "every save = a new version" rule** — needs owner sign-off. |
| S2 — Every save is a version (current rule) | Each Save appends a new immutable version; History lists all of them; the list shows only the live and latest draft. | Preserves the existing immutable-history guarantee at the storage level; but many near-identical versions accumulate and "Save" always means "new row". |

If S1 is chosen, version numbering still only increments on publish; a run still pins a version row.
S2 needs no storage change beyond the workflow id.

### 7. Creating a workflow, and starter examples

| Option | Flow |
|---|---|
| **C1 — Template gallery + blank + AI (recommended)** | "New workflow" opens the editor in a **new, unsaved state** with a name field (default "Untitled workflow"; duplicates allowed) and three cards: **Blank workflow**, **Start from a template**, **Generate with AI**. Templates are ordinary hand-written documents created as a draft. |
| C2 — Blank only | "New workflow" opens a blank draft; templates live in a separate "Templates" button. |
| C3 — Name dialog first | Ask name then open blank editor. (This is the current friction — avoid.) |

Starter templates to seed (editable after creation; each is a normal hand-written workflow):
- **Welcome new customer** — trigger `workflow.welcome.requested`; steps: send welcome (email), wait 2 days,
  send follow-up, end.
- **Abandoned cart reminder** — trigger `cart.abandoned`; steps: wait 2 hours, send `cart.recovery`
  (email), end.
- **Order confirmation** — trigger `order.placed`; steps: send `order.confirmation` (email), end.
Triggers are labels for the starter; the template's own validation runs through the server gate, and
the operator can edit every field (same as any draft). Templates are copied into the org as a new
workflow id, never shared rows.

### 8. Run history and names

Runs still list the version's **frozen** name at the time — a run is history and must not change when
the workflow is renamed. The run page shows the workflow's current display name as a link (by workflow
id) plus the frozen name if it differ. In the run list, duplicate names show the trigger/version as
secondary text; no raw ids in the UI.

---

## Recommended package (if the owner wants one answer)

**U1** dedicated editor page + **L1** clean table + **G1** Generated tab + **E1** split-pane inline
inspector + **V1** History tab + **S1** one working draft with publish creating versions + **C1**
template gallery (blank / templates / AI).

## Implementation consequences (for the next round, after UX approval)

- **Fresh database only — no backfill.** Drop/recreate the dev database and seed. Schema sketch:
  a `workflows` table (`id uuid pk`, `org_id`, `display_name` text **not unique**, `origin` /
  source linkage as needed, `created_at`), and `workflow_documents.workflow_id` FK plus the existing
  `version` and document fields. Family rules (`compiledFamily` / `handAuthoredFamily`) become
  per `workflow_id`. (Exact table/column names are an implementation choice.)
- Move every reference from name to workflow id: `startRun` / start route, `workflow` step (callee
  reference and its stored/pinned target), publish, retire, tokens (mint/validate/scope), compile
  plan/apply/provenance matching, state-machine version mapping, DTOs, SDK, seeds, tests.
- Display name is data, not a key: `DOCUMENT_NAME_PATTERN` no longer constrains it if the owner agrees;
  if kept for UI tidiness, duplicates must still be allowed. The `workflow` step's `name` field is
  replaced by a workflow reference (id) resolved at validation/publish time.
- Copy dialog stops validating duplicates; New workflow stops silently appending to an existing name.
- Dual code review + DDD review, `pnpm verify`, `pnpm -r build`, live browser walk on the merged SHA,
  evidence in `docs/progress/lead-workflows-ux.md` — same bar as the previous round.

## Save model (decided: S1) — what Save does

Everything else is approved. Only the save model is open, and it is the one that decides what the
Version history tab shows. Two concrete examples using the same workflow.

### What each thing is in Option A

- **Workflow** — one item the operator owns. Has an immutable internal id, a display name they can
  change or repeat, a trigger, and its versions.
- **Working draft** — the edit in progress. Only exists under S1 (under S2 every save becomes a version).
- **Version** — a frozen snapshot. Publishing makes one.
- **Live version** — the published version a new run starts on. A run already started keeps the
  version it pinned, even after a new publish.

### Example 1 — editing a live workflow

One workflow named **Welcome email**, live at v3 (sent on Tuesday). On Wednesday the operator opens
it and adds a "wait 2 days" step, then wants to stop for lunch.

| | **S1 — one working draft, publish freezes a version (recommended)** | **S2 — every save is a version** |
|---|---|---|
| Save while still editing | Updates **draft v4** in place. History still shows v1, v2, v3 (live). | Creates **v4**, **v5**, **v6** on each save. History lists all three, mostly identical. |
| List row | `Welcome email · Live v3 · draft` | `Welcome email · Live v3 · draft v5` |
| Publish | Freezes draft v4 (or bumps to the next free number) and makes it live: `Live v4`. | Publishes the latest saved row as v6: `Live v6` |
| A run that started Tuesday | Still pins v3. | Still pins v3. |
| If the operator restores v2 | Copies v2 into the working draft; the live v3 is untouched until Publish. | Creates another version row (v7) from v2; live stays v3 until Publish. |

Why S1 is recommended long-term: the operator thinks "I'm editing my workflow; when it's good I
publish". Every Ctrl+S is not a permanent, numbered snapshot, so History stays meaningful ("what was
live, when"). The draft is still validated by the server before Publish, and Publish still freezes an
immutable version that runs pin.

Trade-off S1 pays: one draft per workflow is a single shared edit; two people cannot have separate
drafts at once (they work on the same draft). Under S2 each save is its own immutable row.

### Example 2 — a brand-new workflow, never published

Create **Cart reminder** with blank/template/AI → the editor opens on a **working draft** that has not
been published yet. The list shows `Cart reminder · Draft`.

- S1: Save updates that draft; the first Publish turns it into **v1 (Live)**.
- S2: every Save produces v1, v2… as drafts; the first Publish makes the newest one Live.

### What is stored in each model

| | S1 | S2 |
|---|---|---|
| Workflow id + display name | one workflow row | one workflow row |
| Versions table | rows only for published snapshots (v1, v2, …) + the editable draft row | one row per save |
| "Restore old version" | copies content into the working draft | writes a new version row |
| Runs | pin the published version | pin the published version |
| History noise | low — real snapshots | grows with every save |

### Why S1 was recommended

**S1** is the better long-term model and what comparable products do: n8n keeps edits as one draft and
publishing locks a version; Zapier keeps drafts separate from published versions. It needs owner
sign-off because it changes today's "every save = a new version" rule. If the owner prefers not to
change that rule, **S2** still works with everything else approved — the list just shows one row per
workflow and History lists every saved version.

## Owner decision

**S1 approved** on 2026-12-15. There is one editable working draft per workflow. Save updates that draft
in place; Publish freezes it as the next numbered version and makes it live. Restore copies old content
into the working draft while the live version is untouched. The accepted trade-off is one shared draft
per workflow. Identity Option A is implemented with it: a `workflows` table owns the immutable UUID and
display name; `workflow_documents` rows carry `workflow_id` and are either the mutable working draft
or an immutable published version; runs pin `workflow_id` + `definition_id` (the version row) and keep
the frozen version name as history.

### Follow-up decision (owner, 2026-12-16): the canvas is the default editor view

Owner direction after using the merged round: "canvas is a better view of the workflow … everywhere you
show steps as first" — the editor now opens on the canvas, with the Canvas toggle first. The step-list
builder keeps the list/reorder actions but gets a **second description** for the canvas view
(`builderCanvasDescription`); the shared title becomes the view-neutral "Workflow builder". The old canvas
hint that still said "open it in the edit dialog" is corrected to the inline panel on the right. Add step
moves to the shared toolbar so it is reachable from the canvas too; a blank draft shows the empty-steps
message instead of the read-only hint. This refines E1, it does not change identity, S1 or V1.

## References

- n8n — [View change history](https://docs.n8n.io/build/manage-workflows/view-change-history):
  versions are history inside a workflow, with restore / clone to new workflow.
- n8n — [Save and publish workflows](https://docs.n8n.io/build/understand-workflows/save-and-publish-workflows):
  edits stay draft; publishing locks a version; production executes the published version.
- Zapier — [Restore a Zap to a prior version](https://help.zapier.com/hc/en-us/articles/14094586364941-Restore-your-Zap-to-a-prior-version-with-version-rollback):
  drafts and version rollback on the same Zap.
- Make — [Restore a previous scenario version](https://www.help.make.com/en/help/scenarios/how-to-restore-a-previous-scenario-version).
