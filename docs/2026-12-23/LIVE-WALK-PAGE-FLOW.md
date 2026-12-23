# Live walk — page address, private preview and one-action publish (L87)

**Execution status: PENDING — combined live-walk plan, not yet run.**
The owner asked to batch this walk with the combined walk after the other page/routing work (`lane/L85`)
lands and the stack is rebuilt from the merged main. L85 is now merged (`54f2d98f`), together with the L87
follow-up (`ce84af17`). Nothing in this document has been asserted in a browser yet; it is a scenario plan,
not evidence of a passed walk.

**Run after:** rebuilding the client/API from merged main (L87 follow-up `ce84af17` over the L85 merge
`54f2d98f`) and republishing the two seeded admin panels (below) plus L85's own seed/panel preparation.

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
6. **Readiness after apply.** `GET /api/agents/runs/<runId>/review` must report
   `canPublishPage`/`canPreviewPage` true for the permitted reviewer after both drafts are applied, false
   for a viewer without the publish permissions, and false when the page publisher is not wired. If the
   tenant has a second enabled locale, test the tenant-default resolution for a content draft without an
   explicit locale in that combined locale session.
7. **Planned locale propagates into the run.** `GET /api/agents/tasks/<taskId>` must show the canonical
   `input.pageAddress` and `input.targetLocale` equal to the address locale. The generated content draft
   (`GET /api/agents/drafts/<draftId>`) must either carry that same `payload.locale` or omit it when the
   page locale is the tenant default; a different explicit locale must be rejected by the publisher. This
   is the API-level check that the agent received the planned locale, complementing the prompt unit test.

## Observed

- **Not run yet.** This is the pending combined-walk scenario document. Live verification and the final
  live-evidence update to `docs/progress/L87.md` are deferred to the combined walk after the other routing
  work and stack rebuild.
