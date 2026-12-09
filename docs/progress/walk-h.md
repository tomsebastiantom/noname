# walk-h — L37-1, the agent drafts review panel

**Lane:** walk-h (live walk of the merged L37 draft-review panel). **Read-only on product code:** no file under
`packages/**` or `apps/**` was changed and nothing was committed; the only new repository file is this document.
All drivers, request logs and captures live under `.dsh/scratch/walkh/` (scratch, untracked).

**Date:** 2026-12-09 (America/New_York). Timestamps below are **UTC** (panel timestamps are local = UTC−5).
**Start SHA:** `5ae8e49b` (`main`, L37 panels merged). **Tree moved mid-walk:** `daab4070` = `merge(l54): F4 review P1s
— translation envelope, 0060 rehearsal, document grant, error masking, literal ids, scan regex` landed at 15:55:05Z
(`git log -1 --format=%ci`), while the API watcher was running, so `tsx watch` reloaded the API in place at exactly
that second. §"Tree moved under the walk" says which side of that merge each step ran on.
**Stack:** API `127.0.0.1:3100` · edge `127.0.0.1:8787` · client `http://yogastore.localhost:5173` ·
Postgres `:30432` (`app`, `noname`/`noname_dev`, queried with `kubectl -n noname exec postgres-54fbd8d96b-rq84l --
psql`) · Redis `:30379` · S3 `:30900` · tenant `yogastore.localhost` · admin `admin@zitadel.localhost` /
`NonameAdmin1!`.

---

## Verdict

| # | Assertion (L37 row L37-1 + the walk brief) | Result | Evidence |
|---|---|---|---|
| 1 | The panel renders a pending draft list of the two reviewable statuses | **PASS** | on load: 9 rows from `?status={draft,approved}&limit=100` (7 `draft` + 2 `approved`); at hand-off 12 (9 + 3); `/admin/settings/agents/review` |
| 2 | The pending row's **base/drift badge** shows the draft's drift state | **FAIL** | every row, including the drifted one, renders the literal **`Unread`**: the list DTO carries no `diff`, so the cell always evaluates to `unknown`, and `driftUnknownLabel` is mis-authored as "Unread" — **DEF-WALKH-2** |
| 3 | Selecting a draft fetches `GET /api/agents/drafts/:id` and shows the **structural diff** (path/change/before/after) | **PASS** | layout `18f88f9d`: 3 rows `$.children added`, `$.props added`, `$.type added`, before `null`, after the real values; counts `3 / 0 / 0` |
| 4 | Base hash / drift state rendered: `hasBase`, `baseHash`, `currentHash`, `drifted`, `truncated` | **PASS** | create draft: `hasBase:false`, both hashes `null`, `drifted:false`, `truncated:false` → UI `New` + "No live value"; update draft: `hasBase:true`, `baseHash 0c8c7db3…`, `currentHash d74b85b8…`, `drifted:true`, `truncated:false` → UI `Drifted` + both hashes |
| 5 | **Approve** moves the draft to `approved` and reveals **Apply** | **PASS** | `POST /api/agents/drafts/18f88f9d…/approve` → **200**; badge `draft`→`approved`; panel copy "Draft approved. Apply is a separate step."; `Apply draft` button appears; DB `approved_actor_type=human, approved_actor_id=398655937177124900, approved_at 16:04:10.447` |
| 6 | **Apply** produces the applied result and the draft leaves the queue (`status=applied`) | **PASS** | `POST …/apply` → **200**; panel "Draft applied through the human write path."; status badge `applied`; Review-button count 9→8 (left both queued lists); DB `status=applied, applied_ref=4dd14f13-6421-4801-9516-b67821409abf, applied_actor_type=human, applied_at 16:04:27.461`; document `walk-h-draft-a-summer` (`4dd14f13…`, `type=layout, status=draft, version=1`) exists afterwards |
| 7 | A **drifted** draft shows the drift alert and offers **no Apply** | **PASS** | content `a395b835`: alert "The live value changed after this draft was written, so apply is refused…"; after Approve (`status=approved`) only `Reject draft` / `Close review` render — no `Apply draft`; server agrees: `POST …/apply` → **409** `{"code":"CONFLICT","details":{"code":"AGENT_DRAFT_DRIFTED","baseHash":"0c8c…","currentHash":"d74b…"}}` |
| 8 | The approvals section lists the parked run with its guarded tools | **PASS** | run `eb06caf8`: "Awaiting approval for: generateLayoutDraft, generateContentDraft" → rows `generateLayoutDraft Waiting`, `generateContentDraft Waiting` with Approve/Reject |
| 9 | Approving the last outstanding tool resumes + enqueues the run and it leaves the queue | **PASS** | 2× `PUT /api/agents/tasks/eb06caf8…/tool-approvals` → **200**; queue re-read `{"data":[]}`; `GET /tasks/eb06caf8` → `completed`, `model:"mock-orchestrate"`, 3 steps, 2 artifacts (`623b2f4a` layout, `89f90097` content); DB `agent_tasks.status=completed`, 2 `agent_approvals` rows |
| 10 | The queue stays correct between two decisions on the same run | **FAIL** | after the **first** of two approvals the panel renders "No run is waiting for a tool decision." while the server has already re-parked the run on `generateContentDraft` (`heartbeatAt 16:05:45.806`, 185 ms after the decision). Reproduced **2/2** — **DEF-WALKH-3** |
| 11 | Actions go through the existing routes (no client-side write) | **PASS** | the page only issued `GET /drafts/:id`, `GET /drafts?status=…`, `POST /drafts/:id/approve`, `POST /drafts/:id/apply`, `PUT /tasks/:id/tool-approvals` — all via the edge, all guarded server-side (audit rows carry the human actor) |

