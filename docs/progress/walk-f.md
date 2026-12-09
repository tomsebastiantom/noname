# walk-f — the six W-F4 agent live walks (analyst, audience, site_builder, localization, ops, migration)

**Lane:** walk-f (six-agent live-walk fan-out, F4). **Read-only on product code:** no file under
`packages/**` or `apps/**` was changed by this lane and nothing was committed. The only new repository file is this
document. All driver scripts, request logs and response captures are under `.dsh/scratch/walf/` (scratch, not
tracked).

**Date:** 2026-12-09 (America/New_York). Timestamps below are **UTC** unless marked local.
**Start SHA:** `a257d7b0` (`main`, all six agent lanes merged). **HEAD at hand-off:** `0ae2c5b1`
(`merge(l51): walk-e fixes - replay retention controls, no orphan agent row, mock content validates and applies`).
`main` moved under the walk at ~11:20Z (L51); §"Tree moved" says which walk ran on which side of the merge.
**Stack:** API `127.0.0.1:3100` · edge `127.0.0.1:8787` · client `http://yogastore.localhost:5173` ·
Postgres `:30432` (`app`, `noname`/`noname_dev`; queried with `kubectl -n noname exec postgres-54fbd8d96b-rq84l --
psql`) · S3 `:30900` · ClickHouse `:30124` · ZITADEL `:8080` · tenant `yogastore.localhost` ·
admin `admin@zitadel.localhost` / `NonameAdmin1!` (JWT `POST /api/auth/yogastore/login` through the edge,
64-alnum verifier, clientId `399159788279169070`, 1536-char token, expiresIn 43199 s).

---

## Verdict

