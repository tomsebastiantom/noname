# Combined live walk after L95 — result

**Date:** 2026-12-25
**Walked on:** owner-started dev stack after a fresh reset+seed (28 migrations / 99 tables; 31 panels /
42 routes published; 2 admin-language packs; `marketing` folder + `marketing-team`; demo accounts).
The walk started at `main` `a4970284`. Unrelated forms/workflows commits `a4be4ce5` and docs commit
`aba6fdec` landed while the walk was running; no walked Access, AI or Agents source changed.
**Stack:** API `3300`, edge `8787`, client `5173` (`http://yogastore.localhost:5173`); remote k3s
Postgres/Zitadel/Keto/Vault/Redis/ClickHouse/Nango all reachable after the owner's Debian host reset.
**Method:** `playwright-core` driving installed Chrome at 1440 px and 375 px; API calls from the
authenticated browser session; read-only direct DB queries for fixture setup, notification copy and
cleanup verification. Owner-run live pass per `LIVE-VERIFY-AFTER-L95-MERGE.md` and
`LIVE-VERIFY-AGENT-ACTORS.md`.

## Result summary

| Walk | Result |
|---|---|
| **A — Access + org-scoped authorization** | **Core acceptance PASS.** Rule Edit/Publish Off→On cycles persist; both-off removes the rule and reload keeps it absent; teams memberships remove/restore and reload; marketing editor save is **200** via UI and API; restore is **200**; outside-folder layout save is **403**; colon slug create is **400**; nav/roles/375 pass. See P3 notes below. |
| **B — AI settings** | **Not fully green: B5.5 and B7.2 fail (two P2 findings).** Every other check B1–B12 passed, including fresh-seed provider truth, add-provider, fetch-before-save, paged picker, two-model import-before-credential, Models paging, policy/member/effective panels, composer allowlist, editor/API guards, 1440/375 and fr-CA. |
| **C — strict agent actors** | **API and displayed actor checks PASS**, including reviewer column, reviewer queue, run workspace, approval `decidedBy`, draft audits, kill-switch `updatedBy` API and notification copy. The **tenant kill-switch card does not display the acting admin** while the API does (P3). Agent switch rows do display the actor (temporary agent-switch fixture). Fixtures cleaned; live tasks/reviews/drafts empty. |

**Overall:** not a green combined pass. Two P2 acceptance findings (`D-043`, `D-044`) block green;
three P3 observations were recorded (`D-045`–`D-047`).

## Walk A — Access + org-scoped authorization

Evidence: [`walk-a-access.json`](./walk-evidence/walk-a-access.json) plus the `authz-*` screenshots.

- **A1 — seeded rule and persistence.** Folder access initially showed `marketing` /
  `marketing-team` with Edit/Publish **On/On** after the aborted run was normalized. Edit On→Off and
  Publish On→Off each persisted across reload and returned to On; setting **both** Off made the row
  leave "Current access" (the "No rules yet" empty state) and it stayed absent after reload; restoring
  both On brought the row back. The row remains visible with `Off/On` or `On/Off` while one axis is
  still active, so the checklist wording "the row disappears" applies only when both are Off.
- **A1 — frame/nav.** Legacy `/admin/settings/users` renders the People tab and
  `/admin/settings/scope` renders Folder access (URL stays the legacy path); admin sidebar has one
  Access; access manager has Access and successfully took Edit Off→On with reload; editor has no
  Access and sees "This admin page is not available for your account"; at 375 the Admin navigation
  dialog has Access and `document.scrollWidth === 375`. Access pages had 0 console errors except the
  intentional A4 400.
- **A2 — teams.** `marketing@zitadel.localhost` (EDIT slot) and
  `publisher@zitadel.localhost` (PUBLISH slot) are the seeded members. Removing the editor slot
  removed `marketing@` and persisted across reload; re-adding it through **Add 1 person to team**
  restored the exact two rows after reload.
- **A3 — marketing allow path.** `/admin/layout/home` loaded for `marketing@` with Save draft; the
  storefront editor `/?edit=true` loaded with Save draft and Discard and no "not authorized" state.
  A benign intro change saved through the UI (`PUT` **200**, response status `published`), the admin
  reload showed the change, and a second save restored the exact original spec (both **200**). The
  checklist API no-op PUT also returned **200**. Negative control on a temporary layout with
  `collectionId:null` returned **403** ("Forbidden"); fixture deleted.
- **A4 — colon slug.** Admin `POST /api/auth/yogastore/scope/collections` with
  `{"slug":"org-b:marketing","label":"Bad slug"}` returned **400**
  `Validation failed for slug: Slug may not contain ':'`; the collection list stayed `[marketing]`.
