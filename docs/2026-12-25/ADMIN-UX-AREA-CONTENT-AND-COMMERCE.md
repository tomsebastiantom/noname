# Admin UX — dashboard, authoring and commerce surfaces

**Status:** research and recommendations only. No code, route, seed, contract or label changed.
**Date:** 2026-12-25. **Baseline:** `main @ 91a362dd`.
**Covers:** Dashboard, Routes, Content, Forms, Workflows (including Runs), Layouts, Orders, the
visual editor and its entry points. **Not covered:** settings/AI in
[ADMIN-UX-AREA-SETTINGS-AND-AI.md](ADMIN-UX-AREA-SETTINGS-AND-AI.md); observability/platform in
[ADMIN-UX-AREA-OBSERVABILITY-AND-PLATFORM.md](ADMIN-UX-AREA-OBSERVABILITY-AND-PLATFORM.md).

**Method:** source-read on the admin route seed, the panel specs and these components; primary-source
product documentation. This extends the accepted content review, workflow decision and admin
overview research.

## 1. Dashboard (`/admin`)

### Keep

The accepted overhaul is the right foundation: attention first, then setup, metrics, activity,
notifications, backlog and system status. It is permission-filtered. Do not turn it back into a
link grid or a BI canvas.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-HOME-01 | **Activity is not human-readable.** The list prints raw `action`, `actorType`/`actorId`, `subjectType`/`subjectId` (often with ids) and a timestamp. It is the least operator-readable block on the page. | Render a sentence: "<Actor> <did action> to <named object>" with the object linked. Put ids in a detail/overflow, never as the primary label. Add a filter for the current user / action family. | P2 |
| UX-HOME-02 | **Refreshed-at and freshness are absent.** The refresh button is the only signal; there is no "as of" time or statement that a partial section failed (the partial-error alert is generic). | Put "Updated 2 min ago" next to Refresh; per-section failure should name the section and keep the other sections usable. Use the same freshness wording as Analytics. | P3 |
| UX-HOME-03 | **The notifications block is the wrong owner.** It is a personal inbox rendered as a dashboard section, linking to `/account/notifications`; it duplicates the proposed top-bar inbox and the Integrations tab. | Remove it once the shell inbox ships. If an interim state is needed, show one line: "You have 3 unread notifications" → open the inbox. Do not render a mini feed here. | P1 (with top bar) |
| UX-HOME-04 | **Attention items have counts but no "why it matters today"/owner context.** They are good links, but a list of six unread counts does not say which one is urgent or what happens if it waits. | Keep the counts but add the most recent item/age for each source and a plain-language consequence ("3 drafts waiting; the oldest is 2 days old"). Do not invent priority scoring yet. | P3 |

### Borrow