| # | Walk (ledger) | Result | One-line evidence |
|---|---|---|---|
| 1 | **W-F4-6 analyst** (L38) | **PASS** | task `4b4f0a27-…` completed, `model: mock-orchestrate`, five steps `readAnalytics, readReportDataset, readOrders, readReplaySessions, readFeatureFlags` all `ok`; `artifacts: []`; drafts filtered by `taskId` = **0**; refusal `POST /api/agents/registry` with `allowedTools:["generateContentDraft"]` → **400** `generateContentDraft is outside the analyst catalogue`, no row written |
| 2 | **W-F4-1 site_builder** (L40) | **PASS (with the recorded mock deviation: 2 drafts, not the plan's 3)** | task `f45d28ec-…` post-L51: parked `awaiting_approval` for `generateLayoutDraft, generateContentDraft` → two `PUT …/tool-approvals` **200** → completed with **2 drafts** (`layout 1cb1658b`, `content 55091772`); diff added-only; apply-before-approve **409** `AGENT_DRAFT_NOT_APPROVED`; layout `appliedRef 4c600b21` (pre-L51 run) with document `status:"draft"`, then human publish **200** `published` and `resolve` 200 carrying the generated spec; content draft **applied 200** `appliedRef c0ea76b5` (post-L51) |
| 3 | **W-F4-4 localization** (L41) | **PARTIAL — the per-locale write path and source-locale preservation are proven; the diff-scoping assertion FAILS and the storefront half is blocked** | task `3a1b360d-…` parked for `generateTranslatedContentDraft`, approved, draft `49a6c7dd` (`content`, `update`, `locale:"fr-FR"`, `documentId 4f1a698b`); apply **200** → `data.title = {en-US:"Welcome", fr-FR:"[translated] …"}` (source unchanged); **diff says `$.title` / `$.body` `changed` (map→string), not `$.title.fr-FR: added`**; fr-CA run refused `locale_not_enabled`; product translation refused `invalid_output` because the mock script hardcodes `contentType:"page"` |
| 4 | **W-F4-2 audience** (L39) | **FAIL — apply 500** (draft and diff are produced; the human apply cannot write the version) | task `16524d66-…` completed 3 steps (`readActivityTypes` 2 types, `readReportDataset` `dataset_refused` as L39 Finding 3 predicted, `generateAudienceDraft` draft `69744d78`); approve **200**; `POST /drafts/:id/apply` → **500** twice, cause `null value in column "created_by" of relation "audience_type_versions"`; partial write left definition `repeat-buyers-60d` (`draft`) with **no version** |
| 5 | **W-F4-5 ops** (L42) | **FAIL — the run fails on the aggregate draft (DB enum has no `aggregate_type`); only the template draft is produced and applied** | task `ad481dc5-…` completed steps up to 11:26Z: `readReportDataset` ok, `readDeliveries` count 6, `generateTemplateDraft` ok (`e1733f66`), then `insert into agent_drafts … kind aggregate_type` fails → run **failed**; enum `agent_draft_kind` = `layout,content,machine,audience,template` (**no `aggregate_type`**) while `AGENT_DRAFT_KINDS` names it; template `applied 200` → `appliedRef 7d6c71a5` (`notification_email` document `c6648a4d`, `draft`); refusal: `allowedTools:["patchLayoutDraft"]` → **400** outside the ops catalogue |
| 6 | **W-F4-3 migration** (L43) | **PASS (redirect half verified; source is a fixture miss)** | task `5c22e8d6-…` completed 5 steps, `readExternalSite` refused `source_not_connected`, then 3 drafts (layout `a729f7d4`, content `d83bdc59`, redirect `65e23ecc`); all applied → `cc1e3eb7` / `16cd50af` / `303112e4` (`documents.type=redirect`, `key=main`); all published; **`GET /old-home` on the edge → `301 Location: /`, header `x-noname-redirect: hit`** and `/old-about` → `301 /about`; refusal: run with no `sourceRef` → `{"allowed":false,"reason":"missing_source"}` |
| 7 | **W14 write half (L51 re-walk, added by the lead)** | **PASS except the `replay_viewer` negative control (not run — no credential)** | `/admin/settings/replay` renders **both retention inputs enabled (90 / 10)**, `Save`, `Apply retention now`, and **no** "needs the tenant administrator role"; `Save` → `PUT /api/analytics/replay/retention` **200** `{retentionDays:95,maxBytes:10737418240,source:"tenant"}`; hard reload re-seeds 95/10 with **21 visitor rows**; `Apply retention now` → **200** all-zero purge + UI "Removed 0 rows / 0 blobs / 0 B · expired 0 sessions · evicted 0"; restored 90/10, reload re-seeds 90/10 |

Two of six walks are **FAIL** in the strict sense (audience apply, ops run) because of **product defects**, not because of
the mock: both are reproduced on current `main` and both block the apply path. A failed walk is recorded here, not
rewritten; the repros are in §Defects.

---

## Tree moved under the walk (say which side of the merge each run was on)

`git log -1` at lane start: `a257d7b0`. While the walks ran, L51 merged (`8595cae9` → `0ae2c5b1`, "walk-e fixes —
replay retention controls, no orphan agent row, **mock content validates and applies**"). `tsx watch` reloaded the API
in place (the process tree and its shell env survived). Walks by side:

| Walk | Run window (UTC) | Tree |
|---|---|---|
| analyst | 11:09–11:10 | `a257d7b0` |
| site_builder **run 1** | 11:13–11:14 | `a257d7b0` (content draft refused `invalid_output`, **1** draft) |
| localization fr-CA refusal + fr-FR page run | 11:16–11:17 | `a257d7b0` |
| localization product run | 11:22 | after L51 merge (content path fixed; still refused — different cause) |
| audience | 11:24 | after L51 (`createdBy` defect is unaffected by L51) |
| ops | 11:26 | after L51 (enum defect unaffected) |
| migration (main + no-source) | 11:30–11:32 | after L51 |
| site_builder **run 2** | 11:32–11:33 | `0ae2c5b1` (**2** drafts, content applies) |
| W14 write half | 11:35–11:37 | `0ae2c5b1` |

This is why site_builder has both outcomes below: L51 fixes the second one, and the record keeps both.

---

## Environment changes this lane had to make (read before re-running)

1. **Port-forwards** (all previously dead or dying): `svc/zitadel 8080:8080` (login/session/`jwks` — **without it the
   API answers 401 to every token**), `svc/s3 30900:9000`, `svc/clickhouse 30124:8123` (**without it an analyst run
   fails immediately: `connect ECONNREFUSED 127.0.0.1:30124`** — the first analyst task, `8e4eba10-…`, failed exactly
   so and was re-run). The forwards died again at ~11:19Z and were re-established; a token validation during that
   window returned 401 (recorded, not a product defect).
2. **The single API was restarted twice with an explicit shell env** (per the lead's instruction; full process tree
   killed, exactly one replacement started, `.env` untouched):
   - **11:01Z — walk phase (mock + AI double).** Killed the existing watcher tree (`taskkill /T` on the
     `pnpm --filter @noname/server dev` root) and started
     `MASTRA_ORCHESTRATE_MOCK=true`, `OPENAI_API_KEY=' '`, `OPENAI_BASE_URL=' '`, `COMMS_TEST_MODE=1`,
     `node scripts/dev.mjs --only api --timeout 300`. The *space* values matter: `load-env.ts` loads root `.env`
     first with `override:false`, and `envOpenAiApiKey()` (`llm-env.ts:20-27`) fabricates `sk-local` when a base URL
     is present — both `OPENAI_*` must be **present but blank** for `createLLMProvider()` to return the double.
     Proof: `POST /api/ai/generate-form` → `200` `{"mode":"mock","model":"mock"}` (`.dsh/scratch/walf/04-POST-_api_ai_generate_form.json`).
   - **11:41Z — restore (shipped state).** Killed that tree and started one `node scripts/dev.mjs --only api` with **no
     overrides** (ready 11:43Z). Proof of the shipped state: `POST /api/ai/generate-form` → **503**
     `{"error":"the OpenAI LLM provider answered 404 Not Found","code":"AI_PROVIDER_UNAVAILABLE"}` (live key, retired
     model), and an analyst orchestrate task (`e1abcddb-…`) returns `model: "mock-orchestrate"`, 5 steps — i.e. the
     mock **planner** is on via root `.env`, the AI provider is live and unavailable, exactly as shipped.
   - **`.env` was never opened or written by this lane** — every override above is shell-process env only; no editor,
     script or `dotenv` write touched either file. Hand-off hashes (SHA-256 prefixes):
     `.env 3A187ED7842D4660`, `packages/server/.env ECB7DCA6761F86C8`. Both files are gitignored
     (`.gitignore:15`), so a no-before-hash claim rests on "nothing wrote it", not on a diff.
3. **The edge is the one edge** started by this lane at 05:56 local; the API/edge were reconciled with the lead so
   only one watcher of each ran (the lead's API watcher and my supervisor's edge; no duplicate watcher).
4. `COMMS_TEST_MODE=1` was set for the ops walk. The ops walk never reached a send (the run fails before the workflow
   exists), so test-mode deliverability is **not** exercised.

---

## 1. W-F4-6 — analyst (L38) — **PASS**

Driver: `node .dsh/scratch/walf.mjs reg analyst "Walk F analyst" --slug walk-f-analyst` then
`… cycle analyst "Why did orders drop last week?"`. Request log: `.dsh/scratch/walf/log.txt`; captures in
`.dsh/scratch/walf/*GET-_api_agents_tasks_4b4f0a27*.json`.

| Step | Request | Observed |
|---|---|---|
| register | `POST /api/agents/registry` `{"slug":"398655937176469540:walk-f-analyst","label":"Walk F analyst","agentType":"analyst"}` | **201**, id `21c422ba-d323-41ab-bea2-a760e89ef841`, `allowedTools` `["readAnalytics","readReportDataset","readOrders","readReplaySessions","readFeatureFlags","readDocument"]` (the catalogue line) |
| run | `POST /api/agents/tasks` `{"type":"orchestrate","prompt":"Why did orders drop last week?","registeredAgentId":"21c422ba-…"}` | **201**, task `4b4f0a27-fd7a-471a-9c78-609c3f596a5f`; **no park** (analyst names no approval-guarded tool) |
| terminal | `GET /api/agents/tasks/4b4f0a27-…` | `completed`, `model:"mock-orchestrate"`, `stoppedReason:"completed"`, `summary:"Mock analyst script finished (5 steps). Why did orders drop last week?"`, `output.artifacts: []` |
| steps (all `ok`, script order) | — | `readAnalytics` `{"eventCount":25,…}` · `readReportDataset` `{"dataset":"commerce.orders","title":"Commerce orders","headers":[…]}` · `readOrders` `{"count":2,"orders":[{"orderRef":"order:2c14bd92-…"}]}` · `readReplaySessions` `{"count":5,"sessions":[{"sessionId":"589c6f01-…"}]}` · `readFeatureFlags` `{"count":1,"flags":[{"key":"show_summer_sale"…}]}` |
| no draft | `GET /api/agents/drafts?taskId=4b4f0a27-…` | **200, `drafts: []`**; the org-wide drafts list held only walk-e's earlier applied layout draft at that moment; DB `agent_drafts` has no row for the task |
| **refusal** | `POST /api/agents/registry` `{"slug":"398655937176469540:walk-f-analyst-bad","agentType":"analyst","allowedTools":["generateContentDraft"]}` | **400** `{"error":"Validation failed for allowedTools: generateContentDraft is outside the analyst catalogue","code":"VALIDATION_ERROR"}`, and `walk-f-analyst-bad` does **not** appear in the registry |

Data seeding note (honest scope): L38's recipe offers a read fixture (seven `commerce.order.created` evidence rows with
a dip). This walk **did not insert synthetic rows**: `readOrders` answered from the rows the earlier walks already left
(2 paid orders), which is enough to prove the read executes and reports what it read, but it is **not** a causal answer
about a dip. Read-quality/causality is out of scope by the ledger too.

## 2. W-F4-1 — site_builder (L40) — **PASS (mock deviation recorded)**

Agent `e9ea0361-2814-400c-ac48-0374403dc88c` (`walk-f-site-builder`). Two runs, on both sides of L51.

**Run 1 (pre-L51, `a257d7b0`) — task `47269ab9-f2db-473c-a201-d6e836abb00f`**
1. `POST /api/agents/tasks` `{"type":"orchestrate","prompt":"A spring promo landing page for the yoga store, French and English","registeredAgentId":"e9ea0361-…"}` → 201, then `GET` → **`awaiting_approval`**, `error:"Awaiting approval for: generateLayoutDraft, generateContentDraft"`.
2. `PUT …/tool-approvals` ×2 (`generateLayoutDraft`, `generateContentDraft`, `decision:"approved"`, `reason:"walk-f W-F4"`) → **200** rows `d6f94d6b-0870-4820-b232-80c7160a3440` and `090d7e78-f935-4662-be00-4af5ebb35aeb` (actor `398655937177124900`); the second approval resumes the run.
3. `GET` → **completed**, `model:"mock-orchestrate"`, 3 steps. Step 3 `generateContentDraft`:
   `{"proposed":false,"reason":"invalid_output","problems":["field 'title' is localizable — expected a locale map","field 'body' is localizable — expected a locale map"]}` → **only 1 draft** (`layout f778bbee-2927-4538-9ae7-2ad53a6d261a`). This is walk-e's OBS-WE-1 reproduced; L51 later fixed it.
4. Draft diff (`GET /api/agents/drafts/f778bbee-…`): `hasBase:false`, entries **`$.children added`, `$.props added`, `$.type added`**, `truncated:false` — added only, no removals.
5. **Refusal:** `POST /api/agents/drafts/f778bbee-…/apply` **before** approval → **409** `{"error":"Approve the draft before applying it","details":{"code":"AGENT_DRAFT_NOT_APPROVED","status":"draft"}}` — the human gate holds.
6. `POST …/approve` **200** (`approvedBy` human `398655937177124900`), then `POST …/apply` **200**, `status:"applied"`, **`appliedRef:"4c600b21-4151-4f6c-9842-3442c499ff40"`**.
7. `GET /api/documents/layout/4c600b21-…` → **`status:"draft"`, `version:1`, `key:"a-spring-promo"`** — the first moment the layout document exists.
8. Human publish `PUT /api/documents/layout/4c600b21-…/publish` → **200 `status:"published"`** (`updatedAt 11:14:51.058Z`); `GET /api/documents/layout/a-spring-promo/resolve` → **200** with the generated spec (`container → heading "Generated Layout" + text`). Publishing stayed a separate action with its own audit, exactly as L40 requires.

**Run 2 (post-L51, `0ae2c5b1`) — task `f45d28ec-597e-46b3-9ddd-f5690e9c931a`**
- Parked for the same two tools, both approvals **200**, completed with **2 drafts**: `layout 1cb1658b-b3c2-4b8a-84ec-862b16d7a7dd` and `content 55091772-4485-4c25-99d6-07eddc2ea5cf` — this is L40's "**mock 2 drafts, not 3**" confirmed on current `main`.
- Content diff: `$.body added`, `$.title added` (added only); `apply` **200**, `appliedRef:"c0ea76b5-49bd-442b-95fd-df2cb7989794"` → `GET /api/documents/page/c0ea76b5-…` returns `status:"draft"` with a locale map `{"body":{"en-US":"…"},"title":{"en-US":"Generated content"}}`.
- Layout apply in run 2 → **409** `{"error":"Resource already exists","code":"CONFLICT"}` because run 1 already created `a-spring-promo` (duplicate template name); that is the correct create-conflict, not a regression.

**Mock vs provider (do not overclaim):** the mock script is one propose per kind, so **2** drafts where plan §6.7 expects
3 (1 layout + 2 locales); the run proves the park, the guard, the draft sink, the diff, the human approve/apply and the
separate publish — **not** model quality, not the two-locale layout set, and not URL routing for the new page (no page
row was created pointing at the layout).

## 3. W-F4-4 — localization (L41) — **PARTIAL**

Agent `baaa56d0-fe08-4add-bd86-082b075009ec` (`walk-f-localizer`, `allowedTools` `readContentInventory, readDocument,
generateTranslatedContentDraft`).

**Tenant reality vs the plan:** tenant settings (`GET /api/documents/tenant_settings/default`) are
`{"slug":"yogastore","locales":["en-US","fr-FR"],"defaultLocale":"en-US"}` — **fr-CA is not enabled**. The walk keeps
both facts:

1. **Refusal (fr-CA).** `POST /api/agents/tasks` `{"type":"orchestrate","prompt":"translate this page into fr-CA",
   "registeredAgentId":"baaa56d0-…","input":{"targetContentDocumentId":"4f1a698b-da6a-4cc4-84eb-024fe80148b9","targetLocale":"fr-CA"}}`
   → 201 task `a10b83dc-d4e4-48bf-bbf1-3b727ad2f191`; park `awaiting_approval` for `generateTranslatedContentDraft`;
   approve **200**; run completed with the tool refusing **as data**:
   `{"proposed":false,"reason":"locale_not_enabled","locale":"fr-CA","enabledLocales":["en-US","fr-FR"]}`,
   `artifacts: []` — no draft. The park happens **before any tool call**, so the refusal is only visible after approval.
2. **Main run (fr-FR, page `4f1a698b-…`, published, `title.en-US="Welcome"`).** Task `3a1b360d-2d33-4145-b11a-4b507a038090`
   → parked → approved → completed (`mock-orchestrate`, 2 steps) with draft `49a6c7dd-be3c-4720-95c9-603bbbd4b32d`
   (`content`, `payload.operation:"update"`, `payload.documentId`, `payload.locale:"fr-FR"`, `payload.data` = the
   translated fields, `attempts:1`).
3. **Diff — FAILS the ledger's assertion.** `GET /api/agents/drafts/49a6c7dd-…` → `hasBase:true`, `drifted:false`,
   entries **`$.body` changed** (`{en-US:…}` → string) and **`$.title` changed** (`{en-US:"Welcome"}` →
   `"[translated] …"`). L41 step 4 requires **`$.title.fr-CA: added`** — the diff is **not locale-scoped**: it compares
   the flat candidate against the whole locale map. The reviewer therefore sees "title changed from a map to a string",
   not "fr-FR added". Recorded as **DEF-WF-3**; the diff-scoping proof is **not** passed.
4. **Apply (row 2).** `POST …/approve` 200 → `POST …/apply` **200**, `appliedRef` = `4f1a698b-…`. Document after:
   `data.title = {"en-US":"Welcome","fr-FR":"[translated] …"}`, `data.body = {"en-US":"Edit this page …","fr-FR":"…"}`,
   `status:"published"` (the row was already published) — **the per-locale merge is correct and en-US is byte-unchanged**.
   Note: because the entry was already published, the locale addition is live on apply with **no separate publish**; the
   "apply never publishes" claim holds only in the trivial sense that no publish call was made.
5. **Storefront read path — blocked, honestly.** `GET /api/storefront/content/page?locale=fr-FR` (header
   `x-publishable-key`) returns `data:{}` for every item: the `page` type's `title`/`body` have **no `public` read
   permission**, so the public projection empties them. The `product` type *is* public+localizable
   (`title.en-US:"Blue Sneakers"`), but translating the product document `57401c45-…` (task `a6b07f9b-…`, fr-FR) is
   refused `invalid_output`: `"Validation failed for page: unknown field 'price' is not defined in the content type
   schema"` — because the mock localization script hardcodes `contentType:"page"` (see **DEF-WF-4**). So the
   storefront-locale half is **not proven**; the admin per-locale map is.
6. **Mock vs provider:** the "translation" is the no-credential double echoing the prompt (`[translated] Translate this
   page entry from en-US to fr-FR…`), not a translation. Translation quality is out of scope for the walk; the
   prompt→locale write path and the validator are what the mock exercises.

## 4. W-F4-2 — audience (L39) — **FAIL (apply 500)**

Agent `62f96448-5568-4c81-9926-2eb96009ca2c` (`walk-f-audience`); task `16524d66-bd32-49ad-b75a-ff8113299ae1`.

| Step | Observed |
|---|---|
| run | parked `awaiting_approval` for `generateAudienceDraft` (park is pre-tool, deterministic); approve **200** |
| steps | `readActivityTypes` `{"count":2,"activityTypes":[{"type":"commerce.order.paid","version":1…},{"type":"forms.submitted"…}]}` · `readReportDataset` `{"allowed":false,"reason":"dataset_refused","dataset":"audiences.members","message":"Validation failed for filters.audienceKey: is required"}` — **exactly L39 Finding 3** · `generateAudienceDraft` `{"proposed":true,"draftId":"69744d78-2669-40a6-9e76-0fee0677185d","kind":"audience","status":"draft","attempts":1}` |
| draft | `69744d78-…`: `audienceKey:"repeat-buyers-60d"`, `activityType:"forms.submitted"`, `activityVersion:1`, `condition:{all:[{field:"form_version",operator:"gte",value:1},{field:"consent_granted",operator:"equals",value:true}]}`, `action:"assign"`, `expiry:{afterMs:2592000000}`, `operation:"create"`; diff **added-only** (`$.action`, `$.activityType`, `$.activityVersion`, `$.audienceKey`, `$.condition`, `$.expiry`) |
| **apply (the failure)** | `POST …/approve` **200**; `POST …/apply` → **500** `{"error":"Internal server error"}`. Retried → **500** again. Draft stays `approved`, `appliedRef:null`, `applyClaimedAt:null`. Server log: `DrizzleQueryError: insert into "audience_type_versions" … cause: PostgresError: null value in column "created_by" of relation "audience_type_versions" violates not-null constraint (23502)` at `appliers.ts:252` → `draft/service.ts:457` → `routes/drafts.ts:194` |
| partial write (side effect) | `audience_definitions` has `repeat-buyers-60d`, `status=draft`, created **11:24:40.293Z** — `createDefinition` succeeded and then `createVersion` failed, so apply leaves an **orphan definition with no version** |

So: everything up to and including review passes (the agent's output is the domain's validated rule shape, no live write,
apply is a separate human action); the **apply itself is broken**, so there is no `appliedRef`, no second-apply 409, no
activation, and no membership count. **Mock vs provider does not matter here** — a real model's rule hits the same
`createdBy` insert. And under the double the proposed rule is the **canned** `forms.submitted` sample, unrelated to the
"bought twice, nothing in 60 days" prompt (see OBS-WF-4), so this walk proves the seam, not prompt→rule.

## 5. W-F4-5 — ops (L42) — **FAIL (run dies on the aggregate draft; enum drift)**

Agent `3557649d-f2d2-4dc4-8ab2-9d99aad32a8a` (`walk-f-ops`); task `ad481dc5-fa9c-4ae6-a7ce-fb64bc3aff1c`.

1. Run parked `awaiting_approval` for `generateTemplateDraft, generateAggregateTypeDraft, generateAudienceDraft` (the
   three propose tools are `human_approval`); three `PUT …/tool-approvals` **200**.
2. Run **status `failed`**, `error` = the Drizzle insert error for
   `insert into "agent_drafts" (…, kind, …) values (…, aggregate_type, …)`. Steps recorded:
   `readReportDataset` ok (`comms.deliveries` — headers, pii medium) · `readDeliveries` ok
   (`{"count":6,"deliveries":[{"id":"71903fd7-…"}]}`) · `generateTemplateDraft` ok
   (`{"proposed":true,"draftId":"e1733f66-49fe-40b4-b502-2d0c646ed696"}`) · **the aggregate draft's INSERT is what fails**
   (the payload was `{"name":"chase_unpaid_invoices:",…}` — note the trailing colon); the audience draft never ran.
   The phase label says "Failed during generateTemplateDraft (in progress)" — the phase label is inferred from the last
   *completed* step and is misleading; the real error is the `agent_drafts` insert for `aggregate_type`.
3. Root cause (verified in the DB): `select enumlabel … where typname='agent_draft_kind'` → **`layout, content,
   machine, audience, template`** — there is **no `aggregate_type`** label, while `AGENT_DRAFT_KINDS` in
   `packages/contracts/src/agent.ts:116-124` names `aggregate_type` and the ops/automation scripts propose that kind.
   The enum is created in `packages/server/drizzle/0051_gigantic_human_torch.sql:1` (pre-L34 vocabulary) and no later
   migration adds the renamed value. **Any** `aggregate_type` draft (ops, automation) fails to insert.
4. Template half still proven: `POST …/approve` 200 → `POST …/apply` **200**, `appliedRef`
   **`7d6c71a5-d375-4b58-9e7d-5f544c503f79`**; `documents` row `notification_email` `c6648a4d-13f1-456e-9524-683dc3beb3db`,
   `status:"draft"`. Diff added-only (`$.category`, `$.spec`, `$.subject`, `$.template_key`).
5. **Refusal:** registering the ops agent with `allowedTools:["patchLayoutDraft"]` → **400**
   `{"error":"Validation failed for allowedTools: patchLayoutDraft is outside the ops catalogue"}`; no row created.
6. Not proven because the run fails before those drafts exist: the **three** drafts (only 1), the workflow apply and its
   human publish, the invoice chase run, and the comms test-mode delivery/skip reason. L42's acceptance is therefore
   **not** met.

## 6. W-F4-3 — migration (L43) — **PASS (redirect half verified)**

Agent `5423f27b-7fed-45b2-b1c0-155086b641d3` (`walk-f-migration`); task `5c22e8d6-022a-4d4a-a1db-313370f6c648`
(input `{"sourceRef":"walk-f-fixture"}`).

1. Parked `awaiting_approval` for `generateLayoutDraft, generateContentDraft, generateRedirectMapDraft`; three
   approvals **200**; run completed, `model:"mock-orchestrate"`, 5 steps:
   - `readExternalSite` → **refused as data**: `{"allowed":false,"reason":"source_not_connected","sourceRef":"walk-f-fixture"}`
     (no Nango fixture integration exposes `readSiteOutline` in this tenant — the recipe's precondition is not met, and
     the mock script continues, which is the designed "nothing connected yet" path).
   - `readContentInventory` ok (page inventory, 9 entries, `enabledLocales ["en-US","fr-FR"]`).
   - three proposals: layout `a729f7d4-81a1-49dd-b145-9fc99ff0d50b` (`templateName:"migrate-our-old"`),
     content `d83bdc59-8038-40bd-9832-fc508c2afa0d` (`contentType:"page"`, `locale:"en-US"`),
     redirect `65e23ecc-56ab-47a8-a983-88e220d11f97` (`contentType:"redirect"`, rules `/old-home → /`, `/old-about → /about`, both 301).
2. `approve`+`apply` each **200**: layout **`appliedRef cc1e3eb7-1aaf-4d55-ba38-3adf4f270986`** (`status:"draft"`),
   page **`16cd50af-1d6f-4ee6-9ce7-4082b606fae7`** (`status:"draft"`, locale map `en-US`), redirect
   **`303112e4-c700-4667-a7a5-06fd688ac0c5`** → `documents` row `type=redirect`, **`key=main`** (`status:"draft"`).
3. Human publish: `PUT /api/documents/layout/cc1e3eb7-…/publish` **200**, `PUT /api/documents/page/16cd50af-…/publish`
   **200**, `PUT /api/documents/redirect/main/publish` **200** → `status:"published"` with the two rules.
4. **The redirect actually redirects** (L43 says the walk is incomplete without it — it is now proven):
   `GET http://127.0.0.1:8787/old-home` (`Host: yogastore.localhost`) → **`301 Moved Permanently`, `Location: /`,
   `x-noname-redirect: hit`**; `/old-about` → **`301`, `Location: /about`, `x-noname-redirect: hit`**.
   (The admin route `GET /api/edge/redirects` answers 404 — that path is not mounted for this token; the edge's own
   internal read is what served the 301. Not a failure of the redirect itself; recorded so nobody re-uses that URL.)
5. **Refusal:** a second run with **no** `sourceRef` (task `9fdff089-6e5f-48cb-97ab-78eaefd85961`) also parks
   pre-tool (so a run with no approval cannot propose) and, after approval, records
   `{"allowed":false,"reason":"missing_source","tool":"readExternalSite","hint":"pass the key of a source connected to this tenant"}`;
   the run completes with 3 artifacts because the script continues by design.
6. **Mock vs provider:** the redirect map is the **canned** `redirect_map` devResponse (`/old-home → /`, `/old-about →
   /about`), not derived from the imported page, and there is no real Kajabi/fixture export, so fidelity and
   "old URL of the *imported* page → its new path" are not proven; what is proven is apply→publish→edge-301.

---

## 7. W14 write-half re-walk (L51 DEF-WE-2, added by the lead) — **PASS except the negative control**

Browser: one DSH sidebar tab; token set in `sessionStorage['noname:access_token']` by running the same
`POST /api/auth/yogastore/login` from the page origin (the UI login path was not retried — WALKS observation 1).
URL throughout: `http://yogastore.localhost:5173/admin/settings/replay`. Screenshot of the restored state:
`.dsh/scratch/walf/w14-retention-restored.png`.

| Step | Observed |
|---|---|
| controls present | **both retention inputs render and are enabled**: `input[type=number]` `90` and `10`; buttons `Save`, `Apply retention now`; **no** "Changing retention needs the tenant administrator role"; the old bug (a successful session read dropped on re-render) does not reproduce. Session card: `Policy source: tenant · days 90, cap 10 GB`, `Usage: 27 sessions · 148 chunks · 583 MB (+40 of unknown size)`, `Object storage: http://127.0.0.1:30900` |
| save 95 days | typed 95 → `Save` → `PUT /api/analytics/replay/retention` **200** `{"policy":{"retentionDays":95,"maxBytes":10737418240,"source":"tenant","state":"ok","updatedAt":"2026-12-09T11:35:52.099Z"}…}`; card line updates to **`days 95, cap 10 GB`** and the panel shows `Saved.` |
| hard reload | `inputs 95 / 10`, **21 visitor rows rendered**, `Policy source: tenant · updated 12/9/2026, 6:35:52 AM · days 95, cap 10 GB`, no "Loading replay sessions…" |
| apply now | `POST /api/analytics/replay/retention/apply` **200** `{"retentionDays":95,"expiredChunks":0,"expiredSessions":0,"evictedSessions":0,"removedBlobs":0,"failedBlobs":0,"removedRows":0,"removedBytes":0,"overCap":false,"skipped":null}`; UI **"Purge result — Removed 0 rows / 0 blobs / 0 B · expired 0 sessions · evicted 0 over the cap."** |
| restore | set 90 / 10 → `Save` **200**; hard reload → `inputs 90 / 10`, `days 90, cap 10 GB`, 21 rows |
| accidental range refusal (bonus) | typing `9095` and Save → `PUT …/retention` **400** `REPLAY_RETENTION_OUT_OF_RANGE` `{field:"retentionDays",bounds:{min:1,max:3650}}`, no write |
| **negative control (`replay_viewer`)** | **NOT RUN.** The tenant has `replay@zitadel.localhost` (role `replay_viewer`, user `399165274714013742`) but its password is not in the repo/seed and three guesses returned **401**; minting a credential is a ZITADEL provisioning step outside this walk. The admin session *is* `["session:replay","tenant:manage"]` (verified via `/api/auth/yogastore/session`), which is the condition the panels key on. To close it properly: log in as `replay@zitadel.localhost` and assert no retention controls + `PUT /replay/retention` 403 |

---

## Defects (reproduced on current `main`; not fixed — this lane changes no product code)

### DEF-WF-1 (P1) — an `audience` draft can be approved but never applied: `created_by` is null
- **Symptom:** `POST /api/agents/drafts/:id/apply` on an audience draft → **500**; DB
  `null value in column "created_by" of relation "audience_type_versions" violates not-null constraint`.
- **Source:** `packages/server/src/domains/agent/draft/appliers.ts:249-256` (`audienceApplier.apply`) calls
  `service.createVersion(orgId, key, versionInput)` where `versionInput` is the draft payload minus
  `audienceKey`/`operation`; it never adds `createdBy`. The human route does add it —
  `packages/server/src/domains/audiences/http/routes/definitions.ts:87` (`createdBy: getUserId(c)`).
  The storage insert is `packages/server/src/domains/audiences/adapters/postgres.ts:103-115`.
- **Consequence:** W-F4-2 cannot complete; apply also leaves an **orphan definition** (`repeat-buyers-60d`,
  `draft`) because `createDefinition` and `createVersion` are separate writes with no rollback
  (`appliers.ts:245-255`).
- **Repro:** task `16524d66-bd32-49ad-b75a-ff8113299ae1` → draft `69744d78-2669-40a6-9e76-0fee0677185d` → approve 200 →
  apply 500 (twice).

### DEF-WF-2 (P1) — the `agent_draft_kind` enum has no `aggregate_type`, so every ops/automation aggregate draft fails
- **Symptom:** an ops run dies on `insert into "agent_drafts" … kind aggregate_type`; task failed, one template draft
  created, audience draft never reached.
- **Source:** `packages/server/drizzle/0051_gigantic_human_torch.sql:1` creates
  `agent_draft_kind AS ENUM('layout','content','machine','audience','template')`; L34 renamed the domain vocabulary
  (`0057_l34_runtime_rename.sql`) but **no migration adds/renames the enum label**, while
  `packages/contracts/src/agent.ts:116-124` (`AGENT_DRAFT_KINDS`) names `aggregate_type`. The DB is at head (no
  pending migrations claimed by F4).
- **Consequence:** W-F4-5 (ops) and the automation agent cannot propose an `aggregate_type` draft at all; the workflow
  half of the walk is unreachable. (The template and audience kinds insert fine.)
- **Repro:** task `ad481dc5-fa9c-4ae6-a7ce-fb64bc3aff1c`; `select enumlabel … typname='agent_draft_kind'`.

### DEF-WF-3 (P2) — a translation draft's diff is not locale-scoped
- **Symptom:** `GET /api/agents/drafts/49a6c7dd-…` shows `$.title` / `$.body` **changed** (map → string), instead of
  `$.title.fr-FR: added` as L41 §4 requires. A reviewer cannot see "what is added for this locale".
- **Suspected source:** `packages/server/src/domains/agent/draft/appliers.ts:127-133` — `contentApplier.proposedValue`
  returns `payload.data` (the flat candidate) and `snapshot` returns the whole document data, so `draft/diff.ts` diffs
  flat-vs-map. The applier already knows the locale (`payload.locale`); the proposed value should be the merged map (or
  the locale-scoped sub-tree).
- **Consequence:** review is misleading, not just cosmetic — it presents the source locale map as "changed" to a
  scalar. The apply itself is correct (see §3.4).

### DEF-WF-4 (P2) — the mock localization script hardcodes `contentType:"page"`
- **Symptom:** translating the `product` document `57401c45-…` (task `a6b07f9b-…`) refuses
  `invalid_output` with `"Validation failed for page: unknown field 'price' is not defined in the content type schema"`
  — the page schema is validated against product data, so a non-page localizable type can never be translated under the
  mock.
- **Source:** `packages/server/src/domains/agent/mastra/mock-orchestrate.ts` — the `localization` script's
  `generateTranslatedContentDraft` args hardcode `contentType: "page"` (the `readContentInventory` step above it is also
  hardcoded `type:"page"`). The real tool takes `contentType` from its input; the script should derive it from the
  document (or take it from the run input).
- **Consequence:** the storefront-locale half of W-F4-4 (`product` is the only public+localizable type here) is
  unprovable under the double; the error also **mislabels** the cause as a page-schema violation.

## Observations (classified, not defects or already fixed)

- **OBS-WF-1 (P3, fixed by L51)** — pre-L51, `site_builder`'s content draft was refused `invalid_output`
  ("field 'title' is localizable — expected a locale map") so the run produced **1** draft. Post-L51 (`0ae2c5b1`) the
  same run produces **2** drafts and the content draft applies. Both runs are recorded above; the final state matches
  L40's "mock 2".
- **OBS-WF-2 (P3, plan/tenant drift)** — the plan and L41 name `fr-CA`; this tenant enables `en-US` + `fr-FR`. The walk
  used `fr-FR` for the write path and kept `fr-CA` as the `locale_not_enabled` refusal.
- **OBS-WF-3 (P2, fixed by L51)** — at 11:09:13Z a `POST /api/agents/registry` with an org-unscoped slug was rejected
  (`Agent object ids must be org-scoped (org:slug)`) but still left row `walk-f-analyst-mxg0zqc9` in
  `agent_registry` — the insert-then-validate shape of walk-e's DEF-WE-1, via the objectId validator. On current `main`
  the same request is refused at the **slug** field and writes **no** row (verified: registry 16 rows, `orphan present:
  false`). The old orphan row is pre-merge residue.
- **OBS-WF-4 (P3)** — under the no-credential double the audience propose is the **canned** `forms.submitted` rule, not
  a rule derived from "bought twice, nothing in 60 days". The mock proves the tool/validator/apply seam, not
  prompt→rule.
- **OBS-WF-5 (P3)** — the translation "content" is the mock's prompt echo (`[translated] Translate this page entry …`),
  so the applied fr-FR values are not translations. Expected under the double; do not read them as content quality.
- **OBS-WF-6 (P3)** — the ops run's failure phase reads `Failed during generateTemplateDraft (in progress)` while the
  actual failing call is the **aggregate** draft insert: the phase label is inferred from the last completed step. Same
  class as walk-e's note about inferred phase labels.
- **OBS-WF-7 (P3)** — the API rejects every bearer request with 401 when the ZITADEL port-forward is down (JWKS
  discovery `ECONNREFUSED`, `[swallowed] auth.jwks-discovery`). A walk that sees sudden 401s on a valid token should
  check `:8080`, not the token.

---

## Environment/stack state at hand-off

- **One API** (`:3100`, `node scripts/dev.mjs --only api`) started **without** env overrides at 11:41Z; `/health` 200;
  `POST /api/ai/generate-form` → **503 `AI_PROVIDER_UNAVAILABLE`** ("the OpenAI LLM provider answered 404 Not Found" —
  live `OPENAI_*`, retired model); an analyst orchestrate run returns `model:"mock-orchestrate"` (mock **planner** on via
  root `.env`). This is the shipped state.
- **One edge** (`:8787`), healthy.
- **`.env` untouched by this lane** (shell-level overrides only; both env files are gitignored). Hand-off SHA-256
  prefixes: `.env 3A187ED7842D4660`, `packages/server/.env ECB7DCA6761F86C8`. No product code changed; nothing
  committed — the only new repository file is this document.
- **Port-forwards** alive at hand-off: zitadel 8080, s3 30900, clickhouse 30124. If one dies, the symptoms are: 401 on
  every API call (zitadel), analyst-run immediate ECONNREFUSED (clickhouse), retention "Check storage" errors (s3).
- **Browser:** one DSH sidebar tab, left at `http://yogastore.localhost:5173/login` (neutral). The W14 screenshot is
  `.dsh/scratch/walf/w14-retention-restored.png`.

## Evidence index

- Driver: `.dsh/scratch/walf.mjs` (commands `setup`, `reg`, `cycle`, `task`, `approve`, `drafts`, `draft`,
  `approve-draft`, `apply`, `raw`).
- Request log (every call, status + body): `.dsh/scratch/walf/log.txt`.
- Response captures: `.dsh/scratch/walf/<seq>-<METHOD>-<path>.json`.
- Registry snapshots: `.dsh/scratch/walf/registry-final.json`, `registry-after-orphan.json`.
- API env proofs: `.dsh/scratch/walf/04-POST-_api_ai_generate_form.json` (mock double, `mode:"mock"`),
  `.dsh/scratch/walf/ai-after-restore.json` (shipped 503), `.dsh/scratch/walf-api-mock.log`,
  `.dsh/scratch/walf-api-restored.log`.
- W14 screenshot: `.dsh/scratch/walf/w14-retention-restored.png`.
- DB rows quoted above: `agent_drafts`, `documents`, `audience_definitions`, `evidence_audit_events`
  (`agent.draft.proposed/approved/applied`; e.g. `55091772` proposed by agent `e9ea0361`, approved+applied by human
  `398655937177124900` at 11:33:03/11:33:04Z).

## Resume

> **Next actions (in order).**
> 1. **File the two P1s as fix lanes.** DEF-WF-1: pass `createdBy` (the apply audit's actor) through
>    `audienceApplier.apply` at `packages/server/src/domains/agent/draft/appliers.ts:249-256`, and make the
>    definition+version apply atomic (or create the version first) so a failed apply leaves no orphan definition.
>    DEF-WF-2: add a migration that adds `'aggregate_type'` to `agent_draft_kind` (and decide whether to rename
>    `'machine'` — existing rows use `machine`), then re-run the ops walk.
> 2. **Re-run W-F4-2 (audience)** after DEF-WF-1: the rest of the recipe (second-apply 409, human activation, one
>    `commerce.order.paid`, membership ≥ 1) is unproven because apply 500s.
> 3. **Re-run W-F4-5 (ops)** after DEF-WF-2: the three drafts, workflow apply + human publish, the chase run and the
>    comms test-mode delivery are unproven.
> 4. **W-F4-4:** either accept the locale-scoped diff as a product fix (DEF-WF-3) or amend L41's assertion; fix
>    DEF-WF-4 so a non-page localizable type can be translated under the mock, then re-run against `product` and read
>    `/api/storefront/content/product?locale=fr-FR` (needs `x-publishable-key`; the product title is public).
> 5. **W14 negative control:** log in as `replay@zitadel.localhost` (role `replay_viewer`; password unknown — needs the
>    ZITADEL admin or a seeded credential) and assert no retention controls + 403 on `PUT /replay/retention`.
>
> **Start from:** `0ae2c5b1` (or later). Run `git log -1` first; main moved twice during this lane.
> **Stack to reuse:** the single API on `:3100` is already in the shipped state; for a re-run of the mock walks start one
> API with `MASTRA_ORCHESTRATE_MOCK=true`, `OPENAI_API_KEY=' '`, `OPENAI_BASE_URL=' '` (space, not empty) and restore it
> afterwards as described in §Environment. Port-forwards: zitadel 8080, clickhouse 30124, s3 30900.
> **Driver to reuse:** `node .dsh/scratch/walf.mjs cycle <agentType> "<prompt>" [input.json]` then `approve <taskId>
> <agentType>`, `draft <draftId>`, `approve-draft`, `apply`. The agent ids registered by this lane are in
> `.dsh/scratch/walf/state.json`.
