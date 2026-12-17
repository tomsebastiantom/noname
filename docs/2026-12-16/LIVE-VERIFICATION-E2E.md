# Live browser E2E acceptance runbook

**Implementation baseline:** `a8df0f02` (latest live run, including UX feedback fixes)
**Status:** **live acceptance pass completed 2026-12-17 on the remote k3s-backed stack.**
The executed checks and observations are recorded at the end of this document. The
detailed matrix below remains the reusable regression checklist.

The earlier local browser walks covered the Content entries workspace, editor, publish
dialog, Routes and Layouts. Automated coverage for the remaining contracts: full suite
**950 files passed / 21 skipped; 6,392 tests passed / 72 skipped**, production build and
workspace typecheck passed on the reviewed implementation. The 1M benchmark was explicitly
deferred by the owner and has **no result**.

Do not mark an E2E scenario passed until it is observed in the deployed environment and
the evidence (URL, account, observed result, optionally screenshot or request id) is
recorded below.

## Preconditions

1. The environment runs the implementation baseline or a later `main`, with the frontend,
   API and edge worker built from the same revision.
2. A clean application database has every forward migration through `0016` applied and
   the full platform + commerce seed completed. Confirm no legacy backfill was substituted.
3. API and worker configuration includes a valid `PAGINATION_CURSOR_KEYS` JSON map and
   `PAGINATION_CURSOR_ACTIVE_KEY` naming one key in that map. Do not paste values into
   evidence. Cursor endpoints must fail loudly without this configuration.
4. Test data has more than one page of at least one growing collection (records may be
   created through the UI/API) and at least two enabled content locales. The checked-in dev
   seed starts with the tenant's locale setting; the test environment should include
   `en-US` and `fr-FR` without editing the database directly.
5. Use the demo accounts created by the seed, with their credentials distributed separately
   from this document. At minimum exercise one privileged account and one restricted account.
6. Reserve a disposable test prefix for created records. Do not reuse production data.
7. On browser network inspection confirm requests use `limit`/`cursor` only, without
   offset/page query parameters, full-collection fetch loops, or N+1 version requests.

## A. Authentication and session boundaries

- **A1 Session** — Open `/login`, sign in as the seeded admin. Expected: admin shell loads
  with no console error and no redirect loop; refresh keeps the session.
- **A2 Anonymous boundaries** — In a private window open `/admin/content`, `/admin/pages`,
  `/admin/team`, `/admin/settings/access`. Expected: login is required; no admin payload is
  displayed. Sign in as a restricted role and confirm actions outside its permissions are
  hidden or refused.
- **A3 Publishable-key boundary** — Call `GET /api/documents/<type>` with only a
  publishable storefront key. Expected: 401; the raw admin list is not readable. With a
  signed-in staff token the same route returns a cursor page.

## B. Content entries workspace

- **B1 Master list** — Open `/admin/content`. Expected: one page heading (not duplicated),
  operator-facing description, New entry action, and all content entries across types,
  including seeded auth-provider and notification-email entries. The obsolete URL-tree /
  PageTree view is not reachable as a separate workspace.
- **B2 Toolbar and query identity** — Search a known name; filter type, status and folder;
  sort by updated, created, type, label and relevance while searching. Expected: rows and
  URL reflect the chosen query; search is debounced and Enter applies immediately; chips
  and Clear all reset to page one; invalid/empty result states are distinct.
- **B3 Cursor walk** — With more rows than one page, select Next, then Previous. Expected:
  different rows, no skipped/repeated row at ties, Previous restores the first page. Change
  a filter while a response is pending: an older response must not overwrite the new view.
  Failed Next must keep the current rows/history and show a recoverable error.
- **B4 Page size and label sort** — Change Rows per page between 25, 50 and 100, then sort
  Name A–Z. Expected: query resets to page one; the server cursor remains valid and the
  page is complete rather than a client slice.
- **B5 Legacy type URL** — Open `/admin/content/<type>`. Expected: same master workspace
  prefiltered to that type; the old type-picker/inline editor is not shown.