- **P3 observations.** The folder-only editor still receives 403 on the ancillary
  `GET /api/auth/yogastore/scope/collections?limit=25` (the admin Layout page shows "Folders could not
  be loaded.") and on `audiences/definitions`, `documents/snapshots`, `collab/layout/ticket` and the
  document-ops read in the storefront editor ("DocHandle is not ready"). The edit/save path works.
  The admin Layout page's UI also changes its own status label to `draft` after Save while the server
  row stays `published`. Recorded as `D-046` and `D-047`.

## Walk B — AI settings

Evidence: [`walk-b-ia.json`](./walk-evidence/walk-b-ia.json),
[`walk-b-models.json`](./walk-evidence/walk-b-models.json),
[`walk-b-tables.json`](./walk-evidence/walk-b-tables.json),
[`walk-b-tables-after.json`](./walk-evidence/walk-b-tables-after.json),
[`walk-b-security.json`](./walk-evidence/walk-b-security.json),
[`walk-b-responsive.json`](./walk-evidence/walk-b-responsive.json), and the `ai-*` / `integrations-*` /
`agents-*` screenshots.

### Passed

- **B1/B2 IA, tabs and keyboard.** The sidebar section `AI` sits as a peer of `SETTINGS` with
  `AI & LLM` + `Agents`; `SETTINGS` has neither. Hard reload of `/admin/settings/ai` renders **AI &
  LLM**, `/admin/settings/integrations` renders **Integrations** with no provider/API-key form, and
  `/admin/settings/agents` renders **Agents**. AI tab order is Providers, API keys, Models,
  Organization policy, Usage (`aria-label` **AI & LLM sections**); Integrations is Email & delivery,
  In-app inbox, Webhooks, External OAuth (`aria-label` **Integrations sections**) with no `<details>`
  sections. ArrowLeft/Right wrap, Home/End, selection follows focus; provider-name and email-form edits
  survive tab switches (hidden, not unmounted); policy and effective-policy sections render.
- **B3/B4 providers and truthful badges.** Before adding anything, the two platform cards (Anthropic,
  OpenAI) were read-only (`controls: []`), showed **No platform-funded models** and **Managed by the
  platform**, with no `No key yet`, no **Platform default route** and no **Platform-funded models
  available**. Tenant provider JSON has platform `baseUrl:null`, `createdBy:null`; no platform
  credential ids or Vault paths were present. Adding `Walk OpenRouter` (OpenAI-compatible, base URL
  `https://openrouter.ai/api/v1`) returned **201**, showed **Provider created.**, appeared under
  **Organization providers** with **No key yet — add one on API keys**, had an Edit control, and
  persisted after reload; its catalogue was empty before B5.
- **B5.1–B5.4 fetch-before-save and picker.** A draft-key preview returned **200**, **460 models in
  604 ms**; no credential or model row was created. With restrict unticked the picker was absent;
  after ticking it, the picker showed **23 pages**, 20 rows/page, First/Previous/Page N of Y/Next/Last.
  `openai/gpt-4o-mini` and `openai/gpt-4.1-mini` were selected; the counter showed **2 selected**,
  survived moving to page 2, and a non-match showed **No models match this search.** Search/edits
  cleared the previous preview as expected.
- **B6 import-before-credential.** With 2 selected and restrict ticked, Add API key created the two
  models first (`POST .../llm/models` **201** twice) and then one credential POST (**201**); no
  credential `PATCH` or model-refresh call followed. The credential card shows `Walk OpenRouter key` /
  `Walk OpenRouter` / `Organization-funded (BYOK)` / `Active` / `••••649e`; Edit key shows restrict
  checked and **2 selected**. Models were exactly `openai/gpt-4.1-mini` and `openai/gpt-4o-mini`,
  source **Manual**; total was 4 (2 platform + 2 org). The credential allowlist holds exactly those
  two refs (default null). Composer eligibility returned those 2 BYOK models with the credential
  choice and no platform models (`blocked:null`, `defaultIssue:LLM_NO_DEFAULT_MODEL`).
- **B7 table/paging after the catalogue exists.** Models table showed **25/page, Page 1 of 19**, total
  **462** (2 platform + 458 fetched + 2 manual); search matched `gpt-4o-mini` (3 rows) and
  `gpt-4.1-mini` (1 row); provider filter showed 25 rows of 460; First/Previous/Next/Last moved through
  pages 1/2/3/2/19/1; key allowlist still held only the two IDs. Usage rendered with 0 tokens. No
  unavailable rows existed, so the D-041 picker question was not live-exercised.
- **B8 policy/member/effective.** Organization policy shows default-model options, limits and a
  searchable/paged allowlist picker (24 pages over the full catalogue) with no save; Team member
  policy loaded a member and rendered default model, default credential and a paged picker without
  saving; Effective policy showed platform unavailable (`LLM_NO_ELIGIBLE_CREDENTIAL`) and the org BYOK
  path available with default key `a4d47b23-…` and the two allowed models. No missing-label/raw
  translation text.
- **B9 composer.** `/admin/agents/create?agentType=site_builder` offered exactly the two allowlisted
  models, no unrelated catalogue model, and no blocked state; it shows the inline default-model
  problem (`LLM_NO_DEFAULT_MODEL`) and Start run remains disabled without a prompt/page address.
  Optional run was not started (only composer options + eligibility captured).
- **B10 security.** Editor sidebar has `Agents` under `AI` but no `AI & LLM`; `/admin/settings/ai`
  shows "This admin page is not available for your account", while Agents remains usable. As editor,
  providers/credentials/models/policy/effective-policy/org usage/preview returned **403**;
  `composer-eligibility` and `usage?scope=own` returned **200** (needed for the intact Agents composer
  and own usage — by design), and Agents tasks/authority returned **200**. Admin preview with a
  nonexistent provider id returned **404 LLM_PROVIDER_NOT_FOUND**, another-tenant path returned
  **404 NOT_FOUND**, and the editor preview returned **403**; no response echoed the draft key.
  Tenant provider JSON: platform `baseUrl:null`, `createdBy:null`; credentials JSON exposes only the
  org credential metadata (last4, allowlist, governance), no key or Vault path.
- **B11 responsive / console.** At 375: AI, Integrations, composer and Agents have
  `document.scrollWidth === 375`; AI and Integrations tab strips scroll inside their own container;
  the Models table scrolls inside its wrapper; provider badges fit; the edit-key picker is 191 px
  wide, searchable and pagers are visible on **Page 1 of 24**. Keyboard traversal at 375 selects and
  focuses the next tab with `:focus-visible` true. 0 console errors on these pages; no missing-label,
  raw `{{` copy or blank panel.
- **B12 locale.** With display language swapped to `fr-CA` (live), Integrations rendered **Intégrations**
  with French description and four French tab labels / `Sections d'intégrations`; the AI console
  stayed English (`AI & LLM`, Providers/API keys/…). Preference was restored via
  `PATCH /api/me/preferences {displayLocale:null}` and Integrations returned to English. D-040 is
  confirmed live; D-039 manual-source rows and the D-041 boundary were recorded.

### Failed

- **B5.5 — invalid draft key is not rejected (P2, D-043).** After editing the draft key to
  `sk-invalid-walk`, Fetch models returned **200** and the UI said **Connection test passed — 490
  models in 2246 ms.**; a second invalid key (`sk-this-is-definitely-not-a-real-key-1234567890`)
  also returned 200/490 models. Direct `GET https://openrouter.ai/api/v1/models` returns 200 with no
  auth or an invalid bearer; OpenRouter's model list is public. The preview therefore proves only
  that a model list can be read, not that the key is valid. The UI should not label it "Connection
  test passed", or the preview must call an authenticated endpoint.
- **B7.2 — Refresh models exceeds the edge origin budget (P2, D-044).** Clicking **Refresh models**
  returned **503** (`{"code":"origin_timeout","error":"Upstream unavailable"}`) at **10053 ms**; the UI
  displayed the error and no refresh notice. The retry returned the same 503 at 10 s. The server did
  complete the import: DB/API shows **458 fetched + 2 manual** org models (462 total) and the
  allowlist stayed the two IDs. The first import exceeded the edge budget and the client does not
  reconcile the completed slow write.

## Walk C — strict agent actors

Evidence: [`walk-c-agent-actors.json`](./walk-evidence/walk-c-agent-actors.json),
[`walk-c-agent-switch-extra.json`](./walk-evidence/walk-c-agent-switch-extra.json),
[`walk-c-cleanup.json`](./walk-evidence/walk-c-cleanup.json),
[`walk-c-cleanup-api.json`](./walk-evidence/walk-c-cleanup-api.json), plus the `agent-*` screenshots.
Temporary task/draft/review/approval rows were inserted only for this walk and deleted afterwards.

- **1 — authority line.** `GET /api/agents/authority?agentType=site_builder` returned
  `actor {"userId":"404321864576401444","displayName":"ZITADEL Admin","email":"admin@zitadel.localhost"}`.
  The Create with AI page shows `Running as: ZITADEL Admin · can read + propose drafts · can apply
  Layout, Content · cannot publish`; no raw user id or org id in that page.
- **2 — run history + task audits.** The run-history table renders **Reviewed by** as
  `ZITADEL Admin · 12/25/2026, 9:00:52 PM` with no raw user id. `GET /api/agents/tasks?limit=20` and
  the detail route return only `{actorType, actor:{userId,displayName,email}, at}` audit objects;
  no `actorId` / `onBehalfOf` keys. A temporary agent-authored row returns
  `actorType:"agent"`, `actor:{userId:"agent-walk-c-1",displayName:null,email:null}`.
- **3/4 — reviewer queue + run workspace.** Triggering a review request as admin returned **200** with
  `requestedBy` as the actor object. The queue shows **Requested by ZITADEL Admin** (no raw id); the
  run workspace shows **Review requested** and
  `Requested by ZITADEL Admin · 12/25/2026, 9:32:28 PM`; the queue/run APIs return the actor object.
- **5 — kill switches.** `PUT /api/agents/kill-switches` (tenant, enabled) and the GET list return
  `updatedBy` as the admin actor object; disabling restores behavior and also returns the actor.
  Temporary agent-switch fixture: the **Kill switches** table's column is labelled **Changed** (not
  "Updated") and renders `ZITADEL Admin 12/25/2026, 9:37:59 PM` with no id. The separate tenant-switch
  card shows state/reason/timestamp but **not the actor**; recorded as P3 `D-045`.