L37-1's core promise — a human can see the diff, approve, apply, and be stopped by drift; a parked run is visible and
can be released from the console — **holds**. Two assertions of the ledger row do **not**: the queue's drift badge and
the queue's own consistency after a partial decision. Two adjacent defects were found (one P1 route shadowing) plus one
copy defect.

---

## Tree moved under the walk

| Step | Run window (UTC) | Tree |
|---|---|---|
| register agents, task A (`eb06caf8`) + task B (`99a76f1b`) park, B's tool approvals | 15:53:13–15:53:50 | `5ae8e49b` |
| draft `18f88f9d`/`f894fbf4` created by B, localization D1 (`a395b835`) | 15:53:49–15:54:29 | `5ae8e49b` |
| L54 merge lands; `tsx watch` reloads the API in place | 15:55:05 | → `daab4070` |
| localization D2 (`54ff5286`), its approve+apply (the drift), the whole browser walk, run A release, run C race repro | 16:00:36–16:09:00 | `daab4070` |

The shell env of the API was **not** lost in the reload (tsx watch keeps the watcher's env; proven below). All panel
code is client-side and unchanged by L54.

---

## Environment (mock planner + no-credential AI double, and the restore)

The orchestrate mock was already on (root `.env`); the **draft tools** need the AI double, so per the brief the single
API watcher tree was killed and exactly one API was started with the documented shell env.

1. **Kill.** `taskkill /T /F` on the `pnpm --filter @noname/server dev` root (PID 11696) killed the whole tree
   (167616 → 154100 → …); port 3100 free.
2. **Start (15:52Z).** `Start-Process node scripts/dev.mjs --only api --timeout 300` with shell env
   `MASTRA_ORCHESTRATE_MOCK=true`, `OPENAI_API_KEY=' '`, `OPENAI_BASE_URL=' '`, `COMMS_TEST_MODE=1` (space, not empty:
   `load-env.ts` loads `.env` with `override:false`, and `envOpenAiApiKey()` fabricates `sk-local` when a base URL is
   present — both must be *present but blank* to get the double). Ready in 59.9 s, one listener on 3100.
3. **Proof of the double.** `POST /api/ai/generate-form` → **200** `{"mode":"mock","model":"mock"}`
   (`03-POST-_api_ai_generate_form.json`). It survived the 15:55:05 reload: the D2 translation run at 16:00:36 still
   used the double (prompt echo, and its draft was produced).
4. **Restore (16:09Z).** Killed that supervisor tree, started one `node scripts/dev.mjs --only api` with **no
   overrides**. Proof of the shipped state:
   - `POST /api/ai/generate-form` → **503** `{"error":"the OpenAI LLM provider answered 404 Not Found","code":"AI_PROVIDER_UNAVAILABLE"}` (`ai-probe-restored.json`);
   - one analyst orchestrate run (`170422cc`, agent `21c422ba` = `walk-f-analyst`) → `completed`, **`model:"mock-orchestrate"`**, 5 read steps (`planner-probe-restored.json`) — the mock **planner** is on via `.env`, the AI provider is live and unavailable, exactly as shipped;
   - one listener on `:3100`; its ancestry is a single tree (`131012 ← 160584 ← 148484 ← 150440 ← 146320 ← 137992`
     dev.mjs supervisor); one edge on `:8787` (untouched).
5. **`.env` was never opened or written** — every override was shell-process env only. SHA-256: `.env
   3A187ED7842D4660AABEFF5CA5973E3C5651BA67F0FE9A64709CB7A42DDF7D13`, `packages/server/.env
   ECB7DCA6761F86C8B2B55A4DC8CF9E18B94A2D341E371920F2A3DC36A24C2E17` — identical to walk-f's hand-off prefixes
   (`walk-f.md` §Environment), i.e. nothing in this lane touched either file.
6. No port-forward was created or needed (zitadel 8080, s3 30900 were up).

---

## Seeding (this is the part L37-1 had always been blocked on)

**Agents registered by this walk**

| Agent | id | type | allowedTools |
|---|---|---|---|
| `398655937176469540:walk-h-site-builder` | `97e2b0c2-1f1d-49c1-b90b-bdeefe4f170d` | `site_builder` | `readContentInventory, generateLayoutDraft, generateContentDraft, readDocument` |
| `398655937176469540:walk-h-localizer` | `514abdea-2399-4c2a-97c0-e0aa6bbc175f` | `localization` | `readContentInventory, readDocument, generateTranslatedContentDraft` |

(The `label` fields picked up my `--slug` flag, cosmetic only: `"Walk H review queue --slug walk-h-site-builder"`.)

**Runs and drafts**

| Task | prompt | outcome | drafts |
|---|---|---|---|
| `99a76f1b-864d-4cb4-99be-2f96a4130583` | WALK-H-DRAFT a summer sale landing page… | parked → both tools approved **via API** (this is the draft factory, not the UI subject) → `completed` | layout `18f88f9d` (**used for approve→apply**), content `f894fbf4` |
| `eb06caf8-686a-4c00-8b6e-254df6868b01` | WALK-H-PARKED a spring promo landing page (do not approve) | parked since 15:53:30, released **from the panel** in the walk → `completed` | layout `623b2f4a`, content `89f90097` |
| `4dbed8db-20e9-4c74-98c9-893c1f4a0690` | WALK-H-DRIFT translate the welcome page to fr-FR | parked → approved → `completed` | content `a395b835` (**the drifted one**) |
| `1b5c1638-aa9a-4bff-9786-b08cb4dc13e2` | WALK-H-DRIFTER a second translation… | parked → approved → applied | content `54ff5286` (the write that drifts D1) |
| `2d9cf09f-2cb4-456a-8122-10e27d41a064` | WALK-H-RACE second parked run… | parked → first tool approved in the UI (race repro) → last tool approved via API → `completed` | layout `e50ce05c`, content `ea07731e` |

How the drift fixture was built **without touching the DB**: D1 (`a395b835`) is an `update` draft against page
`4f1a698b` (`key f444b777-…`) and carries `baseHash 0c8c7db3…`. A second translation run produced D2 (`54ff5286`) with
the same base; approving and applying **D2 through the real apply path** changed the live page data, so D1's
`currentHash` became `d74b85b8…`. That is a genuine "someone else edited the live value after the proposal" drift, not
a `UPDATE` statement.

> Side effect of that apply: the page's `fr-FR` `title`/`body` now hold the mock's prompt echo from D2 (they held a
> different mock echo before — walk-f applied a translation to the same page). `en-US` is untouched.

---

## The walk, step by step (one DSH sidebar tab; ≤3 tabs; handed back at `/login`)

URL throughout: `http://yogastore.localhost:5173/admin/settings/agents/review`.

**Login.** The in-page form worked: typed `admin@zitadel.localhost` / `NonameAdmin1!`, clicked **Sign in** → `/`,
`sessionStorage['noname:access_token']` = 1536 chars (so WALKS observation-1's "UI login path" problem did not
reproduce today; no token injection was needed).

**1. The panel loads (16:03Z).** Two independent reads on mount: `GET /api/agents/drafts?status=draft&limit=100`,
`GET /api/agents/drafts?status=approved&limit=100`, then `GET /api/agents/tasks?status=awaiting_approval` and one
`GET /api/agents/tasks/:id/tool-approvals` per parked run. Rendered: 9 pending rows (7 `draft` + 2 `approved`), and
the Tool-approvals card with run `eb06caf8` and its two `Waiting` tool rows.

**2. Review the layout draft `18f88f9d`.** Click **Review** → in-page `GET /api/agents/drafts/18f88f9d-555d-444f-
8dab-545546eb00bb` → **200**. Panel text:

```
Structural diff
Create layout "walk-h-draft-a-summer"
layout   draft   New
Base hash   No live value
Live hash   No live value
added / removed / changed   3 / 0 / 0
Path          Change   Live   Draft
$.children    added    null   [{"type":"heading",…},{"type":"text","props":{"content":"WALK-H-DRAFT a summer sale landing page with French and English copy"}}]
$.props       added    null   {"style":"flex flex-col gap-4 p-4"}
$.type        added    null   container
Approve draft   Reject draft   Close review
```

The API detail at the same moment: `diff: {hasBase:false, baseHash:null, currentHash:null, drifted:false,
entries:[$.children added, $.props added, $.type added], truncated:false}` — the panel is a projection of that read,
row for row. Screenshot: `.dsh/scratch/walkh/01-structural-diff-layout-draft-0{1..4}.png`.

**3. Approve.** Click **Approve draft** → `POST /api/agents/drafts/18f88f9d…/approve` **200** (no request body) →
then `GET /drafts/18f88f9d…`, `GET /drafts?status=draft…`, `GET /drafts?status=approved…`. UI: success line "Draft
approved. Apply is a separate step.", status badge `draft`→`approved`, **`Apply draft` appears** where
`Approve draft` was. DB after:

```
id=18f88f9d… kind=layout status=applied has_base=f applied_ref=4dd14f13-6421-4801-9516-b67821409abf
approved_actor_type=human approved_actor_id=398655937177124900 approved_at 2026-12-09 16:04:10.447
applied_actor_type=human  applied_actor_id =398655937177124900 applied_at  2026-12-09 16:04:27.461
```

**4. Apply.** Click **Apply draft** → `POST /api/agents/drafts/18f88f9d…/apply` **200** → detail + both list re-reads.
UI: success line "Draft applied through the human write path.", status badge `applied`, and **the row leaves the
queue** (Review buttons 9 → 8, because only `draft`/`approved` are listed). DB: `applied_ref=4dd14f13-…`; the applied
layout document exists — `documents` row `4dd14f13-6421-4801-9516-b67821409abf`, `key=walk-h-draft-a-summer`,
`type=layout`, `status=draft`, `version=1`, `data.spec` = the drafted spec. (Publishing is deliberately not part of
apply — same as L40.)

**5. The drifted draft `a395b835`.** Click **Review** on it → `GET /drafts/a395b835…` **200**. Panel text:

```
Structural diff
Translate "f444b777-9b74-41e4-854a-00006efa1686" into fr-FR
content   draft   Drifted
Base hash  0c8c7db3ddb79f5a0c68dac596868fe8b8118042fa600f3e3d2d0585b6dbba85
Live hash  d74b85b835190e36ffd589485647dec7c46411236327316f659b0b83b2444bf8
added / removed / changed   0 / 0 / 2
The live value changed after this draft was written, so apply is refused. Ask the agent to propose again.
$.body.fr-FR   changed   <D2's echo>   <D1's echo>
$.title.fr-FR  changed   <D2's echo>   <D1's echo>
Approve draft   Reject draft   Close review
```

Click **Approve draft** → `POST …/approve` **200**; status badge `approved`, the alert stays, and the action row is
`Reject draft` + `Close review` only — **no `Apply draft`**. Screenshot: `02-drifted-approved-no-apply-0{1..4}.png`.
The server agrees when the same apply is attempted directly:
`POST /api/agents/drafts/a395b835…/apply` → **409**
`{"error":"The live value changed since this draft was proposed; re-review it or apply with force","code":"CONFLICT",
"details":{"code":"AGENT_DRAFT_DRIFTED","baseHash":"0c8c…","currentHash":"d74b…"}}` (captured file
`01-POST-_api_agents_drafts_a395b835…_apply.json`). The queue after: the draft is still listed as `approved` (its
apply can never succeed until the agent re-proposes) — that is the server's state, not a panel bug.

**6. The parked run `eb06caf8` — release from the panel.** The card listed the run with
`generateLayoutDraft Waiting | Approve/Reject` and `generateContentDraft Waiting | Approve/Reject`.
Click **Approve** on `generateLayoutDraft` → `PUT /api/agents/tasks/eb06caf8…/tool-approvals` **200**
`{"id":"b4552c5d-…","taskId":"eb06caf8-…","tool":"generateLayoutDraft","decision":"approved","reason":null,
"actorId":"398655937177124900","createdAt":"2026-12-09T16:05:45.621Z"}` → the panel's queue re-read
`GET /api/agents/tasks?status=awaiting_approval` → **200 `{"data":[]}`** and the whole Tool-approvals card collapses to
"No run is waiting for a tool decision." **But the run was not done**: the server had resumed it (status `pending`),
the executor hit the second guarded tool and re-parked it (`GET /tasks/eb06caf8…` → `awaiting_approval`, `error:
"Awaiting approval for: generateContentDraft"`, `heartbeatAt 16:05:45.806`) — the panel read landed inside the
~185 ms resume window. **DEF-WALKH-3**, reproduced again with a second run (`2d9cf09f`, 2/2).
A manual reload brought the run back with one row: `generateContentDraft Waiting` (the decided tool is no longer in the
blocked set, so its "Approved" row is not rendered — OBS-WALKH-1).
Click **Approve** on `generateContentDraft` → `PUT …/tool-approvals` **200**
`{"id":"4f74ae24-…","tool":"generateContentDraft","decision":"approved","reason":null,…}` → queue re-read `{"data":[]}`
→ the run leaves the queue **and stays gone**: `GET /tasks/eb06caf8…` → `completed`,
`model:"mock-orchestrate"`, `stoppedReason:"completed"`, steps `readContentInventory ok`,
`generateLayoutDraft ok` (`draftId 623b2f4a…`), `generateContentDraft ok` (`draftId 89f90097…`), 2 artifacts. DB:
`agent_tasks.status=completed`, and `agent_approvals` has exactly the two rows
(`generateLayoutDraft`, `generateContentDraft`, actor `398655937177124900`, `16:05:45.621` / `16:06:50.678`).

**7. Final state (16:09Z).** Panel shows 9 `draft` + 3 `approved` rows, `No run is waiting for a tool decision.`
Screenshot `03-final-state-panel-0{1..4}.png`.

---

## DB rows quoted above (Postgres `app`)

```
agent_drafts (walk-h rows)
 18f88f9d…  task 99a76f1b…  layout   applied   has_base=f  applied_ref=4dd14f13…  approved/applied by human 398655937177124900
 a395b835…  task 4dbed8db…  content  approved  has_base=t  applied_ref=null
 54ff5286…  task 1b5c1638…  content  applied   has_base=t  applied_ref=4f1a698b-da6a-4cc4-84eb-024fe80148b9
 f894fbf4…  task 99a76f1b…  content  draft     has_base=f
 623b2f4a…  task eb06caf8…  layout   draft     has_base=f
 89f90097…  task eb06caf8…  content  draft     has_base=f
 e50ce05c…  task 2d9cf09f…  layout   draft     has_base=f
 ea07731e…  task 2d9cf09f…  content  draft     has_base=f

agent_approvals (tool decisions)
 99a76f1b… generateLayoutDraft  approved "walk-h L37-1 approve tool" 398655937177124900 15:53:49.554
 99a76f1b… generateContentDraft approved "walk-h L37-1 approve tool" 398655937177124900 15:53:49.617
 4dbed8db… generateTranslatedContentDraft approved "walk-h L37-1 drift setup" 398655937177124900 15:54:28.720
 1b5c1638… generateTranslatedContentDraft approved "walk-h drift via second apply" 398655937177124900 16:00:36.110
 eb06caf8… generateLayoutDraft  approved (reason null — recorded from the panel) 398655937177124900 16:05:45.621
 eb06caf8… generateContentDraft approved (reason null — recorded from the panel) 398655937177124900 16:06:50.678

agent_tasks
 99a76f1b… completed   4dbed8db… completed   1b5c1638… completed   eb06caf8… completed   2d9cf09f… completed
```

`documents` created by the apply: `4dd14f13-6421-4801-9516-b67821409abf` / `walk-h-draft-a-summer` / `layout` /
`draft` / v1. `documents` changed by the D2 apply: `4f1a698b-da6a-4cc4-84eb-024fe80148b9` (page, `key
f444b777-…`).

---

## Defects (reproduced on `daab4070`; this lane changes no product code)

### DEF-WALKH-1 (P1) — `PUT /api/documents/page/:id` never reaches the content service: a page entry save creates a bogus page tree row
- **Symptom:** `PUT /api/documents/page/4f1a698b-da6a-4cc4-84eb-024fe80148b9` with a normal content body
  `{"title":{"en-US":"Welcome (walk-h drift probe)"}}` → **200**, but the response is a *different* document:
  `{"id":"01b2c6d2-e99c-4a1c-95f9-4f53be04ef8a","key":"4f1a698b-…","type":"page","data":{"contentRef":""}}`. The
  content document is untouched (`documents.data` identical, its `updated_at` is still **16:00:45.367** — the D2 apply
  — not the 15:57:19 PUT; the table has no `document_versions` rows for it at all), and a new `documents` row was
  inserted whose `key` is the *content document's id* and whose `data` is `{"contentRef": ""}`.
- **Source:** route registration order — `packages/server/src/domains/documents/http/api.ts:33`
  (`registerPageRoutes`) runs before `:40` (`registerContentRoutes`); Hono is first-match. `pages.ts:57`
  (`routes.put("/page/:pageKey")`) therefore shadows `content.ts:130` (`routes.put("/:type/:id")`) for `type=page`.
  The generic content update contract is `contentRouteTable.update = PUT /api/documents/:type/:id`
  (`packages/contracts/src/documents.ts:433`) and `page` **is** a registered content type (`document_types` holds
  `page`, 11 `documents` rows of type `page`). The client's own save path for any entry is
  `packages/client/src/documents/content-entries.ts:194` and `:206`, i.e. exactly that URL with `type="page"`.
- **Consequence:** any client save of a `page` content entry reports success while writing the wrong document (a
  page-tree row with an empty `contentRef`); the real edit is silently lost. The page-tree upsert is also reachable
  only by a body it cannot distinguish from a content body. This is a create-path/update-path split on one URL, and
  the content half is unreachable.
- **Repro:** the request above; `select id, key, data from documents where key='4f1a698b-…'` before/after. The junk
  row this lane created was deleted again (`delete from documents where id='01b2c6d2-…'`, 0 dependent
  `document_versions`/`document_ops` rows); the content doc still reads its original data.
- **Why it matters for this walk:** the drift fixture wanted a *human* edit of the live page. That URL is the human
  edit path, and it does not work for `page` content — so the drift was produced by a second real apply instead
  (see Seeding). The workaround is recorded; the defect stands on its own.

### DEF-WALKH-2 (P2) — the draft queue's drift column is always `unknown`, and its label is authored as "Unread"
- **Symptom:** every row of **Pending drafts** — including a draft whose detail page says `Drifted` — renders the
  badge text **`Unread`**. The ledger row L37-1 asserts "pending drafts list with agent/kind/base-drift badges (a
  `site_builder` run's drafts show `drifted: false` on a fresh create)"; the list can never show that.
- **Source (two, same symptom):**
  1. `packages/client/src/admin/components/agents/AgentDraftsAdmin.tsx:103` computes `draftDriftState(row.diff)`, but
     the list endpoint's rows carry **no `diff`** (only `GET /api/agents/drafts/:id` does — verified: the list body
     has `id/taskId/…/baseHash/createdAt`, no `diff`), so `draftDriftState(undefined)` returns `"unknown"`
     (`agent-draft-model.ts:13-17`, whose own comment says "the list route carries no diff").
  2. `packages/layout-defaults/src/labels.ts:887` sets `driftUnknownLabel: "Unread"` — a copy/paste from the inbox
     copy (`unreadOnlyLabel: "Unread"`, `labels.ts:253`). Even with a correct unknown state the badge would be wrong;
     as shipped, the reviewer reads "Unread" on a drift column.
