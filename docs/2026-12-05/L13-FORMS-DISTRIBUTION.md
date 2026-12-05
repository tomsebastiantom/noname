# L13 — distribution entry points, export presets, and `partial` as a lifecycle status

**Date:** 2026-12-05 · **Lane:** L13 `forms-distribution` · **Base:** `a0a82fce` · **Workstream:** B3
(RFC-FORM-003b distribution & ops)
**Contract:** [AGENT-OPERATING-CONTRACT](../AGENT-OPERATING-CONTRACT.md) · **Plan:** [LANE-PLAN](../2026-12-04/LANE-PLAN.md) ·
**RFC:** [RFC-FORM-003](../2026-11-23/RFC-FORM-003-FIELDS-CAPTURE-OPS.md) §5.1, §5.2, §6 · **Backlog:** B3

This is the decision record for the three B3 deliverables. It names the defect each one closes, the options that were
rejected (with the OSS precedent that made the choice evidence rather than preference), the exact wiring the
integration needs, and the walk that verifies it.

---

## 1. Root cause, per item

### 1.1 There was no distribution surface, only one URL

**Mechanism.** A published form had exactly one address — `layout-defaults`' `form_page` layout at `/f/<slug>` — and
nothing that told an operator what to paste into a site, what to encode into a QR, or how a framed form should behave.
`FormBlock` navigated the current window unconditionally: `window.location.assign(redirectTo)` and
`window.location.assign(payAt)` (`FormBlock.tsx`). In an iframe the first replaces the operator's embedded region with
the tenant's thank-you page, and the second tries to render a checkout page inside a frame — which providers refuse.

**Why it existed.** Distribution was deferred to 003b while 001 shipped "one canonical URL". The RFC's §13 open
question ("iframe or native components?") was answered "iframe" but never implemented, so the second half of the
answer — that an embedded form must not navigate its host — had no code to land in.

**Why this shape fixes it.** The three entry points are the **same route with a presentation mode**
(`/f/<slug>`, `?mode=embed`, `?mode=popup`), resolved by one descriptor the server composes (`distribution.ts`) and
one client model that reads it (`distribution-model.ts`). No second renderer, no second write path: the mode changes
two navigation decisions and nothing else, which is the RFC's program rule 2 ("every entry point posts to the same
`forms.submit`") made literal. The canonical URL is untouched, so every link already printed still resolves to the
same published revision.

### 1.2 The CSV export had one shape and no saved definitions

**Mechanism.** `GET /api/forms/:formId/submissions.csv` called `exportCsv(orgId, formId)`, which read **every
non-deleted row for the form** and emitted every field column plus ending and computed values. There was nowhere to
say "contact fields only, last 30 days": the operator edited the file afterwards, and the only filter was
`?status=` on the *list*, which the export ignored. Worse, the default included `partial` halves and `spam` rows —
half-finished answers and junk in the same file as real responses.

**Why it existed.** RFC-REPORTS-001 shipped the export as "the rows, streamed"; RFC-FORM-003 §6 lists "a saved export
preset per form (columns, filters)" as ops work that was never scheduled. The export's cap rules (truncation is an
error, `form_version` appended) were built for a file nobody could shape.

**Why this shape fixes it.** A preset is a **named (columns, filter) pair stored on the form document**
(`data.exportPresets`), validated by one shared contract (`validateExportPresets`) at the storage gate, resolved
server-side, and applied **in the query** (`exportRows(..., {statuses, from, to})`). The filter runs before the cap,
so the existing "not truncated" promise keeps meaning what it says. Presets live beside the definition rather than in
it, so saving one is not a new form version and a respondent never sees it.

### 1.3 `partial` was a filter value with a writer nobody could see

**Mechanism.** B2 (L5) added the writer — `savePartial`, in-place `complete`, signed resume — so `status='partial'`
rows exist. But the admin's status filter offered only `submitted` and `spam` (`FormsAdmin.tsx`), the query schema
refused `awaiting_payment`/`paid`, and no count existed anywhere: an operator could not see that 40 halves were
waiting, could not filter to them, and could not tell whether a form was "not working" or "not landing". The backlog
row read "a filterable status with no writer"; after B2 the accurate statement was the reverse — a writer with no
lifecycle surface.

**Why it existed.** The status was introduced (RFC-FORM-001 era) as a value the export and the list could filter,
before anything wrote it; the ops half of §6 was never built. B2 wrote rows and did not touch the admin.

