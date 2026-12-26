# Combined live verification after the L95 merge

**Date:** 2026-12-25
**Merged revision:** `2cd7df31` (`main`, tag `l95-merged`; includes L94 merge `8893a234` / tag
`l94-merged`, L94 label-table fix `347a144b`, and strict agent-actor pass `0fcf8e1c`)
**Owner:** the user (combined live pass after merge)
**Status:** **RUN 2026-12-25 — not fully green.** Walk A core acceptance passed; Walk B B1–B12
passed except **B5.5** (invalid key accepted as "Connection test passed", P2 `D-043`) and **B7.2**
(Refresh models edge 503 `origin_timeout` while the server completes the import, P2 `D-044`); Walk C
API/UI actor checks passed except the tenant kill-switch card omits the actor (P3 `D-045`). P3
`D-046`/`D-047` also recorded. Result summary and evidence index:
[`WALK-COMBINED-AFTER-L95.md`](./WALK-COMBINED-AFTER-L95.md).

This checklist combines the live walks that are still owed after the L95 merge:

- **Walk A — Access + org-scoped authorization (L95, new).** This is the acceptance walk for the
  merged P0/P1 fix. It also rechecks the L93 Access workspace frame and nav after the fresh seed.
- **Walk B — AI settings (L94, merged `8893a234`; live walk still owed).** The L94 decision explicitly
  left the live walk for after merge; the clean reset+seed below is also its precondition. Detailed
  acceptance steps are B1–B12 below.
- **Walk C — Strict agent-actor identity (`0fcf8e1c`, still owed).** Its detailed URL/API checklist is
  [`LIVE-VERIFY-AGENT-ACTORS.md`](./LIVE-VERIFY-AGENT-ACTORS.md); run that checklist in the same seeded
  stack. Do not duplicate it here.

L93's full frame/tabs/mobile walk remains recorded in [`WALK-ACCESS-UX.md`](./WALK-ACCESS-UX.md); Walk A
repeats the parts that could regress with a fresh seed or the new authorization path.

## Preconditions — one clean stack for all three walks

The shared dev DB currently carries earlier seeds and other lanes' uncommitted work. For a trustworthy
combined pass, stop all dev stacks and do a fresh reset from the merged `main` worktree.

```powershell
cd C:\Workspace\noname
# stop every dev:stack / API / edge / client listener first
node .dsh\scratch\2026-12-25-access-ux\reset-db.mjs   # drops drizzle+public, recreates public
pnpm --filter @noname/server db:migrate
pnpm init:platform-accounts
pnpm dev:stack                                        # API 3300, edge 8787, client 5173
```

Wait for `stack ready` (if the edge first fails on port 9229, start it once more as in previous walks),

```powershell
pnpm seed:demo
pnpm seed:admin-registry
pnpm seed:admin-language
```

Expected seed markers:

- `seed:demo` logs the scoped marketing scope fixture, the layout in folder `marketing`, and the
  marketing/publisher test users.
- `seed:admin-registry` reports all panels/routes created and published (the strict-actor / L94 seed
  currently has **31 panels / 42 routes**; record the actual counts if they differ).
- `seed:admin-language` reports the two packs.

Fresh reset does not wipe Keto. The new seed writes the org-scoped `Collection`/`Team`/`Document` tuples;
old unscoped Store/Document seed tuples may remain, but current checks only read the scoped shapes.

Accounts (tenant `yogastore`):

| Role | Email | Password |
|---|---|---|
| Admin | `admin@zitadel.localhost` | `NonameAdmin1!` |
| Access manager | `access@zitadel.localhost` | `NonameAccess1!` |
| Editor (store-wide) | `editor@zitadel.localhost` | `NonameEditor1!` |
| Marketing editor (folder only) | `marketing@zitadel.localhost` | `NonameMarketing1!` |
| Publisher (folder only) | `publisher@zitadel.localhost` | `NonamePublisher1!` |

Use a real browser at 1440 px, then repeat the layout-sensitive checks at 375 px. For the marketing user
use a separate browser profile/context so the admin session is not reused. Record screenshots, status
codes and console errors under `docs/2026-12-25/walk-evidence/`.

### Provider key and optional platform setup for Walk B

