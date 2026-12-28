# Walk — admin UX wave 1 (L132 authoring)

**Date:** 2026-12-28 (America/New_York).
**Merged commit:** L132 `9038f216` (tag `l132-merged`); current main head at walk time
`92385470` (also includes the unrelated Bun build/fr-CA platform pack commit).
**Stack:** Bun `dev:stack` on the merged head (API `:3300`, edge `:8787`, client `:5173`);
default Node is now **v26.15.1** (Scoop `nodejs-lts` 18.16.0 → 26.15.1), solving Wrangler's
Node >= 22 requirement. `XDG_CONFIG_HOME` stayed pointed at the run scratch for Wrangler state.
**Browser:** Playwright (Path B) headless Chrome, 1280×900, isolated context, because the shared DSH
sidebar tab was being navigated concurrently by another session during the run. Login was the
seeded tenant admin.
**Data:** fresh reset+seed from 2026-12-27, plus `seed:admin-registry` and `seed:admin-language`
after the L132 merge (`admin_routes`, `admin_forms`, `admin_layout` got their missing label props
and republished; fr-CA updated).

## Gates

- `bun run build` on merged main `92385470` — **exit 0** (server, client, browser-sdk, CLI).
- `bun run verify` on `92385470` — **exit 1**: 9246 pass / 159 skip / **3 fail**, all 15 s timeouts
  in scanner-style tests during a period of heavy load (`route-contracts.test.ts` wire-named
  ratchet, `admin-spec-contract.test.ts` one-home contract, `store-scope.test.ts` no module-scope
  store). A targeted rerun of exactly those three files with a 60 s timeout passed **16 / 0** with
  normal durations (0.2–1.3 s); no product error was reported. The full gate will be re-run on the
  final merged head when the two concurrent lanes are idle.

## Walk results (Playwright against the running stack)

| Check | Result |
|---|---|
| Forms Edit → Preview draft | **PASS** — `Preview draft` opens a preview labelled `Draft preview` and `Test — nothing saved`; copy says the current draft includes unsaved changes and a test checks logic/steps/validation in the browser without creating a response. |
| Forms test submit | **PASS** — with the Contact us form required fields filled, `Test submit` rendered the success ending `Thanks — we will be in touch.`; DB `form_submissions` count stayed **0** before and after; no `forms.submit`-style POST and no 4xx responses were observed in the Playwright response log. |
| Layouts list → detail | **PASS** — the `home` default layout detail shows `Used by routes`, `Opens / (en-US) in the visual editor.`, and a primary `Open visual editor` button. |
| Open visual editor | **PASS** — opens `/` with `?edit=true`; after the editor bundle loads, the visual editor renders the page with the layout template `home` and page content `product:23198222…`. No 4xx responses. |
| Content picker (layout) | **PASS** — `Search content` filtered the layout picker to `Blue Sneakers · product`; `None` is present; the shared picker shows the locale-scope line for published `en-US` entries. Selecting `None` in the walk did not save. |
| Advanced JSON | **PASS** — `Advanced` is a collapsed `<details>`; the raw JSON textarea is read-only with `aria-readonly="true"` by default, and checking `Edit raw JSON` makes it editable. |
| Shared picker on Routes | **PASS** — a route detail (`/admin/routes/:id`) renders the shared searchable picker with human `entry · type` labels, `No content entry`, locale-scope line and `Clear content`; route layout is unchanged. |
| Route/list raw ids | **OBSERVED** — the Routes list `Content` column and its `Layout`/`Content` read-only summaries still display raw `product:<id>`; the row/list presentation is outside the three L132 rows (the picker surface is corrected). |
| Layout with no route / variant segment / missing locale | **Not exercised live** — the fresh demo has routes for all four layouts and a valid default locale. Unit tests cover the no-route, unavailable-locale and variant (excluded by design) states. |

## Evidence files

`docs/2026-12-28/walk-evidence/`:
`l132-forms-preview.png`, `l132-forms-preview-result.png`, `l132-layout-detail.png`,
`l132-layout-advanced.png`, `l132-layout-content-picker.png`, `l132-layout-visual-editor.png`,
`l132-routes-picker.png`.

## Residuals / environment notes

- Full `bun run verify` on the merged head reported 3 scanner tests timing out at 15 s while the
  machine/network were loaded; the same tests passed in isolation (16/16). A clean full verify is
  still owed on the final merged head.
- The shared DSH sidebar browser was being driven concurrently by another session (unrelated
  navigation appeared mid-walk), so this walk used Playwright in an isolated context.
- During the window before the Node upgrade, the stack's edge returned 503 because the remote
  Postgres/network was temporarily 1–2 s RTT with packet loss; `bun scripts/remote-infra.mjs
  status --brief` reported all remote services DOWN. After the host recovered, all checks above
  passed. This was environment, not product.
- L132 lane-level residuals: pre-existing direct data-helper calls remain in `LayoutEntryAdmin` /
  `PageEntryAdmin` (new picker surfaces are action/$state-based); PageEntryAdmin can briefly show
  “Content entry unavailable” before its resolve action completes; no visual-editor entry for a
  layout with no route (accepted follow-up); file fields in preview are labelled not-validated;
  route-less/variant editor follow-up remains. Fresh reset+seed remains a release precondition for
  old published panels.
- Unrelated to L132: `bun run build` exposed the CLI bundling problem fixed by L136; the default
  Node.js was upgraded from 18.16.0 to 26.15.1 during this session.