- **6 — approval audit.** `GET /api/agents/tasks/<task>/approval-requests` returns `decidedBy` actor
  objects for the already-decided and freshly-decided items and `null` for the still-pending item;
  the POST decisions response returns the same. No `actorId`/`onBehalfOf` keys.
- **7 — draft audits.** Draft list and detail return audit objects `{actorType, actor, at}` for
  `createdBy`/`approvedBy`/`appliedBy`/`rejectedBy`; no legacy keys. The agent-authored draft has
  `displayName:null`, `email:null`.
- **8 — review notification.** The request generated one in-app item and one queued email for the
  other admin (`404294781939417124`), excluding the requester. In-app title/body:
  `Drafts ready for review` / `ZITADEL Admin requested a review of 3 draft(s) for Walk C reviewer
  fixture (content, layout). Walk C fixture`; email subject/body uses `ZITADEL Admin requested 3
  draft(s): content, layout.` No raw requester id appeared (requester variable resolved to the admin
  display name).
- **9 — page/label sanity.** Run history, review queue, run workspace and policy loaded with no
  missing-label errors; human actors render by name and the agent actor has neutral/no label. No raw
  user id appeared as an actor name.

### Cleanup and state checks

`walk-c-cleanup.json`: tasks 0, drafts 0, approval requests/items 0, review requests 0, kill switches
0, org/member policy 0; inbox/delivery rows for the synthetic request deleted; layout rows reduced to
`home` (published, marketing collection, original intro); collections/teams only `marketing` /
`marketing-team`; display locale `null`. `walk-c-cleanup-api.json`: `GET /api/agents/tasks?limit=5`
and `/reviews` both empty, drafts/kill-switches empty, marketing team members restored (marketing
email editor=true/publisher=false; publisher email editor=false/publisher=true), home layout restored.
The owner-started Walk B artifacts remain by design: `Walk OpenRouter` org provider, its BYOK
credential (`••••649e`, valid real key), 2 manual + 458 fetched org models. The Playwright capture
scripts verified the draft key was not in DOM, console, preview bodies or credential responses.