- Walk B uses the OpenRouter key from `.env` (`OPENAI_BASE_URL=https://openrouter.ai/api/v1`,
  `OPENAI_API_KEY`). Read it in a scratch script or paste it into the form; never echo it, log it, or
  leave it in a screenshot. A probe at 2026-12-25 15:03 ET returned **460** models; record the actual
  count on the day.
- Fresh seed has **no** active platform LLM credential. Without one, Walk B verifies the truthful negative
  badges (**No platform-funded models**, **No key yet — add one on API keys**) but cannot display
  **Platform default route**. If a platform operator identity is available (`operator@noname.localhost`
  at `http://noname-platform.localhost:5173/admin/platform`, password from `.env`), optionally add the
  platform OpenRouter provider + platform credential and set it as the default route before B3; then
  assert the positive badges and record both states. If not, record this boundary; the positive branch
  is covered by `llm-admin-components.test.tsx`.

---

## Walk A — Access workspace + org-scoped authorization (L95)

### A1. Admin: seeded rule, bind/unbind persistence

1. Sign in as `admin@zitadel.localhost`, open `http://yogastore.localhost:5173/admin/settings/access`.
   Expect title **Access**, tabs **People**, **Teams**, **Folder access**.
2. Open **Folder access**. Expect the seeded current-access row:
   folder `marketing`, team `marketing-team`, **Edit: On**, **Publish: On**.
3. Click **Edit: On** → it becomes **Edit: Off** and the row disappears from current access. Reload the
   page; it must still be **Off** and absent.
4. Click **Edit: Off** → it becomes **Edit: On** and the row returns. Reload; the row must persist.
   Also repeat one Publish Off→On round trip.
5. Repeat the Access tab/nav frame sanity:
   - old `/admin/settings/users` redirects to People and `/admin/settings/scope` redirects to Folder access;
   - sidebar has one **Access** item; an editor account has none; the access-manager account has it;
   - at 375 px the mobile Admin navigation dialog includes Access and the page has no horizontal scroll.

**Failure signature to watch for (the old P1):** the toggle appears to save and the rule is listed, but
the marketing user is still refused in A3. Capture both the rule response and the A3 status if this happens.

### A2. Admin: Teams membership rows

1. Open **Teams**. Expect membership rows built from the scoped seed: `marketing@zitadel.localhost`
   (editor slot) and `publisher@zitadel.localhost` (publisher slot) in `marketing-team`.
