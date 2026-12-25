# Live walk — page address, private preview and one-action publish (L87)

**Execution status: EXECUTED 2026-12-24** (owner-requested deferred combined walk; DSH sidebar browser +
operator/tenant API + DB/audit, on local `main` `5b76cbc1` / code `f74ef56e`, API `:3300`, edge `:8787`,
client `:5173`). The scenarios below were run on the fresh reset + seed the locale-onboarding run left behind
(27 migrations, `seed:demo`, `seed:admin-registry`, `seed:admin-language`). L85's own walk
(`LIVE-WALK-LOCALE-ROUTING.md`) was executed earlier (2026-12-23) and is not repeated here. Findings are
marked in **Findings (live walk, 2026-12-24)** below; evidence is in `walk-evidence-l87/`.

**Run after:** rebuilding the client/API from merged main (L87 follow-up `ce84af17` over the L85 merge
`54f2d98f`) and republishing the two seeded admin panels (below) plus L85's own seed/panel preparation.
On this fresh-DB walk the panels were already current: `admin_agents_create` (`ff9e6619-54ea-5fab-a087-6cfc6499c8b4`)
and `admin_agents_run` (`d8a89c12-06d5-5c1d-b28a-5bf0f2bd79d0`) were seeded/published at version 1 by
`seed:admin-registry` (no republish needed on a fresh reset).

## Accounts and hosts

- Tenant admin: `yogastore` at `http://yogastore.localhost:5173`; use the seeded demo admin credentials
  from the `noname-dev` / `noname-test` skills. Never record the password.