**Why this shape fixes it.** One grouped `countByStatus` read per form, returned with the page it belongs to
(`SubmissionCounts`), and the full lifecycle in the filter: `submitted`, `partial`, `awaiting_payment`, `paid`,
`spam`. Counts are for the whole form, never the filtered page — a badge that counts "this page" reads 50 forever,
which is the number the operator is trying to see past. The close rule still counts only completed rows
(`countSubmitted`), so a partial can never close a form.

---

## 2. Decisions

| # | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| D1 | How the embed/popup entries are addressed | (a) second route `/f/<slug>/embed`; (b) query mode `?mode=`; (c) a separate embed service/origin. OSS: Typeform's `form.typeform.com/to/<id>` uses query params for embed chrome; Calendly's embed is an iframe URL with `embed_domain`; Airtable's shared view uses a path suffix. | **(b)** | `/f/<slug>/embed` collides with slug-from-path derivation in `FormBlock` (the last segment *is* the slug) and would need a layout change in `layout-defaults` (not this lane's path). A query key leaves the canonical URL byte-identical and keeps one route registration. (c) is infrastructure for no product gain. | Drop the query handling; the canonical page is unaffected. |
| D2 | What the mode is allowed to change | (a) a chrome/layout variant (hide title, different spacing); (b) navigation only; (c) a second renderer with its own validation. OSS: Typeform's `embed` affects chrome; Fillout's embed is chrome-only; Google Forms' embedded view is the same form, different frame. | **(b)** | The RFC's program rule 2 forbids a second write path, and §5.1's table calls the popup "the same embed with a trigger". Navigation is the only difference that is *behavioural*: a success redirect posts to the parent (`noname.form.redirect`), a payment opens a tab because checkout pages refuse to be framed. Chrome comes for free from the standalone layout. | Delete `distribution-model.ts`'s two functions; `FormBlock` returns to `assign`. |
| D3 | Where share URLs and snippets are composed | (a) the admin component; (b) the server's distribution route; (c) a catalogue prop the operator fills. OSS: Stripe's payment links return copyable snippets server-side; Jotform's "share form" panel is server-rendered. | **(b)** | The snippet is the part a copy-paste mistake breaks (`referrerpolicy`, `title`, `loading`). One composer means the panel, the API and any future SDK cannot disagree; and the absolute URL must come from the request origin, which only the server knows. | Move the template strings into the panel; the DTO keeps the URLs. |
| D4 | Where export presets are stored | (a) a new table (migration); (b) `definition.settings.exportPresets` (frozen into versions); (c) `data.exportPresets` beside the definition. OSS: Airtable saved views live on the base, not in the schema; Jotform's saved reports are per form; Metabase's saved questions are collection objects. | **(c)** | A preset is ops config: freezing it into a version would make a filter change require a republish, and `settings` is exactly the area that *is* frozen. (a) is a migration this wave has no lane for, and the document row already carries per-form config (`slug`, `revision`). `update()` preserves it explicitly, which is the one place it could be lost. | Read the key from `settings` instead; the service API does not change. |
| D5 | What an export includes by default | (a) every non-deleted row (pre-change behaviour); (b) completed rows only, with `statuses` to widen; (c) partials and spam behind a flag. OSS: Typeform's default CSV is "completed responses"; Jotform's tables view hides incomplete by default; Google Forms exports only submitted responses. | **(b)** | A file that mixes 300 abandoned halves and junk rows into "this month's leads" is a data-quality defect the operator cannot see in the CSV. A preset that wants partials says so (`statuses: ["submitted","partial"]`), and the admin filter still lists them. | Pass the old list as `statuses` on the URL; no data is lost. |
| D6 | Contact-only presets and `partial` | (a) filter partials out at export time; (b) refuse the preset that names them. OSS: GDPR "data export" tools separate "marketing contacts" from "raw responses"; HubSpot never exposes partial form fills as contacts. | **(b)** | RFC-FORM-003 §5.2 rule 5: "a partial … is not exportable in the contacts export". Silently dropping half a preset would be a lie about what the file contains; a refusal names the rule. The same check runs in the export path, so a hand-built URL cannot bypass it. | Delete the `CONTACT_EXPORT_STATUSES` check; the preset would then silently include partials. |
| D7 | QR rendering | (a) an external chart/QR service; (b) a dependency (`node-qrcode`, MIT); (c) a local encoder (byte mode, EC L, v1–10). OSS: `node-qrcode` is the common pick; Nayuki's reference implementation is the algorithm everyone copies; ZXing's decoder is the scanner side. | **(c)** | (a) sends every tenant's form URL to a third party and fails offline; (b) needs a dependency, which is an integrator round in this repo (§6 hot files: `package.json`/lockfile), and 250 lines of spec arithmetic is smaller than the coordination. The scope is honest: one mode, one EC level, a named refusal above 271 bytes. | Swap `qr.ts` for `node-qrcode` behind the same `qrSvg(text)` signature. |
| D8 | Iframe embedding vs the edge's CSP | (a) edit `packages/workers/src/csp.ts` to frame `/f/*`; (b) hand off the policy change and ship the origin-side entry points. | **(b)** | The dispatch forbids worker/edge edits, and the policy is a security posture decision (`frame-ancestors 'none'` protects the admin). The lane delivers everything that does not require it and names the exact diff in §5.2. | Apply §5.2 in the edge lane; nothing in `forms` changes. |