2. Toggle one slot off and back on (or use the row's action), reload, and confirm the displayed
   membership and the seeded slots persist. Restore the seeded state.
3. The access manager can perform the same Folder/Teams actions; the editor account never sees Access.

### A3. Marketing user: the actual allow path (P1 acceptance)

1. In a separate browser context, sign in as `marketing@zitadel.localhost` and open
   `http://yogastore.localhost:5173/admin/layout/home`
   (the storefront editor is also reachable at `http://yogastore.localhost:5173/?edit=true`).
2. Expect the home layout editor to load for the marketing user, with Save/Discard available and **no**
   403/"not authorized" state. The seed logs: `marketing → edit home with ?edit=true`.
3. Make one small benign change in the editor and save; then reload as admin and confirm the change is
   visible. Restore the original if you want the demo seed untouched.
4. Corroborate at the API level from the marketing session (DevTools Console):

   ```js
   const token = sessionStorage.getItem("noname:access_token");
   const headers = { Authorization: `Bearer ${token}` };
   const list = await fetch(
     "/api/documents/layout?limit=200&segment=default&templateName=home",
     { headers },
   ).then((r) => r.json());
   const item = list.data.items.find((row) => row.key === "home");
   const detail = await fetch(`/api/documents/layout/${item.id}`, { headers }).then((r) => r.json());
   const res = await fetch(`/api/documents/layout/${item.id}`, {
     method: "PUT",
     headers: { ...headers, "Content-Type": "application/json" },
     body: JSON.stringify({
       spec: detail.data.data.spec,
       collectionId: detail.data.collectionId,
     }),
   });
   console.log(res.status, await res.text());
   ```

   Expected: **200**, updated layout. Before L95 this same save could be refused even though the folder
   rule was listed. A clean no-op save is acceptable; if you already edited in step 3, the status is the
   evidence.

5. As a negative control, the marketing user should not get the Access nav, and should not be able to
   save a layout outside their folder (using the same fetch pattern on a non-folder layout should be
   **403**; pick one from `GET /api/documents/layout?limit=200` if convenient).

### A4. P0 negative — colon-bearing slug is rejected

From the admin browser context, create a deliberately scoped slug through the scope API:

```js
const token = sessionStorage.getItem("noname:access_token");
const res = await fetch("/api/auth/yogastore/scope/collections", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ slug: "org-b:marketing", label: "Bad slug" }),
});
console.log(res.status, await res.text());
```

Expected: **400** validation error mentioning the slug/colon; no collection named `org-b:marketing`
appears in Folder access or `GET /api/auth/yogastore/scope/collections`. Doing the same with a normal
slug is covered by the A1 bind/unbind flow.

**What is code-tested, not re-proven live here:**

- the Keto adapter refusing unscoped check objects and unscoped Collection/Team subjects;
- the two-org tenant-isolation cases;
- the agent draft/tool/capability check paths, agent creator scope, and collab access using scoped ids.

Those are covered by the merged tests (`tenant-isolation.test.ts`, `authorization.test.ts`,
`agent/scope.test.ts`, `agent/registry-service.test.ts`, `draft-tools.test.ts`, `api-permissions.test.ts`,
and collab tests). The live purpose of Walk A is the human allow path and the Access UI.

---

## Walk B — AI settings (L94, merged; live walk owed)

Design intent: [`DECISION-AI-SETTINGS-IA-AND-MODEL-PICKER.md`](./DECISION-AI-SETTINGS-IA-AND-MODEL-PICKER.md).
L94 merged as `8893a234`; label-table fix `347a144b`. After the fresh seed above (mandatory — the old
panel referenced deleted components), run B1–B12 as admin at 1440, then 375. Record API JSON, console
output and screenshots; never record the draft key.

### B1. IA and URLs

1. Sidebar has a top-level **AI** section containing **AI & LLM** and **Agents** as peers. **Settings**
   must not contain AI & LLM or Agents. Integrations and Access remain under Settings.
2. `/admin/settings/ai` renders title **AI & LLM**; hard reload keeps it.
   `/admin/settings/integrations` renders title **Integrations** and contains no provider/API-key form.
   `/admin/settings/agents` still renders the Agents surface.
3. Open every AI tab by click; no route is blank or stuck loading.

### B2. Tabs (AI and Integrations)

1. AI & LLM tabs, in order: **Providers**, **API keys**, **Models**, **Organization policy**, **Usage**;
   the tab list is labelled **AI & LLM sections**. The Organization policy panel contains the
   **Team member policy** and **Effective policy** sections.
2. Integrations tabs, in order: **Email & delivery**, **In-app inbox**, **Webhooks**, **External OAuth**;
   the tab list is labelled **Integrations sections**; the old collapsible sections are gone.
3. Keyboard: ArrowLeft/ArrowRight wrap, Home/End move, focus follows selection; each tab shows its panel
   and hiding is via hidden state (not unmounted) so switching back preserves field edits. No
   missing-label placeholders.

### B3. Provider cards, grouping and truth

1. **Providers** groups **Platform providers** and **Organization providers**. Platform cards are
   read-only (no edit/delete/key controls); organization cards allow edit.
2. Fresh seed (no platform credential): platform cards show **No platform-funded models** (they do
   not carry the "No key yet" chip); organization providers without a key show **No key yet — add one
   on API keys**; no card carries **Platform default route** until optional platform setup is done;
   no provider is presented as default. Record this boundary.
3. Create an organization provider (B4): before a key it says **No key yet — add one on API keys**;
   after B6 succeeds it says **Your key attached**. If a key can be disabled/revoked live, the card
   reads **Key attached but inactive** and carries no platform-funding chip; restore it afterwards.
4. If optional platform setup was done: the configured default platform provider shows
   **Platform default route** and **Platform-funded models available**, and only that route carries
   Platform default route; a default provider may legitimately show both default + funded. Other
   platform cards keep **No platform-funded models**. This is the OpenAI/Anthropic/OpenRouter truth:
   platform providers are shared endpoints; default is a configuration choice, not a synonym for
   being listed.
5. If the page/API exposes platform provider JSON to the tenant, confirm platform `baseUrl` is
   redacted/null and no internal platform credential is exposed.

### B4. Add an organization provider

1. **Add provider**; name `Walk OpenRouter`, kind `OpenAI-compatible`, base URL from `.env`
   `OPENAI_BASE_URL` (`https://openrouter.ai/api/v1`). Expect **Provider created.** and the provider
   under **Organization providers**.
2. Refresh: the provider persists; its Models tab has no models for it yet.

### B5. Fetch models with a draft key (read-only)

1. **API keys** → add-key form; choose `Walk OpenRouter`; label e.g. `Walk OpenRouter key`; paste
   `OPENAI_API_KEY` from `.env`. Do not save yet.
2. Click **Fetch models**. Expect **Connection test passed — N models in M ms.** (OpenRouter returned
   460 at 15:03 ET; record the actual count and latency). No credential appears in the list, Models
   gains no rows, and the key does not appear in any response, toast, DOM or console log.
3. With restrict not ticked the picker is not shown; tick **Restrict this key to selected models** to
   expose the preview rows. The picker is paged 20/page (about 23 pages for 460), with
   First/Previous/Page N of Y/Next/Last and a search box; the selected count reflects chosen rows.
4. Search `openai/gpt-4o-mini`; select the first matching row. Search `openai/gpt-4.1-mini`; select one.
   Confirm **2 selected**; move to another page and confirm the selection survives; search a non-match
   and expect **No models match this search.** Clear the search before checking the count.
5. Negative: change the draft key to an invalid value (e.g. `sk-invalid-walk`), click **Fetch models**
   → typed inline failure, no credential/list/model change; restore the real key. A key edit or
   re-fetch clears stale preview/selection.
6. Preview rows colliding with unavailable catalogue rows must not be selectable/imported (component
   test); if a disabled row is seeded, confirm it is absent from the choices.

### B6. Add the key: selected models imported before the credential

1. With 2 selected models and restrict ticked, click **Add API key**. Expect **API key added.**; the
   card shows the label, provider, funding **Organization-funded (BYOK)**, status **Active**, and
   last4. Open **Edit**: **Restrict this key to selected models** is checked and the picker reports
   **2 selected**. The key must never reappear in the DOM or responses.
2. **Models**: exactly the two selected model IDs appear, with source **Manual**; the full fetched
   catalogue (≈460) is **not** imported by the save. The credential's allowlist/default match exactly
   those IDs (and the default, if one was chosen in the form); capture the credential JSON; no
   following refresh is needed.
3. If network/DevTools is available, record the order: preview → add-model request(s) → single
   create-credential POST; no post-create refresh or PATCH. A failed model add leaves no credential
   (component test `llm-admin-components.test.tsx` covers failure and error retention; do not inject
   faults in the live pass).
4. `GET /api/integrations/yogastore/llm/composer-eligibility?agentType=site_builder` exposes the
   selected models via BYOK; no platform models are present without a platform key.

### B7. Models table search, filter, pagination and refresh

1. Search the **Models** table for `gpt-4o-mini` and `gpt-4.1-mini`; filter provider to
   `Walk OpenRouter`; clear the filter; confirm row counts and matches. If a selected provider filter
   disappears, the table resets to all providers.
2. On the key card click **Refresh models** (the full-catalogue path). Expect a refresh notice with
   fetched/marked-unavailable counts; the table now contains the provider catalogue with 25/page and
   search/provider filter; page through First/Previous/Next/Last; assert the page count and that the
   key allowlist is still only the two IDs.
3. Confirm disabled/unavailable rows are not offered when adding a key (if any exist). The platform
   console's Models table remains unbounded by design (D-042); do not treat that as a Walk B failure.
4. **Usage** renders (even zero usage) with no error.

### B8. Organization policy, team-member policy and effective policy

1. Open **Organization policy**: default model, allowlist and limits render; the allowlist uses the
   same searchable/paged picker. Search and page; check selection count; do not save unless you restore
   the prior value.
2. **Team member policy**: the member selector and its default/allowlist picker render; pick a member
   and assert the controls; cancel/reset without changing seeded policies.
3. **Effective policy** shows current org/member/platform data; empty states read cleanly; no missing
   labels.
4. Known follow-up: key-edit, policy and member pickers may still list unavailable catalogue rows
   (D-041); record it rather than blocking Walk B. Models paging/search is B7's acceptance.

### B9. Agents composer uses only the selected models

1. Open `/admin/agents/create?agentType=site_builder` as admin. The composer's model choices are the
   selected allowlisted models (plus platform models only if optional platform setup/funding exists);
   provider/credential choice is the new BYOK key; no unrelated model from the 460 appears and there
   is no blocked/no-model state.
2. Optional: choose one model and create a run; if the provider key has credit the run starts with that
   model, if not record the provider error and do not count it as a UI failure. At minimum capture the
   composer model options and eligibility JSON.
3. Do not print the key; the composer authority/actor line is covered by Walk C actor checks.

### B10. Role and API security

1. In a separate context sign in as `editor@zitadel.localhost`: no **AI & LLM** nav entry
   (integrations:manage missing); `/admin/settings/ai` shows a permission/denied state or redirect,
   not the console; AI API endpoints return 403. The Agents surface remains visible/usable. Record
   status codes.
2. As admin, call the preview route with another org or a nonexistent provider id → 404/403, never
   data; call it as the editor → 403. Responses never echo the draft key; no audit/console output
   prints it.
3. Confirm tenant `GET` provider JSON has platform `baseUrl: null` and exposes no Vault paths or
   platform credential ids.

### B11. Responsive, keyboard and console

1. At 1440 and 375: AI, Integrations and composer pages have no page-level horizontal scroll
   (`document.documentElement.scrollWidth` at 375 must fit); overflowing tables/tabs scroll inside
   their own containers. Capture 375 px frames. Provider badges wrap; add-key form, picker and pager
   remain usable at 375.
2. Repeat tab keyboard traversal at 375 and confirm visible focus.
3. Zero console errors/unhandled rejections on AI, Integrations and Agents; no missing-label or raw
   translation-key text; no blank panels.

### B12. Locale and known boundaries (record, do not fail)

1. With admin language `fr-CA`, the **Integrations** panel title/description and four tab copy are
   French; the AI console labels remain English (D-040). If language is not switched, note the prior
   fr-CA unit coverage.
2. Record these known non-blocking boundaries: D-039 (selected preview models become
   `source: manual` via one add per model), D-040, D-041, D-042, and the fresh-seed platform-credential
   boundary in B3.

---

## Walk C — Strict agent actors (still owed)

Run [`LIVE-VERIFY-AGENT-ACTORS.md`](./LIVE-VERIFY-AGENT-ACTORS.md) on this same seeded stack. Its
preconditions differ only in that `pnpm seed:admin-registry` has already run in the preconditions above.
The checks cover:

- Create-with-AI authority line and `GET /api/agents/authority`;
- task run-history reviewer column and audit payloads (no `actorId`/`onBehalfOf`, actor objects only);
- reviewer queue `requestedBy`, run-workspace review status, kill-switch `updatedBy`;
- approval/draft audit shapes and the review-request notification;
- page/label sanity on `/admin`, `/admin/settings/agents`, review, run workspace and policy.

If the walk needs a review/task fixture, use the fixture/cleanup guidance in that document and leave the
queue empty afterwards.

---

## Pass/fail and evidence

The combined pass is green when:

- **Walk A:** A1 toggles persist after reload; A2 seeded memberships are visible and consistent; A3 the
  marketing user can edit/save the marketing-folder home layout and gets **200** on the corroborating
  PUT; A4 colon-slug creation returns **400**; the Access frame/nav checks at 1440/375 pass; 0 console
  errors on the Access pages.
- **Walk B:** B1–B12 pass: the **AI** nav section puts AI & LLM and Agents outside Settings; the
  Integrations page has the four tabs and no AI form; provider cards show the truthful badges
  (fresh-seed negative state recorded, or positive default/funded after optional platform setup);
  fetch-before-save leaves no key/model row; the paged/searchable picker selects exactly two models;
  save imports them before the credential with a matching allowlist; Models paging/search/refresh
  works; the composer exposes only allowlisted models; editor/API guards hold; 1440/375 and keyboard
  checks pass; 0 console errors.
- **Walk C:** every actor shown in UI/API is a display object or neutral copy; no raw user id appears as
  an actor name.

Save screenshots and API/console captures under `docs/2026-12-25/walk-evidence/` (suggested names:
`authz-1440-folder-rules.png`, `authz-1440-team-members.png`, `authz-marketing-save.json`,
`ai-settings-1440.png`, `ai-models-1440.png`, `ai-composer-1440.png`, `ai-375.png`,
`ai-settings-api.json`, plus 375 px frames). Record failures and follow-ups in
`docs/progress/discoveries.md`; do not paper over a failing auth check with a UI-only change.
