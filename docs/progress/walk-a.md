# walk-a — live walks W1 / W4 / W5 / W8+W12 and D5 S4 (D1.1, D1.2, D2.1–D2.4)

**Lane:** walk-a (live walks, read-only — **no product code changed**)
**Stack:** merged `main` @ `83fc3940`. API `127.0.0.1:3100`, edge `127.0.0.1:8787`, client
`http://yogastore.localhost:5173`, Postgres NodePort `30432` (db `app`, user `noname`).
Tenant host `yogastore.localhost`, admin `admin@zitadel.localhost`, org `398655937176469540`.
**Credentials:** admin session minted with the brief's recipe (`POST /api/auth/yogastore/login`, 64-char
`codeVerifier`, `clientId 399159788279169070`, `redirectUri http://localhost:5173/auth/callback`);
token kept in `sessionStorage['noname:access_token']` for the browser and in
`.dsh/scratch/token.txt` for `curl` (`Authorization: Bearer …`, `Host: yogastore.localhost`).
**Date:** 2026-12-08/09 (America/New_York). Timestamps below are UTC.

## Verdict table

| Walk | Result | One-line evidence |
|---|---|---|
| **D1.1** preview context + URL hygiene | **PASS** | Locale→`fr-FR`, Audience→`vip`, Revision→`preview`, Changeset→`2382f043`: each **exactly 1 reload**, value kept, `location.search` stayed `?edit=true`; `GET /api/preview/session` carried each axis |
| **D1.2** context survives an internal link | **PARTIAL** | context + clean URL survive (`/account/communication-preferences`, `audienceKey:"vip"`, empty search, banner carries); "renders the bound variant" **not provable** — no audience→variant binding exists, banner says `no binding for this page, showing the default variant` |
| **D2.1** share needs no session | **PASS** | anonymous browser (storage+cookies cleared): review page with Page `/`, Changeset, Approve/Request changes, **no login redirect**; `curl` no-credentials **200**, 3 634 B, no `Location` |
| **D2.2** approve records | **PASS** | reviewer page renders `Walk-a preview marker` + `Previewing audience vip`; Approve → `Approved — 2026-12-09 04:38 UTC`; editor Refresh status `Waiting for review` → **`Approved`** |
| **D2.3** republish → stale | **PASS** | editor `Approved — stale, the changeset was republished`; review page warning `This changeset was republished after it was approved…` |
| **D2.4** revoke + 10-min cookie | **PASS (sampled)** | share URL **404 immediately** after Revoke; reviewer page still resolved the changeset at +26 s; at +18 min `GET /api/preview/session` → `{active:false}`, `/` renders live with **no** preview banner and no login redirect |
| **W1** two-tab reorder / cross-column | **FAIL — blocked on fix** | reorder and cross-column move made in tab B **appeared in tab A** (~1 s), then the cross-column move **reverted ~5 s later** and the tree **oscillated** every 4–9 s while two tabs were open. No console errors, never a duplicate element in one snapshot. Lead accepted as a real defect (collab persist lock-timeout / stale re-import); not re-tested pending that fix |
| **W4** comment → carry-forward → orphan → resolve | **PASS** | comment on S1 → S2 returns it `carriedFromSnapshotId:S1` → S3 (section deleted) returns `orphaned:true` → UI Resolve → `resolved`, counts `1 open · 1 resolved · 1 orphaned`; DB rows match |
| **W5** trace / promote | **PASS** | approve → trace `allowed:true`; republish → `stale_approval` blocker, promote **409**; `{"acknowledge":true}` → **200 `{promoted:1}`**, trace step `Promoted to live by 398655937177124900, accepting: stale_approval.`, audit row `preview.changeset.promoted` `{promoted:1, blockersAcknowledged:["stale_approval"]}`; second promote (even with ack) **409 closed**. Truncated blocker: not stageable live (needs 20 001 preview rows) — code + unit evidence only |
| **W8 / W12** host purge | **PASS** | rename `yogastore`→`yogastore-renamed` **200**; **same second** `resolve/yogastore-renamed` **404→200** (negative entry purged) and `resolve/yogastore` **200→404** (positive entry purged, no ≤330 s wait); browser new host loads storefront, old host stops resolving; revert behaves identically; directory projection + audit rows verified |

