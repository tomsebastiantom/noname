# Live-walk ledger

Every row that is code-complete but not yet exercised end-to-end is listed here. A row only becomes
**VERIFIED** when its walk has been run from the merged `main` SHA, with the evidence recorded in this
table. No row may stay "BUILT (walk owed)" without an entry here, and no entry may be closed on a
`verify-ui` 6/6 alone — the walk must exercise the change itself.

Closure rule (contract §6.3): run from the merged SHA, record what was clicked/called, the exact
result, and the date. A failed walk reopens the row as a fix task, not a new postponement.

| # | Row | What the walk proves | Environment need | Status / evidence |
|---|---|---|---|---|
| W1 | D6 / L15 | two editor tabs: reorder in A appears in B; cross-column move appears once, no duplicate, no console error | client + API + edge | **owed** |
| W2 | B3 (L17) | search an answer word filters; date range; bulk spam/archive/delete with paid refused; retention save → publish → new submission stamped; archived form shows the closed page (not 404); `/embed.js` injected on a host page and success redirect reaches the host | client + API + edge | **partial (2026-12-07 browser)** — list renders 12 rows with counts `submitted 10 / spam 2`; search `browser` **filters 12 → 9** (request `q=browser`, answers-not-keys); bulk bar appears on 2 selected rows (Mark spam, Archive, Tag selection); Export CSV 200; Share panel shows canonical/embed/popup URLs, iframe snippet **with its redirect listener**, popup snippet and a QR SVG data-URL; retention panel fields present, Save disabled while unchanged. **Owed:** date-range request, bulk mutation from the UI (API path already proven), archived closed page, iframe on a host page / production `_embed.js`. API-side evidence from earlier: bulk archive `{changed:1, audited:1}`, counts 13→12, spam 3→2, retention fields, list 200 with ISO dates |
| W3 | B4 (L16) | describe → sample (mock) with no Apply → template apply opens the editor → publish → submit; injection 422; stale digest refuses | client + API (provider optional; mock path is enough for the surface) | **partial (2026-12-07 browser)** — Describe it opens with "nothing is published, the normal editor takes over", **9 starter templates** each with an identifying field + consent, and **Use this template creates a draft and opens the editor** (fields, Save draft, Publish, Logic, Regenerate). The configured provider is unreachable, so the **503 → templates degrade** is what rendered. **Owed:** mock-sample banner with no Apply, stale-digest refusal, publish/submit of an applied draft. API-side injection 422 / 503 / stale 409 already proven |
| W4 | D3 comments | create a section comment → republish (carry-forward) → delete the section (orphan) → resolve | client + API + DB | **owed** |
| W5 | D4 trace / promote | promote → stale approval → acknowledge → attributed promotion; closed/truncated always 409 | client + API + evidence | **owed** |
| W6 | E2 differential | platform two-release differential: changed gates only, four shapes, fail-closed promotion | platform releases + API | **skipped by owner (2026-12-08)** — verification of an already-working path, expensive to stage, low information |
| W7 | F1 drafts | park a draft → approve → apply (worker + queue) | Redis + workers | **owed** (Redis resets blocked earlier) |
| W8 | G1 host purge | rename domain → tenant and platform caches drop within TTL; old host 404s uncached | edge + DNS-free host mapping | **owed** |
| W9 | B2 capture | bucket upload (ticket → presigned PUT → magic-byte check), settlement webhook, confirmation mail captured | S3 in cluster + API | **owed** |
| W10 | D2 share | create share → open reviewer page → approve → stale → revoke | API + edge | **owed** |
| W11 | D5 S4/S5 | run `preview-staging-checks.mjs` against the live stack; observe the S5 trigger | stack | **skipped by owner (2026-12-08)** — staging run of an already-verified script |
| W12 | L9 domain purge | host-level purge observed uncached (W8 overlap) | edge | **owed** |
| W13 | I1 replay playback | restart s3, then play a session recorded before the restart (200 + playable); an empty and a missing chunk each show a stated reason, never a blank card; recorder produces ≥3 full-snapshot chunks over 90 s | client + API + s3 + ClickHouse | **verified (2026-12-07), recording walk owed** — `PVC/s3-data` was created and the live objects were copied out (555 files) and restored into the PVC mount; after `kubectl rollout restart deploy/s3` the bucket still lists **181 replay keys**, and a session plays (rrweb canvas + iframe, timeline `07:45:10`). Orphan rows for lost recordings were then purged by the retention sweep (**38 sessions / 400 chunks**, ClickHouse 557 → 157 rows; one run), and the console hides unavailable sessions by default with a "Show unavailable recordings" toggle. **Owed:** record a fresh ≥70 s session and confirm ≥2 chunks survive another restart. See `docs/progress/ISSUES.md` R-01…R-05 |
| W14 | I2 usability + I3 budget | one visitor row expands to its sessions, name/email shown from ZITADEL, date filter + missing badge, timeline order; raise the replay budget and see it honoured, then expiry removes rows and blobs | client + API + ClickHouse + ZITADEL | **verified (2026-12-07 browser), budget raise/expiry owed** — page loads **33 visitor rows**, identity resolves as **"ZITADEL Admin <admin@zitadel.localhost>"**, a visitor expands to sessions (`7 chunks · 12/5/2026`), **Play session mounts the rrweb player** (1x/2x/4x/8x controls), **Check storage → "stored"**, retention panel shows `54 sessions · 557 chunks · 0 B (+557 unknown)`, endpoint `http://127.0.0.1:30900`, policy `default · days 30, cap 5.0 GB`; read-only behaviour for a non-manage session is shown by the "Changing retention needs the tenant administrator role" line. **Owed:** raise the budget and observe a purge/expiry |
| W15 | A5a governance | publish v1 → second publish refused → edit makes a v2 draft → start pins v1 → publish v2 and the run stays v1 → retire v1 falls back (or refuses) → start refused 409 `WORKFLOW_RETIRED` → a parked run settles after retirement → retire answer lists published callers → `run_started` carries `fallbackFrom` when it falls back | client + API + Postgres | **verified (2026-12-08 HTTP walk):** v1 publish 200 → repeat 409 `WORKFLOW_ALREADY_PUBLISHED` → v2 draft → run pinned v1 → v2 published, next run pinned v2 → retire v2 → start fell back to v1 with `fallbackFrom:2` in `run_started` → `gov-caller` published → retire v1 returned `callers {published:1,names:['gov-caller']}` → new start 409 `WORKFLOW_RETIRED` → all three parked runs settled `done`; retired callee failed a caller run with its named reason |
| W16 | New sample, end to end | create a fresh workflow sample → publish → start (parks) → deliver the awaited event → run completes with the event payload in facts → timeline shows parked/resumed/event_received | API + Postgres | **verified (2026-12-08):** `sample-journey-2026` v1 created/published, run `7c5c2261` parked at `wait_for_payment`, `sample.paid {amount:42}` delivered (202), run **done** with `summarize` = the event payload, timeline `run_started,step_started,parked,resumed,event_received,step_started,step_completed,finished` |

Already closed: MCP allowed `tools/call` (200 with a bearer), MCP denial (401 `-32001`), distribution
API/QR/CSP, AI injection/503 degrade.

## Observations from the 2026-12-07 browser pass (not confirmed defects)

1. **UI login form did not submit in this browser session** — clicking Sign in cleared the fields and made **no**
   `/api/auth` request, while the same API returns 200 and the `verify-ui` gate signs in with Playwright. Likely an
   interaction/session artifact of the automation path, not a product defect; re-check with a human click before
   filing.
2. **The search form's first Apply click issued no request**; the same button fired a correct `q=browser` request when
   clicked through the form element afterwards. Worth one look if it reproduces with a plain click — the filter code
   itself is a normal submit handler.
3. The browser session was redirected to `/login?redirect=/admin/pages` mid-pass (token no longer in sessionStorage),
   so the remaining W2 UI steps (date range, archived page, iframe host) are still owed.
4. **FIXED — replay admin's "Loading replay sessions…" was the permission check, not the list.** `canViewReplay` is
   `useAdminRouteAccess("replay")`, which is `null` while `useAdminSession()` is loading; that session read had **no
   timeout**, so a slow/hung `/api/auth/:org/session` (IdP/edge hiccup) left the panel on the loading label forever even
   though `/api/analytics/replay/sessions` returned 200. Fix: an 8 s bound on the session check, stale-while-revalidate
   so a refresh never blanks a verified session, and an unknown session treated as an **affordance** (the server
   projected the panel; writes stay server-enforced). Also removed the spec's duplicate `MountAction` and guarded the
   panel's mount effect. Verified after the fix: 33 rows, identity, player, storage probe, retention panel (above).


## Batch assignment (2026-12-09) — the single place a walk's state lives

Backlog rows that are code-complete now read **BUILT (walk owed — Wn)** and point here; there is no separate
"partial" status for a finished feature that has not been walked. A row flips to **VERIFIED** only when its walk
below is marked PASS with the evidence.

| Batch | Lanes | Walks | Closes backlog row |
|---|---|---|---|
| **A** (browser) | walk-a | W1, W4, W5, W8/W12 | D6/L15, D3, D4, G1/W12, and **D5's S4** (preview context + share sequence, with W10) |
| **B** (browser, after A) | walk-b | W2 remainder, W3 remainder | B3, B4 |
| **C** (API/infra) | walk-c | W9, W10, W13, W14, W7 | B2, D2, I1, I2/I3, F1 |

**D5's S4** is not a missing feature and not a code task: `scripts/preview-staging-checks.mjs` prints a human
checklist (editor locale/audience/revision context, internal-link survival, share→approve→stale→revoke) and runs only
the unauthenticated probes, so it deliberately exits 1 rather than self-certify. Its human steps are exactly W4/W5
(context) and W10 (share), and it closes with them. **S5** stays intentionally unstarted until its recorded trigger
fires (a report/dashboard counting preview rows, or preview volume in staging analytics) — trigger-gated, not owed.

Owner-skipped and staying skipped: **W6**, **W11**, and H1/H2/H4 (dev-only S3 credentials/policy/rotation).

## Execution recipes — every walk is agent-run (no user clicks)

The DSH sidebar browser is the execution vehicle for every browser walk; API walks are `curl` through the edge,
DB rows are read with `kubectl … psql`. **One browser walk at a time** (single tab/context), so the browser is a
serialized resource; API/infra walks run in parallel with it. Nothing here requires the owner to click.