- **B6 Folder picker** — In the toolbar and inside an editor open the folder selector,
  search a mixed-case fragment and page Next/Previous. Expected: server search, removable
  selection, current selection stays visible if it is off the current page, and a second
  page request uses the matching cursor. No all-pages fetch occurs on open.

## C. Content editor, draft isolation and localization

Precondition: an existing published Product entry (for example the seeded sneakers item)
has translations in `en-US` and `fr-FR` and no pending changes.

- **C1 Dedicated editor** — Open an entry from the list. Expected: full-canvas editor with
  Back, entry name/type/status, Save draft, Publish, Delete, locale tabs and schema fields.
  Back restores the prior list state; an unsaved draft triggers a discard guard.
- **C2 Shared vs localized fields** — Inspect the editor. Expected: shared fields appear
  once under "Shared for all locales"; the active locale shows only its localizable fields;
  a missing localized value shows a fallback hint, not an English draft injected into the
  published French slice.
- **C3 Save draft isolation** — Change only the French title and Save draft. Expected:
  English and the public storefront stay unchanged; the French tab indicates Not published
  or draft changes; revision updates; saving the draft does not publish.
- **C4 Publish scope: current locale** — Reopen Publish. Expected: dialog lists states and
  changed fields per locale, offers Current locale only / Selected locales / All enabled
  locales / Shared fields only, disables no-change/invalid choices, and the confirm button
  names the actual consequence. Confirm current-French publish. Expected: French published
  value becomes live on the public route, English stays byte-for-byte the same, and reload
  shows the French tab Published with no pending changes.
- **C5 Selected and all locales** — Make draft changes in both locales. Publish Selected
  locales with one checked; only that locale changes publicly. Publish All enabled locales;
  all valid published locales update and are reported. Test a required-field failure:
  nothing is partially published and the missing field is named.
- **C6 Shared-only fields** — Change a shared field only. Expected: Shared fields only is
  offered; selecting it publishes the shared value without requiring an unrelated locale
  carrier. Every published-locale consumer sees the new shared value; unpublished locales
  remain unpublished.
- **C7 Revision conflict** — Open the same entry in two tabs; save in tab A then publish in
  tab B with the older revision. Expected: clear conflict/refusal; no silent overwrite or
  partial publication; reload and retry succeed.
- **C8 Public draft isolation** — Save an obvious unpublished title in a locale and request
  its public content/page. Expected: only the last published slice is returned (or a
  published-default fallback), never the draft string. After publishing, the public read
  changes and the fallback is no longer used.
- **C9 Dirty navigation** — With unsaved changes switch locale, press Back, and use browser
  history. Expected: confirmation before discard; canceled navigation remains in the editor;
  confirmed navigation does not save/publish implicitly.

## D. Routes and Layouts

- **D1 Routes workspace** — Open `/admin/pages` and `/admin/pages/tree`. Expected: the
  canonical Routes list renders (Path, Locale, Layout, optional Content, Status, Updated)
  with search, status/layout filters, Apply, Clear, and cursor Previous/Next. Labels never
  present the old URL tree or page targets as user fields. No unique page_tree record shape
  is exposed.
- **D2 Route create/edit** — New route. Choose Layout and optional Content using the
  searchable paged selectors (including a value on page 2), normalize locale/path, and
  save. Expected: human names and current values display; raw internal ids are not editable
  fields; a missing/retired/wrong-type layout or content reference is refused; clear
  optional content works.
- **D3 Canonical path** — Try `/a//b` and `/a/../b` in create/edit and resolve. Expected:
  duplicate slash resolves to the stored single-slash form; dot-segment input is rejected
  on write and does not resolve as a different route. Locale-specific lookup and tenant
  default-locale fallback point at the same layout/content doc.
- **D4 Route retirement/change** — Edit a live route's layout/content, then retire the old
  referenced doc. Expected: the route stops rendering a stale target predictably; no
  implicit cascade deletes the route.
- **D5 Layouts workspace** — Open `/admin/layout`. Expected: one full-width list with
  Template, Segment, Status, Content, Updated; q/status/segment filters; cursor paging and
  loading/empty/error states. Open a layout and confirm the editor is full canvas.