Environment changes this lane made to **stage** the walks (data only, no code):

| Change | Why | How |
|---|---|---|
| `tenant_settings.locales = ["en-US","fr-FR"]` | Locale selector had a single option | `PUT /api/documents/tenant_settings/default` (this exposed **DEF-1**) |
| audience definition `vip` v1, active | Audience selector had **zero** definitions | `POST /api/audiences/definitions` → `…/versions` → `…/versions/1/activate` (expiry `{"afterMs":86400000}` is required — `{}` is refused) |
| `home` draft edits (header → `Walk-a preview marker`, promo → `Walk-a republished promo`, intro → `Walk-a W5 republished after approval`; later **header deleted**) | a preview render must differ from live, and W4 needs a section to delete | `PUT /api/documents/layout/c00a90ec-1839-413b-bd59-49fc64eef895` (original spec backed up at `.dsh/scratch/live-home.json`) |
| changesets: **S1** `2382f043-4ff0-436e-8eb8-a7acc15a3083` (D2/comments seed), **S2** `1c89c2a5-b36f-4502-bbf3-ad8a0b308c28` (carry-forward), **S3** `21e83a28-6e54-41e7-8a62-dd4347ffcaba` (header deleted, promoted) | review links, comments and promotion need changesets | `POST /api/documents/snapshots` + `POST …/snapshots/:id/publish {"documentIds":["c00a90ec…"]}` |
| share links: #1 `…xSRg…`, #2 `…h_2mCjE9…`, W5 `6OaTWkVLBlPDm8Eolo5IlkTR` | D2 + W5 | toolbar `Share for review`, and `POST /api/preview/shares` |
| tenant slug renamed twice and reverted to `yogastore` | W8 | `PUT /api/tenants/domain` |

---

## D5 S4 checklist

### D1.1 — preview context + URL hygiene — **PASS**

Editor: `http://yogastore.localhost:5173/?edit=true` as the tenant admin. The four toolbar `<select>`s
were driven through the page's own elements (native setter + `change` event) because the DSH sidebar
browser cannot open a native select popup — the app's `onChange` handler is what ran. Reload count was
measured with a `pagehide` listener (delta 1 = one navigation) plus `performance.timeOrigin`:
exactly one `location.replace` per change, matching `use-preview-context.ts:99-100`
(`savePreviewAxes()` then `window.location.replace(editorUrlWithoutPreviewParams(...))`).

| Step | Value before → after | Reloads | Select after | `location.search` | `GET /api/preview/session` after |
|---|---|---|---|---|---|
| Locale | `""` → `fr-FR` | **1** (`1796789853727` → `1796789870555`) | `fr-FR` | `?edit=true` | `{active:true, environment:"live", locale:"fr-FR", audienceKey:null, snapshotId:null}` |
| Audience | `""` → `vip` | **1** (`…870555` → `…897184`) | `vip` | `?edit=true` | `{…, audienceKey:"vip"}` |
| Revision | `live` → `preview` | **1** (`…897184` → `…918148`) | `preview` | `?edit=true` | `{…, environment:"preview"}` |
| Changeset | `""` → `2382f043…` | **1** (`…918148` → `…933478`) | `2382f043…` | `?edit=true` | `{…, snapshotId:"2382f043…"}` |

No URL ever carried `locale`, `previewAudience` or `snapshotId` — every read was exactly `?edit=true`;
the context lives in the HttpOnly `nn_preview` cookie (`document.cookie` cannot see it, which is the
design; the server-side session read is the evidence).

### D1.2 — context survives an internal link — **PARTIAL (context PASS, variant not provable)**

- Preconditions missing in this database: exactly **one public page**
  (`GET /api/documents/page_tree/main` → `pages:[{id:"home", slug:{en-US:"/"}, pageId:"home"}]`) and
  **no experience binding** (`GET /api/audiences/definitions/vip/experience-bindings` → `[]`). The
  storefront says so itself: `Previewing audience vip — no binding for this page, showing the default
  variant`. There is therefore no "audience variant" to compare against the default.