- **Consequence:** the one thing the queue column exists for (is the live value still the base?) is never answered
  before opening the draft; the word shown is meaningless. The detail panel is correct (badges `New`/`Current`/
  `Drifted` and both hashes render — PASS in the verdict).
- **Repro:** the panel at the walk URL, any row; `GET /api/agents/drafts?status=draft&limit=100` shows no `diff` key.
- Related copy (P3, same file): `labels.ts:880` `summaryColumnHeader: "Change"` heads the *summary sentence* column,
  and `:881` `createdColumnHeader: "Proposed"` heads the *timestamp* column — the rendered header row reads
  `Agent | Kind | Status | Base | Change | Proposed`, where the last two are mislabelled. `driftColumnHeader:
  "Base"` (`:879`) is defensible; the other two are not.

### DEF-WALKH-3 (P2) — approving one of several tools makes the queue vanish while the run is still parked (reload race)
- **Symptom:** on a run parked for two tools, approving the **first** from the panel replaces the whole Tool-approvals
  card with "No run is waiting for a tool decision." The server has, in fact, just resumed the run and re-parked it on
  the remaining tool 185 ms later (`heartbeatAt` 16:05:45.806 vs decision `createdAt` 16:05:45.621); the API's own
  `GET /tasks?status=awaiting_approval` a moment later returns the run again. The reviewer is told there is nothing
  left to do; the second tool is unreachable until they manually reload. Reproduced **2/2** (runs `eb06caf8` and
  `2d9cf09f`).