- **D6 Route list load** — With a filtered query and next page, use Next then change the
  query. Expected: old cursor is rejected/reset with new identity, no stale response is
  painted, and failed navigation preserves the current page.

## E. Workflow management

- **E1 Workflow list** — Open `/admin/workflows`. Search and page through definitions with
  >50 records. Expected: `{items,nextCursor}` history is used; all versions remain visible
  as data in the detail rather than truncated list rows; filters reset to page one; no
  total/offset is displayed.
- **E2 Workflow tokens** — Open the token-management surface. Expected: oldest/curated rows
  include ties deterministically, Previous/Next work, the credential secret is never
  listed, and >200 tokens are reachable (no 200-row cap).
- **E3 Run history** — With >50 runs for one workflow, Next/Previous and status/workflow
  filter. Expected: deterministic ordering, no duplicates at equal timestamps, no total
  claim. Run detail keeps its live `afterSeq` timeline behavior rather than pretending the
  event stream is a cursor page.
- **E4 Permission** — Restricted role opens workflow list/runs/tokens. Expected: allowed
  reads only; forbidden actions fail clearly without leaking another org's rows.

## F. Forms and notifications

- **F1 Forms list** — With >50 forms, page Next/Previous. Expected: archived rows absent,
  deterministic updated ordering, filter/retry keeps rows on failure.
- **F2 Form submissions** — Submit two records with the same timestamp (test fixture), then
  page through. Expected: composite timestamp/id order visits both exactly once; Next/Prev
  works; old `before`/`offset` parameters return named 400s; `before` remains a date filter.
- **F3 Inbox and deliveries** — Use a seeded/account inbox and outbound delivery list with
  more than one page; change unread/status filters. Expected: shared pager, filter change
  resets history, aborted stale response cannot overwrite, failed Next preserves history.
- **F4 Contacts and scheduled** — Page contacts and scheduled sends; filter changes reset.
  Expected: strict cursor pages and no `total`/offset fields; create/edit/delete still work.
- **F5 Forms export presets** — Confirm export UI offers the fixed preset set only; this
  bounded manifest is not presented as a growing collection.

## G. Analytics, replay and schedules

- **G1 Analytics events** — Open analytics events with >1 page, use Next/Previous and a
  filter; expect stable timestamp/id order and no OFFSET. On infrastructure with ClickHouse,
  record the plan note: org-wide ordering may sort server-side until the documented
  projection/table-order work is done.
- **G2 Session replay** — Page replay sessions with Next/Prev. Expected: retention/storage
  summary remains visible, old private `sessions` field is absent, playback selection works.
- **G3 Traces** — Confirm traces are a bounded top-N diagnostic view and not advertised as
  a cursor history; no Next button is expected.
- **G4 Schedules** — Page schedules and inspect runs via the API/UI. Expected: strict cursor
  pages, definitions sibling where present, failed Next preserves rows.

## H. Runtime, commerce and orders

- **H1 Runtime instances** — With >50 instances and a type filter, Next/Previous. Expected:
  store-level keyset by created time/id; owner/guest cart visibility enforced before page;
  anonymous users see no carts; another user's cart never appears.
- **H2 Runtime definitions** — With >50 definitions, Next/Previous. Expected: name/version
  order and cursor validation; running instances still pinned to their original version.
- **H3 Orders search** — Admin orders search with >1 page. Expected: self-contained
  createdAt/id cursor survives deletion of the boundary row and a limit change; changing
  filters/sort returns wrong-query 400 not stale mixed results.
- **H4 Cart flow** — Start cart, add item, reload/return from checkout. Expected: existing
  runtime semantics and order proof screens unaffected by read pagination.

## I. Flags, audiences and releases

- **I1 Flags list/public/evaluations** — Open Feature flags, then a flag's evaluations
  with >1 page. Expected: Next/Prev, key order, invalid filters refused. Use a tenant with
  >500 active flags (fixture) and verify evaluation covers all flags, not only first 500.