- What **is** proven: with the preview context (audience `vip`, `fr-FR`) the reviewer/editor browser
  clicked the internal link `Preferences` → `http://yogastore.localhost:5173/account/communication-preferences`,
  `location.search === ""` (clean), `GET /api/preview/session` still
  `{active:true, environment:"preview", snapshotId:"70a4c017…", audienceKey:"vip", locale:"fr-FR"}`,
  and the banner `Previewing audience vip — …` carried onto the next page.
- Approximation recorded: the "private window" check was performed by clearing storage/cookies in the
  same tab; the DSH sidebar browser has no separate private context.

### D2.1 — share for review needs no session — **PASS**

- Toolbar: Changeset `2382f043…` → **Share for review** → read-only input
  `http://yogastore.localhost:5173/api/preview/share/eyJvcmciOiIzOTg2NTU5Mzcx…xSRg…`
  (link #2 after a tab close: `…/share/eyJvcmciOiIzOTg2NTU5Mzcx…h_2mCjE9hBRhP96pI-…`).
- **Anonymous (no credentials):** same tab, `sessionStorage.clear()` + every `document.cookie` name
  expired → `sessionStorage` empty, `document.cookie` empty → open the share URL. Rendered:
  `Review this page`, pill `Waiting for review`, `Page /`, `Changeset 2382f043`, `Locale fr-FR`,
  `Audience vip`, `Link expires 2026-12-23`, `Open the page`, `Approve this version`,
  `Request changes`, comment box — **no login redirect, no `/login?redirect=`**.
- `curl` with no credentials: **HTTP 200**, 3 634 bytes, no `Location`, body contains
  `Approve this version` and `Request changes` (`.dsh/scratch/share-anon.html`).

### D2.2 — approve records — **PASS**

- Reviewer opens the page (`Open the page` → `/`): banner
  `Previewing audience vip — no binding for this page, showing the default variant` +
  `Previewing unpublished changes — this page is resolved from the preview environment.`, and the page
  renders **`Walk-a preview marker`** — the changeset's content (live rendered `Welcome to Noname` at
  that moment). Audience is bound to the share (`Audience vip` on the review page) and named in the
  banner; the *variant* itself cannot exist (no binding, see D1.2).
- `Approve this version` → pill `Approved`, `Decision Approved — 2026-12-09 04:38 UTC`.
- Editor **Refresh status** → `Waiting for review` → **`Approved`**; notice
  `Review link created — copy it to the reviewer.`; review headline `Approved at revision 6ee7d499 — ready to promote.`
- Note: `Open the page` is an `<a href="/">` in the server-rendered page; `browser_click` on it did not
  navigate in the DSH browser, so `/` was opened by navigation. Tooling approximation, not a product
  failure (the href and the anchor exist in the HTML).

### D2.3 — republish makes it stale — **PASS**

- Republished the **same** changeset after a draft edit (`POST /api/documents/snapshots/2382f043…/publish
  {"documentIds":["c00a90ec…"]}` → `{"published":1}`; preview row `updated_at` moved to `04:39:27.544Z`).
- Editor **Refresh status** → **`Approved — stale, the changeset was republished`**; the collapsed Review
  row reads `Approved, but the changeset was republished since — the approval is stale.` (strings from
  `SHARE_STATE_LABEL`, `preview-context.ts`).
- Review page reload: pill `Approved` + warning `This changeset was republished after it was approved,
  so the approval no longer describes what is published to preview.`

### D2.4 — revoke + the 10-minute cookie — **PASS (sampled)**

- Editor **Revoke link** → notice `Review link revoked — it answers 404 from now on.`; label
  `Link revoked — stale, the changeset was republished`.
- **Immediately**: `curl` share #2 → **404**; body `This review link is no longer available` /
  `The agency has revoked it.` (`.dsh/scratch/share2-after-revoke.html`); browser reload also 404.
- **Already-open reviewer page:** the review share session cookie was minted at
  `2026-12-09T04:40:04Z` (`REVIEW_SHARE_SESSION_TTL_MS = 10 min`,
  `packages/server/src/domains/preview/token.ts`). At `04:40:30Z` (+26 s) `http://yogastore.localhost:5173/`
  still rendered `Walk-a republished promo` with `Previewing unpublished changes` — the documented
  ≤10 min window. At `04:58:15Z` (+18 min 11 s) the same URL rendered **no** preview banner and
  `GET /api/preview/session` → **`{active:false}`**, with the page still 200 and **no login redirect**.
  The exact drop instant was not sampled because the API origin was down 04:49–04:57 (see OBS-3); the
  bound is the cookie's own 600 s max-age.