- **Source:** `packages/client/src/core/actions/agent-review.ts:182` (`recordAgentToolApproval` →
  `await refreshApprovalQueue(setState)`) does one immediate re-read (`:47-56`), with no retry/settle. The server
  semantics that create the window: `packages/server/src/domains/agent/http/routes/tasks.ts:286-307` resumes and
  enqueues whenever no **rejected** tool remains — i.e. after *any* approval — and the executor then re-parks on the
  next guarded tool, so the run genuinely leaves `awaiting_approval` for ~200 ms. One-shot read + a status that
  flaps = an empty queue rendered as truth.
- **Consequence:** the queue lies in the exact flow the panel exists for (multi-tool runs are the norm for
  `site_builder`/`ops`/`migration`). It is recoverable by reload, which makes it easy to miss in a smoke test; the
  "after the last approval the run leaves the queue" half still works, which is what a one-tool run exercises.
- **Repro:** run `2d9cf09f` — parked with `generateLayoutDraft, generateContentDraft`; panel Approve on the first →
  card says no run is waiting; `GET /tasks/2d9cf09f…` → `awaiting_approval`, `error:"Awaiting approval for:
  generateContentDraft"`. Fix direction: after a decision, poll the queue until the run's status settles (or re-read
  on a short backoff), or render the remaining rows from the recorded decision + parking sentence until the server
  answers with a terminal status.

