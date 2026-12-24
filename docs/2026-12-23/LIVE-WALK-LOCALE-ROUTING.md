# Live walk — locale routing and Languages admin (merged stack)

**Run after:** merging `lane/L85` into `main`, `pnpm install`, and
`pnpm seed:admin-registry` (the Languages panel/route is seed-owned).
**Goal:** one combined tenant-admin, platform-admin and storefront walk, including the owner's
404-default decision and the tenant override.

## Accounts and hosts

- Tenant admin: `yogastore` at `http://yogastore.localhost:5173`; use the seeded demo admin
  credentials from the `noname-dev` skill.
- Platform operator: `http://noname-platform.localhost:5173`; the human
  `operator@noname.localhost` account, password from the environment
  (`PLATFORM_OPERATOR_PASSWORD`). Never record the password.
- Platform host resolves to org `404317833112059940`; the demo tenant is
  `404294781938761764` (`yogastore`).

## Preconditions

- API `:3300`, edge `:8787`, client `:5173` healthy and serving the merged build.
- Before the walk the demo tenant has `locales: ["en-US"]`, a null stored policy (so the platform
  default applies), and five live `en-US` routes: `/`, `/test`, `/search`, `/collections/all`,
  `/products/demo-sneakers`. The walk ends with an explicit `not_found` policy; reset it to null if
  re-running the no-choice assertion.
- `GET /api/tenants/resolve/yogastore` and `GET /api/tenants/resolve/noname-platform` return 200.

## Combined walk

### A. Tenant Languages UI and 404 default

1. Sign in as the tenant admin and open `/admin/settings/languages`.
2. Assert the panel renders from the edge schema (not a blank/hand-written shell) and shows the
   current `en-US` language with its route/content usage.
3. Assert **Show not found (404)** is the selected missing-page policy for the no-choice tenant.
4. Add `fr-CA`, keep 404, save. Assert the success message and that `fr-CA` is now listed.
5. Storefront: `/fr-ca/test` is 404 because no `fr-CA` route exists and 404 is the current policy.
   `/en-us/test` canonicalizes to `/test` (301).

### B. Platform admin can make the same choice

1. Sign in to the platform host as the operator and open `/admin/platform`.
2. The local tenant directory may contain only `noname-platform`, so the panel can show
   **No tenants yet**. The demo tenant's directory row belongs to the pre-production init/seed
   data and should be present after a fresh recreate + seed. `Backfill existing` is not a seed: it
   only provisions directory rows that already exist and cannot add a missing org. If `yogastore`
   is absent after a fresh reset + seed, fix the demo/init seed — do not use Backfill for that. The
   executed walk (before the seed fix) had to insert the row manually through the platform operator
   API; that is recorded in Observed, below.
3. Open **Languages** for `yogastore`; assert the form is bound to that org and shows
   `en-US`, `fr-CA`, and 404 selected.
4. Switch the tenant to **Redirect to the default-language page**, save.
5. Storefront: `/fr-ca/test` now 302s to `/test`; an existing `en-US` page is reachable.
   `/fr-ca/search` also 302s to `/search`.

### C. Tenant admin keeps control

1. As the tenant admin, reopen `/admin/settings/languages`; assert the platform change is visible
   (redirect selected) and the tenant can change it back.
2. Switch back to **Show not found (404)**, save.
3. Storefront: `/fr-ca/test` is 404 again. This proves the stored tenant choice wins over the
   platform default, and either admin surface can change it.

### D. Localized route creation, preview and locale-scoped picker

1. Open the route admin at `/admin/routes/new`.
2. Create a route with path `/a-propos`, locale `fr-CA`, layout `home`, no content; save.
3. Storefront: `/fr-ca/a-propos` renders the layout. `/test` still renders the original
   `en-US` page. `/en-us/test` redirects to `/test` (the default URL), while
   `/fr-ca/a-propos` remains the localized URL.
4. Route list: filter by `fr-CA` and assert only `/a-propos` remains. Open its preview: the new tab
   opens the canonical localized editor URL (not the unprefixed one).
5. In the route editor, the content picker is scoped to the route locale (the live demo entries
   without a published `fr-CA` slice are not offered as new choices).

### E. Guided default migration preview

1. Open `/admin/settings/languages` and choose `fr-CA` as the new default.
2. Click **Review URL changes**; assert the preview lists the `fr-CA` route becoming unprefixed and
   the default-language routes becoming prefixed, with counts and any missing-URL warnings.
3. Do not apply; cancel. The default remains `en-US`.

### F. Disable impact, disabled-route warning and cleanup

1. With `fr-CA` still enabled and `/a-propos` present, the Languages row for `fr-CA` must show
   `1 published route(s)` and `0 published content item(s)`. Capture the removal confirmation and
   assert it carries those counts.
