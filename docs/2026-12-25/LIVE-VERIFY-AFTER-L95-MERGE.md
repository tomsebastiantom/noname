# Combined live verification after the L95 merge

**Date:** 2026-12-25
**Merged revision:** `2cd7df31` (`main`, tag `l95-merged`; fast-forward from `22c7fd91`)
**Owner:** the user (combined live pass after merge)
**Status:** owed — no L95 live walk has been run on the merged stack yet.

This checklist combines the live walks that are still owed after the L95 merge:

- **Walk A — Access + org-scoped authorization (L95, new).** This is the acceptance walk for the
  merged P0/P1 fix. It also rechecks the L93 Access workspace frame and nav after the fresh seed.
- **Walk B — AI settings (L94, still owed after `8893a234`).** The L94 decision explicitly left the
  live walk for after merge; the clean reset+seed below is also its precondition.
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

## Walk B — AI settings (L94, still owed)

Read [`DECISION-AI-SETTINGS-IA-AND-MODEL-PICKER.md`](./DECISION-AI-SETTINGS-IA-AND-MODEL-PICKER.md) for
design intent. After the fresh seed above (mandatory for L94 — the old panel referenced deleted
components), check at 1440 and 375:

1. **AI nav section:** Settings has its own **AI & LLM** entry with **Agents** as a peer; the old
   `AI & LLM` mega-panel is no longer under Integrations. Check the Agents page still renders.
2. **Integrations:** the external integrations groups use the tabbed/collapsible layout from L94; no
   missing-label or blank-copy errors; keyboard tab movement works.
3. **AI & LLM tabs:** Providers, Models, Policies, Usage tabs are present.
4. **Providers:** provider cards show truthful role/funding badges (default route versus own/inactive key)
   and the credential source.
5. **Models picker:** search, 20-per-page pagination, selection persistence across pages/filters, and
   the 25-per-page tenant Models table with search/provider filter/page controls work.
6. **Add-key fetch flow:** fetch models in a draft key preview, select models, add them before the
   credential is created; cancel/close leaves no key; a failed add creates no credential.
7. **Console/network:** no missing-label or console errors; note any gaps against the L94 decision in
   the discoveries ledger.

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
- **Walk B:** AI tabs, provider badges, model picker paging/search/selection and the fetch-before-key
  flow render and behave; Integrations/Agents navigation is intact; no missing-label errors.
- **Walk C:** every actor shown in UI/API is a display object or neutral copy; no raw user id appears as
  an actor name.

Save screenshots and API/console captures under `docs/2026-12-25/walk-evidence/` (suggested names:
`authz-1440-folder-rules.png`, `authz-1440-team-members.png`, `authz-marketing-save.json`,
`ai-settings-1440.png`, plus 375 px frames). Record failures and follow-ups in
`docs/progress/discoveries.md`; do not paper over a failing auth check with a UI-only change.