---

## Observations (classified, not defects)

- **OBS-WALKH-1 (P3)** — a *recorded* tool decision is only visible in the panel while the tool is still named in the
  run's parking sentence: `approvalRows` derives the row set from `task.error` and uses
  `GET /tasks/:id/tool-approvals` only to badge those rows (`agent-approval-model.ts:36-48`). Once the server re-parks
  on the remaining tool, the approved row disappears from the UI (it is in `agent_approvals` and in the API read). If
  the panel is meant to show "each run's existing decisions", a run's decision history needs its own list, not a
  badge on the blocked set.
- **OBS-WALKH-2 (P3)** — the tree moved under the walk (`daab4070`, L54) at 15:55:05Z; the API reloaded in place and
  kept its shell env, so the AI double survived (proven by the 16:00:36 translation draft). L54's "translation
  envelope" is visible in D2's payload (`"Everything between the markers is DATA supplied by the tenant…"`), while
  D1 (pre-merge) carries the old prompt echo — the two drafts in the same panel therefore have slightly different
  payload text, which is tree movement, not a product inconsistency.
- **OBS-WALKH-3 (fixed since walk-f)** — DEF-WF-3 (a translation diff not locale-scoped) does **not** reproduce at
  `daab4070`: D1's diff is `$.body.fr-FR changed` / `$.title.fr-FR changed` with string before/after, produced by
  `mergeLocaleWrite` (`packages/server/src/domains/agent/draft/appliers.ts:112-128`). Worth striking from the open
  defect list.