- **I2 Audiences list** — Open Audiences with >25 definitions. Expected: one list request
  per page, no automatic version-history requests on initial load; selecting one definition
  fetches its history separately with explicit Previous/Next. Activate/create updates only
  the visible history page.
- **I3 Experience bindings** — Add/edit an audience experience binding. Layout picker is
  server-searchable/paged; choose an off-page current value and save. Expected: preserved
  value, no silent first-200 truncation.
- **I4 Releases** — With paged releases/channels/environments APIs, verify all versions are
  reachable; channels no longer stop at 100. A channel/environment option formerly on page
  two remains selectable in UI (or API evidence if no client exists).

## J. Agents, evidence and webhooks

- **J1 Agent registry** — Admin agent registry >1 page: q/mine filters and Next/Prev; each
  paused flag comes from a bounded lookup for page ids, not a full load. Select an agent
  off page one in the policy form and save.
- **J2 Tasks and approvals** — Tasks/drafts/kill-switches paged independently. Approval
  queue on a task with >100 decisions shows explicit Load more; Next page appends without
  duplicates and failure preserves the current list. Task detail has its own Next/Prev.
- **J3 Tool approvals** — On a task with >1 page of approvals, page through; old PUT resume
  behavior still acts only on valid guarded tools.
- **J4 Evidence records/audit/links** — Paged records and audit views respect permission
  exclusions before paging; links can be retrieved by cursor. Platform audit returns the
  page envelope; an NDJSON export returns one page with a next-cursor header.
- **J5 Webhook subscriptions/deliveries** — Next/Prev independent pagers, filter reset,
  failed Next preserves state. Outbound delivery detail remains a single document.

## K. Auth, team, scope and targeted lookup

- **K1 Team roster** — `/admin/users` with >1 page. Search a mixed-case name on page two;
  expected: server-side q filters before page and returns that user. Next/Prev preserve q;
  changing q resets page; wrong-q cursor is rejected.
- **K2 Selection safety** — Select a user on page one, then page or search. Expected:
  selected ids clear immediately; Grant cannot submit hidden prior-page users. Apply again
  after selecting a visible user succeeds according to permissions.
- **K3 Scope collections** — Content/folder picker query e.g. `Marketing`: first page's
  returned Next cursor must succeed with the same q, including mixed case/whitespace.
  Folder labels for unvisited rows may fall back to id; visible visited labels are correct.
- **K4 Scope editors/publishers/members/access** — Open document share/publish controls and
  team access. Each growing list has its own Previous/Next and loading/error state; revoked
  or failed grants do not leave selections from page one active on a later page.
- **K5 Content-types and layout versions** — All content types are reachable via paging,
  including `auth_provider` and `notification_email`; registration works (no namespace
  block). Layout history without `at` pages; `?at=<timestamp>` remains a single snapshot.
- **K6 Reference backrefs** — Open a referenced document's backrefs/editor references;
  results beyond the former 50 cap are reachable with cursor paging.
- **K7 Preview comments** — A preview with >1 page of comments: Next/Prev, stale comment
  after deletion is not painted; snapshotId sibling remains.
- **K8 Credential reconcile** — Call the reconcile endpoint (using an admin test grant
  set). Expected: `{items:[{kind,grant}], nextCursor, ...summary}`; page until exhausted and
  account for every live grant, including unrecorded/stale kinds, without a legacy array.

## L. Cross-cutting failure and compatibility cases

- **L1 Cursor validation** — On several endpoints substitute a tampered cursor or a cursor
  from a different filter/sort. Expected: named `INVALID_CURSOR` 400, never a silent reset.
- **L2 Legacy parameters** — Add `offset`, `page`, `before` where not a declared date filter,
  or unknown keys. Expected: strict 400; no compatibility branch.
- **L3 Limit validation** — `limit=0`, fractional/negative and above-max values. Expected:
  named validation/cap behavior from the shared contract; no unbounded page.
- **L4 Pager failure** — Simulate network failure on Next then retry. Expected: no ghost
  history entry, current rows remain, Retry reloads. On a superseded search response the
  newer query remains visible.