---

## 3. What shipped

### 3.1 Distribution (server + contracts)

- `packages/server/src/domains/forms/distribution.ts` — `formEntryPath`, `formQrPath`, `formDistribution`. One path
  per mode; absolute URLs from the request origin; HTML-attribute and JS-string escaping for the snippets; the QR
  route URLs for all three targets.
- `GET /api/forms/:formId/distribution` — `CONTENT_DRAFT_WRITE`; refuses a never-published form with
  **409 `FORM_NOT_PUBLISHED`** (a share link to a draft opens nothing) and resolves the pinned revision through
  `forms.resolvePublished`, the same call `render` uses.
- `GET /api/forms/:formId/distribution/qr.svg?target=canonical|embed|popup` — `image/svg+xml`,
  `Cache-Control: no-store`, `Content-Security-Policy: default-src 'none'`, `nosniff`. It is an image, not JSON: the
  panel and a printed page both use it.
- `packages/contracts/src/forms.ts` — `formDistributionEntrySchema`, `formDistributionSchema`,
  `formSubmissionCountsSchema`, `formSubmissionStatusSchema` (one status enum shared by the row and the counts), the
  two route descriptors and the three preset schemas.

### 3.2 Export presets (documents + contracts + server + client)

- `packages/documents/src/forms.ts` — `FormExportPreset`, `FormExportRange`, `FormExportStatus`,
  `DEFAULT_EXPORT_STATUSES`, `CONTACT_EXPORT_STATUSES`, `CONTACT_FIELD_TYPES`, `MAX_EXPORT_PRESETS`,
  `validateExportPresets`, `exportStatusesOf`. Validation: key shape and uniqueness, name, columns, statuses,
  the contact rule, and a coherent date window (`lastDays` xor `from`/`to`).
- `FormsService.readExportPresets` / `saveExportPresets` — storage-gated, stored at `data.exportPresets`, preserved by
  `update()` (the one path where a definition write could delete them).
- `GET|PUT /api/forms/:formId/export-presets` — list/read, both `CONTENT_DRAFT_WRITE`, the PUT body parsed by the
  contract's own schema.
- `exportCsv(orgId, formId, options)` — resolves `preset`, applies `columns` (`all` | `contact`), `statuses`, and the
  window (`from`/`to`/`lastDays`, inline winning over the preset); the filter reaches the query via
  `exportRows(..., filters)`; the result echoes `preset` and `columns` so the route names the file
  (`form-<id>-<preset>.csv`).
- `GET /submissions.csv?preset=&columns=&statuses=&from=&to=&lastDays=&limit=` — an unknown status is a named 400, not
  a different file.
- Client: `export-preset-model.ts` (`presetKeyFromName`, `presetSummary`), the picker/save-preset form, and the export
  action passing `preset`.

### 3.3 `partial` lifecycle surface (server + client)

- `SubmissionCounts` + `FormSubmissionsRepository.countByStatus(orgId, formId?)` — one grouped read (SQL
  `GROUP BY status`; a single pass in the in-memory repository), returned with every `list()` page.
- The status filter accepts the full lifecycle (`awaiting_payment` and `paid` were refused by the query schema too),
  and the admin renders per-status badges that double as filter buttons.
- `countSubmitted` (the close rule) still counts completed rows only — `partial` never closes a form.

### 3.4 QR

- `packages/server/src/domains/forms/qr.ts` — byte mode, EC level L, versions 1–10, mask selection by the spec's four
  penalty rules, Reed–Solomon over GF(2⁸), alignment/version/format placement, SVG out (merged horizontal runs).
  Refuses above **271 bytes** (v10-L capacity) with a `ValidationError` rather than truncating.

### 3.5 Client presentation

