# L17 — the B3 residual: submissions search, bulk ops, retention/quota panel, §5.3 close page, `embed.js`

**Date:** 2026-12-05 · **Lane:** L17 `forms-ops-residual` · **Base:** `b943fae9` · **Branch:** `lane/L17` ·
**Workstream:** B3 (RFC-FORM-003b distribution & ops) — the residual register in
[L13-FORMS-DISTRIBUTION §8](L13-FORMS-DISTRIBUTION.md) minus the items that belong to the edge or to settings.
**Status:** **DELIVERED** — all five items shipped, scoped gates green, parent-failing tests named in §4, review
responses in §9, residuals with owners in §8.
**Contract:** [AGENT-OPERATING-CONTRACT](../AGENT-OPERATING-CONTRACT.md) · **Plan:** [LANE-PLAN](../2026-12-04/LANE-PLAN.md) ·
**RFC:** [RFC-FORM-003](../2026-11-23/RFC-FORM-003-FIELDS-CAPTURE-OPS.md) §5.1, §5.3, §6 · **Backlog:** B3

This is the decision record for the five residual items. It names the mechanism of each defect, the options that
lost (with the OSS precedent that makes the choice evidence rather than preference), the exact wiring the integration
needs, and the walk that verifies it.

---

## 1. Root cause, per item

### 1.1 The submissions list had flags, not filters

**Mechanism.** `GET /api/forms/:formId/submissions` parsed `status`, `before` and `limit`
(`http/routes.ts`), and the repository applied those three predicates in SQL (`adapters/postgres.ts`). There was no
way to ask "the responses that mention Ada" or "November", so an operator with 10k rows scrolled and copied. The
export had grown a date window and status presets (L13); the list had not.

**Why it existed.** RFC-FORM-001 shipped the list as "the rows, newest first, keyset-paged". RFC-FORM-003 §6 names
"filter + search: status, date range, ending, any field" as ops work scheduled after distribution — and the six-month
gap between the two RFCs is where the list stayed a page rather than a query surface.

**Why this shape fixes it.** The filter is **part of the query**: `q` becomes one bounded `LIKE` per term against
`jsonb_each_text(data)` (values, not the JSON text — searching `email` must not match every row of a form that has an
email question), `after` is an inclusive `created_at` bound and `before` an exclusive one. Filtering after the read
would return a short page for a reason nobody can see, which is why the adapter test asserts the SQL text and its
bound parameters rather than the page.

### 1.2 Nothing could act on more than one row

**Mechanism.** The only submission mutations were `DELETE /api/forms/submissions/:submissionId` (one row, soft
delete) and the settlement webhook. A bot wave of 40 rows meant 40 clicks; "mark these 20 as spam" was not
expressible, and the operator's only bulk tool was SQL.

**Why it existed.** RFC-FORM-003 §6 lists "bulk operations: select → mark spam / delete / add tag" as one day of
work behind the detail view that was never built. The single-row route was the whole surface.

**Why this shape fixes it.** One route (`POST /:formId/submissions/bulk`) with a named action over a bounded
selection, because the three actions share every guard: the permission, the org, the form in the path, the batch
bound and the per-id check. The **authorization is per id** — the row must belong to this tenant *and* this form —
and a refusal is returned with its reason, so a partial batch is never silent. Each changed submission gets one
audit row: the trail answers "who marked this row spam", not "somebody clicked a button".

### 1.3 Retention and storage were invisible until the bill

**Mechanism.** B2 built the capability (`forms.upload.usage`: bytes, cap, files) and the purge
(`retentionUntil < now()`), and stamped every submission with a 365-day window from a service constructor
(`submissions.service.ts`). Nothing in the admin showed either, and no form could declare its own window: retention
was a deployment constant, so "keep this form's responses 30 days" was a code change.