- Optional second account for the preview authorization negative case: seeded `editor@zitadel.localhost`
  (tenant editor, not the run's starter or a reviewer) or another non-reviewer with both draft permissions.
- Optional clean browser/profile with no preview cookie for the "not public" assertions. Do not reuse the
  creator's preview-cookie profile for those checks.

## Preparation already done

- L87 merged into main and pushed: `2ef50f5e` (feature `b14aba4b`, review fixes `4c920d46`, `204d6906`,
  docs `2ef50f5e`); its reviewed P2 follow-up is merged at `ce84af17` on top of the L85 merge `54f2d98f`.
- The platform-owned panels `admin_agents_create` and `admin_agents_run` were republished from the current
  seed data through the platform-admin service as preparation for this walk:
  - `admin_agents_create` id `ff9e6619-54ea-5fab-a087-6cfc6499c8b4`, revision/publishedRevision `4`.
  - `admin_agents_run` id `d8a89c12-06d5-5c1d-b28a-5bf0f2bd79d0`, revision/publishedRevision `4`.
- No browser assertions have been run against these panels or the page flow yet.
- **P2 follow-up merged:** `ce84af17` includes tenant-default readiness, the new-page address requirement
  with target-layout validation, agent target-locale propagation, preview locale/content scoping,
  all-draft enumeration in the review/page-flow reads, the route-domain reserved-path rule and the
  workflow-child draft-ID fix. The stack must be rebuilt from that merged main before the walk.
- L85's combined-walk preparation (its Languages panel/route seed and panel republish) still applies; run
  `LIVE-WALK-LOCALE-ROUTING.md` in the same session. Check its preconditions before starting.

## Preconditions to re-check at the combined walk

- API `:3300`, edge `:8787`, client `:5173` healthy on the merged build.
- The client bundle has been rebuilt after the L87 merge (the Page address/run-page labels are the ones in
  the republished panels, not blank or stale copy).
- The tenant has the default locale enabled (currently `en-US`) and a configured model credential for the
  `site_builder` agent so the run can produce drafts.
- `GET /api/documents/routes/resolve?path=<chosen>&locale=en-US` is reachable and answers 404 / no route
  before creation and returns the route after publish. Use the browser's own session for API assertions and
  a clean profile for public-page assertions.
- Choose a fresh address for the walk, e.g. `saffron-bakery` → `/saffron-bakery` or a more specific
  `/l87-saffron-bakery`, so the existing `/test` / demo routes are not disturbed. Do not use a
  platform-reserved path.

## Combined walk

### A. Address capture at creation (composer)

1. Sign in as the tenant admin and open `/admin/agents/create`.
2. Select the `site_builder` agent and enter a prompt such as
   **“Build a landing page for Saffron Bakery”**.
3. Assert the **Page address** field is rendered from the new panel labels, is pre-filled with the
   deterministic suggestion for that subject (expected `/saffron-bakery`; verify against the
   `page-address-suggestion` test examples for the chosen prompt), and shows the tenant default language.
   There must be no AI-driven address step and no separate language/content-type question.
4. Edit the address to `/saffron-bakery`. On blur it is normalized. Type an existing address (e.g. `/test`)
   and assert the live-conflict message appears and **Start** is disabled.
5. Set the address to a free path (e.g. `/saffron-bakery` or `/l87-saffron-bakery`), wait for the check,
   and assert **Start** becomes enabled.
6. Start the run. Record the run id/URL and confirm the start request/run input carries
   `pageAddress: { path, locale }`. The run workspace must show that same address and language.
7. Optional negative: a platform-reserved path (e.g. `/admin/l87`, `/api/l87`) must be refused in the
   composer and by the server if submitted directly.

### B. Propose-only run and no public route

1. Wait for the `site_builder` run to finish. Confirm it proposed a layout draft and a content draft; the
   agent's action remains proposal-only (no publish/route action in its catalogue or timeline).
2. Before applying or previewing, assert the chosen address is not a live route
   (`routes/resolve` has no route, and a clean browser with no preview cookie does not serve the new page).
3. Confirm the run page has no **View live page** link yet.

### C. Apply the drafts and inspect the page card

1. Approve/apply the layout draft and the content draft (the exact review/apply UI state depends on the
   configured agent; use the seeded admin's review gate).
2. Confirm the Page card shows the planned address, language, and **What will go live** with both drafts
   marked **Applied**. The Preview and Publish page buttons must be enabled only for a viewer with the
   required permissions.
3. Optional negative: a viewer without publish/draft permissions sees the page card actions disabled with
   the permission hint; an update-targeting run (no new-page address) does not offer Publish page.

### D. Private preview

1. With no preview cookie yet, record the public state of the chosen address as **not live** (same check as
   B.2).
2. Click **Preview** in the run workspace. Assert a new tab opens the intended address with `?edit=true`
   in the visual editor and renders the applied draft layout/content. The visual editor's preview toolbar
   should show the signed page draft context.
3. Assert the public route is still absent while the preview is open.
4. As the creator (preview cookie present), open the plain intended address without `?edit=true` and assert
   the draft page renders. In a clean browser/profile with no preview cookie, the same address must not
   show the draft page.
5. Change the preview toolbar locale to another enabled locale, if presented. The signed draft is scoped to
   its planned locale; the draft must not be applied under the other locale. Return to the planned locale
   (or re-mint the preview from the run workspace) for the further steps.
6. Optional authorization negative: as the seeded editor (not the starter and not a reviewer), attempt to
   mint the page preview (run workspace if visible, or an API call with that session). The server must
   refuse the page-draft preview; draft permissions alone are not enough.
7. Close the preview tab or call `/api/preview/exit`; keep the run page ready for publish.

### E. One-action publish

1. In the run workspace, click **Publish page** once. Record the success message and the run's new live
   state. The page card should now offer **View live page** and the public route check should report live.
2. Assert the route was created only now, after the layout/content were published (the route was absent
   before the action). If the audit surface is available, confirm the `agent.page.published` human action
   / the layout and content publication revisions.
3. Open the live page in a clean browser/profile (no preview cookie). It must render the published
   layout/content at the chosen address and locale. Confirm the preview-only context is not needed.
4. Re-check `routes/resolve`: it now returns the route at the exact path/locale, pointing at the new
   layout/content refs.
5. Attempt to start another run for the same address from the composer: the live-conflict check must mark
   it taken and keep **Start** disabled. Optional direct API retry of `publish-page` for the same run must
   be refused with a conflict and must not create a second route.

### F. Cleanup / final state

1. Record whether the combined walk should leave the new route/page or remove it. If cleaning up, delete the
   route first, then the generated layout/content artifacts, and confirm the public address is no longer
   live.
2. Restore the tenant to its pre-walk state (no test address in the route list; existing demo pages
   untouched). Leave no preview cookie in the shared admin browser profile if that matters for subsequent
   lanes.

## Evidence to record

- Preconditions: health responses, post-merge build confirmation, panel revisions and that the new labels
  render (no blank buttons).
- Composer: prompt, deterministic suggested address, normalization, taken/available state, Start state,
  and the recorded `pageAddress` on the run.
- Run: selected agent, proposals, propose-only actions, and no public route before publish.
- Apply: draft states and Page card labels.
- Preview: editor URL/tab, rendered draft content, public-route-absent check, clean-profile non-public
  check, locale-scope check, and the optional outsider refusal.
- Publish: single-action result, live-state message, route resolver before/after, clean-profile live page,
  and the duplicate/conflict check.
- Any failures with the exact page text/HTTP status; anything not verified must be recorded as unverified,
  never inferred from the UI alone.

## API checks (direct, alongside the browser walk)

Run these with the tenant admin's browser session (or an authenticated API client for that session); use
the seeded editor account for outsider negatives. Record the exact HTTP status and error `code`.

1. **New-page address is required.** `POST /api/agents/tasks` as the site_builder agent with
   `input: {}` must answer `400` with `code: "page_address_required"` and create no task. The editor path
   (`input: { targetLayoutDocumentId: ... }`) must still create an address-free update run and must not
   offer the page publish card; a fabricated `targetLayoutDocumentId` must answer
   `target_layout_not_found` and create no task.
2. **Address preflight.** Same POST with `pageAddress.path` under `/admin` or `/api`, or under `/login`,
   must answer `400` (`VALIDATION_ERROR`, field `pageAddress.path`). With an address that already has an
   exact-locale route it must answer `409` (`CONFLICT`); use the address of an existing live route.
3. **Route-domain reserved paths.** `POST /api/documents/routes` with `path: "/admin/l87"` or
   `path: "/account/security"` must answer `400` with field `path` for any caller, not only the page
   composer; `/account` itself remains storefront and an existing legacy reserved row remains editable
   without changing its path (the latter is covered by the focused route-service test).
4. **Preview authorization and locale.** `POST /api/preview/sessions` with the run's `pageDraft` as the
   starter must answer `201`; as a non-starter/non-reviewer must answer `403`; with a session `locale`
   different from the signed page draft's planned locale must answer `409` and set no cookie.
5. **Duplicate publish.** After the browser publish, a second direct
   `POST /api/agents/runs/<runId>/publish-page` must answer `409` and must not create another route.
6. **Readiness after apply.** `GET /api/agents/runs/<runId>/review` must report the two flags under their
   own rules: `canPublishPage` is true only for a reviewer holding the publish permissions
   (`layout:publish`, plus `content:publish` when a content draft is present) after every page draft is
   applied; `canPreviewPage` is true for a reviewer holding the draft permissions (`layout:draft_write` and,
   with a content draft, `content:draft_write`) after the page layout is applied — publish permission is
   not part of preview. A caller who is neither a reviewer nor holds a draft permission gets `403` from
   `/review` rather than a page card. Both flags are false when the page publisher is not wired. If the
   tenant has a second enabled locale, test the tenant-default resolution for a content draft without an
   explicit locale in that combined locale session.
7. **Planned locale propagates into the run.** `GET /api/agents/tasks/<taskId>` must show the canonical
   `input.pageAddress` and `input.targetLocale` equal to the address locale. The generated content draft
   (`GET /api/agents/drafts/<draftId>`) must either carry that same `payload.locale` or omit it when the
   page locale is the tenant default; a different explicit locale must be rejected by the publisher. This
   is the API-level check that the agent received the planned locale, complementing the prompt unit test.

## Observed (2026-12-24, executed)

**Preconditions and setup.** Stack healthy (`/health`, `/ready`, `/` all 200); API hot-reloaded the two
final server fixes at 14:17:48 (`f74ef56e`); client/worker started 13:54–13:57 from the merged head (their code
unchanged since). Fresh demo tenant: `tenant_settings {slug:"yogastore", defaultLocale:"en-US", locales:["en-US"],
missingLocalePolicy:"not_found"}`, one route `/` (home); content types `auth_provider`, `editor_prefs`,
`notification_email` (no generic `page` type — see Findings); no LLM credentials (fresh `seed:demo` seeded two
providers/models/policy but no key). To make the `site_builder` run produce drafts the walk provisioned
`OpenRouter` (platform provider `c6d1a849-9f3f-459c-985e-aa6301f15ec9`, platform credential `OpenRouter dev key`
`606fa9fb-9558-4e3b-8a12-30041b6e3cbd`, credential test 200 `ok:true` 459 models, models `openai/gpt-4o-mini`,
`openai/gpt-4.1-mini`, `openai/gpt-4o` added, platform policy default `openai/gpt-4o-mini`, allowed
`gpt-4o-mini`/`gpt-4.1-mini`), and registered the org-scoped slug **`404294781938761764:live-site-builder`** ("Live Site
Builder", `site_builder`, id `717ee729-f964-409e-bf9d-a87af7d0dfb4`, owned by `admin@zitadel.localhost`).
Note: `models:refresh` returned 503 `origin_timeout` (upstream fetch), so the three models were added manually
(test already showed 459 available) — dev network boundary.

**A — Address capture at creation.** `/admin/agents/create` rendered from the seeded panel with **Agent: Live Site
Builder**, **Model** options exactly `openai/gpt-4.1-mini · OpenRouter` / `openai/gpt-4o-mini · OpenRouter
(default)`, prompt input, **Page address** field (host `yogastore.localhost:5173` + input), hint "Choose where this
page will live. The address is checked before the run starts.", **Language: American English (en-US)** (no separate
language/content-type question; hint "Enter a page address before starting."). Typing **"Build a landing page for
Saffron Bakery"** (native input event) pre-filled the deterministic suggestion **`/saffron-bakery`** and enabled
**Start run**. Setting the address to the existing live `/` showed **"That address already has a page. Choose
another address."** with **Start run disabled**; setting `/saffron-bakery` cleared it and enabled Start. Blur
normalization of `maple-cafe` → `/maple-cafe` works (observed after the React tick; the first read was a race).
Composer negative API path is in API checks 1–2 below.

**B — Run, propose-only, nothing public.** Start run → URL `/admin/agents/runs/ca0ced49-d1c6-4678-a004-104a3c55fbf8`
(task `ca0ced49-…`). Request: prompt "Build a landing page for Saffron Bakery"; task `input.pageAddress =
{path:"/saffron-bakery", locale:"en-US"}`, **`input.targetLocale:"en-US"`**; API check 7 confirmed both and the
model choice. The run page showed the **Page** card: "This page is private until you publish it.", "Draft — not
public yet", Address `/saffron-bakery`, Language `American English (en-US)`, "What will go live", Preview/Publish
buttons disabled while running/waiting. Before publish `GET /api/documents/routes/resolve?path=/saffron-bakery&locale=en-US`
→ **404**. The run completed (`status:"completed"`, `Succeeded`, ~51 s, 5 steps): three `readContentInventory`
steps, `generateLayoutDraft` → draft `c373d5af-e897-4590-993d-46e28fb5f84a` ("Create layout
`saffron-bakery-landing-page`"), and `generateContentDraft` → **`{proposed:false, reason:"invalid_output",
attempts:2, tokens:1280, problems:["Failed query: select \"id\", \"org_id\", \"type\", \"key\", \"version\",
\"r…"]}`**. Only the layout draft was proposed (no content draft; see Findings F1/F2), and no route existed yet.
The agent's action catalogue remained propose-only (no publish/route tool).

**C — Apply and Page card.** **Approve all & apply (1)** was clicked in the browser. The first click's response
surfaced as **"Upstream unavailable"** in the UI while the server completed the apply about 10 s later (audit
`agent.draft.approved` 20:24:38.4 → `agent.draft.applied` 20:24:38.7 → `agent.run.drafts.applied` 20:24:48.3; draft
`c373d5af…` status `applied`, `appliedRef` `9967beb1-601c-4c78-ba29-067a70d11f20`); the page card stayed "Not
applied" and no success message until **Refresh**. A second apply request answered with the already-applied error
(direct API: 200 with per-draft `ok:false, error:"Draft … is applied, not applyable"`). After Refresh the page card
showed Layout **"Applied"** and "Publishing makes the address public. The route is created after the layout and
content go live.", Preview/Publish enabled; server readiness `canApplyAll:false`, `canPublishPage:true`,
`canPreviewPage:true`. Audit rows for the apply carry `writerActorType:"human"` (no agent session).

**D — Private preview.** With no preview session, `GET /api/preview/session` → `{active:false}`; no-cookie edge
schema `/saffron-bakery` → 404, bot `/saffron-bakery` → 404. Clicking **Preview** opened a new tab at
**`http://yogastore.localhost:5173/saffron-bakery?edit=true`**. The visual editor rendered the applied draft
(hero/image, "Welcome to Saffron Bakery", introduction copy, "View Menu", "Our Popular Items", "Customer
Testimonials", "Contact Us"), layout template `saffron-bakery-landing-page`, "This page has no linked content entry
— all fields save to the layout.", editor toolbar (Revision, Preview — published changeset, Live — what visitors
see, Changeset: No open changeset, Open preview, Share for review, Exit preview). While previewing:
`GET /api/preview/session` → active, `orgId` demo org, `environment:"live"`, `locale:"en-US"`,
`pageDraft:{runId:"ca0ced49-…", path:"/saffron-bakery", locale:"en-US", layoutRef:"saffron-bakery-landing-page",
contentRef:null}`, `expiresAt` 1 h. With that preview cookie the edge schema for `/saffron-bakery` → **200** (draft
layout); `routes/resolve` still 404 and no-cookie schema still 404 (public route absent while previewing).
Creator at the plain `/saffron-bakery` (without `?edit=true`, preview cookie present) rendered the draft page
("Welcome to Saffron Bakery"…). `POST /api/preview/exit` → `{active:false}`; at the plain URL the SPA then showed
"Page not found" + schema 404, i.e. the private draft was no longer served. API checks: as seeded
`editor@zitadel.localhost` (not starter/reviewer) minting the page-draft session → **403 `FORBIDDEN` "Page draft
preview not available"**, no `set-cookie`; with `locale:"fr-FR"` (≠ planned `en-US`) → **409 `CONFLICT` "This page
draft can only be previewed in its planned locale"**, no `set-cookie`. **Multi-locale toolbar (supplemental,
verified later 2026-12-24):** the initial walk had only `en-US` enabled, so the toolbar locale control was a static
label. In a supplemental check `fr-CA` was temporarily enabled (`locales:["en-US","fr-CA"]`, default `en-US`), a
new preview session was minted for the same run/pageDraft (`201`), and the editor at `?edit=true` then rendered the
locale select `Default (en-US)` / `fr-CA` (plus All visitors / Preview–Live / changeset selects) with the draft
rendered. Switching the select to `fr-CA` was refused: inline alert **"Could not change the preview context: This
page draft can only be previewed in its planned locale"** (server 409), the select stayed `Default (en-US)`, the
session stayed `locale:"en-US"`/`pageDraft locale en-US`, the preview-cookie schema at `/saffron-bakery` stayed
200, and `/fr-ca/saffron-bakery` answered **404** — the signed draft is not applied under the other locale. Then
`POST /api/preview/exit` → `{active:false}` and locales were restored to `["en-US"]`. Evidence:
`walk-evidence-l87/multilocale-preview.txt`.

**E — One-action publish.** With the layout applied, Preview/Publish enabled, clicked **Publish page** once. The
first click surfaced **"Upstream unavailable"** in the UI after ~10 s while the server completed the publish: audit
`agent.page.published` at 20:31:21.288 (actor user `404321864576401444`, subject `agent_task ca0ced49-…`, metadata
`{path:"/saffron-bakery", runId:"ca0ced49-…", locale:"en-US", routeId:"4abeb3be-a034-493b-90f1-c2f4745634c0",
layoutId:"9967beb1-601c-4c78-ba29-067a70d11f20", contentRef:null}`). The page card still read "Draft — not public
yet" until **Refresh**, after which it read **"Live"**, Address `/saffron-bakery`, Language en-US, Layout
**Applied**, Preview enabled, **Publish page disabled**, and a **View live page → `/saffron-bakery`** link appeared
(the static sentence "This page is private until you publish it." is still rendered above the Live state — see F4).
`GET /api/documents/routes/resolve?path=/saffron-bakery&locale=en-US` → **200** `{routeId:"4abeb3be-…",
path:"/saffron-bakery", locale:"en-US", layoutRef:"saffron-bakery-landing-page", contentRef:null}`. Public checks
with **no preview cookie**: edge schema `/saffron-bakery` → **200** with the published layout; bot
`GET /saffron-bakery` → **200** (title `stretch` — layout has no SEO title; existing renderer gap); human worker 200
(SPA). The signed-in browser at `/saffron-bakery` with `preview session inactive` rendered the public page. Second
direct `POST /api/agents/runs/ca0ced49-…/publish-page` → **409 `CONFLICT`** "A route already exists for
/saffron-bakery (en-US)" with the existing routeId; DB count for `/saffron-bakery` routes = **1** (no duplicate).
Starting another run for `/saffron-bakery` from the composer showed the suggestion `/saffron-bakery`, the
conflict message "That address already has a page. Choose another address." and **Start run disabled**.

**F — Cleanup / final state.** Route removal was performed after evidence capture: `DELETE
/api/documents/routes/4abeb3be-…` → `{deleted:true}`; generated layouts archived (`PUT
/api/documents/layout/9967…/archive` → 200, `…/a3bd071e…/archive` → 200); extra test agent `Editor Builder`
(`0fcee469-…`, registered for the reviewer-negative check) deleted → `{ok:true}`; `Live Site Builder`
(`717ee729-…`) kept. After cleanup: routes = only `/` (`en-US`, home); edge schema `/saffron-bakery` → 404; bot
`/saffron-bakery` → 404; edge schema `/` → 200; preview session inactive. Tasks/drafts remain as audit history
(4 tasks: `ca0ced49` page run, two address-free update runs, `21d10a4b` editor test run). The evidence snapshot of
the live state before cleanup is `walk-evidence-l87/state-before-cleanup.txt`.

**API checks (direct; full results `walk-evidence-l87/api-checks.json`).** All run with a real tenant-admin session
(`admin@zitadel.localhost`); editor session for negatives:

| # | Check | Result |
|---|---|---|
| 1 | new-page address required | `POST /api/agents/tasks` `site_builder`, `input:{}` → **400 `page_address_required`**; task count unchanged (2→2). Fabricated `targetLayoutDocumentId` → **400 `target_layout_not_found`**, count unchanged. Valid `targetLayoutDocumentId` (home `e1debcbe-…`) → **201** address-free update run `3c3ad493-…`/`48c26148-…`, no `input.pageAddress`; `GET review` → `canPublishPage:false, canPreviewPage:false` |
| 2 | address preflight | `/admin/l87`, `/api/l87`, `/login` → **400 `VALIDATION_ERROR`** field `pageAddress.path` "This address is reserved by the platform"; `/saffron-bakery` (live) → **409 `CONFLICT`** "A route already exists for /saffron-bakery (en-US)" |
| 3 | route-domain reserved paths | `POST /api/documents/routes` `/admin/l87` → **400** field `path` "path is reserved by the platform"; `/account/security` → **400** same; `/account` → **201** (allowed, storefront) then deleted (`DELETE` 200). An existing legacy reserved row to edit was not present on a fresh DB — that half is **unverified** live |
| 4 | preview authorization and locale | admin pageDraft mint → **201**, `set-cookie` present; editor outsider → **403 `FORBIDDEN`** no cookie; `locale:"fr-FR"` mismatch → **409 `CONFLICT`** no cookie |
| 5 | duplicate publish | second direct publish → **409 `CONFLICT`** naming the existing route; route count 1 |
| 6 | readiness after apply | admin review → `canPublishPage:true`, `canPreviewPage:true`; editor (agent owner, reviewer, **no publish permissions**): before apply `canPublishPage:false, canPreviewPage:false`; after applying the layout as editor `canPreviewPage:true`, **`canPublishPage:false`**; `POST publish-page` as editor → **403 `FORBIDDEN`** `details.permission:"layout:publish"`. A reviewer without draft permissions sees **403** from `/review` (not a page card). "Publisher not wired" case is not exercisable live (unit-tested) — unverified live. Note: expected "canPreviewPage false for a viewer without publish permissions" is **not** the implemented rule — preview readiness follows draft permissions; the reviewer-without-publish gets `canPreviewPage:true` after apply. Recorded as a doc-precision point (F5) |
| 7 | planned locale propagation | task `input.pageAddress {path:"/saffron-bakery", locale:"en-US"}`, `input.targetLocale:"en-US"`; review drafts: layout applied, `locale:null`; **content draft absent** → `payload.locale` / explicit-locale rejection could not be checked live (blocked by F1/F2; unit-tested, unverified live) |

**Editor-owned run / reviewer negative (extra, `walk-evidence-l87/editor-agent.txt`).** Registered
`404294781938761764:editor-builder` as `editor@zitadel.localhost` (201, id `0fcee469-…`), started a run as editor
(201, `21d10a4b-…`, page `/editor-review-check`, prompt "Say hello with a single short layout draft for a simple
page"), run completed (`generateLayoutDraft` → draft `e02b47ed-…`, `simple-landing-page`). Editor as reviewer (agent
owner): `canPublishPage:false, canPreviewPage:false` before apply; applied as editor (`layout:draft_write`) → 200;
after apply `canPreviewPage:true, canPublishPage:false`; publish as editor → 403. Admin as reviewer for that run
(`agent:manage`): `canPublishPage:true, canPreviewPage:true`; `POST publish-page` via edge → **200 in 502 ms**
(`routeId 3f84c510-…`, `layoutId a3bd071e-…`, `layoutRef:"simple-landing-page"`, `contentRef:null`,
`layoutPublished:true`), resolve → 200. Route/layout cleaned afterwards (above). This run is the second example of
the one-action publish path, on a page created by a non-publishing owner.

**Not exercised / unverified live.** `canPreviewPage`/`canPublishPage` for a reviewer who lacks draft permissions
(no such account among seeded users that can be an agent reviewer without `agent:manage`; a non-draft outsider
gets 403 on `/review`); the page-card UI state for a **reviewer without publish permissions** in the browser (API
flags + publish 403 verified: editor as agent owner → `canPreviewPage:true`, `canPublishPage:false`; the browser
attempt with the editor session was blocked when the edge process `:8787` exited at ~16:09 and the login returned
HTTP 500; the later fix re-walk verified the admin page card, not a no-publish reviewer's card); "page publisher
not wired" readiness (a composition state not present in the running stack — unit-tested only); the publisher's
rejection of a **different explicit content-draft locale** (unit-tested; the happy-path `payload.locale:"en-US"`
was verified live in the re-walk); the `tenant-default resolution for a content draft without an explicit locale
in a combined locale session` (the re-walk content draft carried the planned `en-US` explicitly; the two-locale
preview scope itself is verified, see D); the existing legacy reserved row edit (no legacy row on a fresh DB).
Pixel screenshots could not be captured (the DSH window was covered at capture time); all evidence is DOM text +
API/DB/audit captures.

## Findings (live walk, 2026-12-24)

| ID | Sev | Finding | Where observed | Root cause (evidence) | Suggested owner/target |
|---|---|---|---|---|---|
| **F1** | **P2** | `generateContentDraft` fails with `invalid_output` on a non-UUID media/reference value: model/proposal carries e.g. a media path, `prepareContentWrite` passes it straight to a uuid-column lookup and Postgres raises `invalid input syntax for type uuid`; the validator surfaces the raw `Failed query: select "id", "org_id", …` as a validation "problem". The run's only content draft was lost this way (`{proposed:false, reason:"invalid_output", attempts:2, problems:["Failed query: select …"]}`) | Saffron run `ca0ced49-…` step `generateContentDraft`; reproduced standalone with `prepareContentWrite(auth_provider, {icon:"path/to/hero-image.jpg"})` → the same `Failed query: select "id", "org_id", "type", "key", "version", … params: org,path/to/hero-image.jpg`; UUID value → clean `Validation failed for icon: referenced document '…' does not exist`; `notification_email` (no media) → OK (`walk-evidence-l87/content-ref-repro.txt`) | `packages/server/src/domains/documents/services/content-write.ts:124-145` `checkDocumentRef` accepts any non-empty string from `documentIdFromRef` and calls `storage.findDocumentById` (`uuid` id) with it; no UUID shape check and no DB-error mapping to a validation message. (Fixing by validating shape gives a clean validator problem; whether an AI retry then fixes the value is model-dependent.) | documents/agent owner — next content-draft slice. Pairs with D-024/AIG-01 (prompt/context gap) |
| **F2** | **P2 (walk coverage/setup)** | A fresh `seed:demo` tenant has **no generic page content type** (`document_types`: `auth_provider`, `editor_prefs`, `notification_email` only). `site_builder`'s `generateContentDraft` must name a `contentType`; the model picked a media-bearing unrelated type (only `auth_provider` has a `media` field — inferred, not logged in the run), so the "layout + content draft → one-action publish" page flow cannot be walked against a fresh demo tenant's content half. The page still published layout-only (`contentRef:null`) because content is optional. | Fresh reset + seed (2026-12-24); run step inventory (`readContentInventory` for auth_provider/editor_prefs/notification_email); DB `document_types` | Seed/demo content-type inventory vs page-flow precondition. Pre-existing seed shape (not introduced by L87); prior LLM walk also produced no content draft in the evidence. | coordinator / seeding + L87 follow-up: seed a `page` content type for the demo (or state the page flow is layout-only on fresh demo) and re-walk content draft locally |
| **F3** | **P2** | First **apply** and first **publish** requests took ~10 s each and surfaced as **`503 Upstream unavailable`** in the browser while the server completed the write; the run page then showed stale "Not applied" / "Draft — not public yet", no success notice and no "View live page" until a manual **Refresh**. A second publish via the edge in the same tenant took **502 ms** and returned 200, so this is latency-dependent (an edge `origin_timeout`: `DEFAULT_FETCH_TIMEOUT_MS = 10_000` in `packages/http/src/index.ts`, the browser talks through edge `:8787`). Not caused by a double click; the server completed once (audit `agent.draft.applied` 20:24:38.7, `agent.run.drafts.applied` 20:24:48.3; `agent.page.published` 20:31:21.288; one route). On retry the UI reports the already-applied message / 409 (safe, no duplicate route). | Apply & Publish clicks on `ca0ced49-…` run page; audit timestamps in `walk-evidence-l87/state-before-cleanup.txt`; edge budget `packages/http/src/index.ts:7`; second publish timing in `walk-evidence-l87/editor-agent.txt` (502 ms) | The ~10 s first-write duration exceeds the edge's 10 s origin budget so edge returns 503 before the API finishes (unverified whether the extra time is audit/projection/route publish; not reproduced on a warm second publish). UX: apply/publish responses must not be lost to a 10 s proxy gap, and the run page must refresh/reconcile after an action (or poll) so an operator does not retry a completed action. | coordinator + agent/L87 owner (or edge budget for these slow writes) — measure first-write latency; consider a specific edge budget for agent write routes and/or action response handling + auto-refresh after action |
| **F4** | **P3** | Page card static sentence **"This page is private until you publish it."** remains above the **Live** state after the page is published (states shown: `Live`, `Layout Applied`, `View live page`). Misleading copy on a live page. | Run page after Refresh post-publish (`ca0ced49-…`) | Panel label/spec always renders the description regardless of live state | agent panel / L87 follow-up: make the page-card description conditional (or copy that works for both states) |
| **F5** | **P3** | Walk doc/API expectation "`canPublishPage`/`canPreviewPage` … false for a viewer without the publish permissions" is imprecise vs implemented rules: `canPublishPage` requires `layout:publish` (and `content:publish` if content draft present) + reviewer + applied; `canPreviewPage` requires the two **draft** permissions + applied, not publish. A reviewer without publish permissions (editor as agent owner) gets `canPreviewPage:true` after apply and `canPublishPage:false`; publish is refused 403 `layout:publish`. | API checks 6 + editor-owned run (`editor-agent.txt`) | `packages/server/src/domains/agent/page-publish.ts:140-176` (`canPublishAgentPage` requires publish; `canPreviewAgentPage` requires draft keys) — implementation is coherent; the scenario text was too broad | L87 docs/scenario wording only (no code defect) |

**Related observations (not new L87 defects).** The bot SSR for the new page emitted `<title>stretch</title>` (the
layout's root-element fallback; the page has no SEO title) — existing renderer/SEO gap, no locale/content leak.
After cleanup the demo tenant is back to its pre-walk route state (`/` only); tasks/drafts/audit rows remain as
history; `Live Site Builder` agent kept. `seed:demo` LLM credential absence meant the walk provisioned the
platform key; recorded above. The walk's `sync`/publish timing and the `models:refresh` 503 are dev/network
conditions. No failures on the direct API checks 1–5, 7 (except the content-draft half of 7).

## Fix and re-verification (2026-12-24, later)

All five findings were fixed after the walk and re-verified; evidence in
[`walk-evidence-l87-fixes/`](walk-evidence-l87-fixes/README.md). Fix commits: `bf25d6e0`
(D-027–D-030 code) and `e0a0794c` (D-029 hardening); the L89 merge `3fb04b39` sits between them. The fixes are on
`main` and pushed.

| ID | Status | Fix | Evidence |
|---|---|---|---|
| **F1 / D-027** | **FIXED** | `checkDocumentRef` validates the UUID shape before `findDocumentById`: a non-UUID media/reference value throws `ValidationError(field, "referenced document '<id>' is not a valid document id")` and never reaches Postgres; a UUID-shaped missing row still returns `does not exist`. Test fixtures use uuid-shaped ids. | `gates.txt`; `content.service.test.ts` (non-UUID media + reference rejected with the store lookup asserted not called) |
| **F2 / D-029** | **FIXED** | The built-in Page content type stays **removed** (`a8df0f02`; `content-type-drift.test.ts` guard). The `site_builder` brief no longer primes `page`: it chooses a registered type whose name describes page content, never targets auth/preference/notification types, and proposes layout-only with a reason when none fits. `generateContentDraft` now refuses an unregistered `contentType` before generating (matching `prepareContentWrite`'s `NotFoundError`) instead of proposing a draft that looks Valid and cannot apply. | `no-page-fallback-run.txt` (no page type: layout only + reason, no invented type); `browser-walk.txt` + `api-direct-page-type-run.txt` (tenant-registered `page`: content draft `page`/`en-US`, applied, published, `contentRef:"page:…"`, content entry published); unit tests |
| **F3 / D-028** | **FIXED** | Edge: `POST /api/agents/runs/:runId/drafts/apply` and `/publish-page` get a bounded agent-write upstream budget — `AGENT_WRITE_UPSTREAM_TIMEOUT_MS`, default **30 s**, 15–60 s (other routes keep the 10 s default; auth flows unchanged). Client: an ambiguous apply/publish failure (5xx/network/origin-timeout) is reconciled from the review / route resolver before reporting; an already-applied retry is success only when the review agrees; a 409 counts as success only when the planned layout owns the address; a non-ambiguous error (e.g. 403) is reported immediately. | `browser-walk.txt` (apply 7.7 s wall / server audits <1 s, both drafts Applied, "Drafts applied.", no manual Refresh; publish 6.2 s wall / audit ~6 s later, "The page is live.", Live card, View live, Publish disabled; no `Upstream unavailable`); worker + client tests |
| **F4 / D-030** | **FIXED** | `pageLiveDescription` ("This page is published and visible at its address.") added to the catalog schema, label defaults (`admin_agents_run` spec via spread), client labels and the page card; the card renders the live description only when `pageRouteState === "live"`. Existing tenants need `pnpm seed:admin-registry` to publish the new prop. | `browser-walk.txt` (DOM before/after re-seed); `gates.txt`; component test |
| **F5** | **FIXED (docs)** | Scenario check 6 above now states the two readiness rules precisely: `canPublishPage` = publish permissions + reviewer + all page drafts applied; `canPreviewPage` = draft permissions + layout applied (publish not required); no code change. | this doc |

**Re-walk setup and caveats.**

- **Content type:** the fresh demo still has no `page` content type by design. For the content-draft half the walk
  temporarily registered a tenant-owned `page` type (`title` required localizable; `summary`/`body` optional
  localizable) through the admin API, then deleted it at cleanup. The browser re-walk used `gpt-4.1-mini`; the
  fresh-demo no-page fallback was verified with a direct-API run (`ad74c811…`, `gpt-4.1-mini`): it read
  `auth_provider` inventory, proposed only the layout draft, and its summary said "there is no registered content
  type available for page content creation, so I cannot propose a content draft" — no unrelated type was targeted.
- **Browser run (`c954ac03…`, `/juniper-bakery`):** `readContentInventory(page)` 128 ms → `generateLayoutDraft`
  14.9 s (`juniper-bakery-landing`, 1 attempt) → `generateContentDraft` 4.7 s (`page`, `en-US`, 1 attempt); both
  drafts Valid. Apply click → both Applied in 7.7 s wall; server audit rows `agent.draft.approved` 01:39:30.019 →
  `agent.draft.applied` .415 → approved .547 → applied .897 → `agent.run.drafts.applied` .991. Publish click →
  `agent.page.published` 01:39:47.302 (~6 s), "The page is live.", Live card, `View live page` →
  `/juniper-bakery`, Publish disabled; route `contentRef:"page:9be46f66…"`; content entry published; the public
  storefront rendered the Juniper page. No `Upstream unavailable` and no manual Refresh in either action.
- **D-030 deployment step:** before `pnpm seed:admin-registry` the Live card had no description at all (the old
  private sentence was hidden, but the new prop was not in the seeded panel); after the re-seed ("panel
  admin_agents_run: added missing label props; published revision 4") and reload it showed the published-state
  sentence. The revision 4 panel is retained.
- **D-027 live model run:** not exercised end-to-end — the `page` type has only flat text/longText fields, so no
  media/reference value was generated. The unit tests prove a non-UUID media/reference value fails cleanly without a
  storage call.
- **D-028 latency note:** the original first-walk ~10 s server-side gap was **not reproduced** (browser apply's
  server audits <1 s; publish ~6 s; direct-API apply/publish 0.7–1.1 s). Its root cause remains un-isolated; the fix
  removes the response loss (30 s budget) and reconciles ambiguous failures on the client.
- **Model flake seen once:** a `gpt-4o-mini` run (`83ec2fa0…`) proposed no drafts because both layout attempts
  emitted invalid `StackBase`/`Stack` props; unrelated to D-027–D-030 and removed during cleanup.
- **Cleanup:** route/layout/content deleted/archived, runs + drafts + budget/LLM rows removed, transient `page` type
  deleted; final DB: routes `["/"]`, content types `["auth_provider","editor_prefs","notification_email"]`, 0 page
  documents, 0 test tasks (API list agrees). Archived test layouts remain as history only. `seed:admin-registry`
  revision 4, platform OpenRouter setup and `Live Site Builder` agent retained.

## Verdict

The deferred page-flow walk is **executed**: the deterministic address composer, propose-only run, no public route
before publish, private preview for the creator with outsider/locale refusal (and, in a supplemental two-locale
check, the preview toolbar locale scope), one-action publish (layout + route, route last), duplicate conflict, and
cleanup all behaved as designed in the browser/API/audit. Findings: **F1 (P2, content-draft ref validation DB
error)**, **F2 (P2, demo has no page content type — content half not walkable)**, **F3 (P2, ~10 s first
apply/publish loses its response to the 10 s edge budget and leaves the page stale until Refresh)**, **F4 (P3
copy)**, **F5 (P3 scenario wording)**. All five are now **FIXED** (F5 docs-only), re-verified live/unit as recorded
above and in [`walk-evidence-l87-fixes/`](walk-evidence-l87-fixes/README.md); D-027–D-030 are closed in
`docs/progress/discoveries.md` and `docs/progress/L87.md`.