---

## W1 (D6 / L15) — two editor tabs, reorder + cross-column move — **FAIL (blocked on collab fix)**

**Method.** Two sidebar tabs on `http://yogastore.localhost:5173/?edit=true`, same admin. The DSH
browser drives one tab at a time, so tab A carried a 250 ms recorder (layer-tree rows + status +
`window.error`/`console.error` capture into `window.__w1.log`); the drags were executed in tab B as
synthetic `DragEvent`s (`dragstart` with `dataTransfer` MIME `application/x-noname-layer-id`, then
`dragover`/`drop` with the target row's real rect) — the layer tree's own handlers
(`packages/client/src/editor/components/layers/LayerTreePanel.tsx`), because a native HTML5 drag cannot
be produced through the tool API. Same-account second tab is deliberately not listed as a peer
(`remoteCollabPeers`, `packages/client/src/editor/collab/presence.ts:35-46`), so `Editing alone` on both
tabs is expected and is **not** evidence of a broken socket.

**What passed.** Tab A observed tab B's edits within ~1 s:

```
04:40:50.659  main,header,promo,intro,actions,cta      start
04:41:20.184  main,promo,header,intro,actions,cta      reorder made in tab B (promo before header)
04:41:27.169  main,promo,header,actions,cta,intro      cross-column move made in tab B (intro inside actions)
```

- reorder in B **appeared in A** ✅
- cross-column move in B **appeared in A** ✅, exactly once (no duplicate) ✅
- no `window.error` / `console.error` in either tab ✅

**What failed.** The cross-column move did not settle — it reverted ~5 s after it was applied, and with
both tabs open the tree then oscillated:

```
04:41:32.175  main,promo,header,intro,actions,cta      intro back under main — no user action
```

Reproduction #2 (fresh tab B, one cross-parent drag `cta` out of `actions` to after `header`, sampled
every 600 ms): applied at t+0 (`main,promo,header,cta,actions,intro`), **reverted at t+4.8 s**
(`main,promo,header,actions,cta,intro`).

Reproduction #3 (two tabs, cross-parent `intro` from inside `actions` to before `promo`, sampled every
700 ms) — **oscillation, three states in 12 s**:

```
t+0.0s  main,intro,promo,header,actions,cta      applied
t+4.9s  main,promo,header,actions,cta,intro      reverted
t+9.1s  main,intro,promo,header,actions,cta      re-applied (no user action)
```

Control: with the second tab closed, the same cross-parent move stayed applied for the whole ~9 s
observation window (13 samples), no errors. So this is a two-client behaviour, not drag recognition.

**No duplicates:** every sampled snapshot contained each element id exactly once; what fails is the
*stability* of the move (applied → undone → re-applied).

**Suspected source** (lead has taken both as fix lanes; recorded here, nothing fixed in this lane):

1. `packages/server/src/domains/collab/layout-room.ts:125-172` — `persistRoom()` runs on
   `SNAPSHOT_DEBOUNCE_MS = 5_000` (`:29`); when the collab doc diverged and Postgres "moved", it calls
   `reimportRoomSpecFromDb(room, dbSpec)` (`:141-145`, `:159-162`), which diff-applies an **older DB
   spec over the live collab doc** (`:90-101`) and publishes it to every peer. The observed 5 s revert
   cadence matches this timer. Two tabs persisting the same document concurrently hit
   `lock_timeout` (55P03) on `collab_automerge_chunks`; the failed persist leaves the room's
   `baselineSpec` behind, so the next persist treats Postgres as "moved" and re-imports the stale row.
   The uncaught `DrizzleQueryError` also killed the API process (OBS-3 — root-caused by the lead).
2. `packages/client/src/editor/collab/use-layout-collab.ts:286-301` — `applyLocalSpec()` diffs from
   `lastSpecRef.current`; two clients each holding a slightly different `lastSpecRef` can replay an
   older tree over a newer one, and `.on("change")` (`:207-216`) treats any change it did not originate
   while its own `applyingLocalRef` flag was set as remote — which is what lets the tabs trade the same
   element between parents.