- `core/components/forms/FormSharePanel.tsx` — the share surface: three entry URLs, the server's snippets, the QR as
  a data-URI image, copy buttons. Presentational, no fetch, mountable from `FormsAdmin` without a catalogue line.
- `FormsAdmin.tsx` — a `share` view (Share button on published forms), the counts badges, the full status filter, and
  the export-preset picker/save row.
- `FormBlock.tsx` — reads the mode once (`formPresentationFromSearch`) and uses it for exactly two navigations
  (`successNavigation`, `paymentNavigation`) plus the popup's Close button.

---

## 4. Tests that fail on `a0a82fce` (named behaviour)

Server — `packages/server/src/domains/forms/`:

- `qr.test.ts` (6): finder/timing/dark-module structure; both format copies equal and BCH-valid; payload round-trip
  through an independent reader **including two-block de-interleaving**; version bumping instead of overflow; the
  271-byte refusal; the SVG document shape. The round-trip reader also proves the ECC: every block's codeword
  polynomial vanishes at the generator's roots.
- `distribution.test.ts` (8): canonical path unchanged; embed/popup selected by one query key; slug encoding;
  absolute URLs and trailing-slash trim; the iframe snippet's `title`/`loading`/`referrerpolicy`; the popup snippet's
  named window; apostrophe escaping; the three QR targets.
- `export-presets.test.ts` (8): a saved preset's columns and filter without a republish; the rolling window applied
  **before the row cap** (truncated stays false); completed-only default; unknown preset refused by name with the
  available keys; contact + partial refused at the storage gate **and** through an inline query; presets survive a
  definition edit; storage-gate validation; per-status counts including `partial`.
- `http/routes.test.ts` (+8): distribution entries from the request origin; 409 `FORM_NOT_PUBLISHED`; the locked-down
  SVG response; unknown QR target refused; preset list/save (and an invalid preset refused at the boundary); CSV with a
  preset and inline filters (and the preset in the filename); unknown export status refused.
- `submissions.service.test.ts`: the cap test now seeds two distinct addresses (duplicate suppression would otherwise
  file the second row as spam, and the completed-only default is exactly what the neighbouring test pins).

Client — `packages/client/src/core/components/forms/`:

- `distribution-model.test.ts` (6): unknown/legacy modes behave like the canonical page; embedded/popup flags; the two
  navigation decisions.
- `export-preset-model.test.ts` (5): key derivation and stability, length cap, the one-line summary.
- `FormSharePanel.test.tsx` (6): three URLs and the revision; server snippets verbatim; QR as a data URI; no `<img>`
  when the SVG did not load; publish instruction for a draft; the server's refusal rendered.

Documents — `packages/documents/src/forms.test.ts` (+5): a valid all-columns preset and a contact preset with a
rolling window; duplicate/bad key/unnamed/invalid-columns; the contact rule; incoherent date windows; the preset cap.

---

## 5. Handoff

### 5.1 Wiring request — **none in the composition root**

`createFormsRoutes(formsService, formSubmissions)` is already mounted by `mountFormRoutes`, and the new methods are on
the services it receives (`readExportPresets`/`saveExportPresets` on `FormsService`, `countByStatus` on the repository
the submissions service holds). No `bootstrap.ts` line, no route registration, no catalogue line (the share panel is
imported by `FormsAdmin`, not registered as a block).

### 5.2 Edge policy — the one thing this lane must not do (BLOCKER for the live iframe step)

`packages/workers/src/csp.ts` sets `frame-ancestors 'none'` on every HTML response, so a browser refuses to frame
`/f/*` today: the URLs and snippets are correct, the frame is empty. The policy protects the admin, so the change must
be **path-scoped**, not global. Exact diff for the edge/worker lane:

```ts
// packages/workers/src/csp.ts
export interface CspOptions {
  issuer?: string | null;
  /** A public form page may be embedded by the tenant's own site; every other HTML response may not. */
  frameable?: boolean;
}

// in the returned directive list:
frameable ? "frame-ancestors *" : "frame-ancestors 'none'",
```

and in `serveIndexHtml` (the only response that can run script), pass `frameable: pathname === "/f" || pathname.startsWith("/f/")`.
Tests to add there: `/f/<slug>` carries `frame-ancestors *`; `/admin/*` still carries `'none'`; the existing five
directive tests stay green.

**Until that lands, `?mode=embed` still resolves the same form and renders the correct embedded navigation
behaviour, but a real iframe on a tenant page will be blocked by the browser.** The walk's step 4 is written to prove
the rest and to name this.

