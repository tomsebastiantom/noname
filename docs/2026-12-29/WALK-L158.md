# Walk — L158 Slice D gaps

**Date:** 2026-12-29
**Browser:** DSH built-in sidebar (`internal_browser_*`)
**Stack:** generation 38 at `388465cc` (started from main after the walk-found unarchive fix; earlier walk steps on generation 37 at `c99d1f6e` / merged `388465cc` via watchers)
**Fresh reset:** no (current reseeded demo tenant `yogastore`; admin registry + admin language re-seeded before the walk)

Re-seed before the walk:

- `bun run seed:admin-registry`: `admin_content` added missing label props → published revision 6;
  `admin_layout` → published revision 4; `admin_analytics` → revision 4.
- `bun run seed:admin-language`: `fr-CA` updated; `en-US` unchanged.

## Content: `Blue Sneakers` (`851d3da5-d479-43c6-8731-b7ccffb44d51`)

URL: `http://yogastore.localhost:5173/admin/content?entry=product%3A851d3da5-d479-43c6-8731-b7ccffb44d51`

- Baseline (published with draft changes): title **Blue Sneakers (walk final)**, status **Published**,
  owner `user: 404321864576401444`, Usage **2 recorded uses in the last 90 days**, **Not stale**,
  **Archive** button in the shared history panel.
- **Publish history scope** is live: Revision 4 `publish` shows
  **Published scope: en-US**; Revision 1 `publish` shows **Published scope: en-US, shared fields**.
- Public baseline via storefront content list (`GET /api/storefront/content/product` with the tenant
  `x-org-id` and `x-publishable-key`): **200**, one item whose id is the Blue Sneakers entry.
- **Archive** (confirmation stubbed true in-page because the internal sidebar auto-dismisses the
  native confirm): history gains **Action: archive**; editor shows
  **"This item is archived. Unarchive it to return it to draft."**; the editable fieldset is
  `disabled`; Save draft / Publish / Delete are gone; **Unarchive** is present.
- Archived public read: storefront content list is **200 with zero items**.
- **Unarchive** initially applied server-side (row became `draft`) but the response failed the client
  contract: `unarchived document response does not match its contract`; the editor stayed stale
  Archived. Root cause: the generic unarchive route returned `documentDtoSchema` whose `type` enum is
  platform-only, so tenant content types such as `product` failed response parsing. Fixed in
  `b421ccee` (merged `388465cc`) by returning `documentRecordDtoSchema`; added a `product` route test.
- After restarting the stack at `388465cc`: Archive → Unarchive completes cleanly. API and UI both
  show **Draft**; the archived notice disappears; Save draft / Publish / Delete / Archive return and
  the fieldset is enabled; history shows **Action: archive** and **Action: unarchive** with no
  contract error. While draft the storefront content list is still **empty** (unarchive does not
  resume serving).
- Explicit **Publish** in the scoped dialog → **Publish English (United States) (en-US)**: API status
  **published**, revision 8; storefront list serves the entry again; history top shows
  **Revision 8 publish** with **Published scope: en-US**.

## Layout: `home`

URL: `http://yogastore.localhost:5173/admin/layout/home`

- Baseline: **Status: published**, Save changes / Save & publish / Open visual editor, history panel
  shows **No owner assigned**, Usage **1 recorded use in the last 90 days**, **Stale / Owner missing**,
  and the existing create/update/publish ops. Layout publish ops have no locale/shared scope line.
- **Archive**: **Status: archived**, notice shown, Save changes / Save & publish gone, fieldset
  disabled, `#specJson` read-only (`readonly=""`, `aria-readonly="true"`), **Unarchive** present,
  history records **Action: archive**.
- Archived public read: `GET /api/edge/schema/yogastore?url=%2F&locale=en-US` is 200 and returns the
  **no-access fallback layout** (`NoAccessPanel`), not the home layout.
- **Unarchive**: **Status: draft**, notice gone, fieldset enabled, Save & publish available,
  Archive/Unarchive gone; history records **Action: archive** and **Action: unarchive** (rendered
  revisions 5 and 4). The public edge schema still returns the **no-access fallback**, so the
  unarchived draft is not served.
- **Save & publish** restores serving: alert **"Layout published. Site and login will use the new
  spec on next load."**; layout list/API reports **published**; public edge schema returns the home
  layout (no fallback). **Observation:** the editor header and history panel still showed `draft`
  and the pre-publish history until a page reload; after reload the header is **published**, Archive
  is back, and history shows the new `publish` op (Revision 5, after Revision 5 `update`). This
  stale-after-publish header was pre-existing layout editor behaviour, not introduced by this lane.

## Walk-found defect and fix

| Commit | Fix |
|---|---|
| `b421ccee` (merged `388465cc`) | Generic document unarchive response uses `documentRecordDtoSchema` (any stored document row, tenant content type included) instead of the platform-only `documentDtoSchema`; client `unarchiveDocument` return type follows. Route test covers a `product` content entry. |

## Not covered live

- Owner-change preserving unsaved content edits is covered by the form test
  (`content-entry-editor.test.tsx`), not re-walked live.
- Screenshot capture was not used; evidence is the rendered page text/URLs and in-page API/DOM state
  from `internal_browser_eval` / `internal_browser_snapshot`.

## Follow-up walk — archived read-only API and layout publish refresh (generation 39 at `93e57015`)

- Layout `/admin/layout/home`, baseline Published, history Revision 5. Set an in-page no-reload
  marker, clicked **Save & publish**. Marker survived; header stayed **Published**; alert
  **"Layout published. Site and login will use the new spec on next load."**; history refreshed in
  place with **Revision 6 publish** and **Revision 6 update** (usage 3). No reload required.
- Layout archive → API checks against the real stack:
  - `PUT /api/documents/layout/19b909ce-d130-43a8-8f6b-5b438819d841` (valid spec body) → **409**,
    `code: "CONFLICT"`, details `{ status: "archived" }`;
  - `PUT /api/documents/layout/…/publish` → **409** same code/details; row remained `archived`.
  - Unarchive → `draft`; Save & publish (no reload marker) → API/UI `published`, edge schema serves
    home (not the no-access fallback), history immediately showed Revision 8 publish/update and
    Revision 7 unarchive.
- Content `Blue Sneakers`: baseline Published; Archive → UI archived/read-only and storefront list
  empty. API checks:
  - `PUT /api/documents/product/851d3da5-d479-43c6-8731-b7ccffb44d51` (body `{title:…}`) → **409**
    `CONFLICT` with archived details;
  - `PUT …/publish` (valid locale body) → **409** same; row stayed `archived`.
  - Unarchive → `draft`; the publish dialog reported "Nothing to publish. There are no draft
    changes." (no changed draft). Restored serving with explicit API publish
    (`{locales:["en-US"], expectedRevision:9}`) → **200**, status `published`, revision 9,
    storefront list contains the entry again.