Grafana "Needs attention" and Sentry's unresolved-by-default queue remain the best home precedents
for the attention order; the existing research already documents them. For the activity block, use
GitHub/Notion's human-readable "who did what to which object" language rather than raw event types.
(Existing [admin overview research](../2026-12-14/RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md);
[GitHub notifications](https://docs.github.com/en/subscriptions-and-notifications/how-tos/viewing-and-triaging-notifications/managing-notifications-from-your-inbox) for the inbox model.)

### AI-native

An optional "Summarize today" on the attention header may explain the top three signals, with
links. Do not auto-generate a narrative above the deterministic list. Do not let a model rank
counts.

## 2. Routes (`/admin/routes`)

### Keep

This is already a real list, not a link grid: search by path/layout/content, status/layout/locale
filters, pagination, layout picker, content picker, public URL preview, and a preview action that
opens the visual editor with the draft. It is one of the better-structured panels.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-ROUTE-01 | **"Preview" opens the visual editor, not the public result.** The label is accurate only if the editor clearly opens on a preview; the list does not offer an "Open live" action for a published route. | Two explicit actions: **Preview draft** (visual editor/preview session) and **Open live ↗** (only for published routes). Make the public URL a copyable link. | P2 |
| UX-ROUTE-02 | **No duplicate/clone path.** Creating the same page for another locale or a variant means re-entering the path, layout and content by hand. | "Duplicate route → choose locale" that opens a prefilled create editor and validates uniqueness. Do not copy silently. | P2 |
| UX-ROUTE-03 | **Missing-content/problem states are not signposted in the row.** A route that points at a content entry not published in that locale, or a disabled locale, is easy to miss until save fails. | Surface the problem inline (disabled locale, unpublished content, layout missing) with the fix link. Keep save validation as the server authority. | P2 |
| UX-ROUTE-04 | **The content/layout relationships are presented as column values, not links.** Operators must go to another menu to inspect what renders. | Where a published entry/layout is named, make it linkable in a new tab or a side preview; keep the current table compact. | P3 |
| UX-ROUTE-05 | **No "where does this path come from / why 404?" shortcut.** This is the most common operator question about routes and the page offers no query surface for it. | Add a "Check a URL" action (paste a public URL → which route/locale/layout/content, or why 404). This is a natural fit for the command palette and AI explain path later. | P3 |

### Borrow

Next.js separates **redirects** (the URL changes) from **rewrites** (the URL stays the same) and
models both as explicit source → destination rules with permanent/temporary semantics. Noname's
routes are page definitions rather than proxy rules, but the operator vocabulary is the same:
distinguish "this URL renders this page" from "this URL redirects elsewhere", and show the matched
result. ([Next.js redirects](https://nextjs.org/docs/app/api-reference/config/next-config-js/redirects),
[Next.js rewrites](https://nextjs.org/docs/app/api-reference/config/next-config-js/rewrites))

Strapi's content manager puts search/filter/sort in a stable toolbar and opens the edit view away
from the list; Routes is already aligned. The addition is the result-state view, not another
layout. ([Strapi Content Manager](https://docs.strapi.io/cms/features/content-manager))

### AI-native

"Create a route from existing content" can propose path/locale/layout/content from the content
type and the site's languages, then open the normal route editor. "Why is `/foo` 404?" is a
read-only explanation with route/locale/layout evidence. Neither should create or publish
automatically.

## 3. Content (`/admin/content`)

The accepted 2026-12-16 design (D1–D4) is implemented at the master-list level: server-side
querying, the content-type filter, dedicated editor, URL state and unsaved-change guard. The
recommendation is to finish the edges, not redo the model.

### Keep

- The one master list with content type as a filter.
- Server-side search/filter/sort and cursor paging; no browser-side full dataset.
- Dedicated editor; browser Back and unsaved-change guard.
- The schema-derived field editors and publish gates.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-CONTENT-01 | **Unvisited folder labels fall back to the raw collection id.** The list only learns labels from the folder picker's visited pages; an unvisited folder renders as its id. | Resolve a human label for every row in the list read (server-provided display label), or render "Unknown folder" with no id. Never show an id as a folder name. | P2 |
| UX-CONTENT-02 | **No entry history/restore surface is present** even though workflows have version history and Strapi ships Content History for comparable edits. Accidental edits are only recoverable outside the UI. | Add a side-panel "History" for the draft (who, when, what changed), with restore-as-draft if the server already keeps revisions; if it does not, make that a named server item. This requires reopening D6's "no new author/editor attribution" line (R3 in the research index); do not slip attribution in without that decision. | P2 |
| UX-CONTENT-03 | **No preview of the content in its page context.** Operators see the form, not the page; the accepted Routes preview is separate. | "Preview in site" for an entry with a published route; if there is no route, say so. Reuse the preview session, not the visual editor for simple content. | P2 |
| UX-CONTENT-04 | **No AI assistance at the point of writing.** Forms and Workflows have assisted authoring; Content has none, although translation/alt-text/summary are obvious low-risk drafts. | A single "AI" menu in the editor: draft/rewrite selected text, propose alt text, translate a locale (draft only). Every action creates/updates the draft and stays reviewable. | P3 |
| UX-CONTENT-05 | **Locale coverage is not visible in the list or detail header.** An editor cannot see at a glance which locales have a published version of an entry. | Show locale coverage in the detail header first; only add it to the table when it helps scan. Do not make the table a union of every schema field, and do not add author/editor attribution (accepted D6 excludes it). | P3 |

**Scope note.** Accepted content-review D6 excludes new author/editor attribution. UX-CONTENT-02's
History/restore recommendation is the only content change here that deliberately reopens that
boundary (R3); UX-CONTENT-05 does not add attribution. The rest of this section keeps D1–D6.

### Borrow

Strapi's Draft & Publish shows the status in the list and a read-only Published tab next to the
Draft editor, plus bulk publish with a per-entry validation result. Noname's revision-pinned
publish is stronger on contract; the UI lesson is the **draft/published distinction and the
affected-entry preview**. ([Strapi Draft & Publish](https://docs.strapi.io/cms/features/draft-and-publish))
Strapi also shows a **Published (modified)** status and an explicit "fill in from another locale"
action. Those two ideas map directly to Noname's locale coverage and translation work.
([Strapi i18n](https://docs.strapi.io/cms/features/internationalization))

### AI-native

AI should be a small editor action, not a new content type. Translate into an existing locale
with a visible source locale and a warning before overwriting manual edits (Strapi's warning is a
good precedent). Generate alt text from the image, with an explicit "insert into draft" button.
Never publish AI text automatically.

## 4. Forms (`/admin/forms`)

### Keep

The field contract, publish pinning, logic editor, submission bulk actions, exports, share links/QR
and the AI `describe → proposal diff → apply as draft` path. The AI authoring copy already
says "review it in the normal editor"; that is the right model.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-FORM-01 | **There is no draft preview or test submission.** The share/QR view explicitly says a draft has no share link; the only way to see the form is to publish it. Editing a form should not force a publication to find out how it looks or behaves. | Add **Preview** for the draft: renders the same public form component in a sandboxed view, with the draft revision, and a test-submission path that is clearly labelled and does not create a real submission. Cover logic/steps and mobile. | P1 |
| UX-FORM-02 | **Views are component state, not URLs.** `list`, `edit`, `logic`, `submissions`, `share`, `ai` are set in React only. Browser Back exits the panel, a refresh returns to the list, and a deep link to a submission view is impossible. | Give durable views URLs (`/admin/forms/:id/submissions`, `.../logic`, etc.) and keep the selected form in the URL. The builder/AI view can share a route but must preserve Back. | P2 |
| UX-FORM-03 | **Submissions are a table, not an outcome view.** There is no summary of completion, drop-off or per-question distribution. The analysis work is on the operator. | Add a **Summary** tab alongside Responses, modelled on Formbricks: headline impressions/starts/completed/drop-offs/time to complete and per-question cards. Only show metrics the capture data supports; partial capture semantics must be explicit. | P2 |
| UX-FORM-04 | **The form list has no search/status filter** despite a growing set of forms; list actions are per row. | Search by title/slug and filter by status (draft/published/closed/archived); keep the table simple. Do not add a permanent create form card if the "New form" action is clear. | P3 |
| UX-FORM-05 | **Copy can be more direct.** "Rev" is a developer abbreviation; the share area is good, but the list does not show response count or last response, which is why most operators open it. | Use "Published revision 4" (not "Rev") in the list/detail; add response count/last response when available. | P3 |

### Borrow

Formbricks opens results with a **Summary** tab (headline figures plus one card per question,
with different presentations by question type) and a **Responses** tab (one row per submission,
date/person/status/answers). The two-tab split answers "is the form working?" before "show me one
answer". Its export modal is a single consistent settings dialog. ([Formbricks results](https://formbricks.com/docs/surveys/analysis/reading-results),
[Formbricks exports](https://formbricks.com/docs/surveys/analysis/export-responses))

For preview-before-publish, the comparable editors generally keep a draft preview separate from
distribution. Noname's own Routes preview is the internal precedent: a draft can be previewed
without being published.

### AI-native

"Describe it" is the right entry. Extend it with **summarize responses** and **find what people
struggle with** only if the data is complete and the answer cites the question/response counts.
Never let the summary imply statistical significance the data cannot support. "Rewrite this
question" should produce a draft diff, not a direct write.

## 5. Workflows (`/admin/workflows`, `/admin/workflows/:id`)

### Keep

The accepted U1/L1/G1/E1/V1/C1 package and S1 save/publish model: one workflow item per name,
working draft, immutable published versions, canvas default, history, generated tab, AI proposal.
Do not reopen these.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-FLOW-01 | **The list tabs are not URL state.** `My workflows / Generated / Run history` switch via local state; a shared link to runs or generated workflows lands on "My workflows". | Put the active tab in the URL (`?tab=runs`), preserve search/filter/page in the query, and keep browser Back inside the workflow list. | P2 |
| UX-FLOW-02 | **Run history is not failure-first or triage-oriented.** It is a tab inside the workflows page; failed/waiting runs are not the default or a visible attention filter. | Add status/date/workflow filters and a "Needs attention" preset for failed + waiting; show failure reason inline. The dashboard's backlog count should link here with that preset. n8n and Temporal both offer a run/execution list separate from the definition. | P2 |
| UX-FLOW-03 | **"Why did this run fail/wait?" requires reading raw events.** The timeline is good, but there is no summarized explanation with the failing step and next action. | Add a concise failure summary at the top of the run detail: which step failed/waiting, error, whether a retry is safe, link to the child run. This is a deterministic template first; AI explanation can be an optional enhancement. | P2 |
| UX-FLOW-04 | **No direct "retry failed runs" or bulk safe re-run action is visible in the list.** (Run-specific actions may exist in the detail; verify before adding.) | If the backend supports idempotent retry, make "Retry failed step" a primary action on a failed run and offer bulk retry only with a clear duplicate/idempotency story. | P2 |
| UX-FLOW-05 | **The AI affordance is present but not part of the failure loop.** | Put "Explain failure" and "Propose a fix as a draft" in the run detail; keep Save draft/Publish separate. Do not auto-publish. | P3 |

### Borrow

n8n maintains **two execution lists**: all executions and a workflow's executions, with filters
for status, workflow, start time and custom data, and "Debug in editor" for a failed run. Temporal
Web's main page is a table of all workflow executions filterable by status/id/type/time. Noname's
one Runs tab should become the equivalent. ([n8n executions](https://docs.n8n.io/build/understand-workflows/understand-executions/view-all-executions),
[Temporal Web UI](https://docs.temporal.io/web-ui))

### AI-native

The Workflows AI panel already exists. The missing AI-native step is **run explanation in context**
(read-only), followed by "propose a fix" that yields an editable draft. The model must not retry,
publish or resolve a waiting run.

## 6. Layouts (`/admin/layout`, `/admin/layout/:templateName`)

### Current state — the largest content-surface mismatch

The tenant-facing detail is a raw JSON form:

- `specJson` is a 24-row monospace `<textarea>` (`LayoutEntryAdmin.tsx:586-593`).
- `contentRef` is a free-text input with the placeholder `product:uuid or page:uuid — CMS merge on
  storefront` (`labels.ts:1552-1554`), and a hint about login/admin specs.
- The "New layout" create flow navigates to the same detail route (`LayoutEntryAdmin.tsx:334-336`).
- The visual editor exists (`EditorCanvas`, `VisualEditorShell`, `?edit=true` in the storefront
  preview context) but the Layouts view does not expose it as the primary action. Routes' Preview
  is the only obvious bridge.
- The list/search/filter and create form are reasonable; the detail is a developer tool shown to a
  tenant role.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-LAYOUT-01 | **Raw JSON is the tenant-facing editor.** It requires knowing the spec schema, exact JSON and the catalog vocabulary; one syntax error blocks the task. The visual editor is not the default. | Make **Open visual editor** the primary action on a layout row/detail and on the create-success path. Keep JSON in a collapsed **Advanced** section for platform/developer use, read-only by default. A tenant admin should never be required to author JSON. | P1 |
| UX-LAYOUT-02 | **`contentRef` exposes an internal type:id contract.** `product:uuid` is not an operator concept. The id is also hard to obtain. | Replace with a searchable **Content entry** picker (type + human label) with a "None" option; show the readable entry and type. If a layout is storefront-only, say that in normal words, not "specs usually leave this empty". | P1 |
| UX-LAYOUT-03 | **No preview, usage or impact.** There is no thumbnail, no "used by N routes", and no pre-publish affected routes view; publish copy says the site and login will use the new spec. | Add a thumbnail/last-published preview; a "Used by" link to routes; publish confirmation listing affected routes/users; and a **Preview** action. | P2 |
| UX-LAYOUT-04 | **`segment` is jargon** ("variant selector", audience binding) and the create form asks for it before the operator can see a layout. | In primary UI, call it a **variant** with an example ("VIP audience"); default to `default`; reveal the raw segment only in Advanced/route detail. | P2 |
| UX-LAYOUT-05 | **The list does not explain the visual editor entry.** The only route preview lives under Routes; operators may not discover the editor at all. | Put a persistent "Edit in visual editor" action and a one-line explanation in the list header. | P2 |

### Borrow

WordPress's Site Editor presents templates as a browsable list with previews and opens the selected
template in the block editor; the template list is the mental model, not JSON. GrapesJS has a Pages
module with a page manager and a visual editor; Puck's core is a JSON data model edited through a
visual editor and rendered with `<Render>`. All three separate the authored data from the visual
authoring surface. ([WordPress Site Editor](https://wordpress.org/documentation/article/site-editor),
[GrapesJS Pages](https://grapesjs.com/docs/modules/Pages.html),
[Puck docs](https://puckeditor.com/docs), [Puck save/render](https://puckeditor.com/docs/editor/data-and-rendering/save-and-render-pages))

### AI-native

"Create a variant from this layout" / "Adjust this section" should produce an editable draft in
the visual editor, with a diff/preview and a human publish. The raw JSON route may remain a
power-user Advanced view; it is not the place to add AI.

## 7. Orders (`/admin/orders`, `/admin/orders/:orderId`)

### Keep

The server-authoritative detail, revision checks (`expectedRevision`), filters (search/status/
currency/dates), pagination and the explicit cancel/fulfill/refund forms. The commerce extension
owns the surface; the UX is generic enough to move into the shared patterns.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-ORDER-01 | **Cancel, fulfill and refund use the browser `window.confirm()`.** The label is generic; the amount, currency, line items and irreversibility are not in the confirmation. A platform dialog can be blocked or look unlike the rest of the product. | Use one consequence dialog component: state the exact action and amount/currency, item(s), whether it is irreversible, and the next status. Put Cancel/Confirm in the standard positions; require a reason where the server requires it. The Medusa cancel precedent explicitly warns that cancellation is irreversible. | P1 |
| UX-ORDER-02 | **Order detail is inline React state with no order URL.** Selecting a row is not linkable/shareable, refresh returns to the list, and the seeded `/admin/orders/:orderId` route renders the same list/detail without a selected order. | Make order id a route param; selecting a row navigates to `/admin/orders/:orderId`; preserve filters in the back link. Use the detail route for deep links and notifications. | P2 |
| UX-ORDER-03 | **Provider/payment references and missing names are shown raw.** `paymentRef` is rendered; detail falls back to `selected.id` when `orderRef` is absent. | Show a human order reference first; move provider ids/payment references into a Details/Technical section. Do not use the internal id as the title fallback. | P2 |
| UX-ORDER-04 | **No activity timeline.** The detail is current state plus line items; there is no "what happened when" (payment, fulfillment, refunds, edits). | Add an Activity timeline (newest first) with actor, action, amount and link to the audit row; mirror Medusa's Activity section. | P2 |
| UX-ORDER-05 | **No "next step" banner.** A paid, unfulfilled order and a fulfilled, refundable order look similar. | Add a one-line next-step prompt based on state: "Paid — ready to fulfill" with the primary action, or "No action needed". | P2 |
| UX-ORDER-06 | **Filters require an explicit Apply; there is no URL/filter persistence.** Refresh loses the filter; a shared order link cannot carry the filter. | Put filters in the URL like Content; debounce/search on Enter; keep Clear. | P3 |

### Borrow

Medusa's order detail page is split into Summary (items/totals and immediate actions), Customer,
Activity, Payments, Unfulfilled items and each Fulfillment, with raw JSON behind a toggle. It also
shows the "Not allocated" badge next to items that need action, and warns that cancelling is
irreversible. Noname does not need every section, but the **next action + timeline + separated
technical data** are the transferable parts. ([Medusa order details](https://docs.medusajs.com/user-guide/orders/manage),
[Medusa Orders](https://docs.medusajs.com/user-guide/orders))

### AI-native

"Draft a customer update" produces text for review, not a send. "Explain this order's state"
answers from status/payment/fulfillment/activity and cites those fields. Money-changing actions
remain fully manual.

## 8. Visual editor and its entry points

### Keep

The editor's own shell and save/publish chrome. It is not an admin panel and should not receive the
admin top bar.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-EDITOR-01 | **Editor entry points are inconsistent.** Routes' Preview opens the editor with the route's draft; Layouts does not offer an explicit editor entry; the editor's `?edit=true` URL is not visible in the admin's copy. | One consistent vocabulary: **Edit layout** from Layouts, **Preview route** from Routes, both using the editor. Do not make operators learn `?edit=true` or the JSON spec to find it. | P2 |
| UX-EDITOR-02 | **Editor is outside any global search/command/AI entry.** | Keep the editor chrome local, but allow the top-bar palette to open "this route's editor" with context; the AI entry inside the editor should be scoped to the selected block/route. | P3 |

### Borrow

GrapesJS's Pages module and Puck's onPublish/render split both keep the authored JSON as the data
and the visual editor as the human surface. The editor is the product; the JSON is an implementation
artifact. The admin should not make an operator choose the implementation artifact by default.

## 9. Recommended order of work in this area

1. **Layouts** visual editor default; content picker; Advanced JSON.
2. **Forms** draft preview/test before publish; URL views; Summary tab.
3. **Orders** consequence dialogs; order detail URL; activity timeline.
4. **Workflows** URL tabs and failure-first runs.
5. **Routes** Preview draft vs Open live, duplicate; Content remaining edges.
6. **Dashboard** remove notification block after the shell inbox; humanize activity.

## 10. Sources

- [Strapi Content Manager](https://docs.strapi.io/cms/features/content-manager),
  [Draft & Publish](https://docs.strapi.io/cms/features/draft-and-publish),
  [Internationalization](https://docs.strapi.io/cms/features/internationalization)
- [Formbricks results](https://formbricks.com/docs/surveys/analysis/reading-results),
  [Formbricks export](https://formbricks.com/docs/surveys/analysis/export-responses)
- [Medusa Orders](https://docs.medusajs.com/user-guide/orders),
  [Medusa order details](https://docs.medusajs.com/user-guide/orders/manage)
- [n8n executions](https://docs.n8n.io/build/understand-workflows/understand-executions/view-all-executions),
  [Temporal Web UI](https://docs.temporal.io/web-ui)
- [WordPress Site Editor](https://wordpress.org/documentation/article/site-editor),
  [GrapesJS Pages](https://grapesjs.com/docs/modules/Pages.html),
  [Puck docs](https://puckeditor.com/docs)
- [Next.js redirects](https://nextjs.org/docs/app/api-reference/config/next-config-js/redirects),
  [rewrites](https://nextjs.org/docs/app/api-reference/config/next-config-js/rewrites)

Repo evidence: `packages/client/src/admin/components/shell/AdminHome.tsx`,
`shell/AdminShell.tsx`, `pages/PageEntryAdmin.tsx`, `content/*`,
`forms/FormsAdmin.tsx`, `workflows/WorkflowsAdmin.tsx`,
`layout/LayoutEntryAdmin.tsx`, `packages/extensions/src/commerce/orders-admin.tsx`,
`packages/layout-defaults/src/labels.ts`, `packages/seeding/src/profiles/platform/admin-registry-seed-data.ts`.