| Walk | Needs | How the agent runs it |
|---|---|---|
| W1 collab | browser + editor | two admin tabs on `/?edit=true`, reorder in A, assert B updates once; cross-column move asserted via the layers tree + DB row count |
| W2 forms residual | browser + admin | filter by answer word + date range, bulk spam/archive/delete (paid/refunded refused), archived form shows the closed page, embed a form in a host page and check the redirect |
| W3 AI residual | browser + admin | describe → mock sample banner with no Apply → template apply → editor → publish → submit; injection 422; stale digest 409 |
| W4 comments | browser + DB | section comment → republish (carry-forward) → delete section (orphan) → resolve; each step asserted against `review_comments` rows |
| W5 trace/promote | browser + DB | promote → stale approval → acknowledge → attributed promotion; closed/truncated → 409 |
| W7 drafts | API + Redis + workers | `POST` draft → approve → apply; poll the run/queue, assert the applied document row changed |
| W8/W12 purge | browser + edge + DB | rename the domain in admin, assert the tenant + platform caches drop within their TTL and the old host 404s uncached (sleep past the cache bound, then assert) |
| W9 capture | API + S3 + DB | create a file form, ticket → presigned PUT (S3) → upload a **renamed** non-image to prove the magic-byte refusal → valid upload → settlement webhook → confirmation mail row |
| W10 share | browser + API + DB | editor → Share for review → open the link with storage/cookies cleared (stand-in for a private window; recorded honestly) → approve → republish → stale → revoke → 404 |
| W13 recording | browser + S3 + ClickHouse | open the storefront so the recorder runs ≥70 s, assert ≥2 full-snapshot chunks; `kubectl rollout restart deploy/s3`, wait ready, then list + play the session (chunk fetch 200); empty/missing chunk states show a stated reason |
| W14 budget | browser + DB | raise the replay budget as admin, assert the panel and the sweep honour it; set an expiry, assert rows + blobs removed |
| D5 S4 (D1.1–D2.4) | browser + DB | part of walk-a: preview context across Locale/Audience/Revision/Changeset, internal-link survival, share→approve→stale→revoke |


### Sidebar-browser lease (one browser, clean start, no tab sprawl)

There is exactly **one** DSH sidebar browser for the whole session. The rules are about *accumulation*, not
about being stingy: **two or three tabs while a walk runs is fine; ten left behind is not.**

1. **Start clean.** When a lane takes the lease it closes the tabs the previous lane left (`browser_tabs` → close)
   and opens the tab(s) it needs. No stale tab is carried from lane to lane.
2. **Keep it small.** One tab is the default; W1 legitimately uses **two** (the two-editor collab check); three is the
   practical ceiling for a single walk. If tabs creep past that, close the extra one before continuing.
3. **Reuse within the walk.** Every step of a walk navigates the tab(s) it already has; a new tab is for a new
   purpose (the second editor, a reviewer page), never per assertion.
4. **Finish clean.** When a lane hands the lease back it closes the tabs it opened and leaves **one** tab at a neutral
   page (`/login`). The coordinator records the lease in `.dsh/run-state.json` (`browser.lease`).
5. **If the browser is held by another lane**, wait (keep doing API/infra work) and ask the coordinator; never open
   a second context to work around it.

Assignment: **walk-a** holds it now (fresh single `/login` tab, may open the editor + a second editor tab for W1);
**walk-b** takes it next for W2/W3 then W13; **walk-c** is browser-free by design.
### Browser queue (serialized)

1. **walk-a** — W1, W4, W5, W8/W12, D5 S4 (currently running).
2. **walk-b** — W2 remainder, W3 remainder, then **W13** recording (it needs the storefront page) once walk-a releases the browser.
3. **walk-c** — runs API/infra walks in parallel now (W9, W10 API side, W7, W14 API side) and hands W13 to walk-b.

If a walk fails, the failure is recorded with its exact reproduction and becomes a fix lane; the row is **not**
re-labelled as partial and the walk is re-run after the fix.

### Results — walk-c (2026-12-09, merged main)

| Walk | Result | Evidence |
|---|---|---|
| W9 capture | **PARTIAL PASS** — upload path fully proven (ticket → presigned PUT → magic-byte refusal `400 application/zip vs image/png`, ticket `rejected/mime_mismatch`, S3 object deleted; valid PNG submit 200 with asset + submission; confirmation mail row `queued` + `confirmation_sent_at`); settlement webhook ingress proven (`200 received`, receipt `completed`) | settlement into a real `awaiting_payment` row **blocked by D-01** (payment form cannot be authored) |
| W10 share (API) | **PASS** — share 201 → anonymous reviewer page 200 → unknown token 404 → approve 200 (first attempt 503 `origin_timeout`, retry clean) → republish `stale:true` → revoke 200 → page+status 404; DB row `decision=approved`, `revokedAt`, fingerprint | `docs/progress/walk-c.md` |
| W14 budget (API) | **PASS** — 30 d/5 GiB → 90 d/10 GiB honored (`source:tenant`), out-of-range 400 refused with no write, expiry window purge `76` chunks/rows/blobs, ClickHouse 231→156, S3 242→167, purged chunk 404 | same |
| W7 drafts | **BLOCKED (environment)** — park → approval → resume works, then the planner failed on a retired model (`openai/stealth/ox-alpha`) and `generate_content` 404; no draft to apply. Local env switched to `MASTRA_ORCHESTRATE_MOCK=true` so the walk can run against the deterministic mock | same |
| W13 recording | handed to **walk-b** (browser serialization). Replay policy is now **90 d/10 GiB**, 76 old chunks purged, 24 sessions/156 chunks remain; do not call `retention/apply` while recording; purged chunk GET/HEAD → 404 | — |

Defects filed from walk-c: **D-01 (P1)** `fieldConditions()` drops `file`/`price` on `POST/PUT /api/forms` (a payment form cannot be created) → **L45**; **D-02** consequence for W9 settlement; **D-03** default `form-confirmation-required` has no seeded template and `outbound.ts` swallows the `NotFoundError`; **D-04** first anonymous approval hit a 503 `origin_timeout` at the edge (retry clean); **D-05** retired planner model (env fixed for the walk).

### Results — walk-a (2026-12-09, merged main)

| Walk | Result | Evidence |
|---|---|---|
| **W4 comments** | **PASS** — comment on S1 → S2 carries it (`carriedFromSnapshotId:S1`) → S3 (header deleted) returns `orphaned:true`; UI counts `2 open · 0 resolved · 1 orphaned`; Resolve → `1 open · 1 resolved`; DB rows `resolved=t` / open | `docs/progress/walk-a.md` |
| **W5 trace/promote** | **PASS** — approve → trace allowed (fingerprints match) → republish → `stale:true` with `stale_approval` blocker → promote 409 → acknowledge → 200 `{promoted:1}` with attributed trace + audit row → second promote 409 (closed) | same (truncated-blocker covered by test-only evidence, stated) |
| **W8/W12 purge** | **PASS** — pre-planted positive+negative cache answers; rename at `05:06:11.622Z`, and **in the same second** the new host resolves 200 / old host 404 (no ≤330 s wait); browser confirms both; directory projection + `tenant.slug.changed` audit updated, no `change_incomplete`; unsigned purge 401; revert identical | same |
| **D5 S4 (D1.1–D2.4)** | **PASS** — D1.1 one reload per axis with clean URL; D1.2 context survives a link (variant rendering not provable: no experience binding, banner states it); D2.1 anonymous review page 200 no redirect; D2.2 approve Pending→Approved; D2.3 approved-but-stale; **D2.4** revoke → 404 immediately, reviewer page resolved until +18 min 11 s then `{active:false}` and live render, no login redirect | same |
| **W1 collab** | **FAIL — accepted defect, blocked on L46** — cross-column move reverted ~5 s later and two tabs oscillated every 4–9 s (single tab stable). Root cause folded into L46 (lock-timeout persist failure + stale re-import). Not re-tested until L46 merges | same |

New observations from walk-a: **DEF-1** (P0) tenant-settings slug wipe → **L47**; **OBS-2** duplicate `documents` rows for `layout/home/live` despite a stated one-row invariant; **OBS-4** old host after rename surfaces a bare `Error: HTTP 400` instead of a 404 page; **OBS-5** anchored `TextBase` comments store `elementPath:"TextBase"` (labelOf ignores `content`).

### Results — walk-b (2026-12-09, merged main + 0058)

| Walk | Result | Evidence |
|---|---|---|
| **W2 filters** | **PASS** — `q=browser` 12→9 rows; `q=email` (a field key) → 0 (answers not keys); date range `2026-11-26` → `?after=…&before=…` → 2 rows; reversed range refused in-panel with no request | `docs/progress/walk-b.md` |
| **W2 bulk + paid refusal** | **PASS** — 1 spam / 1 archived / 1 deleted from the UI with DB+audit rows matching; paid & refunded pair: spam refused ×2, delete refused ×2 with the money sentence | same |
| **W2 retention→publish→stamp** | **PASS** — Save 30 d → publish rev 2 → new submission stamped `+30 d`, older rows keep `+120 d` | same |
| **W2 archived closed page** | **PASS** — `/f/…` 200 renders "This form has been closed." (`closed:true, reason:"archived"`), submit **410 FORM_ARCHIVED** | same |
| **W2 `/embed.js` + redirect** | **PASS** (same-site host) — iframe injected + rendered, submit navigated the top-level host to `/thanks`; true cross-site host blocked by the dev server (OBS-WB-5) | same |
| **W3 mock sample** | **PASS** — `{mode:"mock"}`, "Sample response … cannot be applied", no Apply button (staged by unsetting `OPENAI_*`, restored byte-identically afterwards) | same |
| **W3 template→editor→publish→submit** | **PASS with defect** — 9 templates, `event-rsvp` created + editor opened with 5 fields, published from the list, submit 200; the editor's own Save/Publish are broken → **DEF-WB-2** | same |
| **W3 injection / stale** | **PASS** — 422 `FORM_PROMPT_REJECTED` ×2; stale `baseHash` → 409 `FORM_PATCH_STALE` | same |
| **W13 recording** | **PASS** — 127 s recording, 2 chunks each with a FullSnapshot | same |
| **W13 s3 restart → play** | **PASS** — s3 rollout restart, all 9 pre-restart chunk keys 200 after re-forwarding the port, session listed (11 chunks), `div.rr-player` mounted with timeline | same |
| **W13 empty/missing states** | **PASS** — “No replay sessions yet…”, missing blob → “Recording unavailable — its stored chunks are gone.” + “Chunk … is not stored (404)”, no blank card | same |