**Why it existed.** The quota was built where it is *enforced* (the upload ticket's mint refuses past the cap) rather
than where it is *read*; and retention was a platform default because RFC-FORM-001 §4's purge did not need a
per-form value to exist. RFC-FORM-003 §5.2 rule 4 ("a shorter retention window by default — 30 for partials, 365 for
completed") is the sentence that makes it an operator setting.

**Why this shape fixes it.** `settings.retentionDays` is a **form setting**, frozen with the published revision and
stamped onto `retentionUntil` once, at submit time — so changing it can never shorten a promise already made to a
respondent, and the purge keeps reading one column. The panel shows the tenant's stored bytes against the cap
(`forms.upload.usage`), the form's live/archived row counts, the oldest row, the next instant the sweep could remove
a row, and the declared window with the one action the settings allow (edit it, publish to apply).

### 1.4 An archived form was answered as a 404

**Mechanism.** `submissions.render` called `forms.resolvePublished`, which filters `status === 'published'`
(`service.ts`). An **archived** form — RFC §5.3's "manual pause … submissions preserved" — therefore resolved to
`null` and the visitor got `NotFoundError` (404), the same answer as a slug that never existed. The configured
`closedMessage` was unreachable for a paused form, and a never-published **draft** was also a 404 instead of the
conflict it is.

**Why it existed.** The render path was written when the only closed state was `closeAfter` (a response cap on a
live form). "Archived" was a storage status the share panel refused by name (410 `FORM_ARCHIVED`, L13) but the
public render never learned about — two surfaces disagreeing about what an archived form is.

**Why this shape fixes it.** The row's status decides the answer, in one resolver: archived → the closed page with
the operator's message and `reason: "archived"` (410 semantics, not a 404); draft → 409 `FORM_NOT_PUBLISHED`; unknown
→ 404; published → the frozen revision, then closed if either §5.3 condition holds (`closeAt` passed, or `closeAfter`
reached), with `reason: "closeAfter"`. The message comes from the **frozen revision** the respondent would have seen,
never from a later draft edit — the same rule every other setting follows. `submit` and `savePartial` answer 410 for an
archived form and the closed message for a cap/date close, for the same reason: the form exists and its rows are
kept. The operator-facing half — the message, the cap and the date — is authored in the form editor, because
"operator-facing settings" was the missing half of §5.3 (round 2; the password gate is residual §8).

### 1.5 The embed was a snippet, not a script

**Mechanism.** Distribution shipped an `<iframe>` **and** its `noname.form.redirect` receiver as a pasteable
two-element snippet (`http/snippets.ts`). The RFC's embed is one line — `<script src="…/embed.js"
data-form="slug">` — and the popup entry was a `window.open` button with no trigger, no dismissal and no global
behaviour.

**Why it existed.** The lane that built distribution could own `packages/client/**` but not the worker, and the
script has to be **served** at the origin root to be pasteable; a snippet needs no server route. So the markup was
delivered and the script was deferred as "edge/static artefact".

**Why this shape fixes it.** `packages/client/public/embed.js` is the script, written against a fake DOM by
`embed-script.test.ts` **running the shipped file** (not a copy of its logic), so the artefact and the test cannot
drift. It injects the same iframe (same attributes, same referrer policy), ships the same receiver (source, origin
and absolute-URL checks), and adds the popup triggers (`popup|auto|exit`) with session dismissal. Serving it at
`/embed.js` is the one thing this lane must not do — see §5.2 for the exact edge diff.

---

## 2. Decisions

| # | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| D1 | Where the search term matches | (a) `data::text ILIKE`; (b) `jsonb_each_text(data)` values only; (c) per-field `data->>'key'` for the form's identifying fields. OSS: Postgres full-text/GIN is the documented path; Jotform's table search is over cell values; Airtable's search matches cell values, not field names. | **(b)** | (a) matches the **keys**: searching "email" returns every row of a form with an email question, which reads as "nothing filtered" and loses the operator's trust. (c) needs a per-form field list and misses every other answer. (b) is one predicate for any form and is what a cell-value search means. No index exists yet — recorded as the ops handoff in §5.3. | Swap the clause for `data::text`; the API does not change. |
| D2 | How multi-word input is interpreted | (a) one phrase pattern; (b) AND of terms; (c) OR of terms. OSS: GitHub issue search ANDs terms; Linear's search ANDs; Datasette's `?_search=` ANDs. | **(b)** | "Ada Lovelace" as one pattern finds nothing when the first and last name live in different answers; OR returns rows the operator did not ask for. AND is what a search box promises, and the term cap keeps the SQL fragment fixed-size. | Join the terms with spaces before the query (one pattern). |
| D3 | What "archive" and "delete" mean for a submission | (a) one soft-delete action with two names; (b) archive = soft delete (kept, files preserved), delete = row + files removed now; (c) a new `archived` lifecycle status. OSS: Jotform has Trash then Delete Permanently; Formstack has Archive and Delete; Gmail's archive vs delete is the model users know. | **(b)** | The two actions differ in exactly the way an operator cares about: archive is reversible within the retention window (the tombstone grace already exists), delete is the GDPR action the RFC's acceptance list names ("delete one person's data and prove the purge removed both"). (c) adds a lifecycle value the RFC never names and would ripple through counts, exports and audit for no product gain. | Re-point both actions at `softDelete`; the route and UI stay. |
| D4 | What a bulk call refuses per row | (a) act on everything selected; (b) skip deleted rows only; (c) skip deleted rows **and** refuse to relabel a paid/awaiting-payment row spam. OSS: Stripe refuses some bulk refunds per object with a per-object reason; Jotform's bulk actions skip trashed rows silently. | **(c)** | A paid submission is money: relabelling it spam removes it from the revenue view and the "responses" export while the payment still exists. The skip reason is returned, because a count the operator cannot reconcile is worse than a refusal. | Drop the paid-row guard in `bulkRefusal` and the adapter's status clause. |
| D5 | Where a bulk operation's audit row comes from | (a) no audit; (b) one event on the bus; (c) one evidence `audit()` row per changed submission through an optional sink. OSS: Stripe's dashboard records per-object actions; Kubernetes audit logs are per-request-per-resource. | **(c)** | The question later is "who marked this row spam", per row — a bus event is analytics, not a trail. The sink is optional and structural (the same seam `capabilities/audit.ts` uses); when unwired the response reports `audited: 0` instead of claiming a trail it does not have. | Pass no `audit`; the operation still runs and says so. |
| D6 | Where the retention window lives | (a) a deployment constant; (b) a new `form_retention` table; (c) `settings.retentionDays`, frozen with the revision. OSS: Salesforce's field-history retention is per object; Airtable's trash retention is per workspace plan; Typeform's response retention is per account. | **(c)** | The RFC makes retention an operator-facing form setting (§5.2 rule 4), the settings object is already the frozen home of `closeAfter`/`closedMessage`, and freezing it makes "changing retention cannot shorten an existing row's promise" automatic. (b) is a migration this lane must not write and a second place to look. | Ignore the setting (the deployment default applies again); the column is unchanged. |
| D7 | How the panel gets its storage figure | (a) a new admin route over the upload tickets; (b) the existing `forms.upload.usage` capability; (c) a reports dataset. OSS: S3 console shows bucket usage next to the quota; Stripe shows usage against a plan limit in-product. | **(b)** | The capability exists (B2), is permission-gated (`CONTENT_DRAFT_WRITE`) and is the same number the mint refuses on — a second route would be a second sum that can disagree with the limit. The client reuses `postCapability`, so the `/api/` path-literal ratchet does not move. | Call the repository directly from a route; the capability stays for MCP. |
| D8 | Whether archived/capped/draft are three answers | (a) one 404 for all "not renderable"; (b) closed page for both archived and capped, 409 for a draft; (c) 410 HTTP for archived on the capability. OSS: HTTP 410 Gone exists for "existed, no longer available" (RFC 9110 §15.5.11); GitHub serves a 410 page for a deleted gist; Rails' `head :gone`. | **(b)** | The capability answers JSON that the SPA turns into a page: a 410 status would make the client throw and lose the operator's message, so the 410 lives in the payload (`closed.reason: "archived"`) and the page. The draft case is a conflict (the resource exists, it is not live), which is the distinction an operator who shared too early needs. | Return `closed` for drafts too; the tests pin the 409. |
| D9 | Where the retention/next-purge figures are computed | (a) the service, over the page's rows; (b) one aggregate in the adapter, returned with the page; (c) a separate request. OSS: admin dashboards compute "next cleanup" from a scheduled query, not from the visible page. | **(b)** | The page's rows are filtered; "how many rows does this form hold" and "when does the sweep start" are whole-form facts, and a second request is a second chance for the panel and the list to disagree. The tombstone grace stays in the adapter, where the sweep's constant already lives. | Drop the field from the page; the panel renders dashes. |
| D10 | How `embed.js` is tested | (a) a TS twin of its logic; (b) a headless browser; (c) evaluating the shipped file in a fake DOM. OSS: Stripe's `stripe.js` is a built artefact tested by its own harness; most embed scripts are smoke-tested with jsdom. | **(c)** | (a) tests a copy that can pass while the shipped file does nothing — the exact drift this repo's tests exist to prevent. (b) is the coordinator's live walk, not a lane gate. (c) needs ~120 lines of fake DOM and runs the real file; the repo has no jsdom dependency. | Install jsdom and swap the harness; the assertions stay. |
| D11 | What "delete" and "archive" mean, per surface | (a) one tombstone under two names (the pre-review state: bulk archive kept bytes, the per-row delete purged them for the same status); (b) archive = tombstone that keeps bytes, delete = row + bytes gone now, on **both** surfaces. OSS: Jotform's Trash vs Delete Permanently; Gmail's archive vs delete. | **(b)** | Two surfaces disagreeing about one word is how an operator loses files they meant to keep. The single-row `DELETE` is now a hard delete + purge (the verb's meaning), the row action in the admin is **Archive** (the bulk action), and the service's ambiguous `softDelete` is gone: one implementation of "delete" (`removeSubmission`) and one of "archive" (the tombstone). | Point the row action back at `DELETE`; the label and the bytes then disagree again. |
| D12 | Can a paid row be deleted from a checkbox? | (a) yes, same as any row; (b) no — archive it, and record the decision; (c) yes but behind an explicit force flag. OSS: Stripe refuses partial refunds/deletes per object with a reason; accounting systems keep settled rows. | **(b)** | The bulk surface has no context for a settlement reference (an amount and a currency a refund or an audit may need). "Mark spam" already refused a paid row for the same reason; delete refusing it is the consistent rule, and the refusal names the alternative. A force flag is a settlement-domain decision, not a checkbox (residual §8). | Delete the guard in `bulkRefusal`; the audit row keeps `from`/`permanent`. |
| D13 | How the retention save avoids reverting a concurrent change | (a) send the cached settings map; (b) re-read the form immediately before the write and merge the one key; (c) a settings PATCH on the API. OSS: Kubernetes' read-modify-write with resourceVersion; REST `PATCH` for exactly this. | **(b)** | The settings map replaces wholesale, and the panel's copy can be minutes old: writing it back would revert a setting another tab saved. A re-read is one request and needs no new API shape; (c) is the better long-term shape and is recorded as a residual, because it changes a shared route this lane should not redesign mid-wave. | Skip the re-read; the stale-map bug returns. |
| D14 | What an over-long search does | (a) silently slice to five terms (the pre-review state); (b) refuse the whole query with a named 400. OSS: GitHub's search rejects rather than truncating; Elasticsearch's `max_terms_count` refuses. | **(b)** | Terms are ANDed, so a dropped term returns **more** rows: a silent slice answers a question the operator did not ask. The refusal names the limit and what the terms mean. | Restore the slice; the adapter's own bound keeps the query finite. |
| D15 | When `embed.js` binds its triggers | (a) at script execution (the pre-review state: a `<head>` tag bound nothing, silently); (b) on `DOMContentLoaded` when the document is still loading, immediately otherwise. OSS: every embed loader (Stripe, Typeform, Intercom) defers its DOM work the same way. | **(b)** | The API is registered at once (a page may call `NonameForms.open`), and only the tag's own work waits: buttons exist and `document.body` exists by then. A bootstrap throw is caught and warned — the host page is never broken by a paste error. | Bind immediately; a head tag is inert again. |
| D16 | One read or two for the public render | (a) two list calls (`getBySlugOrId`, then `resolvePublished`); (b) one row read plus one snapshot read of the revision we already have. OSS: Rails' `find_by` + association load, not two `where(slug:)` scans. | **(b)** | `resolvePublished` re-lists the tenant's forms; the row we just resolved already carries `revision`, so the snapshot is one direct read. Same pair of values, half the scans, on every public page view. | Call `resolvePublished` again; correctness unchanged, cost doubled. |

---

## 3. What shipped

### 3.1 Contracts (`packages/contracts/src/forms.ts`)

- `formSubmissionRetentionSchema` (`rows`, `archived`, `oldestAt`, `nextPurgeAt`, `retentionDays`), carried on the
  submissions page — the panel's numbers travel with the rows they describe.
- `BULK_SUBMISSION_MAX` (100), `formSubmissionBulkActionSchema` (`spam|archive|delete`),
  `formSubmissionBulkInputSchema`, `formSubmissionBulkResultSchema` (per-id `changed`/`skipped` with reasons,
  `audited`), and the `bulkSubmissions` route descriptor.
- `settings.retentionDays` (1–3650) and `settings.closeAt` (an ISO instant) in `formSettingsSchema`.
- `renderFormResultSchema`'s closed branch now carries a required `reason` (`closeAfter|archived`).
- `formDistributionSchema.embedScript` — the RFC's one-line embed.

### 3.2 documents (`packages/documents/src/forms.ts`)

- `FormSettings.retentionDays` and `FormSettings.closeAt`; `MAX_RETENTION_DAYS = 3650` (the one exported bound — the
  server route and the admin panel import it; the contract's literal is pinned to it by a route test, because
  `contracts` cannot import `documents`); the authoring rules in `validateFormDefinition` (`retentionDays` a whole
  number in 1…`MAX_RETENTION_DAYS`; `closeAt` a parseable ISO instant — a form that purges its own responses or
  silently never closes is refused where it is authored).

### 3.3 Server (`packages/server/src/domains/forms/**`)

- `search.ts` — `searchTerms` (split, **no silent cap**), `escapeLikeTerm`/`likePattern` (so `%`, `_` and `\` are
  literal), `SEARCH_TERM_MAX`/`SEARCH_TERMS_MAX`.
- `ports.ts` — `SubmissionListFilters.q/after`, `SubmissionRetentionRows`, `SubmissionBulkAction`,
  `SubmissionBulkOutcome`, `FormSubmissionAuditSink`, `markSpam`/`deleteById`/`findByIds`/`retention` on the
  repository, `getBySlugOrId` on the forms service, `bulk` and `remove` on the submissions service.
- `submissions.service.ts` — the list's search/date pass-through (a named 400 above five words or a long term) and
  retention summary; `bulk` (**one** read for the selection, per-id authorization, bounded batch, per-id error
  isolation, one audit row per changed submission, paid rows refused for spam *and* delete); `removeSubmission` as
  the single "delete" used by the route and the bulk action; the three-answer render (`resolveEntry` — one form read,
  the snapshot from the row's revision — `closedPage` with both §5.3 conditions, `archivedPage`); 410 for
  submit/partial on an archived form; `settings.retentionDays` stamped at submit.
- `adapters/postgres.ts` — the `LIKE`-per-term search clause over `jsonb_each_text`, the half-open date bounds, the
  retention aggregate (one grouped read), conditional `markSpam`, `deleteById`, `findByIds` (one `id = ANY(...)` read).
- `service.ts` — `getBySlugOrId` (draft, published and archived rows).
- `http/routes.ts` — `submissionRowWire`/`submissionPageWire` (the DTO's `Date`s → ISO before the contract parse),
  `q`/`after`/`before` on the submissions query, `POST /:formId/submissions/bulk` (the **contract's** input schema,
  response parsed against the contract), `settings.retentionDays` and `settings.closeAt` at the wire,
  `embedScript` in the distribution response.
- `http/snippets.ts` — `embedScriptSnippet` (absolute public origin, escaped slug).
- `distribution.ts` — `FORM_EMBED_SCRIPT_PATH` (one constant for the snippet and the route).
- `routes/forms.ts` — threads an optional `audit` sink into the submissions service.

### 3.4 Client

- `core/components/forms/submission-filter.ts` — the list query, built in one place: `q`, the half-open date window
  (`to` becomes the next day's start), one `before` (the tighter of the window bound and the keyset cursor), and the
  selection helpers.
- `core/components/forms/close-settings.ts` — the closed page's `datetime-local` ↔ ISO conversion and the `closeAfter`
  input parse (the timezone rule lives in one module).
- `core/components/forms/FormRetentionPanel.tsx` — storage against the cap (with percentage), rows/archived, oldest
  row, next purge and its countdown, the declared window with the save action, and "publish to apply". Its bound is
  `@noname/documents`' `MAX_RETENTION_DAYS`, not a literal.
- `core/components/forms/SubmissionBulkBar.tsx` — the three named actions, a confirm on the irreversible one, and
  the server's per-id outcome verbatim.
- `core/actions/forms-admin.ts` — `loadSubmissions` takes the filter; `bulkFormSubmissionsAdmin` (one call, then a
  reload of the same filtered page), `loadFormStorageUsageAdmin`, `saveFormRetentionAdmin` (re-reads the form's
  settings immediately before the write and sets the one key, so a concurrent settings change is not reverted;
  `retentionLoading` gates the button).
- `core/admin-state.ts` — usage/bulk/retention state paths, including `retentionLoading`.
- `admin/components/forms/FormsAdmin.tsx` — the search box + date range applied on submit, the row checkboxes with
  select-all-on-page, the bulk bar, the retention panel, the §5.3 close controls (closed message, response cap,
  close-at picker) in the editor, the row action labelled **Archive** (routed through the bulk action so one word
  means one operation), and the selection cleared only after the call resolves.
- `core/components/FormBlock.tsx` + `core/forms-state.ts` + `core/actions/forms.ts` — the closed page carries its
  reason (`data-close-reason`, present only when the server named one) and renders the server's message.
- `core/forms-api.ts` — `fetchUploadUsage()` through the existing capability transport.
- `core/components/forms/FormSharePanel.tsx` — the embed-script row, with the `data-target`/`data-trigger` hint.
- `packages/client/public/embed.js` — the RFC's one-line embed + popup triggers; binds its triggers on
  `DOMContentLoaded` when parsed in the head, and survives an invalid `data-target` selector.

---

## 4. Tests that fail on `b943fae9` (named)

Verified by checking the base commit out into a scratch worktree, copying **only** the lane's test files into it and
running them there: **56 failed / 153 passed** across 18 files (17 files fail; `embed-script.test.ts` and
`close-settings.test.ts` pass because they exercise files that ship with the test, not a change to the parent).

| Test | Why it fails on the parent |
|---|---|
| `submissions.bulk.test.ts` — all 13 cases (`marks a selection spam…`, `writes one audit row per changed submission…`, `refuses to relabel a paid submission as spam…`, `skips another form's row…`, `skips another tenant's row…`, `archives without deleting the files…`, `deletes permanently: the files go first…`, `refuses to delete a paid submission from a checkbox…`, `keeps the accumulated outcome when one id fails mid-batch`, `reads the whole selection in one query…`, `is idempotent over a duplicated selection…`, `refuses a batch above the ceiling…`, `still performs the writes when no audit sink is wired…`) | there is no `bulk` method |
| `submissions.close.test.ts` — 8 of 10 (`renders the configured closed page for an archived form, never a 404`, `falls back to a closed-page message…`, `serves the message the respondent's revision froze…`, `answers 409 for a form that exists but was never published`, `refuses a submit to an archived form with 410…`, `refuses a partial save to an archived form with the same 410`, `renders the operator's closed page once the instant has passed`, `refuses a submit after the date, with the operator's message`) | archived resolves to `null` → 404; the closed branch has no `reason`; no `closeAt` |
| `submissions.retention.test.ts` — 9 of 11 (`stamps the form's own retention window…`, `reports the retention posture with the page…`, `counts an archived row separately…`, `filters by answer text, matching every term`, `matches an answer value, never a field key`, `applies the date window to the query…`, `refuses a search term longer than the bounded pattern…`, `refuses more than five words…`, `refuses a long term that only appears after the fifth word`) | no `q`/`after`, no `retention` on the page, no per-form window |
| `search.test.ts` — the whole file | `search.ts` does not exist |
| `adapters/postgres.test.ts` — 4 SQL cases (`searches the answer values, one bounded LIKE per term`, `escapes LIKE wildcards…`, `bounds the number of terms…`, `puts the date window in the WHERE clause…`) | the list builds no search or date clause |
| `http/routes.test.ts` — 10 (`accepts the §5.3 close conditions…`, `keeps the wire retention bound in step…`, `passes the search term and the date window through…`, `answers 400 for a malformed date…`, `returns the page's retention posture…`, `runs a bulk operation through one route…`, `refuses an unknown bulk action…`, `deletes a submission permanently…`, `composes share links from the public origin…`, `takes the first value of a multi-hop forwarded header`) | no bulk route, no `remove`, no `embedScript`, no `closeAt`/`retentionDays` at the wire |
| `http/snippets.test.ts` — 2 (`names the tenant's own origin and the form slug…`, `strips a trailing slash and escapes the slug…`) | `embedScriptSnippet` does not exist |
| `partial.test.ts` — `renders closed once the response cap is reached…` | the closed result has no `reason` |
| `service.test.ts` — `finds a form by slug or id whatever its status…` | `getBySlugOrId` does not exist |
| `submissions.service.test.ts` — `deletes permanently and hides from the list` | there is no `remove` (the parent's `softDelete` tombstones) |
| `contracts/src/forms.test.ts` — 6 (`accepts a closed form, with the reason §5.3 distinguishes`, and the five `submissions ops surface` cases) | the contract shapes do not exist / the closed branch has no `reason` |
| `documents/src/forms.test.ts` — `refuses zero days…` | `settings.retentionDays` is not validated (it is not a setting) |
| `submission-filter.test.ts`, `FormRetentionPanel.test.tsx`, `SubmissionBulkBar.test.tsx` (whole files) | the modules do not exist |
| `FormSharePanel.test.tsx` — `renders the server's snippets verbatim…` | the DTO has no `embedScript` |

**The P1-1 projection test is deliberately not in that list.** The parent answered the list with `ok(c, page)` —
unparsed — so a row with `Date`s was serialised to ISO by `JSON.stringify` and the response was fine. The lane's round
1 added the contract parse the contracted-domain rule asks for (`formSubmissionPageSchema.parse(page)`), and *that*
is what turned the mismatch into a 500. The regression was introduced here and fixed here: `submissionRowWire`
projects the row first, the route test renders a page with a real row, and the parent run cannot fail a test for a
parse the parent did not perform. Recorded so the fix's provenance is not misread as "the parent was broken".


Tests that pass on both (they pin behaviour that already worked or is additive): the search term-splitting of a
single term, the default retention fallback, "keeps the stamped date after the setting changes" (vacuously, because
the setting does not exist on the parent), and the escape/attribute cases that pre-date this lane.

---

## 5. Handoff

### 5.1 Wiring request — one line in `bootstrap.ts` (owner: integrator)

The audit row per bulk action needs the evidence chain. `mountFormRoutes` now accepts `audit?: FormSubmissionAuditSink`;
nothing in this lane may edit `bootstrap.ts`, so the composition root needs exactly this, inside the existing
`mountFormRoutes(app, { … })` call (after `capture: { … }`, `bootstrap.ts` ~line 776):

```ts
    // The bulk ops' per-submission audit rows (RFC-FORM-003 §6). Optional in the domain: absent, the response
    // reports `audited: 0` rather than claiming a trail it does not have.
    audit: async (input) => {
      await evidence.service.audit(input);
    },
```

`evidence.service.audit` already satisfies the structural sink (the reports composition passes the same closure at
`bootstrap.ts:813`). Until this lands, `POST /api/forms/:formId/submissions/bulk` still performs every action and
returns `audited: 0` — visible, not silent.

### 5.2 `/embed.js` must be served at the origin root (owner: integrator — workers/edge)

`packages/client/public/embed.js` is served by the **client dev server** (`rspack` `devServer.static.directory`), but
not by the deployed origin: the production client build emits `/_assets/*` into R2 and `packages/workers` serves
`/_assets/*` from there (`routes/static.ts`) while everything else falls through to the SPA shell. The RFC's snippet
points at `/embed.js`, so the edge needs one route.

**Insertion point, by name:** inside the catch-all `routes.get("*", …)` in `packages/workers/src/routes/storefront.ts`,
immediately **after** the guard that returns `c.notFound()` for `/_assets/`, `/api/` and `/health`, and before the
`favicon`/`robots` branch. The handler is in the route, so the binding is `c.env` — the `env` parameter only exists in
file-local helpers such as `serveIndexHtml(env, pathname)`, and a snippet using `env` there would not compile:

```ts
// packages/workers/src/routes/storefront.ts, inside routes.get("*", async (c) => { … })
if (pathname === "/embed.js") {
  const object = await c.env.R2.get("_assets/embed.js");
  if (!object) return c.notFound();
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("Content-Type", "text/javascript; charset=utf-8");
  headers.set("Cache-Control", "public, max-age=300");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(object.body, { headers });
}
```

**The copy step is part of the handoff, and it does not exist today.** The client build has no `public/` copy plugin
(`rspack.config.mjs` has no `CopyRspackPlugin`/`copy` rule), so `packages/client/public/embed.js` never reaches `dist/`
and `_assets/embed.js` would 404 even with the route above. One of:

- extend the R2 deploy (`scripts/deploy/client-r2.ts`, which uploads the client `dist/` to `_assets/`) to also upload
  `packages/client/public/embed.js` as `_assets/embed.js`; or
- add a copy rule to `packages/client/rspack.config.mjs` (`{ from: "public/embed.js", to: "embed.js" }` via
  `CopyRspackPlugin`) so it lands in `dist/` beside the hashed assets.

Until both land, the share panel's "Embed script" snippet is correct but 404s, and the pasteable iframe snippet
(unchanged) is the working embed. The CSP from L13 already allows the form page to be framed by the tenant's own
origin, so the frame itself renders once the script is served.

### 5.3 Search index (owner: integrator — migration lane)

The search is a sequential probe per row of the form's window: the predicate is
`EXISTS (SELECT 1 FROM jsonb_each_text(data) kv(k,v) WHERE v ILIKE '%term%')`, which no B-tree, GIN-on-`data` or
`data::text` trigram index can serve — an index on `(data::text)` would be **unused**, because the predicate reads the
extracted values, not the JSON text. So the index and the predicate have to change **together**, and the change is
therefore a migration plus a one-line adapter edit, in one ordered handoff:

1. **Migration:** a `STORED` generated column over the same values the predicate reads, plus a trigram index on it
   (`pg_trgm`):

   ```sql
   CREATE EXTENSION IF NOT EXISTS pg_trgm;
   CREATE FUNCTION form_submissions_search_text(data jsonb) RETURNS text
     LANGUAGE sql IMMUTABLE PARALLEL SAFE
     AS $$ SELECT coalesce(string_agg(value, ' '), '') FROM jsonb_each_text(data) $$;
   ALTER TABLE form_submissions
     ADD COLUMN search_text text GENERATED ALWAYS AS (form_submissions_search_text(data)) STORED;
   CREATE INDEX form_submissions_search_text_trgm ON form_submissions USING gin (search_text gin_trgm_ops);
   ```

2. **Adapter:** the clause becomes `search_text ILIKE <pattern> ESCAPE '\'` (same terms, same escaping, same
   `SEARCH_TERMS_MAX`), which the GIN trigram index serves.

Rejected alternatives, stated so they are not re-proposed as free wins:
- **Index `data::text`, keep the predicate**: the index is never read (the planner cannot use a trigram index on an
  expression the predicate does not reference). It would cost a write per row and buy nothing.
- **`to_tsvector` + `@@` full-text**: changes the semantics from substring ("ada" finds "adagio") to word/stem
  matching, so the operator's search would stop matching the way it does today. That is a product change, not an
  index; it would also need a second column and language configuration per tenant.

This lane owns no migration and did not invent one: the ordered pair above is recorded so the next schema round can
land it without a stale index.

### 5.4 Ownership note (paths outside the literal lane list)

- `packages/client/src/admin/components/forms/FormsAdmin.tsx`, `core/actions/forms-admin.ts`, `core/admin-state.ts`
  — the ops surfaces are the deliverable; the list, the bulk bar and the retention panel cannot be wired from
  `core/components/forms/**` alone (the same note L13 made for the same three files).
- `packages/client/src/core/components/FormBlock.tsx`, `core/forms-state.ts`, `core/actions/forms.ts`,
  `core/forms-api.ts` — the closed page's reason and the usage capability call; each is a one-purpose edit in the
  file that owns that concern.
- `packages/documents/src/index.ts` — the documents barrel for `MAX_RETENTION_DAYS` (not the contracts barrel).
- `packages/server/src/routes/forms.ts` — the forms composition (not `bootstrap.ts`): the `audit` option is threaded
  here so the composition root needs one line (§5.1).
- No migration, no `bootstrap.ts`, no contracts barrel, no catalogue, no `deploy/**`, no `workers/**`, no AI.

---

## 6. The live walk (for the coordinator, after merge)

Run against the merged stack, from the tenant origin (the form page's origin for steps 1–2).

1. **Search.** Admin → Forms → the demo form → *Submissions*. Type a word that is in one answer (e.g. a respondent's
   name) → **Apply**: the table shows only that row, the counts above it do **not** change (they are the form's, not
   the filter's). Clear → all rows return. Type a term that is a **field key** (e.g. `email`) → no rows: the search
   matches answers, not field names.
2. **Date window.** Set *From* to a day after the last response → **Apply** → no rows; set the window around a
   response → that response only. From later than To → the panel refuses with "the From date is after the To date",
   no request is made (the table is not emptied).
3. **Bulk.** Select two rows (or select-all) → **Mark spam** → the rows leave an "all" list into `spam`, the bar
   reads `2 marked spam`, the spam badge grows by 2 and the page reloads with the same filter. Select a **paid**
   response → **Mark spam** → it is skipped with "a paid submission is not spam" in the bar and stays `paid`.
4. **Archive vs delete.** Select one row → **Archive**: it disappears from the list and the panel's "rows (+N
   archived)" increments, and its files are **kept** (archive is a tombstone). Select another → **Delete
   permanently**: the confirm appears, accept, the row is gone (hard delete), the "archived" count did not change, and
   a file attached to it is gone too. Select a **paid** response → **Delete permanently** → it is skipped with "a paid
   submission is money — archive it instead" and stays `paid`. The per-row button in the table is **Archive**, not
   Delete: the same action, the same bytes kept.
5. **Retention panel.** The panel shows stored bytes / cap / files and a percentage, rows and archived, the oldest
   response, the next purge with a countdown, and the declared window (or "deployment default"). Set 30 → **Save
   retention** → the copy says "publish the form to apply it"; publish → the panel shows `30 days`. Submit a new
   response → its `retentionUntil` is 30 days out (check the row's next-purge countdown or `GET
   .../submissions` → `retention.nextPurgeAt`). A double click on Save issues **one** write (the button disables while
   the save is in flight), and a setting saved in another tab is not reverted (the action re-reads the form first).
6. **Close page.** Admin → the demo form → *Edit*: set **Closed message**, **Close after N responses** and/or **Close
   at** (the picker is the operator's local time), then **Publish**. Reach the close condition (submit until the cap is
   hit, or wait past the date) → open `/f/<slug>`: the configured message appears with
   `data-close-reason="closeAfter"`, and a submit is refused with the same sentence. Archive the form instead → the
   page shows the message with `data-close-reason="archived"` and **not** a 404; a submit from the previously-open tab
   answers 410 `FORM_ARCHIVED`. A never-published draft's slug answers 409 `FORM_NOT_PUBLISHED`; a made-up slug
   answers 404. A response received before the publish keeps its old window (the setting is frozen with the revision).
7. **Embed script.** Share → copy the **Embed script** line (`<script src="…/embed.js" data-form="…">`). After §5.2
   is served, paste it into a page on the tenant's own origin: the iframe appears where the tag sits; submit with a
   success redirect → the **host** page navigates (the script's receiver), not the frame. `data-target="#slot"` places
   it in the element; `data-target="#bad:selector"` still renders the form (a warning, then the tag's position).
   `data-trigger="popup"` + a `[data-noname-popup]` button opens `?mode=popup`, including when the tag is in `<head>`
   (the binding waits for DOM ready); `data-trigger="auto" data-delay="3000"` opens once, and not again after a reload
   in the same session; `data-trigger="exit"` opens when the pointer leaves through the top of the viewport.

---

## 7. Known limits (what this does not prove)

- **The live walk has not been run by this lane.** It is the coordinator's, after merge; §6 is the script.
- **`/embed.js` is not served by the deployed origin** until §5.2 lands. The script is dev-served and tested; the
  production route is a handoff. Same for the R2 copy of `_assets/embed.js`.
- **The bulk audit rows are not written in a composition without §5.1.** The route answers `audited: 0` and the
  ledger says so; the actions themselves are performed.
- **The search is a sequential scan.** Correct and bounded, not fast at 100k rows; §5.3 is the index.
- **`before` is both the date window's upper bound and the keyset cursor** (one predicate). Paging a filtered list
  therefore moves the bound forward, which is correct for "newest first" but means the original window's upper bound
  is not re-sent — and the keyset tie-break is still `created_at` only, so two rows created in the same microsecond at
  a page boundary can be skipped. Pre-existing; the admin does not page yet. Recorded for the next list round.
- **A renamed slug 404s for an archived form's old URL.** `getBySlugOrId` matches the row's *current* `slug`
  (or id), so a link printed before a rename resolves to nothing — for a live form and an archived one alike. The
  closed page therefore renders for the current slug only. Pre-existing (the slug is the address, not a stable id);
  a slug-history table would be the fix, and it is out of this lane's scope.
- **Archive has no restore action.** It is the tombstone the retention sweep removes after 30 days (the observable
  behaviour on the parent too); "undo archive" would need a status transition this lane does not add.
- **The retention save still sends the whole settings map** (re-read first, but a true `PATCH` on the form route is
  the better shape and changes a shared route — residual §8). A settings value the wire schema refuses (e.g. a
  localized `partialCapture.notice`, which the route types as a string) makes the save 400 — the same constraint the
  editor's Save already has.
- **The client's typecheck needs `packages/browser-sdk/dist/index.d.ts`** in this worktree: the package's own build
  cannot write its `dist` here (the OS denies `tsc`'s writes; `pwsh` can write, so a one-line re-export stub was
  placed at `dist/index.d.ts`). The directory is gitignored and `pnpm -r build` regenerates it at merge.
- **The `FormBlock` closed-page effect is markup only.** The component renders the server's message and the reason
  attribute; the navigation behaviour of a closed page is the server's (`closed` result), covered by the service
  tests.
- **The connection between PowerShell and this worktree is encoding-sensitive.** Two files were double-encoded by a
  `Get-Content | Set-Content` round-trip during formatting and repaired before commit; the repair is not part of the
  product, and the lesson (use the harness writers, not shell round-trips, for UTF-8 source) is recorded here.

---

## 8. Residual register (after this round)

Everything below is **not** delivered, with an owner and a target, so the B3 row can stay honest.

| Residual | Why it is not here | Owner | Target |
|---|---|---|---|
| **Password gate** (§5.3) | A password is a tenant secret plus a challenge UI on the public page: a credential surface (storage, rotation, throttling) that belongs with the tenant/settings domain, not with a form's field settings. The other three conditions (date, cap, pause) are operator settings and are delivered. | settings/tenant + forms | next settings wave |
| **Bulk tag** (RFC §6 "add tag", §12 Q4) | Tags are not a submissions feature: the row has no tag column and the RFC's open question is whether a tag is a submissions label or an audience/contact attribute. Building it here would invent storage the RFC has not decided. | audiences/contacts + forms ops | after §12 Q4 is decided |
| **Force-delete a paid row** | The bulk delete refuses a paid row with a reason (D12); removing a settled reference is a settlement decision (refund, then delete) rather than a checkbox. A `force` flag plus `amountMinor`/`currency` in the audit metadata is the shape when the settlement owner agrees. | commerce + forms ops | with the settlement round |
| **Search index** | Ordered pair (generated column + GIN trigram, then the predicate) in §5.3; needs a migration this lane may not write. | integrator (migration lane) | next schema wave |
| **Settings `PATCH`** | The retention save re-reads before writing (D13), which fixes the revert; a partial-update route is the better API shape and touches a shared form route. | forms + contracts | next contracts round |
| **Keyset tie-break / slug history** | Pre-existing list behaviour, named in §7; neither is touched by this round's surface. | forms ops | next forms wave |

---

## 9. Review responses

### Round 2 — spec/DDD and standards

| Finding | Response |
|---|---|
| **P1 — the list 500s on any form with a submission** (`formSubmissionPageSchema.parse(page)` on a DTO with `Date`s) | The parse is this lane's own addition in round 1 (the contracted-domain rule asks the route to validate its response), and it exposed the Date/ISO mismatch the empty-page fixture could not see: a **regression introduced here**, not a parent defect. Fixed at the boundary: `submissionRowWire`/`submissionPageWire` project `createdAt`/`submittedAt`/`confirmedAt` to ISO and include the payment reference only when the row holds one; the single-row `DELETE` response goes through the same projection. New route test renders a page **with one row** and asserts 200 + ISO `createdAt`. §4 records why that test cannot appear in the parent-failing list. |
| **P1 — §5.3's operator half missing** | Added the editor controls (**Closed message**, **Close after N responses**, **Close at** with an ISO instant + local-time conversion), and the `closeAt` condition enforced by the same rule as the cap (`closedPage`) at render, submit and partial save; tests cover past/future/date-refusal/frozen-revision. The **password gate** is named as a residual with owner and target (§8) — it is a credential surface, not a form setting. |
| **P2 — the search-index handoff indexes `data::text`, which the predicate never reads** | Rewritten (§5.3) as an ordered pair: a `STORED` generated column over the same `jsonb_each_text` values plus a GIN trigram index, **then** the predicate reads that column; `data::text` and `to_tsvector` are stated as rejected with their reasons (unused index / semantics change). |
| **P2 — "Delete" means two different things** | One vocabulary now: **archive** = tombstone, bytes kept (bulk action and the per-row button, which is labelled *Archive* and routed through the bulk action); **delete** = row + bytes gone, used by both `DELETE /submissions/:id` and the bulk action through one implementation (`removeSubmission`). The ambiguous service `softDelete` was removed (D11). |
| **P2 — `bindPopupTriggers` runs before the DOM is there** | The tag-driven bootstrap now runs on `DOMContentLoaded` when `readyState === "loading"` (the API is still registered immediately), wrapped so a paste error cannot break the host page. Tests: a `readyState: "loading"` harness (frame injected only after `DOMContentLoaded`), head-tag popup binding, auto-delay with fake timers, dismissal across a reload, and exit-intent (`clientY === 0` vs `> 0`). |
| **P2 — the route re-declares the bulk schema** | The route imports `formSubmissionBulkInputSchema`; the local copy is gone. |
| **P2 — `MAX_RETENTION_DAYS` hardcoded in contract and panel** | One exported bound (`@noname/documents`), imported by the route and the panel; the contract's literal is pinned to it by a route test (`MAX` accepted, `MAX + 1` refused), because `contracts` cannot import `documents`. |
| **P2 — the retention save reverts a concurrent settings change** | The action re-reads the form immediately before the write and merges only `retentionDays` (D13); the panel's Save disables while the call is in flight (`retentionLoading`), so a double click is one write. A settings `PATCH` is the recorded residual. |
| **P2 — record what is dropped** | Bulk `tag` → residual §8 (RFC §12 Q4 undecided). Terms past the fifth → **refused with a named 400** (D14), and every split term is validated *before* any is dropped (the "five words + one long term" hole has its own test). The N+1 bulk loop → **fixed**, one `findByIds` read for the whole selection (asserted: one call, no `findById`). The selection → cleared **after** the call resolves. |
| **Standards 1 — the `/embed.js` handoff is not compilable and omits the copy** | §5.2 rewritten: the insertion point is inside `routes.get("*")` after the `/_assets`/`/api`/`/health` guard, the binding is `c.env.R2`, and the missing piece is stated — no `public/` copy exists in `rspack.config.mjs`, so the handoff includes the copy (client-r2 upload or a copy plugin), without which `_assets/embed.js` would 404. |
| **Standards 2 — the term cap sliced before the length check** | Fixed as D14 above; the long-term-after-five case is a test. |
| **Standards 3 — two tenant form scans per public render** | `resolveEntry` reads the row once and fetches the frozen revision from the row's own `revision` (D16); no second `resolvePublished` scan. |
| **Standards 4 — an invalid `data-target` throws out of `embed()`** | `querySelector` is wrapped, warns, and falls back to the tag's position; the invalid-selector case is a test. |
| **Standards 5 — auto/exit triggers untested** | Covered (fake timers, dismissal, exit-intent threshold, head-tag deferral). |
| **Standards 6 — the panel's `saving` prop was never supplied** | `retentionLoading` in admin state, threaded through the view; the button disables during the save (one click, one write). |
| **Standards 7 — archive vs per-row delete disagree on files** | D11: archive keeps bytes on both surfaces; delete purges and removes the row on both; the per-row button is Archive. |
| **Standards 8 — a mid-batch purge failure becomes a bare 500** | Each id is isolated: a failure becomes a `skipped` entry with its reason and the batch continues with the accumulated outcome; test with a purge that throws on the second id. |
| **Standards 9 — "Delete permanently" had no money guard** | Paid and awaiting-payment rows are refused for delete with a reason (D12); a force path is a settlement decision and is residual §8. |
| **Standards 10 — the ratchet row was wrong** | Corrected in §4/gates: base `319/195/112` → now `320/197/111` (one new route, two more validated), not "unchanged". |
| **Standards 11 — the close-reason fallback invented `closeAfter`** | The attribute is omitted when the server did not name a reason; the renamed-slug 404 for archived forms is named in §7. |


