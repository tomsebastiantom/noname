# L13 — distribution entry points, export presets, and `partial` as a lifecycle status

**Date:** 2026-12-05 · **Lane:** L13 `forms-distribution` · **Base:** `a0a82fce` · **Workstream:** B3
(RFC-FORM-003b distribution & ops)
**Status:** **PARTIAL** — the three delivered items are green and usable, but B3's row also names operations this
round did not build (bulk actions, retention/quota panel, search/date filter, §5.3 close-page settings, `embed.js`,
the global popup trigger) and one edge change it must not make (the frame policy). §8 is the residual register with
owner and target; the row must not be marked delivered before it is empty or explicitly re-scoped.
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

**Round-2 correction (P1):** the descriptor was composed from `new URL(c.req.url).origin`, which behind the edge is
the *internal* address (`http://api:3100`), so every link, snippet and QR payload pointed at a host no visitor can
reach — and a dev stack that bypasses the edge hid it. Links now come from the request's **public** origin
(`platform/http/request-origin.ts`, reading `x-forwarded-host`/`x-forwarded-proto`; the MCP transport's helper, moved
to `platform` so there is one reader). The embedded success redirect also gained its receiver: the inline snippet now
ships the `message` listener, posts only when the document is actually framed, and posts to the host's origin read
from `document.referrer` — never `"*"`.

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
| D9 | Which origin the links use | (a) `new URL(c.req.url).origin`; (b) host header; (c) the edge's `x-forwarded-host`/`-proto` (the MCP transport's reader, extracted). OSS: Rails' `request.base_url`/`X-Forwarded-Host`, Express `trust proxy`, Django `SECURE_PROXY_SSL_HEADER`. | **(c)** | Behind the edge (a) is `http://api:3100` — every link and QR pointed at an unreachable host, and a dev stack that bypasses the edge hid it. Forwarded headers are trusted because `orgMiddleware` rejects a production request that did not arrive through the edge. | One helper; revert its two lines. |
| D10 | How a preset is written | (a) bulk `PUT` of the whole list; (b) one-key upsert + delete; (c) no persistence, client-side only. OSS: REST resource semantics (`PUT /collection/:key`), Kubernetes' server-side apply vs replace. | **(b)** | The admin's list can be stale (a failed load, another tab); a replacing save silently deletes presets the operator never saw. One key per request makes the operation proportional to the intent. | Re-add a bulk route behind an explicit "replace all" affordance if a bulk editor is ever built. |
| D11 | What decides the embed's success navigation | (a) the mode; (b) whether the document is actually framed (`window.parent !== window`); (c) always navigate. OSS: Stripe's embedded checkout posts completion to the parent; Typeform's embed navigates the frame. | **(b)** | A popup is a top-level window even though its mode says "popup", so mode-based posting targets a parent that is the window itself. Frame-based logic is the fact, and the host origin comes from `document.referrer` (our snippet's `strict-origin-when-cross-origin`), never `"*"`. | Revert the model; the canonical page is unaffected. |

---

## 3. What shipped

### 3.1 Distribution (server + contracts)

- `packages/server/src/domains/forms/distribution.ts` — `formEntryPath`, `formQrPath`, `formDistribution`. One path
  per mode; absolute URLs from the **public** origin (`platform/http/request-origin.ts`); the QR route URLs for all
  three targets. It composes **links only**: markup is the HTTP layer's job.
- `packages/server/src/domains/forms/http/snippets.ts` — the iframe and popup snippets. The iframe snippet ships the
  `noname.form.redirect` listener (checks `e.source`, `e.origin === data-origin`, and an absolute http(s) URL), because
  a redirect message with no receiver is a redirect that silently does nothing.