Defects: **DEF-WB-2 (P1)** the forms editor cannot save or publish — `saveBody()` drops the draft `id`, so Save PUTs `/api/forms/` (404) and Publish sends no request (regression from `d79252fe`) → fix lane; **DEF-WB-3 (P2)** silent no-op when the id is missing; **DEF-WB-1 (P2)** the retention panel never seeds its input and an untouched Save cleared a saved 120-day window.

### Results — walk-d re-walks (2026-12-09, merged `ffc885e9`)

| Walk | Result | Evidence |
|---|---|---|
| **W3 editor half + retention** | **PASS** — Save draft `PUT /api/forms/<id>` **200** (was 404); Publish PUT+POST **200**; submit 200; retention box seeded (120), Save disabled, typed 60 → PATCH 200 `{retentionDays:60,baseHash}` → re-seeded, DB `settings.retentionDays=60` | `docs/progress/walk-d.md` |
| **W1 collab (L46)** | **PASS** — reorder and cross-column move each appeared once; 72 s with no further change, 6 unique ids, zero console errors, `/health` 200, **no `55P03`**; chunks persisted | same |
| **W9 settlement (L45)** | **PASS** — payment form with `price` **201** (was 400), published, guest submit with a real `cs_test_…` checkout, signed Nango event → submission **`status=paid, payment_state=paid, paid_at`**, amount 2500/USD, `forms.payment_settled` observed once. Defect: **DEF-WD-1** (failed provider-event receipt per form checkout, `commerce.checkout.paid` republished 4×) | same |
| **G3 signup** | **PASS** — 202 constant, link from the log, verify 200, first poll `ready` with **all five steps incl. `invite`**; directory + provisioning rows `ready`, token consumed | same |

Also recorded: **OBS-WD-2 (P3)** four rapid synthetic reorders in one tab duplicated `intro` rows client-side (React duplicate-key warnings; the persisted row stayed correct, reload fixed it) — suspected `use-layout-collab.ts` `applyLocalSpec`/`lastSpecRef`.

### Results — walk-e (2026-12-09, final walks)

| Walk | Result | Evidence |
|---|---|---|
| **W7 — F1 draft apply** | **PASS** — agent task parked `awaiting_approval` → two tool-approval PUTs 200 → run completed (mock) → draft created → approve 200 → apply 200 `applied` with `appliedRef`; DB `documents` row + `agent_drafts.applied_ref` + 3 `evidence_audit_events`; negative controls: re-apply 409 `AGENT_DRAFT_NOT_APPROVED`, re-approve 409 `AGENT_DRAFT_STATE_CONFLICT` | `docs/progress/walk-e.md` |
| **W14 — browser half** | **PARTIAL** — read half PASS: panel shows tenant policy `90 days / 10 GB`, usage `28 sessions · 187 chunks · 583 MB`, 20 visitor rows with ZITADEL identity, session expands + plays, storage `stored`; **write half FAIL**: retention controls never render for a `tenant:manage` admin → **DEF-WE-2**. Purge exercised via API (5-day window → 41 chunks / 1 session / 41 blobs removed), policy restored to 90 d / 10 GiB and re-read by the panel | same |

Defects: **DEF-WE-2 (P1)** retention controls missing — the mount effect's `loadedRef` guard + `cancelled` cleanup discards a successful session read on re-render (`SessionReplayAdmin.tsx:191,288-308`); **DEF-WE-1 (P2)** `POST /api/agents/registry` validates the slug **after** inserting → an orphan agent with no owner tuple; **OBS-WE-1** mock content devResponse fails the locale-map validator (`invalid_output`); **OBS-WE-2** tool-approval PUT 503 `origin_timeout` while the approval recorded (D-04 class); **OBS-WE-3** duplicate `MASTRA_ORCHESTRATE_MOCK` line in `.env`; **OBS-WE-4** concurrent merges restarted the API repeatedly (503/504) — re-read `git log -1` before trusting a SHA.

Walk-e also corrected the W7 recipe: `MASTRA_ORCHESTRATE_MOCK=true` replaces only the **planner**; the draft tools still call the AI pipeline, which needs the no-credential double (blank `OPENAI_*`) because the configured model is retired.

### Results — walk-f, the six W-F4 agent walks (2026-12-09)

| Walk | Result | Evidence |
|---|---|---|
| **W-F4-6 analyst** | **PASS** — 5 read steps all ok, no artifacts, no drafts; registration with a propose tool refused **400** outside the analyst catalogue | `docs/progress/walk-f.md` |
| **W-F4-1 site_builder** | **PASS** (mock deviation recorded) — parked → approvals → layout draft (added-only diff) → apply-before-approve **409** → apply 200 with `appliedRef` → human publish 200; post-L51 run produces **2** drafts (mock 2 vs plan 3) | same |
| **W-F4-4 localization** | **PARTIAL** — fr-FR translation applied (source intact), fr-CA refused `locale_not_enabled`; **diff is not locale-scoped** (`$.title` vs `$.title.fr-FR: added`) → DEF-WF-3; storefront half blocked by the page type having no public fields | same |
| **W-F4-2 audience** | **FAIL → DEF-WF-1** — draft produced/approved, apply **500** `null value in column "created_by"`, orphan definition left | same |
| **W-F4-5 ops** | **FAIL → DEF-WF-2** — run dies on the aggregate draft: DB enum `agent_draft_kind` has no `aggregate_type`; template draft applies; `patchLayoutDraft` outside the catalogue refused 400 | same |
| **W-F4-3 migration** | **PASS** — 5 steps, `readExternalSite` `source_not_connected`; layout/page applied and published; redirect map applied + published; **edge `/old-home` → 301 `Location: /` + `x-noname-redirect: hit`**, `/old-about` → 301 `/about`; no `sourceRef` → `missing_source` | same |
| **W14 write half** (L51) | **PASS** — controls enabled at 90/10, Save 95 → 200 → reload re-seeds 95 + 21 rows, Apply now 200 all-zero purge, accidental `9095` → 400; restore 90/10. `replay_viewer` negative not run (no credential) | same |

Defects filed → **L52**: DEF-WF-1 (audience apply 500 + orphan), DEF-WF-2 (enum missing `aggregate_type`), DEF-WF-3 (locale-scoped diff), DEF-WF-4 (mock localization hardcodes `contentType:"page"`).

### Results — walk-g re-walks (2026-12-09, after L52 + 0060)