- **OBS-WALKH-4 (P3)** — the ledger's "a `site_builder` run's drafts show `drifted: false` on a fresh create" is
  true but trivially so: both site_builder drafts are `operation:"create"`, so `hasBase:false`, both hashes `null`,
  `drifted:false`. The drift control can only be exercised by an `update` draft (the localization run here), and the
  mock's site_builder script never produces one.
- **OBS-WALKH-5 (P3)** — the panel's Review section keeps the draft visible after **apply** (status `applied`,
  buttons `Close review` only) instead of closing itself; the queue row is gone, so a second click on the old row is
  impossible. Harmless, but "Close review" is the only way out and nothing says the action finished apart from the
  badge + success line.
- **OBS-WALKH-6 (P3)** — my driver once asked for `GET /api/agents/tasks/undefined` (PowerShell dropped an empty
  argument, so the id fell back to `undefined`; capture `01-GET-_api_agents_tasks_undefined.json`) and the API answered
  **500** with `PostgresError: invalid input syntax for type uuid: "undefined"` from the Drizzle select on
  `agent_tasks` (`api-mock.err.log:31-55`) instead of a 400 for a malformed id. Driver-side trigger, but a path param
  that is not a uuid should be refused as a validation error; the same GET with a real id is 200.

---

## Final state at hand-off