2. Remove `fr-CA`; confirm the public site no longer serves the non-default locale.
3. Open the `/a-propos` route again (or its edit page); assert the editor shows the stored locale
   separately with the disabled-locale warning and offers only enabled languages.
4. Delete the `/a-propos` route. Final state: `locales: ["en-US"]`, the original five routes, and
   404 policy. Leave the demo tenant clean.

## Evidence to record

- Health and `tenants/resolve` responses.
- Tenant admin: Languages panel text, selected 404 radio, add/save result, usage counts, removal
  confirmation text, disabled-locale warning.
- Platform admin: org-bound Languages form text, redirect change, storefront 302.
- Storefront: 404 state for missing translation, 302→canonical for redirect, 301 for the default
  prefix, and the localized `fr-CA` route.
- Route admin: new route, locale filter, canonical preview URL, content-picker scoping.
- Migration preview text.
- Cleanup verification.

## Observed

Walked on the merged main stack on 2026-12-23. The owner took over and managed API/edge/client for
the platform and route phases; I did not start or restart them after that point.

- **Initial tenant state:** 5 `en-US` routes, 10 published content items, no stored policy. The
  Languages form selected **Show not found (404)**. Adding `fr-CA` and saving 404 kept
  `/fr-ca/test` on the missing-language page; `/en-us/test` canonicalized to `/test`.
- **Platform directory:** `Backfill existing` examined the only directory row (the platform org)
  and did not add `yogastore`. I upserted the demo tenant's directory row through the platform
  operator API as described above; Refresh showed `yogastore`, and Backfill then examined 2 rows
  and created 1 provisioning record. The directory row was left in place so the platform console
  can manage the demo tenant. **Pre-production correction:** this row must come from the demo/init
  seed so a recreate + seed shows `yogastore` without any manual API call or Backfill; Backfill only
  handles existing rows. The seed gap is recorded in the RFC's M0 seed requirement.
- **Platform Languages:** the already-published `admin_platform` panel predated the new
  `languagesLabel` prop, so the Languages button first rendered empty. The component now falls
  back to the Languages heading, and the registry seed now adds missing labels to published panels.
  The platform form then showed `en-US` and `fr-CA` with 404 selected. Switching to **Redirect to
  the default-language page** and saving made a browser visit to `/fr-ca/test` end at `/test`.
  (`/fr-ca/search` was not separately re-run under redirect while `fr-CA` was enabled; the
  `/fr-ca/test` visit exercised the same missing-locale redirect path.)
- **Tenant control:** reopening the tenant Languages page showed the platform's redirect choice;
  switching back to 404 and saving made `/fr-ca/test` the missing-language page again.
- **Route editor migration finding:** opening `/admin/routes/new` initially crashed with
  `Cannot read properties of undefined (reading 'replace')`. The already-published `admin_routes`
  panel predated the new content-picker labels; the registry seed intentionally left published
  panels alone. The seed now merges missing string props from the current seed into the same
  published element while preserving operator values. Rerunning `pnpm seed:admin-registry` updated
  `admin_routes`, `admin_agents` and `admin_platform` and the route editor worked.
- **Route creation and scoping:** `/a-propos`, `fr-CA`, layout `home`, no content was created and
  published. The form showed `Public URL /fr-ca/a-propos`; the content picker offered only
  **No content entry** and the scoped-empty hint for `fr-CA`. `/fr-ca/a-propos` rendered the home
  layout; `/test` still rendered; `/en-us/test` ended at `/test`. Filtering the route list by
  `fr-CA` left only `/a-propos`; its Preview popup opened
  `http://yogastore.localhost:5173/fr-ca/a-propos?edit=true`.
- **Guided migration preview (not applied):** choosing `fr-CA` showed "5 default-language
  route(s) move under /en-us; 1 fr-CA route(s) become unprefixed; 0 route(s) do not change" and
  "5 unprefixed URL(s) will have no fr-CA route and will return 404 until one is created." The
  URL list included `/` → `/en-us` and `/fr-ca/a-propos` → `/a-propos`. Cancel left the default at
  `en-US`.
- **Disable and cleanup:** the `fr-CA` row showed `1 published route(s) · 0 published content
  item(s)`; its native confirmation said, "Remove French (Canada) (fr-CA)? This will stop serving 1
  published route(s) and 0 published content item(s). Existing data is kept." After saving the
  removal, the existing `/a-propos` edit page showed the stored disabled locale with its warning
  and only `en-US` selectable. `DELETE /api/documents/routes/f5e33553-acd4-41d2-8275-b731234f9146`
  returned `{deleted:true}`.
- **Final state:** `locales: ["en-US"]`, default `en-US`, policy `not_found`, the original five
  routes, and no `/a-propos`. A second `pnpm seed:admin-registry` reported 0 updated / 27 unchanged
  panels and 0 updated / 34 unchanged routes.