| Walk | Result | Evidence |
|---|---|---|
| **W-F4-2 audience** | **apply PASS / membership environment-blocked** — apply **200 `appliedRef: repeat-buyers-60d@v1`** (was 500 twice); version row `created_by` set; **exactly one** definition (walk-f's orphan reused); second apply **409**; activation 200. Membership tail blocked by **DEF-WG-1** (column drift) and, after 0060, by the environment: `commerce.order.paid` cannot be emitted over HTTP (cart routes 403 provider events) and an anonymous form submission carries no user identity to assign | `docs/progress/walk-g.md` |
| **W-F4-4 localization** | **PASS** — product translation draft with diff **`$.title.fr-FR: added`** (locale-scoped), apply 200, `title={en-US:"Blue Sneakers", fr-FR:"…"}`, `/api/storefront/content/product?locale=fr-FR` returns the translation and `?locale=en-US` the source; fr-CA refused `locale_not_enabled`; a run without `targetContentType` resolved `product` from the document for both steps | same |
| **W-F4-5 ops** | **PASS** — run completed with **exactly 3 drafts** (template, **`aggregate_type chase_unpaid_invoices`**, audience); aggregate apply 200 with `appliedRef`, template apply 200, workflow draft 200 → publish 200 → run 200 `done`; comms test-mode `send_skipped reason:"test_mode_blocked"` | same |

Defects: **DEF-WG-1 (P1)** `audience_assignment_history.definition_version` — the L34 rename missed a migration (fixed by **0060**, applied; insert path proven). **OBS-WG-1** `engine.define` authors no workflow document, so L52's "aggregate apply → workflow draft" premise was wrong; the workflow half was produced through the repo's translator + the real human draft/publish routes.

### Results — L37 panels live (2026-12-09, sidebar browser)

| Row | Result | Evidence |
|---|---|---|
| **L37-2 policy panel** | **PASS except clear-override** — `/admin/settings/agents/policy` renders the effective table for all 8 catalogue types (tools, ceiling 150,000, monthly 5,000,000, actions 24, runs/min 6), stored overrides and stop switches. Setting `automation` runs/min to **8** and Save → row shows **Overridden 8**, DB `tenant_settings.agentPolicies = {"automation":{"runsPerMinute":8}}`. **Stop runs** on a registration → row `Stopped`, `agent_kill_switches(scope=agent, enabled=t, actor, created_at)`. **Clear stop** → `enabled=f`. **`Clear override` closes the form but does NOT persist**: the row stays `Overridden 8` and the jsonb keeps the entry (reproduced twice). | `docs/2026-12-08/WALK-L37-PANELS.md` |
| **L37-1 drafts review** | **NOT walked** — needs a pending draft + parked approval at walk time; the review's B3 item stays open until the clear-override fix and this walk are done | — |

Defect: **DEF-L37-1 (P1 for the panel)** `Clear override` is a silent no-op — it closes the form, shows "Override cleared…", and the stored jsonb is unchanged, so an admin cannot remove an override from the UI. Fix lane **L55**.

### Results — walk-h: L37-1 drafts review (2026-12-09)

| Assertion | Result |
|---|---|
| structural diff renders | **PASS** — 18f88f9d layout draft: $.children/$.props/$.type added, before null, counts 3/0/0, hasBase:false, drifted:false |
| approve → apply | **PASS** — approve 200 (badge approved, Apply draft appears), apply 200 → pplied, row left the queue (9→8), pplied_ref set, document created as layout/draft/v1 |
| drift control | **PASS** — content draft shows Drifted (base vs live hash) and **no Apply**; server also refuses with **409 AGENT_DRAFT_DRIFTED** |
| parked-run release | **PASS** — run listed with 2 tools Waiting; 2× tool-approval PUT 200 → queue [], run completed, 2 new drafts |
| queue drift badge | **FAIL** — every row renders Unread (list DTO has no diff; driftUnknownLabel copy-pasted) → DEF-WALKH-2 |
| queue after a partial decision | **FAIL** — approving 1st of 2 tools collapses the card while the server re-parks 185 ms later → DEF-WALKH-3 |

Also found **DEF-WALKH-1 (P1)**: PUT /api/documents/page/:id is shadowed by the page-tree route — 200 + bogus page-tree row + lost content edit. All three → **L56**. OBS: DEF-WF-3 (locale diff) confirmed fixed ($.title.fr-FR).

### Results — admin access / account / team (2026-12-12, DSH sidebar, agent-run)

| Surface | Result | Evidence |
|---|---|---|
| Account page `/admin/settings/account` | **PASS** — identity (initials, name, email, role, store, 2FA); areas list equals the projected nav (admin 21, editor 8, access_manager 5); profile photo + display name; account-security actions. "Need another area? Ask a store admin to grant it." closes the request-access gap. | `docs/2026-12-12/WALK-ADMIN-ACCOUNT-TEAM.md` |
| Team drawer `/admin/settings/users` | **PASS** — identity/status/MFA/role, object-access entry, Save name / Deactivate / Remove from store / Reset MFA / Send password reset. **Deactivate → "Member deactivated." (row inactive)**, **Reactivate → "Member reactivated." (row active)**; repeat deactivate → server **409 CONFLICT "User is already deactivated"**. | same |
| Last-admin guard | **PASS** — deactivating the admin row renders "Add another admin first."; account unchanged. | same |
| Session-failure state | **PASS** — with `/session` forced to fail the page shows "We couldn't check your access. Retry", never a role message. | same |
| Per-role nav matrix (live projection) | **PASS** — 7 seeded roles; no role receives an id it cannot open (scope only admin+access_manager; auth not even for access_manager). | same |
| Deactivate on a cold origin | **BUG-ADMIN-1 (P3)** — first click showed "Upstream unavailable" and left the stale row although the mutation succeeded; warm retries are correct. Same family as OP-01/OP-03. | same |

### Results — BUG-ADMIN-1 cold mutation (2026-12-12, after L62)

| Check | Result |
|---|---|
| Boot warm (new metric, before any request) | **622 ms**, `count{outcome="ok"}=1` — exchange is off the request path |
| First mutation of the process | deactivate **737 ms / 200**, reactivate **545 ms / 200** (budget 10 s) |
| Client reconcile on failure | unit-proven, parent-red (team actions 11/12, drawer 3/22): 4xx verbatim, 5xx/timeout → "Couldn't confirm — list refreshed" |

Evidence: `docs/2026-12-12/WALK-COLD-MUTATION.md`.

## Order

1. W2/W3 (forms + AI surfaces) immediately — both were just merged and their UI is hot.
2. W1 (collab), W4/W5 (preview), W9/W10 (capture/share) next.
3. W6 (differential), W7 (drafts), W8/W12 (purge) last — they need queue/platform setup.

Total estimate: ~3–4 working days of walks, parallel with the remaining build items (A4, D2 code,
D5 script run, E3).

### Results — admin access/account/lifecycle (2026-12-10, head `b26bc59f`)

| Walk | Result | Evidence |
|---|---|---|
| **W-ADMIN-NAV** | **PASS** — admin full nav + My account; editor Overview/Pages/Content/Forms/Layouts/Agents and no Orders/Auth/Team/Scope; access manager Team + Content access and no Forms; editor deep link to `/admin/settings/scope` renders the NoAccessPanel, not a blank page | [WALK-ADMIN-NAV](../2026-12-09/WALK-ADMIN-NAV.md) |
| **W-ADMIN-ACCOUNT** | **PASS** — admin `ZA`/name/email/admin/MFA off/21 areas; access manager `CA`/access_manager/5 areas; abilities derived from the shared table | [WALK-ADMIN-ACCOUNT](../2026-12-09/WALK-ADMIN-ACCOUNT.md) |
| **W-ADMIN-LIFECYCLE** | **PASS** — deactivate trace → login **401** → reactivate → login **200**; self admin deactivate/remove disabled “Add another admin first”; access manager cannot act on an admin; MFA no-factor reset 200 `removed:false`; audit rows `actorType=user`, `subjectType=user` with before/after | [WALK-ADMIN-LIFECYCLE](../2026-12-09/WALK-ADMIN-LIFECYCLE.md) |
| **verify-ui** | **6/6**, exit 0 | `.dsh/scratch/2026-12-09-admin-access/verify-ui-final.log` |

Not proved live: customer-only nav (no customer account), soft-nav role change without reload, 2→1 demotion (no
second admin), remove-from-store, hard delete (deferred). Named in each walk doc.

### Result — W-AVATAR (2026-12-10, head `5776d0c6`)

| Step | Result |
|---|---|
| upload → show | **PASS** — 201 stable URL/version, preview `<img>` from blob, initials gone |
| replace | **PASS** — new version; old `?v=` 404 |
| team read | **PASS** — session 200 `image/webp`, `private, max-age=300`, ETag, nosniff; anonymous 401 private |
| public read | **PASS** — anonymous 200 `image/webp`, `public, max-age=300, s-maxage=300`; switch back team → 401 |
| remove | **PASS** — initials return, `/session` `avatarUrl:null`, removed URL 404 |
| refusals | **PASS** — SVG 415, 6 MB 413 |
| audit | **PASS** — `user`/`user` for profile writes, `user`/`tenant` for visibility, before/after |
| verify-ui | **6/6**, exit 0 |

Not proved: customer upload 403 (no customer account), cross-tenant/304 tests only, public-cache deletion latency,
deactivation byte cleanup (recorded residual). Full evidence: [WALK-AVATAR](../2026-12-09/WALK-AVATAR.md).

### Hardening wave (2026-12-10, head `b6a4afe8`)

| Check | Result |
|---|---|
| Full gate | **856 files / 5815 tests passed, 20 skipped, exit 0** |
| `verify-ui` | **6/6**, exit 0 |
| DB migrations 0061/0062 | applied |
| DB-gated pointer/lock/pool tests | **6/6 passed** |
| Backfill dry-run/apply | staff 9 / mirrored 0 / errors 0; no pre-H1 avatars exist |
| H1 live | `/session` has no avatar fields; `/me/avatar` pair/nulls; upload 201; read 200 webp `private`; deactivation 404 + upload 403 + `reason:"deactivated"` audit; public limiter 120×200 → 429 `Retry-After:50` |
| H2 | live: mount focus `BODY`, Enter opens row dialog, Escape returns to the row; tests cover Close/remove restore, one fresh soft-nav read, hung-read timeout/retry; `verify-ui` 6/6 |

Evidence: [HARDENING-CLOSURE](../2026-12-10/HARDENING-CLOSURE.md).

### Results — LLM RFC W1–W6 (2026-12-24, merged `main` `ec212661` + fix `cda4b571`)

Rows for [WALK-LLM-PROVIDERS-KEYS-AND-LIMITS](../2026-12-23/WALK-LLM-PROVIDERS-KEYS-AND-LIMITS.md)
(DSH sidebar browser + operator API + DB/Vault/audit; a defect found in W4 was fixed in `cda4b571` and re-walked).

| Row | Result | Evidence |
|---|---|---|
| **W1 platform onboarding** | **PASS** (boundaries: Anthropic live, platform browser login) — platform provider `OpenRouter` + credential created, test 200 (460 models, 566 ms), refresh 460, subset `gpt-4o-mini`/`gpt-4.1-mini` + default + hard caps set; tenant UI read-only projection (no baseUrl), effective policy + composer default model; tenant `limits.monthlyTokens:999999` did not raise platform caps (stayed 50,000/20,000/30/2) | walk doc §W1; `walk-evidence/W1-tenant-ai-llm-console.png` |
| **W2 override + expiry** | **PASS** — override active (extra `openai/gpt-4o`, caps 80,000/25,000/45/3, expiry + reason, alert 85%) shown in tenant effective policy; after expiry: state `Expired`, models back to 2, caps back to 50,000/20,000/30/2, alert 80% | walk doc §W2 |
| **W3 BYOK + platform bypass** | **PASS** (Anthropic boundary) — key A added through the real UI form, Test 200 (460 models, 1269 ms); platform caps temporarily 100/100/10/1; agent run `0d969e91` completed with 18,064 tokens / 9 attempts all on BYOK key A; platform usage shows real BYOK credential id; audit `llm.credential.created`/`.tested` with no secret; caps restored | walk doc §W3; `W3-tenant-ai-llm-byok-key-tested.png` |
| **W4 two keys / caps** | **PASS after fix** — picker shows both keys with localized funding, last4, remaining and default; key A cap 18,000 refused a run (`credential's monthly token limit … 18064 of 18000`); first key-B run exposed L3 tool-called generation re-resolving the default key A → fixed `cda4b571`; re-walk: run `52019aa2` spent all 8 attempts on key B and was refused at the org aggregate (26,714/25,000) while key B still showed `remaining 16350`; user cap 26,000 refused at user scope (26,714/26,000); alert 80% did not block before the hard cap | walk doc §W4; `W4-composer-two-keys-picker.png` |
| **W5 typed Vault / revoked** | **PASS** — key C's Vault secret deleted (DELETE 204, GET 404) → Test `Connection test failed: LLM_CREDENTIAL_SECRET_MISSING: …`; Revoke → card read-only; explicit run with revoked C → 409 `LLM_CREDENTIAL_REVOKED` (`credentialState:"revoked"`), usage unchanged (26,714 / 17 runs) | walk doc §W5; `W5-typed-vault-and-revoked.png` |
| **W6 model exclusion** | **PASS** — `allowedModels=[gpt-4.1-mini]` + no BYOK default → composer inline `defaultIssue LLM_MODEL_NOT_ALLOWED`, Start disabled until explicit model change; explicit pick completed `7e06e53d` on `openai/gpt-4.1-mini` + key B (11,118 tokens / 6 attempts); `allowedModels=[]` → blocked composer (`LLM_PLATFORM_FALLBACK_DISABLED`), empty select, Start disabled, usage unchanged (37,832 / 23 runs) | walk doc §W6; `W6-composer-default-issue.png`, `W6-composer-blocked-policy.png` |

Defect from the walk: **native executor dropped the run's pinned model/credential/funding on tool-called
generation** (a run choosing BYOK key B spent planner calls on B, then generation-tool calls on the org default
key A) → fixed on main `cda4b571` with a regression test, re-walked (all attempts pinned). Residuals: per-key
remaining is key-scope (not org aggregate), composer create-time errors omit the `CODE:` prefix, alert threshold
notify-only with no delivery path exercised, BYOK 460-model picker length, platform console/browser login and
Anthropic live not walked.

### Results — Locale onboarding & admin language M0–M4 (2026-12-24, merged main 74ef56e + closure docs; origin 5715dc4a → pushed at close)

Rows for [WALK-LOCALE-ONBOARDING](../2026-12-24/WALK-LOCALE-ONBOARDING.md) (fresh reset + seed; DSH sidebar browser on
platform.localhost:5173 / tenant hosts; worker gate on :8787 with Host; API/DB probes; evidence in
[walk-evidence](../2026-12-24/walk-evidence/)). Round 1 on  7748399 found 10 defects (slug not written by
provisioning, signup verify UI return, grant read-back lag, stale onboarding snapshot, login URL, "delivered" copy,
stale save notice, unlocalized platform Languages disclosure, pilot coverage, docs/tests); fixed in L1/L2/L3 walk-fix
rounds and re-walked.

| Row | Result | Evidence |
|---|---|---|
| **W0 fresh reset + seed** | **PASS** — drop schemas → 27 migrations/98 tables (new packs/prefs/platform settings tables + default_locale columns) → init:platform-accounts (OIDC app + directory/settings) → seed:demo (platform → demo-locale en-US → demo-directory → demo-verify → llm) → seed:admin-registry 32 panels/39 routes → seed:admin-language created=2/unchanged=2; reruns unchanged; stack healthy | walk-evidence/fresh-reset-seed.txt, db-tenant-states.json |
| **W1 M1 platform onboarding** | **PASS** (B1 boundary) — negative guards (empty slug/self email/bad email, no POST); walk-fr3 created with fr-CA + invitee: ttempts:1, all steps first attempt, ready; settings {slug,defaultLocale:fr-CA,locales:["fr-CA"],policy:not_found}, slug audit, directory ready; result copy “Invite email queued for delivery.” + Refresh status + Languages deep link; per-tenant Languages add/default migration/policy; invite mail link /login?redirect=%2Fadmin; invited owner sign-in blocked by B1 | walk-evidence/db-tenant-states.json, irst-admin-boundary.txt, live-matrix.txt |
| **W2 M2 signup + readiness** | **PASS** (B1 boundary) — /signup default select 13 autonyms, empty guard, request default_locale=fr-CA, mail link; opening /signup?token=… → provisioning steps incl. “Setting your site language” → “Your site is ready” → Go to my site = …/login?redirect=%2Fadmin; settings slug/default, ready; fresh not-ready / 404, /login 200, /f/contact 404, bot 404, schema 404, restore ready / 200; ready+no-default / 404/schema 404/bot 404; unprefixed / on walk-fr2 serves r-CA (equestContext.locale=fr-CA, home), /fr-ca 301→/, /en-us 404; ACTIVE tenant admin /login?redirect=%2Fadmin → /admin, no onboarding route | resh-reset-seed.txt, live-matrix.txt, db-tenant-states.json, irst-admin-boundary.txt |
| **W3 M3 admin language** | **PASS** — tenant switch EN↔FR immediate labels + current-language notices (EN→FR “Langue d’administration enregistrée.”, FR→EN “Admin language saved.”, edit clears); platform fallback fr-CA: platform labels French, pref-less tenant French fallback, explicit en-US beats fallback; two-user manifest (admin en-US English vs editor fr-CA French, 53 siteLocalesLabels each, no orgId/seedKey); platform console Tenants/Schedules + Languages disclosure fully French; onboarding French; tenant 403 on platform language routes; site default/content unchanged | 	wo-user-manifests.json, WALK §W3 |
| **W4 Languages + M4 data** | **PASS** — default migration with real route: preview 	otalRoutes:1/targetRoutesPromoted:1/conflicts:0 → migrate default fr-CA; add/remove/policy; seeds idempotent; owner drop-in directory + pilot coverage (admin_platform 107, site_locales 53, onboarding 53+2, 506 placeholder overrides); FR partial panels + other existing panels = owner-data boundary | db-tenant-states.json, resh-reset-seed.txt, WALK §W4 |

Boundaries: **B1** invite-first first-admin is a passwordless ZITADEL INITIAL user with only ORG_OWNER; custom login
(AUTH_FAILED Errors.User.NotFound), Forgot password (503 password_reset → 400 User is not yet initialized) and
ORG_OWNER→admin permissions (/admin not available) fail for it; the tenant project grant carries only eval_reader.
Pre-existing, outside this RFC's locale/admin-language scope; owner-dashboard/route/unprefixed checks used a
ZITADEL-admin-provisioned ACTIVE user with project role dmin in the new tenant (dev setup). Follow-up: active/init
first-admin + staff project roles + dmin role grant. Other residuals: dev mail transport unconfigured (queued then
failed; links read from delivery rows), ready→not-ready worker lag ≤300 s via positive slug cache (fresh not-ready/restore
immediate), bot HTML lang/SEO title not localized, dev :5173 bypasses worker, demo provisioning column unknown.
### Results — L87 page address, private preview and one-action publish (combined walk, 2026-12-24, main 5b76cbc1 / code 74ef56e)

Rows for [LIVE-WALK-PAGE-FLOW](../2026-12-23/LIVE-WALK-PAGE-FLOW.md) (owner-deferred combined walk executed on the
fresh reset+seed; DSH sidebar browser + tenant/platform API + DB/audit; evidence in
[walk-evidence-l87](../2026-12-23/walk-evidence-l87/)). Setup: fresh demo tenant plus platform OpenRouter key
(OpenRouter dev key, test 200 / 459 models; models:refresh 503 dev-network boundary), 3 models, policy, and
registered 404294781938761764:live-site-builder ("Live Site Builder").

| Row | Result | Evidence |
|---|---|---|
| **A composer** | **PASS** — /admin/agents/create: Agent Live Site Builder, Model = openai/gpt-4.1-mini / openai/gpt-4o-mini (default) on OpenRouter, **Page address** with host + hint + Language: American English (en-US); "Build a landing page for Saffron Bakery" → deterministic /saffron-bakery, Start enabled; existing / → "That address already has a page…" + Start disabled; free address enabled; blur normalizes maple-cafe → /maple-cafe | walk §Observed A; pi-checks.json 2 |
| **B run / not public** | **PASS with F1/F2** — task ca0ced49-d1c6-4678-a004-104a3c55fbf8, input.pageAddress {path:"/saffron-bakery",locale:"en-US"}, 	argetLocale:"en-US"; completed (~51 s): 3× readContentInventory, layout draft c373d5af… (saffron-bakery-landing-page), content draft **failed** {proposed:false, reason:"invalid_output", problems:["Failed query: select …"]}; propose-only; resolve 404; no public route; no View live link | state-before-cleanup.txt, content-ref-repro.txt; findings D-027/D-029 |
| **C apply + page card** | **PASS with F3** — first apply ~10 s surfaced Upstream unavailable in UI while audit completed gent.draft.applied 20:24:38.7 → gent.run.drafts.applied 20:24:48.3; stale "Not applied" until Refresh → Layout Applied, canPublishPage:true, canPreviewPage:true, canApplyAll:false; human actor audit | walk §Observed C; D-028 |
| **D private preview** | **PASS** — Preview opens /saffron-bakery?edit=true; editor renders applied draft (Welcome to Saffron Bakery, hero, intro, View Menu, Popular Items, Testimonials, Contact Us), layout saffron-bakery-landing-page, no content ref; session pageDraft {runId, path, locale:"en-US", layoutRef, contentRef:null}; preview-cookie schema 200, no-cookie schema 404, resolve 404, bot 404; creator plain URL renders draft; after exit → inactive + 404. Editor outsider mint 403 no cookie; locale:"fr-FR" mismatch 409 no cookie | walk §Observed D; pi-checks.json 4 |
| **E one-action publish** | **PASS with F3/F4** — first publish ~10 s surfaced Upstream unavailable while audit gent.page.published 20:31:21.288 {path, routeId:"4abeb3be-…", layoutId:"9967beb1-…", contentRef:null}; stale until Refresh → **Live**, Layout Applied, Publish disabled, **View live page** /saffron-bakery; resolve 200 (layoutRef:"saffron-bakery-landing-page"); no-cookie schema 200, bot 200 (title stretch), browser renders public page with preview inactive; second direct publish 409 CONFLICT, route count 1; composer conflict + Start disabled | walk §Observed E; state-before-cleanup.txt |
| **F cleanup** | **PASS** — routes /saffron-bakery and /editor-review-check deleted ({deleted:true}); layouts 9967beb1-…/3bd071e-… archived (PUT 200); Editor Builder agent deleted {ok:true}, Live Site Builder kept; final routes = /; edge schema/bot /saffron-bakery 404, / 200; preview inactive; tasks/drafts kept as history | cleanup.txt, state-before-cleanup.txt, state-after-cleanup.txt |
| **API checks 1–7** | **PASS** — 400 page_address_required + no task; 400 	arget_layout_not_found + no task; address-free update run 201 + canPublishPage:false/canPreviewPage:false; reserved /admin/l87,/api/l87,/login 400 field pageAddress.path; taken /saffron-bakery 409; route-domain /admin/l87,/account/security 400 field path, /account 201 + deleted; preview 201 admin / 403 outsider / 409 locale mismatch; duplicate publish 409; editor-owner reviewer after apply canPreviewPage:true, canPublishPage:false, publish 403 layout:publish; pageAddress/	argetLocale propagated. Content-draft locale half **unverified** (no content draft) | pi-checks.json, editor-agent.txt |
| **Reviewer negative (extra)** | **PASS** — editor-owned agent  fcee469-… run 21d10a4b-… (/editor-review-check, layout simple-landing-page): before apply false/false; after editor apply canPreviewPage:true, canPublishPage:false; editor publish 403; admin publish via edge **200 in 502 ms** (route 3f84c510-…, layout 3bd071e-…); cleaned up | editor-agent.txt |
| **Findings** | **OPEN (marked, not fixed)** — **D-027 / F1 P2** content-draft ref validation: non-UUID media/reference value hits uuid documents.id query → raw Failed query surfaced as invalid_output problem (content-write.ts:124-145; repro in content-ref-repro.txt); **D-028 / F3 P2** first apply/publish ~10 s loses its response to the 10 s edge budget (Upstream unavailable) and leaves the run page stale until Refresh (warm publish 502 ms; duplicate retry 409/already-applied, no duplicate route); **D-029 / F2 P2** fresh demo has no page content type (document_types: auth_provider, editor_prefs, notification_email only) → content half of the page flow not walkable on fresh demo; page published layout-only; **D-030 / F4 P3** Page card still says "This page is private until you publish it." above Live; **F5 P3** scenario wording (canPreviewPage follows draft permissions, not publish) | LIVE-WALK-PAGE-FLOW.md Findings; discoveries.md D-027–D-030 |

Supplemental: multi-locale preview toolbar verified after the cleanup (temporarily enabled fr-CA, re-minted the page-draft preview: locale select Default (en-US) / fr-CA appeared; switching to fr-CA answered 409 with inline "Could not change the preview context: This page draft can only be previewed in its planned locale", select stayed en-US, preview /saffron-bakery 200, /fr-ca/saffron-bakery 404; exited and restored locales to ["en-US"] — walk-evidence-l87/multilocale-preview.txt). Still unverified live: reviewer-without-draft-permissions page-card state (a non-draft reviewer gets 403 on /review; no seeded non-draft reviewer), the browser page-card UI for a reviewer without publish permissions (API flags + publish 403 verified via editor agent owner; browser check blocked when edge :8787 exited ~16:09 and login returned 500 — stack not restarted), publisher-not-wired readiness (composition state; unit-tested only), content-draft payload.locale/locale rejection (no content draft), legacy reserved-row edit (fresh DB); pixel screenshots unavailable (DSH window covered at capture time). Walk artifacts left: platform OpenRouter provider/credential/models/policy, Live Site Builder agent, task/draft/audit history; cleanup restored routes to / only.

### Results — L87 fix re-walk: D-027–D-030 + F5 (2026-12-24, later; main `bf25d6e0` + `e0a0794c`)

Rows for the fix verification of [LIVE-WALK-PAGE-FLOW](../2026-12-23/LIVE-WALK-PAGE-FLOW.md) §"Fix and re-verification (2026-12-24, later)"; evidence in [walk-evidence-l87-fixes](../2026-12-23/walk-evidence-l87-fixes/). Owner restarted the stack at 18:06 EST (API/edge/client healthy; edge `:8787` up); the browser runs went through the edge.

| Row | Result | Evidence |
|---|---|---|
| **D-027 ref shape** | **PASS (unit)** — non-UUID media/reference rejected before the storage lookup with a clean validation problem; uuid-shaped missing row still clean; uuid-shaped fixtures; a live model run with a media field was not exercised (page type is text/longText) | gates.txt, content.service.test.ts |
| **D-029 fresh-demo fallback** | **PASS** — no page content type; direct-API run `ad74c811…` (gpt-4.1-mini): readContentInventory(auth_provider), layout draft only (`oakhill-pottery-landing-page`), summary explains no registered page content type is available; no invented content draft, no unrelated type targeted | no-page-fallback-run.txt |
| **D-029 content half (tenant-registered `page` type)** | **PASS** — browser run `c954ac03…` (gpt-4.1-mini; transient tenant `page` type, removed at cleanup): readContentInventory(page) 128 ms → layout 14.9 s → content draft `page`/`en-US` 4.7 s; both drafts Valid; apply both Applied; publish `contentRef:"page:9be46f66…"`, `contentPublished:true`, content entry published; public storefront `/juniper-bakery` rendered the page. Direct-API run `d1b842e5…` same path (apply 1067 ms, publish 728 ms); direct-API run `e81bfe69…` earlier contentRef publish | browser-walk.txt, api-direct-page-type-run.txt, api-direct-content-publish-run.txt |
| **D-028 edge/UI** | **PASS** — browser apply 7.7 s wall (server audits all within ~1 s of click; `agent.draft.applied` 01:39:30.415/.897 → `agent.run.drafts.applied` .991), "Drafts applied.", both Applied without Refresh; publish 6.2 s wall (`agent.page.published` 01:39:47.302, ~6 s after click), "The page is live.", Live card, View live, Publish disabled; no `Upstream unavailable`/503. New edge budget: `AGENT_WRITE_UPSTREAM_TIMEOUT_MS` default 30 s (15–60 s) for apply/publish; client reconciliation tests cover timeout/already-applied/409-ownership. Original ~10 s gap not reproduced; root cause un-isolated | browser-walk.txt, gates.txt |
| **D-030 live copy** | **PASS** — `pnpm seed:admin-registry` added missing label props to `admin_agents_run` (published rev 4); after reload the live card shows "This page is published and visible at its address." above "Live" and not "This page is private until you publish it."; before the re-seed the live card had no description at all (old private sentence hidden) | browser-walk.txt |
| **F5** | **FIXED (docs)** — scenario check 6 states `canPublishPage` (publish + reviewer + applied) and `canPreviewPage` (draft + applied; publish not required) | LIVE-WALK-PAGE-FLOW.md |
| **Gates** | **PASS** — biome 2945 files clean; `pnpm -r typecheck` 0 then server typecheck 0; contracts 436/413/342/71 + wire 0; surface 1768; focused tests green; broad `agent + ai-generation + documents + agent-eval` batch 146 files passed / 6 skipped, 1192 tests passed / 28 skipped | gates.txt |
| **Cleanup** | **PASS** — route/layout/content removed or archived; runs/drafts/budget/LLM rows removed; transient `page` type deleted; final routes `/`, content types `auth_provider, editor_prefs, notification_email`, 0 page docs, 0 test tasks; API list agrees; panel rev 4 / OpenRouter setup / Live Site Builder retained; archived test layouts remain history | cleanup.txt |

Still unverified live: no-publish reviewer browser page card; publisher-not-wired readiness (unit-tested); publisher mismatch-locale rejection (unit-tested; content draft carried planned en-US); tenant-default content locale resolution without explicit locale; legacy reserved-row edit; pixel screenshots (DSH window covered).


### Results — first-admin invitation and tenant project-role grants (B1 RFC, 2026-12-24/25)

Rows for [WALK-FIRST-ADMIN-INVITATION](../2026-12-24/WALK-FIRST-ADMIN-INVITATION.md); evidence in [walk-evidence](../2026-12-24/walk-evidence/). Isolated B1 checkout (27 migrations) held W0 and the first W1; the concurrent L92 reset to 28 migrations took the shared stack mid-run, so W1–W7 completed on merged main (eb7254c2; B1+L92) with unique tenants. L89/L90/L90-delta/L91/L91-delta reviews all PASS/PASS WITH FIXES→PASS.

| Row | Result | Evidence |
|---|---|---|
| **W0 reset+seed** | **PASS** — isolated 27 migrations/98 tables; 32 panels/39 routes; 2 language packs; demo+LLM; idempotent reruns. Shared main reset by L92: 28 migrations/98 tables; seeds completed | fresh-reset-seed.txt, main-shared-reset-seed.txt |
| **W1 platform onboarding** | **PASS** — 15/15 API/ZITADEL checks (create 202, ready all 6 steps, invite step done, Noname set-password mail queued, link /login?...&redirect=%2Fadmin, ACTIVE, ORG_OWNER, roles, full 12-key grant); browser reset → login → /admin full tenant-admin nav; w1-check 2/2 | w1-admin-dashboard*.png |
| **W2 signup owner** | **PASS** — signup 202 → verify mail → ready (all 6 steps incl. invite done after bootstrap-password fix  1331151) → owner mail/link → ACTIVE/ORG_OWNER/roles/full grant; edge / + schema 200; browser reset → login → /admin; w2-check 2/2 | w2-owner-dashboard-merged-main.png |
| **W3 Team invite** | **PASS (with D-034 boundary)** — invite 201, tenant-org set-password mail/link, editor ACTIVE+role, full grant; browser limited nav (4 perms, no manage/publish); w3-check 2/2. Welcome notification absent on fresh tenant (no published tenant welcome template; pre-existing fail-open, D-034 OPEN) | w3-editor-limited-nav-merged-main.png |
| **W4 Forgot password** | **PASS** — known 200 + tenant-org mail/link without /admin; unknown 200 no mail; browser reset → /login?redirect=%2F → /; old rejected/new works | — |
| **W5 existing ACTIVE + cross-org** | **PASS** — 11/11: existing invite same userId/no duplicate, ORG_OWNER+roles union, new mail/link, old password works until clicked; cross-org typed fail naming another org, no user/mail; browser promoted first admin full nav | w5-promoted-first-admin-dashboard-merged-main.png |
| **W5b legacy INITIAL + repair CLI** | **PASS after D-031/D-033 fixes** — create ready with invite failed naming INITIAL+repair; dry-run exit 0/zero writes (4/4); apply repaired walk-fr3 grant+user+mail+audit (first apply exit 1 only because demo owner tenant grant was invalid: D-033 fixed 4b260d4); after 7/7; browser login /admin; second apply exit 0 all complete summary zeros; second 4/4 | w5b-repair-{dryrun,apply,second-apply}.txt, w5b-repaired-admin-dashboard.png |
| **W6 resend + reuse** | **PASS** — 10/10: two resend codes, old rejected/new accepted, admin old password rejected, Forgot old code rejected/new accepted, owner password rotation, single-use code reuse rejected | — |
| **W7 negatives/semantics** | **PASS** — 5/5: invalid email 400, invalid role 400, emailQueued ≠ delivered semantics, no chosen password in deliveries (4 recipients), no password in provisioning steps (3 rows) | — |
| **Gates** | See closure: final main pnpm verify + pnpm -r build + pnpm check:surface; isolated runs + per-merge facts recorded in closure | closure |
| **Cleanup** | state snapshot copied; scratch/run dir removed; L65 copied runtime files removed; concurrent L92 files never staged; shared DB/stack released to L92 | closure |

Fixes found by the walk and pushed to main:  1331151 (bootstrap password complexity, D-032), d07e5c19 (eval machine reuse, D-031), 4b260d4 (owner tenant grant, D-033), eb7254c2 (biome format), plus 91fbdbaf (repair raw throws → ContractError, error-taxonomy ratchet). Residuals: D-034 welcome template boundary; L91 delete→invite/TOCTOU/members/composition residuals in [L91.md](../progress/L91.md).


### Results — admin shell top bar and sidebar chrome (UX-GEN-01 + UX-GEN-02, 2026-12-26)

Rows for [WALK-ADMIN-SHELL-UX](../2026-12-26/WALK-ADMIN-SHELL-UX.md); evidence in
[walk-evidence](../2026-12-26/walk-evidence/). Merged `main` at `ebcf0332` (L118 lane
`5defc00f`, tag `l118-merged`; base `ff9bdc92`; rebased onto `cc66c87a`). Stack restarted from the
merged head; `pnpm verify` exit 0 (1195 files passed / 39 skipped, 9029 tests passed / 156 skipped,
contracts + biome + all-package typecheck + deploy checks); `pnpm -r build` exit 0. Standards and
Spec/UX review findings were fixed and rechecked; both signed off with the stale-badge residual
accepted.

| Row | Result | Evidence |
|---|---|---|
| **UX-GEN-01** | **PASS** — shell top bar on tenant + platform admin: Search, unread bell, profile; page title remained in `AdminPageHeader`; command palette routes/actions with `Ctrl+K`, Enter navigation and Escape focus return; real click Open notifications focused the bell; unread 2 → mark one → 1 → mark all → 0 with DB `read_at` updates and read rows non-interactive; profile identity/My account; SPA Open inbox; load/write failure/retry paths covered by tests | admin-shell-topbar-desktop.png, admin-shell-notifications-unread.png, admin-shell-both-badges.png; `AdminTopBar.test.tsx`, `useAdminShellNotifications.test.tsx` |
| **UX-GEN-02** | **PASS** — 20 distinct sidebar SVG icons; `seed:admin-registry` backfilled 25/25 nav route icons at revision 4; rail 224 → 64 px persisted across reload/new tab; Settings section collapse persisted by route ids and restored; positive Agents + Integrations badges (`…, 1 needing attention`) shown only when fixture data existed, then removed; zero review count showed no false zero; 375 px Playwright: no horizontal scroll, compact top bar, Open-navigation drawer with 20 links/icons/badges, Ctrl+K/Enter search | admin-shell-rail-collapsed.png, admin-shell-section-collapsed.png, admin-shell-both-badges.png, admin-shell-375-desktop.png, admin-shell-375-drawer.png; `AdminShell.test.tsx`, `AdminNav.test.tsx`, icon/storage/queue tests |
| **Walk data** | **PASS** — demo tenant initially had 0 inbox/failed-delivery/review rows; temporary DB fixtures (2 inbox, 1 failed delivery, 1 task + 1 review request) proved the positive paths and were then deleted; post-walk DB check confirmed all absent; seed icon backfill of 25 published routes at rev 4 remains intentionally | DB probes recorded in walk doc; cleanup verified |
| **Residuals** | Queue badges refresh on mount/active route/window focus, not immediately after own-page review/retry; no aria-live for async badge counts (accessible names carry them); notification write-failure UI and sign-out action covered by unit tests, not live-forced; two unrelated 403s from `/api/capabilities/commerce.orders.search` on the dashboard | walk doc |

### Results — admin UX wave 0: shell consolidation + safety dialogs (L130/L131, 2026-12-27)

Rows for [WALK-ADMIN-UX-WAVE0](../2026-12-27/WALK-ADMIN-UX-WAVE0.md); evidence in
[walk-evidence](../2026-12-27/walk-evidence/). Merged main `4709239d` includes L130 `3d0d34cf`
(tag `l130-merged`), L131 `9cf77d16` (tag `l131-merged`) and the Bun CLI build unblock L136
`4709239d`. Fresh reset+seed (102→0 tables, migrations, platform accounts, demo, admin registry
31 panels/42 routes, admin language 2 packs, commerce) on Bun; `bun run verify` exit 0 (9219 pass /
159 skip / 0 fail, 1239 files); `bun run build` exit 0 after L136.

| Row | Result | Evidence |
|---|---|---|
| **L130 — UX-GEN-05/UX-HOME-03/UX-INT-01/UX-ACCOUNT-01** | **PASS** — navigation-only sidebar; profile owns storefront/sign-out/sign-in; dashboard personal notifications block gone and admin overview contract no longer reads the inbox; Integrations tabs are Email & delivery, Webhooks, External OAuth; My account embeds flat-channel notification preferences and shell bell links there. DSH 600 px + fresh reset/seed | admin-ux-dashboard-no-notifications.png, admin-ux-profile-menu.png, admin-ux-account-notification-prefs.png, admin-ux-integrations-no-inbox-tab.png, admin-ux-notification-settings-link.png |
| **L131 — UX-DOMAIN-01** | **PASS** — Site domain save now shows current→new URL, old-address-stops warning and focused confirmation; Cancel leaves slug unchanged (DB verified) | admin-ux-site-domain-confirm.png |
| **L131 — UX-ORDER-01** | **BUILT (walk owed)** — one consequence dialog for cancel/fulfill/refund with amount/items/currency, final state, required cancel reason, zero/invalid refund guard, draft reset and accessible modal; Orders page empty in fresh demo, so the dialog could not be opened live. Lane tests + standards/spec delta review cover it | docs/progress/L131.md; orders-admin.test.tsx |
| **L136 — Bun build** | **PASS** — `bun run build` exit 0 after keeping CLI dependencies external (fixes bundled playwright-core/chromium-bidi resolution) | build output; packages/cli/package.json |
| **Residuals** | UX-ORDER-01 live dialog owed until an order exists; full/admin notifications route and notification action URL remain out of scope; fresh reset+seed is a release precondition for old admin_account/admin_integrations panels; Wrangler required `XDG_CONFIG_HOME` in this environment; 600 px DSH walk did not capture browser console | walk doc |

### Results — admin UX wave 1: authoring (L132, 2026-12-28)

Rows for [WALK-ADMIN-UX-WAVE1](../2026-12-28/WALK-ADMIN-UX-WAVE1.md); evidence in
[walk-evidence](../2026-12-28/walk-evidence/). L132 merged `9038f216` (tag `l132-merged`);
walked on main `92385470`. Bun build exit 0; full `bun run verify` on `92385470` failed 3 scanner
tests by 15 s timeout under load, and those 3 files passed 16/16 in isolation with a 60 s ceiling
(clean full verify re-run owed on final head). Playwright isolated context because the shared DSH
tab was concurrently navigated by another session. Default Node upgraded 18.16.0 → 26.15.1
(Scoop nodejs-lts) so Wrangler needs no nvm workaround.

| Row | Result | Evidence |
|---|---|---|
| **L132 — UX-FORM-01** | **PASS** — Preview draft shows Draft preview / Test — nothing saved with unsaved-draft notice; Test submit reaches the success ending with zero form_submissions (DB 0 before/after) and no submit/4xx network call | l132-forms-preview.png, l132-forms-preview-result.png; FormsAdmin.preview.test.tsx |
| **L132 — UX-LAYOUT-01** | **PASS (live, route-bound layout)** — home detail shows Used by routes and Open visual editor; button opens `/?edit=true` and the editor loads with template home; Advanced is collapsed/read-only until Edit raw JSON opt-in. No-route and variant states not present in fresh demo; covered by tests and accepted follow-ups | l132-layout-detail.png, l132-layout-advanced.png, l132-layout-visual-editor.png |
| **L132 — UX-LAYOUT-02** | **PASS** — shared searchable/paginated picker with None, human `Blue Sneakers · product` labels and en-US scope; route detail uses the same shared picker (No content entry, Clear content). Raw ids remain in list summaries outside the picker | l132-layout-content-picker.png, l132-routes-picker.png; ContentEntryPicker.test.tsx |
| **Residuals** | Full verify clean re-run owed; no-route layout/variant and missing-locale states only test-covered; pre-existing direct data calls in LayoutEntryAdmin/PageEntryAdmin; PageEntryAdmin “unavailable” flash before resolve; preview file fields labelled not-validated; shared DSH browser contention; remote network/Postgres temporary outage earlier in the day | walk doc |

### Results — L131 order consequence dialog (2026-12-28)

Rows for [WALK-L131-ORDER-DIALOG](../2026-12-28/WALK-L131-ORDER-DIALOG.md); evidence in
[walk-evidence](../2026-12-28/walk-evidence/). A temporary paid order fixture
(`state_machine_instances id 7b3f1e2a-…401`, order:L132WALK-1, USD 25.00, one line) was inserted
because the fresh demo had no orders.

| Row | Result | Evidence |
|---|---|---|
| **UX-ORDER-01 cancel** | **PASS** — Cancel order dialog shows order ref, USD 25.00 amount/currency, item row, resulting Cancelled state, finality/no-refund sentence, required reason; empty submit shows the min-3 error; initial focus on Close; Escape restores focus to the trigger | l131-order-cancel-dialog.png |
| **UX-ORDER-01 fulfill** | **PASS** — Mark fulfilled dialog shows ref/amount/currency/item, resulting Fulfilled state, finality, fulfillment fields | l131-order-fulfill-dialog.png |
| **UX-ORDER-01 refund** | **BLOCKED (defect, L138)** — no Refund button for a real paid order: `canRefund` requires paid+fulfilled while the server sets fulfilled only from status fulfilled and the state machine allows REFUND_ORDER only from paid. Lane tests used an impossible synthetic detail. L138 fixes canRefund to the real transition; refund re-walk follows | walk doc |
| **Dialog semantics** | **PASS** — alertdialog has `aria-labelledby`; role/name/title present; focus trap/restore covered by tests and live Escape | walk doc |

### Results — L138 refund reachability re-walk (2026-12-28)

Rows for [WALK-L138-REFUND](../2026-12-28/WALK-L138-REFUND.md). L138 merged `b17289c1` (tag
`l138-merged`, lane `037b39ad`); Playwright isolated context, temporary paid order fixture
(`order:L132WALK-1`, USD 25.00, one line) from the L131 walk; fixture deleted and DB re-checked
(0 rows).

| Row | Result | Evidence |
|---|---|---|
| **UX-ORDER-01 refund** | **PASS** — `Request refund` now renders for a real paid order; dialog shows order ref, USD 25.00 amount/currency, Refund pending result, full-amount default, item row, provider outcome/no-cancel explanation, optional reason and explicit confirm. Entering `0` shows the positive-whole-number error and sends nothing; Escape closes. | l138-order-refund-dialog.png |
| **Cleanup / residual** | Fixture removed; provider-successful refund not submitted (no live provider); clean full verify still owed on final head | walk doc |

### Results — admin UX wave 2: feature flags + trust (2026-12-28)

Rows and evidence: [WALK-ADMIN-UX-WAVE2](../2026-12-28/WALK-ADMIN-UX-WAVE2.md);
screenshots in [walk-evidence](../2026-12-28/walk-evidence/). L133 merged `8b7e59a5` and L135 merged
`d32a041e`; walks ran on the fresh reset stack at `d32a041e` (owner-requested `env reset --yes`,
admin registry 31 panels/42 routes, language packs 2). Build exit 0; verify tests 9,387 pass /
159 skip / 0 fail with all typechecks exit 0 after rebuilding the stale browser-sdk dist and
installing missing `@types/bun` in the clean gate worktree; the silent-catch ratchet issue found on
the merged head was fixed by L143 (`ab08b7c4`, test-only). Temporary flags and access fixtures were
created for the walk; flags were removed and `show_summer_sale` restored.

| Row | Result | Evidence |
|---|---|---|
| **L133 UX-FLAG-01** | **PASS** — targeted/non-boolean rows have no quick toggle and a clear hint; quick toggle on a simple-always boolean wrote only the default while preserving its exact targeting; the default-only boolean with `targeting: []` toggled with no synthesized rule | l133-flags-list.png, l133-flags-quick-toggle.png, l133-flags-default-only-toggle.png |
| **L133 UX-FLAG-03** | **PASS** — detail editor (type/status/current value/description/default/targeting rules with Rule N legends/scope), non-boolean JSON default saved with full targeting preserved, real Evaluate shows matched Rule 1 or None, history refreshes newest-first, archive dialog/Escape/read-only archived state. fr-CA not live-walked | l133-flag-detail.png, l133-flag-evaluate.png, l133-flag-multivariate-saved.png, l133-flag-archive-dialog.png, l133-flag-archived-readonly.png |
| **L135 UX-REPLAY-02** | **PASS (local dev)** — Recording on · 100% on local host, exact masked input types, unmasked/checkbox note, noname-ignore input-only truth, URL+query, DNT/GPC/bots, no per-tenant toggle, Retention button. Non-local 0%/off branch test-covered; F8 unfixed | l135-replay-sessions.png |
| **L135 UX-INT-03** | **PASS (failed path)** — saved Resend + dummy key, sent test to walk@example.test, provider 401 shown as failed, dummy key absent from DOM and response bodies, Not verified yet persisted after reload. Provider-success/last-verified/stale/unconfirmed not live (no real credentials; test-covered) | l135-integrations-email.png, l135-integrations-test-email.png |
| **L135 UX-ACCESS-02 (verify-only)** | **PASS with documented key fallback** — Teams/Folders/Direct-Documents section and exact hint; Marketing team; Marketing folder listed, temporary edit-only folder absent for publisher-only member; no-grant user shows the empty message; direct share appears under Documents (label is the document key for localized product title, per L101/L108; title path test-covered). Direct-only-user and pagination checks not walked | l135-access-publisher-summary.png, l135-access-no-grant-summary.png, l135-access-edit-only-bound.png |
| **Observed follow-up** | L133 reason label/raw code render adjacent without separator (`Targeting rule 1targeting_rule_0`); small display polish, not a truthfulness failure | walk doc |

### Results — admin navigation RFC Phase 1 final cutover (L139-L142, 2026-12-28)

Rows for [WALK-L142-NAVIGATION-RFC](../2026-12-28/WALK-L142-NAVIGATION-RFC.md); live-walk queue
`W-20261228-001` → `WS-20261228-001` passed, fresh reset actual true, stack `d44dea80` gen 7, DSH
sidebar browser. L139 merged `ef37f261`, L140 `0e612749`, L141 `21b63d79`, L144 gate fix `814f4499`,
L142 final cutover `d44dea80` (tags `l139-merged` … `l142-merged`, `l144-merged`). Full verify at
`d44dea80`: **9,477 pass / 159 skip / 0 fail**, all typechecks 0, lint/format clean; build 0.
`env reset --yes` recreated the `navigation_menu` content type + both published entries; no Account
group; manifest-driven tenant/flags/platform navigation.

| Row | Result | Evidence |
|---|---|---|
| **RFC Phase 1 / L142 cutover** | **PASS** — fresh reset+seed creates navigation content type + admin.sidebar/admin.profile; sidebar/profile render from manifest.navigation; no Account group; My account once profile; both account URLs resolve; platform console omits tenant actions; Orders present for admin and pruned for flags user without commerce permission (extension-uninstalled test-covered); fr-CA node labels live and pruned Orders not resurrected; route manager no nav fields; malformed shared menu returns 400 INVALID_NAVIGATION then restores | rfc-nav-sidebar.png, rfc-nav-profile-menu.png, rfc-nav-fr-ca.png, rfc-nav-flags-user-no-orders.png, rfc-nav-flags-fr-ca.png, rfc-nav-route-manager.png, rfc-nav-platform-console.png, rfc-nav-platform-account.png |
| **Residuals** | Extension-uninstalled state not toggled live (tests); Phase 2 navigation editor/anti-lockout write guard and Phase 3 tenant/site menus remain; route sort title/id tie-breakers test-only | walk doc |

### Results — L134 Needs-review entry and two-pane review queue (2026-12-28)

Rows for [WALK-L134-REVIEW-QUEUE](../2026-12-28/WALK-L134-REVIEW-QUEUE.md); live-walk queue
`W-20261228-002`/`WS-20261228-002` **failed** on stack `6a5bb6f5` gen 11 (Request changes returned
200 but queue/top-bar/badge stayed stale until manual Refresh: action handlers read the nested
json-render snapshot via flat `state[path]`). Defect fix merged `c61ba136` (tag
`l134-refresh-fix-merged`); rerun `W-20261228-003`/`WS-20261228-003` **passed** on fresh-reset stack
`a7dbee2c` gen 12, Playwright fallback. Wave gate at `a7dbee2c`: verify 9,510 pass / 159 skip /
0 fail, lint/format clean, typechecks 0; build 0. L134 merged `84c2f998` (tag `l134-merged`).

| Row | Result | Evidence |
|---|---|---|
| **UX-GEN-18, UX-AGENT-01, UX-AGENT-02, UX-AGENT-06** | **PASS** — top bar Needs review 3 (review route from manifest.routes, no sidebar review link/route in navigation); Agents landing 3; queue Needs 1/Waiting 0/Ready 2 for admin and Waiting 1 for editor; preview/diff/provenance; editor has no Request changes and disabled Approve/Apply/Reject; after Request changes each action GETs /api/agents/reviews 200 and top-bar/badge/actionables fall 3→2→1→0 without Refresh/navigation, entry disappears at zero; bell unchanged; no page errors. | `l134-final-*.png`; `l134-walk-final.out`; issue register `UX-DISC-01` for starter disabled copy residual |
| **Residuals** | 50-open-request bound; Request changes is terminal rejection (no revision loop); UX-DISC-01 starter disabled-reason copy; registry catalogue-prop warnings affect many pre-existing components, not L134-specific. | L134 and refresh-fix ledgers |

### Results — UX-GEN-03 owner-approved sidebar grouping (L145 partial, 2026-12-28)

Rows for [WALK-L145-SIDEBAR-GROUPING](../2026-12-28/WALK-L145-SIDEBAR-GROUPING.md); walk
`W-20261228-004`/`WS-20261228-004` **passed** on fresh-reset stack `a0fdd487` generation 13
(Playwright fallback). Commit `a0fdd487`; focused seed tests 33 / 0, platform seed tests 84 / 0,
parent-red 3 fail / 30 pass; seeding typecheck/lint/format green. Full verify/build batched to the
next wave gate (not run for this small commit).

| Row | Result | Evidence |
|---|---|---|
| **UX-GEN-03** | **PASS** — tenant sidebar renders primary work flat (Dashboard, Routes, Content, Forms, Workflows, Layouts, Orders), AI (AI & LLM, Agents), Targeting (Audiences, Feature flags), Observability (Analytics, Session replay, Traces), Settings last; platform group pruned; no Account group; profile My account once; fr-CA labels IA / Ciblage / Observabilité / Paramètres; no page/console errors. | `l145-sidebar-grouping-en.png`, `l145-sidebar-grouping-profile.png`, `l145-sidebar-grouping-fr-ca.png`; `l145-grouping-walk.out` |
| **L145 remaining** | UX-GEN-04 (Routes/Layouts/Content headers/cross-links) and UX-GEN-06 (page frame/width) remain open; not started by this small direct coordinator change. | L145 ledger |

### Results — UX-GEN-06 shared full-width admin page frame (2026-12-28)

Rows for [WALK-L145-PAGE-FRAME](../2026-12-28/WALK-L145-PAGE-FRAME.md); walk
`W-20261228-005`/`WS-20261228-005` **passed** on fresh-reset stack `9fa4d2de` generation 14
(Playwright fallback). Owner decision: every tenant and platform admin page uses the same full
available canvas; no reading mode, no page-kind map, no 1600px cap. Implementation `9fa4d2de`.
Full client suite 1,685 / 0; full wave gate at `9fa4d2de`: verify **9,514 pass / 159 skip / 0
fail**, lint/format clean, typechecks 0; build 0.

| Row | Result | Evidence |
|---|---|---|
| **UX-GEN-06** | **PASS** — `AdminShell` owns one full-width frame wrapping page header and content for tenant and platform pages. Every inspected page at 1440 had frame/header/content 1216px; mobile Routes at 375 had 375px and no horizontal overflow. Header action slot live on dashboard, Routes, review queue, Workflows, Traces, Analytics, platform tenants and platform admin-routes; Routes search/filter form in toolbar slot. Page-root max-width caps removed, inner prose/dialog/control widths kept; source guard prevents re-entry. | `l145-frame-*.png`; `l145-frame-walk.out` |
| **Residuals** | UX-GEN-04 (Routes/Layouts/Content mental-model headers/cross-links) remains open; embedded create/edit forms and local save footers stay page-owned; one pre-existing platform provisioning 404 unrelated to this frame. | L145 ledger |

### Results — UX-GEN-06 final page-frame rerun (2026-12-28)

Rows for [WALK-L145-PAGE-FRAME](../2026-12-28/WALK-L145-PAGE-FRAME.md); final walk
`W-20261228-006`/`WS-20261228-006` **passed** on fresh-reset stack `56074db4` generation 15
(Playwright fallback). Layouts `New layout` and Content `New entry`/toolbar actions added in
`56074db4`; no frame change. Final wave gate at `56074db4`: verify **9,514 pass / 159 skip / 0
fail**, lint/format clean, typechecks 0, build 0.

| Row | Result | Evidence |
|---|---|---|
| **UX-GEN-06 (final)** | **PASS** — all tenant/platform frames stayed 1216px at 1440 (375px mobile Routes, no horizontal overflow); Layouts header action `New layout`; Content `New entry` + search/type/folder toolbar; earlier dashboard/Routes/review/Workflows/Traces/Analytics/platform actions remain; platform pages unchanged; no page errors (pre-existing provisioning 404). | `l145-frame-*.png`; `l145-frame-walk-final.out`; WALK-L145-PAGE-FRAME.md |
| **L145** | UX-GEN-03 and UX-GEN-06 done; UX-GEN-04 (Routes/Layouts/Content mental-model headers/cross-links) remains open. | L145 ledger |