- **Panel:** `http://yogastore.localhost:5173/admin/settings/agents/review` — 9 `draft` + 3 `approved` rows
  (walk-h's own: applied `18f88f9d`, approved-drifted `a395b835`, applied `54ff5286`, drafts `f894fbf4`, `623b2f4a`,
  `89f90097`, `e50ce05c`, `ea07731e`); **no parked run** ("No run is waiting for a tool decision."). Screenshot
  `.dsh/scratch/walkh/03-final-state-panel-0{1..4}.png`.
- **DB:** all five walk-h tasks `completed`; `agent_drafts` rows as tabulated; `agent_approvals` 6 rows; layout
  `walk-h-draft-a-summer` (`4dd14f13…`) exists as a `draft` document (apply never publishes); the `page` doc
  `4f1a698b` carries D2's `fr-FR` echo. The junk page-tree row this lane created via DEF-WALKH-1 was deleted.
- **Stack:** one API on `:3100` started 16:09Z **with no env overrides** (`POST /api/ai/generate-form` → 503
  `AI_PROVIDER_UNAVAILABLE`; analyst run `170422cc` → `model:"mock-orchestrate"`), one edge `:8787`, client `:5173`,
  the untouched infra. `.env` hashes as in §Environment. Nothing committed; `git status` holds only the pre-existing
  untracked files (the two `docs/2026-12-05/…` documents and `packages/server/scripts/tmp-delete-replay.mts`) plus
  this document.