**Verdict: FAIL** per acceptance ("cross-column move appears once, no duplicate, no console error"):
it appears once and never duplicates, but it does not stay. Per the lead: **blocked on the collab fix,
not re-tested**.

---

## W4 (D3 comments) — create → republish carry-forward → delete section (orphan) → resolve — **PASS**

1. **Create a section comment on S1** (`2382f043…`):
   `POST /api/preview/comments {"snapshotId":"2382f043…","pageKey":"home","elementId":"header","locale":"en-US","body":"W4 walk-a: the header copy needs a clearer promise (section comment)."}`
   → **201**, `id 11863b4c-01be-4e90-a7ef-73ad90502625`, `elementId:"header"`,
   `elementPath:"TextBase"`, `orphaned:false`. (A changeset-level note `04d3305a…` was also created by
   an earlier malformed call — see "observations"; it is a whole-version thread, not the section one.)
2. **Republish to a later changeset** — `POST /api/documents/snapshots {"label":"walk-a W4 s2 (carry-forward)"}`
   → **S2 `1c89c2a5-b36f-4502-bbf3-ad8a0b308c28`**, then `POST …/snapshots/S2/publish
   {"documentIds":["c00a90ec…"]}` → `{"published":1}`.
   `GET /api/preview/comments?snapshotId=S2&pageKey=home` → the thread is returned with
   **`carriedFromSnapshotId:"2382f043…"`**, `orphaned:false`; `counts {open:2, resolved:0, orphaned:0}`.
3. **Delete the section and publish S3** — `PUT /api/documents/layout/c00a90ec…` with `header` removed
   from `elements` and from `main.children` (`before children: intro,promo,header,actions` →
   `after: intro,promo,actions`), then S3 `21e83a28-6e54-41e7-8a62-dd4347ffcaba` + publish
   (`{"published":1}`). `GET …/comments?snapshotId=S3&pageKey=home` → the anchored thread is now
   **`orphaned:true`**, `carriedFromSnapshotId:"2382f043…"`, `counts {open:2, resolved:0, orphaned:1}`.
4. **UI** (editor, changeset S3 selected, **Review** panel opened): header line
   `2 open · 0 resolved · 1 orphaned on this page`; group **`Orphaned — TextBase`** with the body, badge
   `orphaned`, `carried from 2382f043`, and a **Resolve** button; decision trace
   `Approved revision none · current 582cf475`, `On this version: 2 open · 0 resolved · 2 carried from
   earlier changesets`.