## Open findings from this walk

| ID | Severity | Summary |
|---|---|---|
| D-043 | P2 | Fetch models / "Connection test passed" accepts an invalid draft key for OpenRouter because `/models` is public. |
| D-044 | P2 | Refresh models returns edge 503 `origin_timeout` after ~10 s while the server completes the import; UI shows an error/no notice. |
| D-045 | P3 | Tenant kill-switch card omits the acting admin; agent-switch rows do display it (column copy is **Changed**, not "Updated"). |
| D-046 | P3 | Folder-only marketing editor gets 403s on ancillary scope/snapshot/collab/audience/document-op reads; layout admin shows "Folders could not be loaded."; edit/save still 200. |
| D-047 | P3 | Layout admin Save draft changes the local status label to `draft` while the server row remains `published`. |

## Not verified / boundaries

- Optional positive platform-funding branch (platform OpenRouter credential + default route) was not
  set up; the fresh-seed negative badges were verified. D-042 platform Models table was not walked.
- B7.3 unavailable-row picker exclusion was not live-exercised (0 unavailable rows). D-041 remains
  unit-only.
- B9 optional run was not started; no LLM credit/run behavior was claimed.
- The authz Keto unscoped / two-org tenant isolation checks remain code-tested as listed in the
  checklist; the live walk proves the human allow path, the UI, and the colon-slug rejection.
- Playwright used installed Chrome and the authenticated browser sessions; no isolated MCP session.

## Resume

The combined walk is **run and recorded**. The two P2 failures need owner triage before calling the
combined pass green: D-043 (credential validation semantics) and D-044 (edge budget/async refresh).
D-045–D-047 are non-blocking P3 follow-ups. No further source change was made by this walk. The owner
should start any fix lane from `main` `aba6fdec`; the dev stack remains running.