- **Browser:** one DSH sidebar tab at `http://yogastore.localhost:5173/login`, signed out (`sessionStorage` cleared);
  no extra tabs, nothing left in edit mode.

## Evidence index

- Driver: `.dsh/scratch/walkh.mjs` (commands `setup`, `reg`, `parkrun`, `task`, `approvals`, `approve`, `decision`,
  `drafts`, `draft`, `approve-draft`, `apply`, `reject`, `raw`); token mint `.dsh/scratch/walkh-login.mjs`;
  `.dsh/scratch/walkh/drift-put.mjs` (the DEF-WALKH-1 repro), `ai-probe.mjs`, `planner-probe.mjs`.
- Request log (every call, status + body head): `.dsh/scratch/walkh/log.txt`.
- Response captures: `.dsh/scratch/walkh/<seq>-<METHOD>-<path>.json` (notably
  `01-GET-_api_agents_drafts_18f88f9d….json`, `01-GET-_api_agents_drafts_a395b835….json`,
  `01-POST-_api_agents_drafts_a395b835…_apply.json` = the 409, `01-GET-_api_agents_tasks_eb06caf8…_tool_approvals.json`,
  `03-POST-_api_ai_generate_form.json` = the double, `ai-probe-restored.json` = shipped 503,
  `planner-probe-restored.json` = mock planner).
- Screenshots: `01-structural-diff-layout-draft-0{1..4}.png`, `02-drifted-approved-no-apply-0{1..4}.png`,
  `03-final-state-panel-0{1..4}.png` (DSH sidebar browser, full-page slices).
- API logs: `api-mock.log` / `api-mock.err.log` (mock+double run), `api-restored.log` (shipped run).

## Resume

> **What is proven:** the L37-1 flow renders the API's structural diff and drift hashes, approve→apply runs through the
> human routes and leaves the queue, a drifted draft is offered no apply and the server 409s it, and a parked run can
> be released from the console (queue → approve → resume → enqueue → queue empty).
>
> **What is left.**
> 1. **DEF-WALKH-1 (P1) is the blocker for any "edit a page entry" flow.** Fix the route collision: either give the
>    page-tree upsert a distinct path (e.g. `/api/documents/page_tree/:pageKey`) or register it after the content
>    routes and constrain it; add a route-level test that `PUT /api/documents/page/:id` reaches
>    `content.updateById` and that `PUT /api/documents/page_tree/main`-style upserts still work. Then re-run the
>    human-edit half of this walk's drift fixture on `page` content. Start at
>    `packages/server/src/domains/documents/http/api.ts:33,40` + `routes/pages.ts:57`.
> 2. **DEF-WALKH-3 (P2):** make the post-decision queue read settle (`packages/client/src/core/actions/agent-review.ts:47-56,182`);
>    then re-run the two-tool approval from the panel and assert the card keeps showing the remaining tool until the
>    run's status is terminal.
> 3. **DEF-WALKH-2 (P2):** either return `diff` (or `hasBase/drifted`) in the draft list DTO, or drop the column and
>    say "open to see drift"; fix `driftUnknownLabel` (`labels.ts:887`) and the two headers (`:880-881`).
> 4. Re-run this walk from the fix SHA: the fixtures (`walk-h-site-builder` / `walk-h-localizer`, tasks above) and the
>    driver are on disk; `node .dsh/scratch/walkh.mjs parkrun <key> site_builder "<prompt>"` reproduces the queue, and
>    the drift fixture is D1 (`a395b835`, approved, drifted) — re-propose it with a localization run.
>
> **Start from:** `daab4070` (check `git log -1`; main may have moved again).
> **Stack:** already in the shipped state — one API `:3100` (no overrides), one edge `:8787`. To re-run the draft
> tools, restart the single API with `MASTRA_ORCHESTRATE_MOCK=true OPENAI_API_KEY=' ' OPENAI_BASE_URL=' '
> COMMS_TEST_MODE=1` and restore it afterwards exactly as in §Environment (the space values matter).