5. **Resolve in the UI** (the orphaned thread's button) → notice `Comment resolved.`, counts
   `1 open · 1 resolved · 1 orphaned on this page`, the thread shows `resolved` + `Reopen`, and the
   group label drops `Orphaned`.
6. **DB** (`select id, snapshot_id, page_key, element_id, element_path, resolved_at is not null,
   author_kind from preview_comments`):
   `11863b4c… | 2382f043… | home | header | TextBase | t | member` and the changeset-level
   `04d3305a… | 2382f043… | home | (null) | (null) | f | member`.

**Verdict: PASS.** Creation was done over the API path (deterministic anchor) and steps 4–5 were done
through the shipped review panel, so both the derivation (carry-forward/orphan are reads, not writes —
`packages/server/src/domains/preview/comments.ts:237-267`) and the UI are exercised.

---

## W5 (D4 trace / promote) — promote → stale approval → acknowledge → attributed; closed always 409 — **PASS**

Changeset **S3** `21e83a28…` (open, answer with the header deleted) and a fresh share
`6OaTWkVLBlPDm8Eolo5IlkTR` (audience `vip`):

1. `POST /api/preview/share/<token>/approval {"decision":"approved"}` → **200**
   `state:"approved"`, `decidedAt 05:02:16.127Z`.
   `GET /api/preview/changesets/S3/trace` → `promotion {allowed:true, blockers:[]}`,
   `revision {approvedFingerprint == currentFingerprint == 582cf475…, matches:true}`,
   `verdict {decision:"approved", stale:false}`,
   `comments {open:1, resolved:1, carried:2}`, timeline `changeset_created → share_issued → approved`.
2. **Republish after the approval** (`PUT` draft: intro → `Walk-a W5 republished after approval`, then
   `POST …/snapshots/S3/publish`) → trace:
   `revision {approvedFingerprint:"582cf475…", currentFingerprint:"f49eea6e…", matches:false}`,
   `verdict {stale:true}`, `promotion {allowed:false, blockers:[{code:"stale_approval", message:"The
   changeset was republished after it was approved, so the approval no longer describes what is
   published to preview."}]}`.
3. **Promote without acknowledgement** → `POST /api/documents/snapshots/S3/promote {}` →
   **409** `{"error":"The changeset was republished after it was approved, …","code":"CONFLICT"}`.
4. **Acknowledge** → `POST …/promote {"acknowledge":true}` → **200** `{"data":{"promoted":1}}`.
5. **Attribution** — trace after promotion: `changeset.state:"promoted"`,
   `promotedAt:"2026-12-09T05:03:01.566Z"`, blockers now
   `[changeset_closed, stale_approval]`, and the timeline step
   `{"kind":"changeset_promoted","actor":"Agency member","detail":"Promoted to live by 398655937177124900, accepting: stale_approval."}`.
   Audit row (`select actor_id, actor_type, action, metadata from evidence_audit_events where
   subject_id='21e83a28…'`): `398655937177124900 | user | preview.changeset.promoted |
   {"promoted": 1, "blockersAcknowledged": ["stale_approval"]}`.
6. **Closed is always a refusal** → the same promote **with** `{"acknowledge":true}` again →
   **409** `{"error":"This changeset is promoted; it cannot be promoted again.","code":"CONFLICT"}`.
   That is the designed rule (`packages/server/src/domains/documents/http/routes/snapshots.ts:34-38`
   acknowledgeable = only `no_approval | changes_requested | stale_approval`; `:137-146` refuses the
   first un-acknowledgeable blocker before any acknowledgement is considered).
7. **Truncated** (`fingerprint_truncated`): **not stageable live** — `snapshotRevision` sets it only
   above `FINGERPRINT_ROW_CAP = 20_000` preview rows
   (`packages/server/src/domains/preview/shares.ts:233,254`), and this tenant has ≤1 preview row per
   layout. Evidence is code + tests: `trace.test.ts:386-412` (truncated revision must not be trusted,
   blocker `fingerprint_truncated`) and `snapshots.test.ts:197` (a promote over it is 409 even with
   `acknowledge:true`). Recorded as **verified by test, not observed live** — the walk's acceptance says
   "closed/truncated always 409"; the closed half is observed, the truncated half is only proven by the
   guard's own tests.

---

## W8 / W12 (G1 / L9 host purge) — rename domain → caches drop within TTL → old host stops uncached — **PASS**

Pre-state (05:04:40Z): `yogastore` resolves (`GET /api/tenants/resolve/yogastore` → 200,
`orgId 398655937176469540`), and `yogastore-renamed` is a **404** — the edge `resolveSite` caches
`slug:yogastore` positive for 300 s (+≤10 % jitter) and `slug:yogastore-renamed` **negative** for 60 s,
so both stale answers were deliberately planted before the rename. The purge endpoint refuses an
unsigned call: `POST /internal/cache/slug-invalidate` → **401 `{"error":"Invalid auth signature","reason":"missing"}`**.

Rename (`PUT /api/tenants/domain {"slug":"yogastore-renamed"}`, tenant token) → **200** at
`05:06:11.622Z`, `{orgId:"398655937176469540", slug:"yogastore-renamed"}`.

**Same second, no TTL wait:**

| Check | Before rename | Immediately after | Meaning |
|---|---|---|---|
| `GET /api/tenants/resolve/yogastore-renamed` | 404 (negative cached) | **200** `{orgId…, slug:"yogastore-renamed"}` | `slug:yogastore-renamed` was purged — the freshly claimed host is reachable at once |
| `GET /api/tenants/resolve/yogastore` | 200 (positive cached) | **404** `{"error":"org id required (JWT, URL path, or Host)"}` | `slug:yogastore` was purged — the old host stopped resolving without waiting ≤330 s |

Browser (anonymous — storage and cookies cleared, so the host is what decides the tenant):
`http://yogastore-renamed.localhost:5173/` → storefront renders
(`Sign in`, `Walk-a W5 republished after approval`, `Walk-a republished promo`, `Get started`);
`http://yogastore.localhost:5173/` → **stops resolving**; the client renders a bare
`Error: HTTP 400` (the API's `org id required` 400 surfaces as an unhandled error string, not a
designed "site not found" page — see observations).

Audit (`evidence_audit_events`, org `398655937176469540`): newest row
`tenant.slug.changed | actor 398655937177124900 | {"via":"tenant","slug":"yogastore-renamed","previousSlug":"yogastore","directorySync":"pending","edgeInvalidation":"requested"}`
and **no** `tenant.slug.change_incomplete` row — i.e. the purge and the directory sync both succeeded
(a failed purge would have answered 503 and written the incomplete row,
`packages/server/src/domains/tenant/site-domain.ts:311-351`). Directory projection
(`tenant_directory.slug`) = `yogastore-renamed` — the platform-side copy dropped too.

**Revert** (`PUT /api/tenants/domain {"slug":"yogastore"}` on the renamed host) → **200**, and the same
table flips: `resolve/yogastore` **200**, `resolve/yogastore-renamed` **404**, browser old host
storefront / renamed host `Error: HTTP 400`, directory back to `yogastore`, second `tenant.slug.changed`
row with `previousSlug:"yogastore-renamed"`.

Platform override surface (`GET /api/platform/tenants/:orgId/domain`) could not be exercised: the
demo admin is not a platform operator → **403** for both a real and an unknown org id. The platform
*copy* of the slug is covered by the `tenant_directory` row instead.

**Verdict: PASS.** This is exactly W12's "host-level purge observed uncached": both `slug:` keys were
planted with opposite answers and both flipped in the same second as the rename.

---

## Defects and observations

### DEF-1 — a `tenant_settings` PUT without `slug` **clears** the site's slug (one-writer invariant defeated) — P0 for host resolution

- Repro: `PUT /api/documents/tenant_settings/default` with a body that omits `slug`
  (`.dsh/scratch/settings-put.json`: locales/seo/integrations/auth/branding/agentBudget) → **200**
  `data.slug:null`; then `GET /api/tenants/domain` → `{"slug":null}`, and the `documents` row
  (`b5ae5852-5739-42d8-abd5-fcd7ddbd9d66`, type `tenant_settings`) has `data->>'slug'` empty.
- Cause (code read): `packages/server/src/domains/documents/services/tenant-settings.service.ts:161`
  `const nextSlug = data.slug == null ? null : normalizeStoreSlug(data.slug);` then `:181`
  `storage.upsertTenantSettings(orgId, { ...data, slug: nextSlug })` — an **explicit `null`**, while the
  store's one-writer rule only preserves the stored value for `undefined`
  (`packages/server/src/domains/documents/adapters/postgres.ts:57`
  `slug: data.slug === undefined ? existingSlug : data.slug`). The adapter merge rule (and
  `postgres-settings-merge.test.ts`) is therefore bypassed by every caller of the service.
- Impact: any non-slug settings save (branding, locales, auth — exactly the G1 step-9 "one-writer
  spot-check") releases the tenant's hostname; the edge keeps serving from KV until the ≤330 s TTL,
  then the host stops resolving. Lead has it as a fix lane (same class as E-05).
- Restored with `PUT /api/tenants/domain {"slug":"yogastore"}` → 200; `GET /api/tenants/domain` →
  `{"slug":"yogastore"}`.

### OBS-2 — duplicate `documents` rows for `layout / home / default / live`

`select id, environment, snapshot_id, updated_at from documents where type='layout' and key='home'`
returns five `live` rows (`d9ad7dd4…`, `26133425…`, `1a71a4c5…`, `7e00e23e…`, `c00a90ec…`) although
`publishToPreview`/`promote` document "one row per (org, type, key, segment, environment)"
(`packages/server/src/domains/documents/adapters/postgres.ts:335-336`). Two were created today at
03:21/03:48 by earlier verification runs; two are 2026-11-20 seed rows. `findDocument` silently picks
one and the others shadow. Pre-existing, but worth an invariant check.

### OBS-3 — API origin crash mid-walk (root-caused by the lead, fixed in a parallel lane)

At ≈04:49:30Z the tsx-watch child serving `127.0.0.1:3100` died and did not respawn while the watcher
(pid 131080) stayed alive; edge routes answered `503 origin_unavailable` until 04:57. The lead traced it
to an uncaught `DrizzleQueryError` from `insert into collab_automerge_chunks` (`lock_timeout` 55P03),
i.e. the same concurrent-persist mechanism as W1's oscillation. Recovery was automatic once the fix
landed; no lane action needed.

### OBS-4 — the old host's "stops resolving" surface is a bare `Error: HTTP 400`

After a rename the client renders the literal string `Error: HTTP 400` (the API's
`org id required (JWT, URL path, or Host)` 400) instead of a "site not found / set up your store" page.
Functionally the walk's "old host stops resolving" is satisfied (no storefront, no stale content), but
the visitor-facing status is 400-and-unhandled, not 404. UX finding, not a purge failure.

### OBS-5 — a `TextBase` section's `elementPath` is the component type

For the anchored comment the stored/derived `elementPath` is `TextBase`, not the block's text: `labelOf`
(`packages/server/src/domains/preview/comments.ts:130-137`) looks at `title/heading/label/name/text`,
while the core text block's prop is `content` (`packages/catalog/src/core.ts:193-201`). Orphaned
threads therefore say `Orphaned — TextBase`. Cosmetic, but it makes the "where was it" promise weaker
for the most common block.

### OBS-6 — the review link's `Open the page` anchor did not navigate under `browser_click`

Recording it because it is a tooling observation: the `<a href="/">` is present in the server-rendered
HTML and navigating to `/` manually works. No product defect proven.

---

## Mutable-state left behind (for the coordinator)

- `tenant_settings.locales` = `["en-US","fr-FR"]` (fr-FR added); audience `vip` v1 active (assigns on
  `forms.submitted` where `consent_granted = true`, 24 h expiry).
- `home` layout **draft** (document `c00a90ec…`) now has **no `header` element** and intro
  `Walk-a W5 republished after approval`; the promoted live page shows that same content.
  Original spec: `.dsh/scratch/live-home.json`.
- Permanently created rows: changesets S1/S2/S3, share `6OaTWkVLBlPDm8Eolo5IlkTR` (approved, on S3),
  two `preview_comments` rows (one resolved), two `tenant.slug.changed` audit rows for the
  rename+revert.
- Tenant slug ends as **`yogastore`** (the pre-walk value); edge KV holds `slug:yogastore` positive and
  `slug:yogastore-renamed` negative, as after any rename.
- No product code, no `WALKS.md`, no other lane's file was touched. Nothing committed.

---

## Resume

1. **W1 is blocked on the collab fix**, not re-tested (lead's instruction). When
   `packages/server/src/domains/collab/layout-room.ts` (retry/backoff on 55P03, never crash, no stale
   re-import flip) and `use-layout-collab.ts` (diff-vs-`lastSpecRef`) merge, re-run exactly:
   two tabs `/?edit=true`; in tab B dispatch `dragstart` on the `promo` drag-handle with
   `dataTransfer.setData('application/x-noname-layer-id','promo')`, then `dragover`+`drop` on the
   `header` row at `rect.top + 0.15*height`; then the same for `intro` into the `actions` row at
   `rect.top + 0.5*height`; sample tab A's layer tree for ≥15 s and require the final tree to be
   `main,<order>,actions(cta,intro)` with **no** revert and no duplicate ids.
2. **D1.2 / D2.2 "variant" gap:** to make the audience variant observable, bind an experience for
   `vip` (`POST /api/audiences/definitions/vip/experience-bindings` + activate) to a page with a
   non-default layout variant, and add a second public page to the page tree; then re-run D1.2 with a
   real home→page link.
3. **W5 truncated:** stage `>20 000` preview rows for one changeset (bulk-insert `layout` rows bound to
   a snapshot, or lower the cap in a test build) if a live observation of `fingerprint_truncated` is
   ever required; today it is test-only evidence.
4. **W8 platform override:** needs a platform-operator token (the demo admin is not one) to exercise
   `GET/PUT /api/platform/tenants/:orgId/domain` live; the tenant path and the directory projection are
   covered here.
5. Environment: `curl http://127.0.0.1:3100/health` must be 200 before any step above; the browser
   lease is one sidebar tab (left at `http://yogastore.localhost:5173/login`).
6. Do **not** commit this file; it is the walk evidence. `docs/progress/WALKS.md` stays untouched.