- **L5 Cross-tenant/permission** — Use two tenants/roles. Every list/search/detail is
  scoped before the cursor/page boundary; no identifiers or row counts leak. Public reads
  never expose drafts or admin projections.
- **L6 Removed legacy surfaces** — Search navigation/URLs for URL tree, page target,
  per-type content picker and old page routing APIs. Expected: no operational copy or old
  response shape remains; new APIs use `{items,nextCursor}` (specialized event feed and
  fixed enums excepted and documented).

## Evidence table

Copy a row for each result. Record only evidence actually observed.

| Scenario | Environment / URL | Account | Observed result | Evidence (request id / screenshot) | Pass / Fail |
|---|---|---|---|---|---|
| A1 |  |  |  |  |  |
| B1 |  |  |  |  |  |
| C3–C4 |  |  |  |  |  |
| D1–D3 |  |  |  |  |  |
| E1–E3 |  |  |  |  |  |
| H3 |  |  |  |  |  |
| K1–K2 |  |  |  |  |  |

## Deferred / not claimed

- **Scale benchmark** — 1,000,000-entry Postgres p50/p95/p99, EXPLAIN and write/index cost
  were explicitly deferred by the owner. No latency target is claimed. Drop and recreate
  the unsafe `noname_content_bench` scratch database before a future run.
- **Final K8s/staging execution** — the owner will run these scenarios after the new
  infrastructure and fresh seed are available. Automated full-suite, typecheck, build
  and earlier local browser evidence remain in `docs/progress/` lane files.
- **Known scale residuals, not functional contract gaps** — collection/roster search and
  reconcile providers filter or enumerate authoritative records server-side per request;
  ClickHouse org-wide event ordering may sort until its projection/order migration is
  applied. These are documented for follow-up performance work.

## Live execution record — 2026-12-17

**Environment:** local API/edge/client from main `a8df0f02`, backed by the remote Debian k3s
infrastructure (`ZITADEL_ISSUER=http://192.168.2.16:30080`); tenant
`yogastore` (org `404294781938761764`). API health 200, edge health 200, tenant resolve
returned the seeded tenant.

**Browser:** the live DSH sidebar browser signed in as the seeded admin and observed the
Content list and Routes workspace. The sidebar disconnected during the later interactive
pass, so the strict acceptance assertions ran in real Chrome with Playwright. No console or
page errors were recorded in the final run.

**Result: 22/22 checks passed.**

- Admin UI sign-in reached `/admin/content`; the page rendered one heading and no legacy
  built-in Page type or Welcome page entry.
- Content toolbar showed visible labels and consistent controls at 1440px and 700px, with
  no horizontal overflow; named Search content and Search folders controls were present.
- Searching `Blue Sneakers` through Search content applied `q` and left the matching row.
- Content-types API returned `auth_provider`, `editor_prefs`, `notification_email`,
  `product` and **no `page`**. Content list API returned 8 entries with `{items,nextCursor}`.
- The Product editor opened with Save draft and Publish, `en-US` and `fr-FR` tabs, shared
  fields and localized fields. The publish dialog listed per-locale state and all scope
  options, and disabled publication where required fields were missing.
- `/admin/routes` rendered the canonical Routes URL with Path, Locale, Layout, Content,
  Status, Updated, New route, Previous and Next.
- New route showed a locale dropdown with `en-US` and `fr-FR`, a searchable layout picker
  (`Find layouts`) and helper text saying one route exists per path and locale.
- Creating a duplicate `/` + `en-US` route returned HTTP 409 `CONFLICT`:
  `A route already exists for / (en-US)`.
- Creating `/__e2e-verify-1797525201632` for `fr-FR` returned 201; resolving it returned
  `layoutRef: "home"` and `contentRef: null`.
- Layouts showed the **New layout** button and template/segment explanation. Opening New
  layout showed Template name and Segment help; creating `e2e_verify_*` navigated to its
  editor. Temporary test layout/route records were removed afterward.

Evidence directory: `.dsh/scratch/live-20261217/` (screenshots and
`acceptance-report.json`). The benchmark remains deferred with no result.