- `GET /api/forms/:formId/distribution` — `CONTENT_DRAFT_WRITE`; refuses a never-published form with
  **409 `FORM_NOT_PUBLISHED`**, an **archived** one with **410 `FORM_ARCHIVED`** (§5.3's manual pause is not "never
  published"), and resolves the pinned revision through `forms.resolvePublished`, the same call `render` uses.
- `GET /api/forms/:formId/distribution/qr.svg?target=canonical|embed|popup` — `image/svg+xml`,
  `Cache-Control: no-store`, `Content-Security-Policy: default-src 'none'`, `nosniff`.
- `packages/contracts/src/forms.ts` — `formDistributionEntrySchema`, `formDistributionSchema`,
  `formSubmissionCountsSchema`, `formSubmissionStatusSchema` (one status enum shared by the row, the list filter and the
  admin), the route descriptors and the preset schemas (the range rule — `lastDays` xor `from`/`to` — is a refine on
  the contract too, so the boundary and the storage gate answer the same question the same way).

### 3.2 Export presets (documents + contracts + server + client)

- `packages/documents/src/forms.ts` — `FormExportPreset`, `FormExportRange`, `FormExportStatus`,
  `DEFAULT_EXPORT_STATUSES`, `CONTACT_EXPORT_STATUSES`, `CONTACT_FIELD_TYPES`, `MAX_EXPORT_PRESETS`,
  `validateExportPresets`, `exportStatusesOf`. Validation: key shape and uniqueness, name, columns, statuses,
  the contact rule, and a coherent date window (`lastDays` xor `from`/`to`).
- `FormsService.readExportPresets` / `saveExportPreset` / `deleteExportPreset` — **upsert by key**, never "replace the
  list": the admin's copy can be stale (a failed load, another tab), and a replacing save silently deletes presets the
  operator never saw. Stored at `data.exportPresets`, validated by the same rulebook on write *and* on read (a drifted
  entry is dropped and counted through `noteSwallowed`), and preserved by `update()`.
- `GET|PUT|DELETE /api/forms/:formId/export-presets[/:key]` — list, one-key upsert, one-key delete; the PUT body is the
  contract's own preset schema and its key must match the path. There is no bulk replace route.
- `exportCsv(orgId, formId, options)` — resolves `preset`, applies `columns` (`all` | `contact`), `statuses`, and the
  window (`from`/`to`/`lastDays`, inline winning over the preset); the filter reaches the query via
  `exportRows(..., filters)`. A present-but-empty status list is a 400 at the boundary and the default set in the
  service — an empty list can never mean "every status" (that is how a contacts export leaked partials and spam).
  `deleted` is not an export status. The result echoes `preset` and `columns` so the route names the file
  (`form-<id>-<preset>.csv`, sanitized).
- `GET /submissions.csv?preset=&columns=&statuses=&from=&to=&lastDays=&limit=` — every malformed value is a named
  **400** (`parseQuery`, the query twin of `parseBody`), not a raw `ZodError` → 500.
- Client: `export-preset-model.ts` (`presetKeyFromName`, `presetSummary` — used by the panel's summary line), the
  picker, the save row (columns, statuses, rolling window **or** absolute range) and a delete action.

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
- `FormsAdmin.tsx` — a `share` view (Share button on published forms), the counts badges, the full status filter, the
  export-preset picker with a summary line and delete, and the save row (columns, statuses, `last N days` **or**
  `from`/`to`).
- `FormBlock.tsx` — reads the mode once (`formPresentationFromSearch`) and uses it for presentation only
  (`data-form-mode`) plus the popup's Close button. The **navigation** decision is about the frame, not the mode:
  `successNavigation(url, { framed, hostOrigin })` assigns when top-level (page *and* popup) and posts only inside a
  frame, to the host's own origin; `paymentNavigation` opens a tab only when framed. A framed form with no known host
  origin posts nothing and leaves the visible success screen as the fallback.
- `FormBlock.test.tsx` — the render test that was missing: loading/closed/error states, `data-form-mode` for
  page/embed/popup/unknown, and the Close button appearing only in the popup's success screen. The redirect *receiver*
  is pinned where it lives — in the snippet test.

---

## 4. Tests that fail on `a0a82fce` (named behaviour)

Server — `packages/server/src/domains/forms/`:

- `qr.test.ts` (6): finder/timing/dark-module structure; both format copies equal and BCH-valid; payload round-trip
  through an independent reader **including two-block de-interleaving** and an exact **271-byte v10 payload** (the only
  version whose blocks are unequal, so the interleave's padding skip is exercised); version bumping instead of
  overflow; the 271-byte refusal; the SVG document shape. The round-trip reader also proves the ECC: every block's
  codeword polynomial vanishes at the generator's roots.
- `distribution.test.ts` (6): canonical path unchanged; embed/popup selected by one query key; slug encoding; absolute
  URLs, trailing-slash trim and the carried origin; the three QR targets; links are URLs (escaping happens in the
  snippet layer).
- `http/snippets.test.ts` (6): the iframe's attributes; **the shipped listener** (`e.source`, `e.origin ===
  data-origin`, absolute-URL check, `location.assign`); script-breakout resistance; the popup's named window; the two
  string-escaping contexts (script block vs attribute).
- `export-presets.test.ts` (13): a saved preset's columns and filter without a republish; the rolling window applied
  **before the row cap**; the response default (no partial/spam); an **empty inline status list falling back to the
  default, never every row**; `deleted` refused; one-key upsert keeping the other presets; delete (idempotent); a
  drifted preset skipped on read while the valid ones survive; unknown preset named with the available keys; contact +
  partial refused at the gate **and** on the URL; presets survive a definition edit; storage-gate validation;
  per-status counts including `partial`.
- `http/routes.test.ts` (27, +19): distribution links composed from **`x-forwarded-host`/`x-forwarded-proto`** (with
  multi-hop first-value handling); snippet listener present; 409 `FORM_NOT_PUBLISHED`; **410 `FORM_ARCHIVED`**; the
  locked-down SVG; unknown QR target; preset list, key-checked upsert, invalid body/range refused, delete; CSV with a
  preset and inline filters; **present-but-empty statuses → 400**; `deleted` → 400; `columns=x`, `from=not-a-date`,
  `lastDays=0`, `limit=0`, `preset=` → **400, not 500** (the harness uses the production error mapping).
- `submissions.service.test.ts`: the cap test now seeds two distinct addresses (duplicate suppression would otherwise
  file the second row as spam, and the completed-only default is exactly what the neighbouring test pins).

Client — `packages/client/src/core/components/forms/`:

- `distribution-model.test.ts` (8): unknown/legacy modes behave like the canonical page; embedded/popup flags; the
  referred-origin parser (origin only, null for `javascript:`/garbage); **a popup and a directly-opened embed navigate
  themselves**; a framed form posts the absolute URL to the **host's own origin, never `"*"`**; framing without a
  known host posts nothing; payment opens a tab only when framed.
- `export-preset-model.test.ts` (5): key derivation and stability, length cap, the one-line summary.
- `FormSharePanel.test.tsx` (6): three URLs and the revision; server snippets verbatim; QR as a data URI; no `<img>`
  when the SVG did not load; publish instruction for a draft; the server's refusal rendered.
- `../FormBlock.test.tsx` (5): loading/closed/error states; `data-form-mode` for page/embed/popup/unknown; the popup's
  Close button on the success screen only.

Documents — `packages/documents/src/forms.test.ts` (+5): a valid all-columns preset and a contact preset with a
rolling window; duplicate/bad key/unnamed/invalid-columns; the contact rule; incoherent date windows; the preset cap.

---

## 5. Handoff

### 5.1 Wiring request — **none in the composition root**

`createFormsRoutes(formsService, formSubmissions)` is already mounted by `mountFormRoutes`, and the new methods are on
the services it receives (`readExportPresets`/`saveExportPreset`/`deleteExportPreset` on `FormsService`,
`countByStatus` on the repository the submissions service holds). No `bootstrap.ts` line, no route registration, no
catalogue line (the share panel is imported by `FormsAdmin`, not registered as a block).

### 5.2 Edge policy — the one thing this lane must not do (BLOCKER for the live iframe step)

`packages/workers/src/csp.ts` sets `frame-ancestors 'none'` on every HTML response, so a browser refuses to frame
`/f/*` today: the URLs and snippets are correct, the frame is empty. **Owner: the integrator — no lane owns
`packages/workers` in waves 5–6**, and a lane that edited it would violate the wave's path map.

The previous version of this request was not sufficient. Three corrections, then the exact change:

1. **`serveIndexHtml` needs the pathname.** It currently takes `(env)`; it must take `(env, pathname)` (the caller in
   `packages/workers/src/routes/storefront.ts` has `c.req.path`). A policy cannot be chosen without knowing which
   document is being served.
2. **`frame-ancestors` is document-scoped, and one SPA shell serves `/f/*` and `/admin/*`.** The header is chosen per
   *response*, so the response for `/f/<slug>` can be frameable while `/admin/forms` is not — but once the framed
   document boots, a client-side route change does not re-evaluate the policy. That is acceptable only because the form
   surface is a standalone layout that never navigates into the admin shell; the residual risk is named below.
3. **`*` is wrong for a form that can collect PII and take money.** An attacker page could frame the form and
   clickjack a visitor into submitting or paying. Use the tenant's **own** site origins, resolved from the tenant's
   configured domain(s) (the same data the site-domain settings page writes). `*` would also let any site frame it,
   which is not what "embed on the tenant's own site" means.

```ts
// packages/workers/src/csp.ts
export interface CspOptions {
  issuer?: string | null;
  /**
   * Origins allowed to frame this document. Empty/absent keeps the admin's posture (`'none'`). A public form page
   * passes the tenant's site origin(s); `*` is never correct for a surface that collects PII or takes payment.
   */
  frameAncestors?: readonly string[];
}

// in the returned directive list, replacing the fixed string:
`frame-ancestors ${options.frameAncestors && options.frameAncestors.length > 0 ? options.frameAncestors.join(" ") : "'none'"}`,
```

```ts
// packages/workers/src/routes/storefront.ts (the serveIndexHtml call site)
const isFormPage = pathname === "/f" || pathname.startsWith("/f/");
const frameAncestors = isFormPage ? await tenantSiteOrigins(env, host) : [];
return serveIndexHtml(env, pathname, { ...cspOptions, frameAncestors });
```

`tenantSiteOrigins` is the tenant's configured site domain(s) as origins (`https://shop.example`), read with the same
lookup the site-domain admin uses; when the tenant has none configured, `[]` — the form is then not embeddable, which is
the honest default rather than "anyone may frame it".

Tests to add in the worker package: `/f/<slug>` carries `frame-ancestors https://shop.example` for a tenant with a
site domain and **`'none'`** for one without; `/admin/*` and `/login` still carry `'none'`; the existing five directive
tests stay green.

**Admin-in-frame risk, stated:** because the SPA shell is one document, a framed form page that a *stored* script could
navigate to `/admin/*` would render admin markup inside the frame. The form layout does not link there, the admin
requires its own session and its own screens, and `frame-ancestors` on the `/f/*` response is the only lever the edge
has — so the mitigation is (a) the scoped origins above, (b) the standalone form layout being a dead end, and (c) the
note here rather than a claim that the policy makes the shell safe to frame everywhere.

**Until that lands, `?mode=embed` still resolves the same form and renders the correct embedded navigation
behaviour, but a real iframe on a tenant page will be blocked by the browser.** The walk's step 5 is written to prove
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

Run it **against the edge origin** (the tenant's host, e.g. `https://yogastore.localhost` / the dev edge port) — not
against `:3100`. The internal origin is exactly the defect round 2 fixed, and a walk on it would hide a regression.

1. Admin → Forms → open the demo form → **Share**. Expect three absolute URLs on the **public** origin (`/f/<slug>`,
   `?mode=embed`, `?mode=popup`), the revision under the title, two snippets (the iframe one contains a `<script>` with
   `noname.form.redirect`), and a QR image. Copy the share link.
2. Open the share link in a new tab: the form renders exactly as before (canonical path byte-identical in the address
   bar). Submit a response.
3. Open `?mode=embed` directly. Add `window.addEventListener("message", e => console.log(e.data))` in the console,
   submit: a **directly-opened** embed is top-level, so it navigates itself and posts nothing. (The message path is the
   framed case, step 5.)
4. Open `?mode=popup` via `window.open(url, "x", "width=520,height=720")` (no `noopener` for this step only, so the
   change is visible): after submitting, a **Close** button appears and closes the window, and the popup navigates
   itself to the redirect (no message). An `?mode=overlay` URL behaves like the canonical page (typo safety).
5. **Iframe (blocked until §5.2):** paste the iframe snippet into a page on the tenant's own origin. Today the browser
   blocks it (`frame-ancestors 'none'`); after the edge handoff the form renders framed, and a submit with a success
   redirect navigates the **host** page (the snippet's listener) rather than the frame. Scan the QR from a phone — it
   opens the canonical URL.
6. Submissions → the status select lists `submitted`, `partial`, `awaiting_payment`, `paid`, `spam`, and the badges
   above the table show a count per status plus `total`. Click `partial`: the table shows only halves; the badge count
   does not change when the filter does (it is the whole form's count).
7. Save a preset: name "Leads, last 30 days", columns "contact fields", N = 30 → **Save preset** → the notice appears,
   the picker offers it, and the summary line reads `contact fields · completed · last 30 days`. Export → the file is
   `form-<id>-leads_last_30_days.csv` with `id,created_at,status,<email/phone labels>,form_version` and no partial/spam.
8. Export with the picker on "All columns · responses" → the full header (fields, `Ending`, `Computed: …`,
   `form_version`) and the same response rows. `?statuses=partial` is an operator's explicit choice; a contact preset
   naming `partial` is refused with the RFC's sentence; `?columns=contact&statuses=,` answers **400**; `?statuses=deleted`
   answers **400**; `?target=poster` and `?limit=0` answer **400** (not 500).
9. Presets are one-key operations: **Delete preset** on a selected preset removes only it; save the same name again and
   the other presets are still listed. Publish-gate negatives: **Share** is hidden on a draft; `GET .../distribution` for
   a draft answers 409 `FORM_NOT_PUBLISHED`, for an archived form 410 `FORM_ARCHIVED`.

---

## 7. Known limits (what this does not prove)

- **The iframe frame is blocked by the edge policy** (§5.2). Origin-side behaviour is proven; the framed pixel is not,
  and the lane does not claim it.
- **The QR is not scanned by a device here.** It is proven structurally, by payload round-trip through an independent
  reader (including multi-block de-interleaving and the 271-byte v10 payload) and by the Reed–Solomon syndrome check;
  the phone scan is walk step 5.
- **The two `FormBlock` effects are not executed by a test** (`renderToStaticMarkup` runs no effects). The decision
  function they call is fully tested, the snippet's receiver is tested, and the Close button and mode attribute are
  rendered-test covered; the effect wiring itself is walk steps 3–5.
- **Contact columns are `email`/`phone` fields by type**, via `CONTACT_FIELD_TYPES` (the same list the publish gate
  uses). A form that collects a name but no email/phone has no contact columns to export — that is the definition, not
  a bug.
- **"Responses" includes `awaiting_payment`.** A form with a price creates the row before the checkout settles
  (RFC-FORM-003 §3.3), so an abandoned checkout is still a response — just unpaid. The panel's label says "responses"
  and the preset summary names the statuses rather than the word "completed".
- **Presets are per form, not per org.** A per-org preset would have to live in tenant settings (another domain's
  surface) and could not name a form's field columns; recorded as the option that lost (D4).
- **The partial-consent gap is unchanged:** `validateConsent` is unconditional, so a partial can only be saved once the
  consent box is ticked, which is narrower than RFC-FORM-003 §5.2 rule 3 ("`required` is not enforced for a partial").
  It is a B2 semantic decision (privacy review), not a B3 fix; recorded in the lane ledger for triage.
- **The client's typecheck needs `packages/browser-sdk/dist/index.d.ts`** in this worktree (sandbox denies the package's
  own build). The declaration is gitignored and re-exported from source; `pnpm -r build` regenerates it at merge.

---

## 8. Status: **PARTIAL** — what B3 still names

The backlog row's scope is wider than this round. The three items the lead dispatched are delivered; the rest of the
row is not, and §9 of the contract forbids presenting a partial row as done. Nothing below is blocked by this lane's
code — each is a separate slice with an owner.

| Residual (B3 row) | Why it is not in this round | Owner | Target |
|---|---|---|---|
| **Bulk operations** (select → mark spam / delete / tag) | Needs a mutation surface over a keyset page; the row's scope puts it in B3's ops half. | forms ops (`server/domains/forms`, admin) | next forms wave; depends on this round's counts/filter |
| **Retention + quota panel** (`forms.upload.usage`, purge headroom) | The capability exists (B2); the panel is admin UI that B3 names. | forms admin | with bulk ops |
| **Search + date filter on submissions** | The list has status + keyset only; §6 names "any field" (indexed JSONB) and a date range. The export now has a date window, the list does not. | forms ops | next forms wave |
| **§5.3 close-page settings** (date window, response cap, password, manual pause) | `closeAfter` and `archived` are enforced server-side (B2); the *editable closed page* and the other three conditions are not built. | forms ops | with the close-page slice |
| **`embed.js`** (`<script src="…/embed.js" data-form="slug">`) | The RFC's inline embed is an iframe; the script that injects it is an edge/static artefact. The snippet this round ships is the same iframe + its listener, pasteable today. | integrator (workers/static) + forms | with the CSP change (§5.2) |
| **Global popup trigger** (exit-intent, frequency cap, dismissal storage) | RFC §5.1/§13.2 puts the popup setting in **tenant settings**, not the form; that is another domain's surface. This round ships the popup *entry* and snippet. | settings/tenant + forms | a distribution-popup slice |

The row should stay **PARTIAL** until the table is empty or the remainder is explicitly re-scoped by the owner.

---

## 9. Review responses (round 2)

| Finding | Response |
|---|---|
| **P1 — links composed from the API origin** | `platform/http/request-origin.ts` (the MCP helper, extracted; MCP now imports it), `publicOrigin(c)` used for all three entries and every QR URL. Route test sends `x-forwarded-host: yogastore.example` + `x-forwarded-proto: https` and asserts `https://yogastore.example/…`; another covers multi-hop first-value handling. The walk runs on the edge origin (§6). |
| **P1 — `?columns=contact&statuses=,` leaked partial/spam** | Route: present-but-empty → **400**. Service: resolves through `exportStatusesOf`, and an empty list falls back to the default set (never "all"), with `deleted` refused by name. Adapter: `statuses: []` now emits a `false` clause — "all" is the explicit `allStatuses: true` (or no filter at all, the legacy reports read). Tests: the hand-built URL, the service fallback, and the adapter's empty-list semantics. |
| **P1 — the embed redirect had no receiver, popup lost it, `"*"` leaked** | The iframe snippet now ships the listener (source + `data-origin` checked); `successNavigation` is about the **frame**, not the mode (popup is top-level → navigates itself); posts are targeted at the host origin from `document.referrer`, never `"*"`; a framed form with no known host posts nothing and shows the success screen. Tests: popup, standalone embed, framed post, unknown-origin, snippet listener. |
| **P1 — B3 presented as delivered** | Status is **PARTIAL** here and in the ledger, with the residual table above. |
| **P1 (standards) — a failed preset load made the next save a replacement** | Save/delete are now **one key per request** (`PUT`/`DELETE /export-presets/:key`); the bulk replace route is gone. A failed list load sets `presetsError`, renders it with a Retry next to the panel, and the upsert cannot delete what was never returned. Test: the upsert keeps the other presets. |
| **P1 (standards) — raw `ZodError` → 500** | `parseQuery` (the twin of `parseBody`) for the export query, the submissions query and the QR target; the route harness uses the production `handleDomainError`, so a 500 cannot masquerade as 400. Tests cover `columns`, `from`, `to`, `lastDays`, `limit`, `preset=` and `target`. |
| One status vocabulary | The route imports `formSubmissionStatusSchema` (list) and `formExportStatusSchema` (export) from the contract; the local enums are gone. `?statuses=deleted` is now a 400 on both surfaces. |
| `exportStatusesOf` unused / `presetSummary` uncalled | `exportStatusesOf` is the service's resolver; `presetSummary` renders the selected preset's one-line description in the panel. |
| Contract range rule vs the test comment | The contract's `formExportRangeSchema` now has the same refine (`lastDays` xor `from`/`to`, `from < to`), and the route test asserts the boundary refuses it. |
| "Completed" includes `awaiting_payment` | Renamed to **"responses"** in the picker and the docs, with the definition stated: a paid form's row exists before settlement (§3.3). |
| `presetsOf` tolerance vs strict route parse | Read path validates each entry with the same rulebook, drops invalid ones with `noteSwallowed`, and the route's strict parse therefore only sees valid entries. The filename suffix is additionally stripped to `[a-z0-9_-]`. |
| Dead `style-src 'unsafe-inline'` on the QR | `default-src 'none'` only. |
| QR round-trip at 271 bytes | Added: a 271-byte payload round-trips through the independent reader, which also exercises v10's unequal-block interleave (two short, two long). |
| `FormBlock` effects untested | `FormBlock.test.tsx` renders the states, `data-form-mode`, and the popup's Close button; the effect's decision function and the snippet's receiver are tested directly. The effects themselves are walk steps 3–5 (stated as a limit). |
| Evidence count | 310 scoped lane tests (307 passed + 3 skipped) plus the 6 route-contract ratchet tests; the 52-new-test breakdown is correct. |
| CSP handoff not exact | §5.2 rewritten: `serveIndexHtml(env, pathname)`, the tenant's own origin(s) rather than `*`, the SPA-shell caveat and the admin-in-frame residual risk, and the integrator named as owner. |