### 5.3 Ownership note (paths outside the literal lane list)

- `packages/client/src/admin/components/forms/FormsAdmin.tsx`, `core/actions/forms-admin.ts`,
  `core/admin-state.ts` — the forms *status/share* surfaces this workstream is about; the deliverable "the admin can
  filter/count it meaningfully" cannot land in `core/components/forms/**` alone.
- `packages/client/src/core/components/FormBlock.tsx` — the embed mode's navigation is two effects in the component
  that owns navigation; the alternative was a handoff that left the mode inert.
- `packages/documents/src/index.ts` — the barrel for new `documents` names (not the contracts barrel).
- No migration, no `bootstrap.ts`, no contracts barrel, no deploy/edge/workflow edit.

---

## 6. The live walk (for the coordinator, after merge)

1. Admin → Forms → open the demo form → **Share**. Expect three absolute URLs (`/f/<slug>`, `?mode=embed`,
   `?mode=popup`), the revision under the title, two snippets, and a QR image. Copy the share link.
2. Open the share link in a new tab: the form renders exactly as before (canonical path byte-identical in the
   address bar). Submit a response.
3. Open `?mode=embed` directly. Submit a response. Expect the same success screen; in DevTools → Console run
   `window.addEventListener("message", e => console.log(e.data))` before submitting to see
   `{ type: "noname.form.redirect", url }` when the form has a success redirect. (A form without one shows the success
   screen and posts nothing.)
4. Open `?mode=popup` in a script-opened window (`window.open(url, "x", "width=520,height=720")`): after submitting, a
   **Close** button appears and closes the window. An `?mode=overlay` URL behaves like the canonical page (typo
   safety).
5. **Iframe (blocked until §5.2):** paste the iframe snippet into a page on the tenant's own origin. Today the browser
   blocks it (`frame-ancestors 'none'`); after the edge handoff the form renders framed and step 3's message arrives in
   the host console. Scan the QR from a phone — it opens the canonical URL.
6. Submissions → the status select now lists `submitted`, `partial`, `awaiting_payment`, `paid`, `spam`, and the badges
   above the table show a count per status plus `total`. Click `partial`: the table shows only halves; the badge count
   does not change when the filter does (it is the whole form's count).
7. Save a preset: name "Leads, last 30 days", columns "contact fields", N = 30 → **Save preset** → the notice
   appears and the picker now offers it. Export → the downloaded file is `form-<id>-leads_last_30_days.csv` with
   `id,created_at,status,<email/phone labels>,form_version` and no partial/spam rows.
8. Export with the picker on "All columns · completed" → the full header (fields, `Ending`, `Computed: …`,
   `form_version`) and the same completed rows. `?statuses=partial` on the URL is an operator's explicit choice; a
   contact preset naming `partial` is refused with the RFC's sentence.
9. Publish-gate negatives: open **Share** on a draft (the button is hidden); `GET .../distribution` for a draft
   answers 409 `FORM_NOT_PUBLISHED`. `.../distribution/qr.svg?target=poster` answers 400.

---

## 7. Known limits (what this does not prove)

- **The iframe frame is blocked by the edge policy** (§5.2). Origin-side behaviour is proven; the framed pixel is not,
  and the lane does not claim it.
- **The QR is not scanned by a device here.** It is proven structurally, by payload round-trip through an independent
  reader (including multi-block de-interleaving) and by the Reed–Solomon syndrome check; the phone scan is walk step 5.
- **`mode=popup`'s Close button** is proven by the model and the rendered markup; it needs a script-opened window to be
  observable (walk step 4).
- **Contact columns are `email`/`phone` fields by type**, via `CONTACT_FIELD_TYPES` (the same list the publish gate
  uses). A form that collects a name but no email/phone has no contact columns to export — that is the definition, not
  a bug.
- **Presets are per form, not per org.** A per-org preset would have to live in tenant settings (another domain's
  surface) and could not name a form's field columns; recorded as the option that lost (D4).
- **The partial-consent gap is unchanged:** `validateConsent` is unconditional, so a partial can only be saved once the
  consent box is ticked, which is narrower than RFC-FORM-003 §5.2 rule 3 ("`required` is not enforced for a partial").
  It is a B2 semantic decision (privacy review), not a B3 fix; recorded in the lane ledger for triage.
- **The client's typecheck needs `packages/browser-sdk/dist/index.d.ts`** in this worktree (sandbox denies the package's
  own build). The declaration is gitignored and re-exported from source; `pnpm -r build` regenerates it at merge.
