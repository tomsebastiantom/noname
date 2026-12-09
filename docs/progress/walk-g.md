# walk-g — the three L52 re-walks (audience apply, product localization, ops run)

**Lane:** walk-g (re-walk of three of the six W-F4 walks in `walk-f.md`). **Read-only on product code:** no file under
`packages/**` or `apps/**` was changed by this lane and nothing was committed; the only new repository file is this
document. Drivers, request logs and response captures are under `.dsh/scratch/` (untracked scratch):
`walkg.mjs` (the `walf.mjs` driver retargeted to `walkg-token.txt` / `.dsh/scratch/walkg/`), `walkg-login.mjs`,
`walkg-storefront.mjs`, `walkg-ops-workflow.mts`, captures in `.dsh/scratch/walkg/`.

**Date:** 2026-12-09 (America/New_York). Timestamps below are **UTC**.
**Tree:** `cb4e75a5 merge(l52): atomic audited audience apply, 0059 draft-kind enum, locale-scoped diff, mock target type`
(HEAD at start and at hand-off; the tree did not move under this lane — unlike walk-f). `git status` before the walks:
only two pre-existing untracked docs (`docs/2026-12-05/…`); after: the same two plus this file.
**Stack:** API `127.0.0.1:3100` (one `node scripts/dev.mjs --only api`) · edge `127.0.0.1:8787` (one) · client
`http://yogastore.localhost:5173` · Postgres `:30432` (`app`, `noname`/`noname_dev`; queried with
`kubectl -n noname exec postgres-54fbd8d96b-rq84l -- psql`) · S3 `:30900` · ClickHouse `:30124` · Redis `:30379` ·
ZITADEL `:8080`. Tenant `yogastore.localhost`, org `398655937176469540`, admin `admin@zitadel.localhost` /
`NonameAdmin1!`, JWT via `POST /api/auth/yogastore/login` (clientId `399159788279169070`, redirectUri
`http://localhost:5173/auth/callback`, 64-alnum verifier; 1536-char token, `expiresIn` 43199).

---

## Verdict

| # | Walk (ledger) | Result | One-line evidence |
|---|---|---|---|
| 1 | **W-F4-2 audience** (L39, re-walk of walk-f's FAIL) | **PASS on the apply half — the apply is fixed; the L39 membership half is blocked by a NEW P1 (DEF-WG-1)** | register `walk-g-audience` (`45b94186`) → task `d2e303a4-…` parked for `generateAudienceDraft`, one `PUT …/tool-approvals` **200** → run **completed**, draft `50fb7dc6-…` (added-only diff) → approve 200 → **`POST …/apply` 200 `appliedRef: "repeat-buyers-60d@v1"`** (walk-f: 500 twice) → `audience_type_versions` row v1 `created_by=398655937177124900`, `audience_definitions` exactly **one** row for the key (the walk-f orphan, now carrying its version — **no new/orphan definition**) → second apply **409** `AGENT_DRAFT_NOT_APPROVED` (`status:"applied"`) → human activation `POST /api/audiences/definitions/repeat-buyers-60d/versions/1/activate` **200 `status:"active"`**, `createdBy` human → `readReportDataset audiences.members` still refuses without `filters.audienceKey` → **membership ≥ 1 impossible: DEF-WG-1** (see below) |
| 2 | **W-F4-4 localization** (L41, re-walk of walk-f's PARTIAL) | **PASS** | product `57401c45-…` translated: run `de560333-…` → `readContentInventory` `type:"product"` count 1 → `generateTranslatedContentDraft` **proposed** (walk-f: refused `invalid_output`) → draft `aabaf843-…` payload `contentType:"product"`, `locale:"fr-FR"`, `operation:"update"`; **diff = `$.title.fr-FR: added`** (+ `$.body: added`) — DEF-WF-3 fixed, source locale untouched (no `$.title.en-US` entry) → approve+apply **200 `appliedRef 57401c45-…`** → `data.title = {en-US:"Blue Sneakers", fr-FR:"…"}` → **`GET /api/storefront/content/product?locale=fr-FR` → 200, `title` = the fr-FR value; `?locale=en-US` → 200, `title:"Blue Sneakers"`** → fr-CA run `1fbdfb16-…` refused `{"reason":"locale_not_enabled","enabledLocales":["en-US","fr-FR"]}`, `artifacts:[]` → extra probe `8283ea3b-…` with **no** `targetContentType` also proposes (`contentType:"product"`), so the type is resolved from the target document too |
| 3 | **W-F4-5 ops** (L42, re-walk of walk-f's FAIL) | **PASS on the run + drafts + apply halves; the workflow half needs one shape correction to the recipe (OBS-WG-1) and the comms send is test-mode-blocked by design** | task `26ceb812-…`: parked for the **three** propose tools, three approvals **200** (the run re-parked once for the third, a second approve resumed it) → run **completed**, `model:"mock-orchestrate"`, **exactly 3 drafts**: `template aed97cfb-…`, **`aggregate_type 2ec3f9b5-…`** (`chase_unpaid_invoices`, 3 states — walk-f died on this insert), `audience 9debcb65-…` → aggregate approve+apply **200 `appliedRef:"chase_unpaid_invoices"`** → `aggregate_types` row v1 → template approve+apply **200 `appliedRef f1d60a3c-…`** (`notification_email`, `draft`) → workflow: `engine.define` authors **no** document, so the workflow is created from the domain's own translator as a **human draft** then published: `chase-unpaid-invoices-start` draft 200 → publish **200 `published`** → `POST /api/workflows/runs` **200 `status:"done"`**, 2 steps → comms: the translated chase workflow has **no send step** (mock aggregate is idle→active→done); the seeded `welcome-series` run proves the test-mode gate: `send_skipped {"kind":"configuration","reason":"test_mode_blocked","channel":"email","trigger":"welcome"}` |

**Bottom line for the lead:** the three L52 fixes are confirmed live. **Two of the three re-walks are PASS**; W-F4-2's
apply is now PASS but its L39 tail (membership) hits a **new P1** that no walk could have seen before the apply worked:
`audience_assignment_history` still has walk-f-era column `definition_version` while the code writes `type_version`
(DEF-WG-1), so **every** audience assignment transaction rolls back and receipts stay `pending`.

---

## Environment changes this lane had to make (read before re-running)

1. **Port-forwards restarted** (all three were dead at lane start): `svc/zitadel 8080:8080`, `svc/s3 30900:9000`,
   `svc/clickhouse 30124:8123` (`kubectl port-forward`, backgrounded, logs `.dsh/scratch/walk-g-pf-*.{log,err}`).
   Verified `8080/30900/30124` open before the first walk. Symptoms if one dies: 401 on every API call (zitadel),
   `ECONNREFUSED 127.0.0.1:30124` on the first analyst/ops read (clickhouse), replay-storage probe errors (s3).
2. **The single API was restarted once for the mock phase and once for the restore** (shell env only; `.env` never
   written — hand-off SHA-256 prefixes still `.env 3A187ED7842D4660`, `packages/server/.env ECB7DCA6761F86C8`):
   - **12:32Z — walk phase.** The pre-existing watcher tree (`pnpm --filter @noname/server dev`, pid 136856) was killed
     (`taskkill /T /F`) and **exactly one** replacement started:
     `MASTRA_ORCHESTRATE_MOCK=true`, `OPENAI_API_KEY=' '`, `OPENAI_BASE_URL=' '`, `COMMS_TEST_MODE=1`,
     `node scripts/dev.mjs --only api --timeout 300` (ready in 37.4 s). Proof of the double:
     `POST /api/ai/generate-form` → **200 `{"mode":"mock","model":"mock"}`** (`.dsh/scratch/walkg/04-POST-_api_ai_generate_form.json`).
     The *space* values matter (walk-f §Environment): `load-env.ts` loads root `.env` with `override:false`, and
     `envOpenAiApiKey()` (`llm-env.ts`) fabricates `sk-local` for a non-blank base URL.
   - **12:56Z — restore (shipped state).** That tree was killed and one `node scripts/dev.mjs --only api` started with
     **no overrides** (ready ~12:57Z). Proof: `POST /api/ai/generate-form` → **503
     `{"error":"the OpenAI LLM provider answered 404 Not Found","code":"AI_PROVIDER_UNAVAILABLE"}`** and analyst task
     `8158652b-8cf6-4b6d-8e81-acb8de889e9d` → `completed`, **`model:"mock-orchestrate"`**, 5 steps — i.e. the mock
     planner is on via root `.env`, the AI provider is live and unavailable, exactly as shipped.
3. **Edge/client were not touched**: one edge (pid 133320 wrangler + its child) and one client, both started by other
   lanes. No second edge or API was started.
4. **Migration check before the walks:** `select enumlabel … typname='agent_draft_kind'` →
   `layout, content, machine, aggregate_type, audience, template` (0059 applied; `agent_task_type` also carries
   `generate_aggregate_type`); `drizzle.__drizzle_migrations` has 51 rows, newest `1796817514892`.

---

## 1. W-F4-2 — audience (L39) — **PASS on apply, BLOCKED on membership (DEF-WG-1)**

Agent `45b94186-ff09-4561-aefa-080e8cbe928d` (`398655937176469540:walk-g-audience`, catalogue line
`readActivityTypes, readReportDataset, generateAudienceDraft`). Driver: `node .dsh/scratch/walkg.mjs reg audience …`,
`cycle audience "People who bought twice but nothing in the last 60 days, named repeat-buyers-60d"`,
`approve <taskId>`, `draft/approve-draft/apply <draftId>`; log `.dsh/scratch/walkg/log.txt`.

| Step | Request | Observed |
|---|---|---|
| register | `POST /api/agents/registry` `{"slug":"398655937176469540:walk-g-audience","label":"Walk G audience","agentType":"audience"}` | **201**, `allowedTools` = the audience catalogue line |
| run | `POST /api/agents/tasks` `{"type":"orchestrate","prompt":"People who bought twice but nothing in the last 60 days, named repeat-buyers-60d","registeredAgentId":"45b94186-…"}` | **201** task `d2e303a4-67a8-43d2-abb2-b6cb81277c37`; parks **`awaiting_approval`** `error:"Awaiting approval for: generateAudienceDraft"` |
| tool approval | `PUT /api/agents/tasks/d2e303a4-…/tool-approvals` `{"tool":"generateAudienceDraft","decision":"approved","reason":"walk-g re-walk"}` | **200** row `4ee72518-13c2-466f-ad1f-36d958085eb1`, actor `398655937177124900`; the approval resumes the run |
| terminal | `GET /api/agents/tasks/d2e303a4-…` | **`completed`**, `model:"mock-orchestrate"`, `stoppedReason:"completed"`, 3 steps `ok`: `readActivityTypes` (2 types) · `readReportDataset` `{"allowed":false,"reason":"dataset_refused","dataset":"audiences.members","message":"Validation failed for filters.audienceKey: is required"}` (L39 Finding 3, unchanged) · `generateAudienceDraft` → draft `50fb7dc6-ba6a-4cf0-9875-68bbe5b565d8` |
| draft | `GET /api/agents/drafts/50fb7dc6-…` | `kind:"audience"`, `payload.audienceKey:"repeat-buyers-60d"`, `activityType:"forms.submitted"` v1, `condition:{all:[{form_version gte 1},{consent_granted equals true}]}`, `action:"assign"`, `expiry:{afterMs:2592000000}`, `operation:"create"`; **diff added-only** (`$.action, $.activityType, $.activityVersion, $.audienceKey, $.condition, $.expiry`), `hasBase:false`, `truncated:false` |
| **apply (the walk-f failure)** | `POST …/approve` **200** (`approvedBy` human) → `POST …/apply` | **200** `status:"applied"`, **`appliedRef:"repeat-buyers-60d@v1"`**, `appliedBy` human `398655937177124900` (walk-f: **500 twice**) |
| version row | `select version,status,created_by,activity_type … from audience_type_versions where audience_key='repeat-buyers-60d'` | **v1**, `status=draft`, **`created_by=398655937177124900`** (NOT NULL satisfied), `created_at 12:37:07.929Z` |
| no orphan / one definition | `select d.key,d.status,count(v.id) … from audience_definitions d left join audience_type_versions v …` | **exactly one row** for `repeat-buyers-60d` (`status=draft`, 1 version). The row is walk-f's 11:24:40Z orphan, **reused** by `createVersionEnsuringDefinition` instead of duplicated — the L52 transaction did what it says |
| second apply | `POST …/apply` again | **409** `{"error":"Draft 50fb7dc6-… is applied, not applyable","code":"CONFLICT","details":{"code":"AGENT_DRAFT_NOT_APPROVED","status":"applied"}}` |
| human activation | `POST /api/audiences/definitions/repeat-buyers-60d/versions/1/activate` | **200** `{"audienceKey":"repeat-buyers-60d","version":1,"status":"active","createdBy":"398655937177124900","activatedAt":"2026-12-09T12:37:20.858Z"}` — activation stayed a separate human act |
| **membership (BLOCKED)** | attempt to produce a matching activity: `POST /api/capabilities/forms.submit` (the rule's own activity type; `{to}`-style consent answer `{granted:true,version:"v1",at:…}`) | submission **200** `submissionId c32d4455-fa86-445e-aff5-9d861f076e8e`; the domain activity runs and **fails** inside the transaction (see DEF-WG-1): API log `[forms] audience failed DrizzleQueryError … insert into "audience_assignment_history" … column "type_version" … does not exist (42703)`; `audience_activity_receipts` row for `c32d4455…` stays **`pending`**, `audience_assignments` for `repeat-buyers-60d` = **0 rows**. Receipts now: 2 pending / 2 processed (the processed ones were activities that matched **no** rule, so they wrote no history row) |

**Why `commerce.order.paid` was not emitted (recorded, not skipped):** commerce activities are produced by the
aggregate transition hook (`routes/transition-hook.ts:26-38` → `verticals/commerce/activity-projection.ts`), i.e. from a
`cart` aggregate moving `awaiting_payment → paid` on a **provider** payment event. The cart routes explicitly refuse that
event: `runtime/http/routes/instances.ts:129-131` and `:209-211` → `403 "Provider payment events are not accepted on
cart routes"`. There is **no** public audience-activity ingestion endpoint (asserted by
`audiences/http/routes/definitions.test.ts`: `POST /api/audiences/activities` → 404). Two historical
`commerce.order.paid` receipts from earlier provider-path walks exist and are `processed` — they matched no rule, so they
do not prove membership either. And under the double the canned rule is `forms.submitted`, so a commerce order would not
match this audience anyway (walk-f OBS-WF-4).

**Mock vs provider:** the proposed rule is the **canned** `forms.submitted` sample, not a rule derived from "bought twice,
nothing in 60 days" — the walk proves the seam (propose → validate → review → apply → activate), not prompt→rule.

## 2. W-F4-4 — localization (L41) — **PASS**

Agent `0d036b73-bc42-428c-b682-4914b2b5875d` (`398655937176469540:walk-g-localizer`, catalogue line
`readContentInventory, readDocument, generateTranslatedContentDraft`). Target: the seeded **published** product
`57401c45-751c-4213-8d40-afeb303300b9` (`title:{en-US:"Blue Sneakers"}`, `price:99.99`, `currency:"CAD"`,
`description:{en-US:<rich text>}`). Run inputs are files under `.dsh/scratch/walkg/` (`input-frFR.json`, `input-frCA.json`,
`input-frFR-notype.json`).

| Step | Request | Observed |
|---|---|---|
| main run | `POST /api/agents/tasks` `{"type":"orchestrate","prompt":"translate this product into fr-FR","input":{"targetContentDocumentId":"57401c45-…","targetLocale":"fr-FR","targetContentType":"product"}}` | **201** task `de560333-5cde-44cb-aeaa-4ec54b838ebe` → parks for `generateTranslatedContentDraft` → `PUT …/tool-approvals` **200** row `e47c7bc0-b266-475b-976e-7151915326da` (actor human) → **completed**, `mock-orchestrate`, 2 steps: `readContentInventory` `{"found":true,"type":"product","count":1,"enabledLocales":["en-US","fr-FR"]}` · `generateTranslatedContentDraft` `{"proposed":true,"draftId":"aabaf843-0460-42c5-85a6-14cfa726a380","kind":"content","attempts":1}` |
| draft | `GET /api/agents/drafts/aabaf843-…` | payload `{operation:"update", documentId:"57401c45-…", contentType:"product", locale:"fr-FR", data:{title:"[translated] …", body:"…"}}`; `hasBase:true`, `drifted:false` |
| **diff (the DEF-WF-3 assertion)** | same response, `diff.entries` | **`$.title.fr-FR: added`** and `$.body: added`. walk-f got `$.title changed`/`$.body changed` (map→string); L41 §4's `$.title.<locale>: added` shape now holds. **No `$.title.en-US` entry** → the source locale is not presented as changed. (`$.body` appears because the mock's translation double always returns `{title, body}` and the product schema has no `body`; the locale projection adds it as `body.fr-FR` — apply then drops it, see below) |
| apply | `POST …/approve` **200** → `POST …/apply` | **200** `status:"applied"`, `appliedRef:"57401c45-751c-4213-8d40-afeb303300b9"` |
| document after | `GET /api/documents/product/57401c45-…` | `data.title = {"en-US":"Blue Sneakers","fr-FR":"[translated] Translate this product entry from en-US to fr-FR. translate "}`; `price/currency/productId/description` untouched; **`en-US` byte-identical**; `status:"published"` (the row was already published, so the locale addition is live with no separate publish — the "apply never publishes" claim holds only trivially, as walk-f noted) |
| **storefront read (the half walk-f could not reach)** | `GET http://127.0.0.1:8787/api/storefront/content/product?locale=fr-FR&limit=5` with `Host: yogastore.localhost`, `x-publishable-key: pk_test_cG_enb68_…`, admin bearer (the edge resolves the tenant org from the JWT; the projection under test is the public one) | **200** `{"items":[{"id":"57401c45-…","data":{"productId":"demo-sneakers","title":"[translated] …","price":99.99,"currency":"CAD","description":{…en-US…}}}]}` — `title` resolved to the fr-FR slot, `description` fell back to `en-US` (no fr-FR slot) exactly as `publicFieldValue` documents |
| source locale on the read path | same call, `?locale=en-US` | **200**, `title:"Blue Sneakers"` — original unchanged |
| **refusal** | run `1fbdfb16-6f2a-4038-bde5-698cf580e171` (`targetLocale:"fr-CA"`, no `targetContentType`), park → approve **200** (row `95177d37-047b-41ea-bffb-715de0e38e96`) | run completed with the tool refusing **as data**: `{"proposed":false,"reason":"locale_not_enabled","locale":"fr-CA","enabledLocales":["en-US","fr-FR"]}`, `artifacts:[]`, **no draft** |
| **type derived from the document** (L52's other branch) | run `8283ea3b-671d-4f19-bde8-19936d44356a`, input **without** `targetContentType`, park → approve **200** (row `6f30afeb-4938-47d4-ad37-eb9a34c6435b`) | **completed**, and **both** steps carry the resolved type: `readContentInventory` `{"type":"product","count":1,…}` and draft `d3bb2fc9-fc42-42c7-880f-37503496d32a` payload `contentType:"product"` — the type came from `resolveRunInput` → `content.findById(...).type`, not from a constant. Draft rejected afterwards (`POST …/reject` **200 `status:"rejected"`**) so nothing is left pending in the review queue |

**Mock vs provider:** the "translation" is the no-credential double echoing the prompt; the applied fr-FR strings are
not translations (walk-f OBS-WF-5). What is proven: the per-type script, the per-locale write, the locale-scoped diff, the
source-locale preservation, and the public storefront read path for both locales.

## 3. W-F4-5 — ops (L42) — **PASS on run/drafts/apply; workflow half needs the recipe's shape corrected**

Agent `6f0dca2a-8a18-4b1d-9aa8-8607be51c91e` (`398655937176469540:walk-g-ops`, catalogue line
`readReportDataset, readDeliveries, generateTemplateDraft, generateAggregateTypeDraft, generateAudienceDraft`); task
`26ceb812-ed3f-4b6a-bbc4-a7a3790ea7b0`; prompt "chase unpaid invoices and propose the audience and workflow it needs".

| Step | Request | Observed |
|---|---|---|
| run | `POST /api/agents/tasks` | **201** `26ceb812-…`, parks **`awaiting_approval`** `"generateTemplateDraft, generateAggregateTypeDraft, generateAudienceDraft"` |
| approvals | 3 × `PUT /api/agents/tasks/26ceb812-…/tool-approvals` | **200** rows `717f959f-…` (template), `f48bcb11-…` (aggregate), `61aa395b-…` (audience), actor human. After the third the run briefly **re-parked** `awaiting_approval for: generateAudienceDraft`; one more approve of the same tool resumed it (see OBS-WG-4) |
| **terminal (the walk-f failure)** | `GET /api/agents/tasks/26ceb812-…` | **`completed`**, `model:"mock-orchestrate"`, `error:null`, `stoppedReason:"completed"`. Steps all `ok`: `readReportDataset` (`comms.deliveries`) · `readDeliveries` (count 6) · `generateTemplateDraft` → `aed97cfb-…` · **`generateAggregateTypeDraft` → `2ec3f9b5-…`** `{"kind":"aggregate_type","aggregateType":"chase_unpaid_invoices","stateCount":3}` (walk-f: the insert died here) · `generateAudienceDraft` → `9debcb65-…` |
| three drafts | `GET /api/agents/drafts?taskId=26ceb812-…` | **exactly 3**: `template aed97cfb-e260-48d9-af3c-116678efba0f`, `aggregate_type 2ec3f9b5-2067-4782-ab4b-41f35fbef5f7`, `audience 9debcb65-391a-4bac-b26d-02eecb529c3c` (the `agent_drafts.kind` enum now holds `aggregate_type`; 0059 verified in the DB before and after) |
| **aggregate apply** | `POST …/approve` **200** → `POST …/apply` | **200** `status:"applied"`, **`appliedRef:"chase_unpaid_invoices"`**; DB `aggregate_types` row `chase_unpaid_invoices` v1 at `12:46:54.152Z` |
| template apply | `POST …/approve` **200** → `POST …/apply` | **200** `status:"applied"`, **`appliedRef:"f1d60a3c-ccb4-4165-8e17-d022561175ae"`** → `documents` row `notification_email`, **`status:"draft"`** (diff added-only: `$.category, $.spec, $.subject, $.template_key`) |
| **workflow draft → human publish** | `POST /api/workflows/definitions` `{document}` (translated from the applied aggregate by the repo's own `translateAggregateTypeDefinition`, run through `npx tsx .dsh/scratch/walkg-ops-workflow.mts`) | `chase-unpaid-invoices-start` **200 `status:"draft"`** (`id 3cebfc0b-…`), then `POST /api/workflows/definitions/3cebfc0b-…/publish` → **200 `status:"published"`** (`publishedAt 12:49:33.790Z`). Same for `chase-unpaid-invoices-complete` (`c087e7c6-…`, published 12:49:33.659Z; this document also exists as v1 from a first probe run, see OBS-WG-3) |
| **chase run** | `POST /api/workflows/runs` `{"name":"chase-unpaid-invoices-start","input":{"state":"idle","params":{}}}` | **200** run `0c451b3f-007c-4c04-b862-00203049fa0b`, **`status:"done"`**, `steps 2` (`dispatch` → `effect_idle`), `facts:{effect_idle:{}}` — the translated chase workflow runs |
| **comms test-mode delivery** | the chase workflow has no `send` step (mock aggregate = `idle → active → done`), so the gate is exercised through the seeded `welcome-series` workflow: `POST /api/workflows/runs` `{"name":"welcome-series","input":{"to":"walk-g@example.test","name":"Walk G","storeName":"Yoga Store"}}` | **200** run `ba90da53-…`; events: `hello step_completed` with **`send_skipped {"kind":"configuration","reason":"test_mode_blocked","channel":"email","skipped":true,"trigger":"welcome"}`**, then `pause parked` (`nextStepId:"member"`, `nextStepAt 2026-12-11T12:50:14Z`). So under `COMMS_TEST_MODE=1` the send is recorded as a **configuration skip** and the run continues — nothing is delivered and no `comms_deliveries` row is written (latest row is still `71903fd7…` from 04:31Z) |
| session note | — | the audience draft from this run (`9debcb65-…`, key `chase-unpaid-invoices`) is left **`draft`**, unapplied: L52's recipe does not require it, and applying it would mint a second audience definition |

**OBS-WG-1 (recipe correction, not a defect) — "apply the aggregate draft → the workflow is a draft" is not what the
product does.** `engine.define` writes an aggregate-type row and **nothing else** — the code says so at
`runtime/engine.ts:162-164` ("`define` writes a definition row and nothing else — no document, no publish") and
`engine.ts:150-155` publishes only `RuntimeEvents.DEFINED`. Workflow documents come from the RFC-WORKFLOW-006 cutover
(i.e. `domains/workflows/backfill-apply.ts`, `translate.ts`), which authors then publishes **through the lifecycle**
(`createDraft` → `publish`, human-only). So the walk's "workflow draft → human publish" was produced with the repo's own
translator as the document source and the real human routes for draft+publish; what it proves is author→publish→run, not
"the aggregate applier created a workflow draft". If L42's acceptance really means the latter, that behaviour does not
exist and the ledger entry should say so.

---

## Defects

### DEF-WG-1 (P1, NEW — found only because W-F4-2's apply now works) — audience memberships can never be recorded: `audience_assignment_history.type_version` does not exist

- **Symptom:** any activity that matches an active audience rule fails inside `completeActivity`; the transaction rolls
  back, so **no** `audience_assignments` row and **no** history row are written, and the receipt is left `pending`
  forever. API log (12:52:24Z):
  `[forms] audience failed DrizzleQueryError: Failed query: insert into "audience_assignment_history" (… , "type_version", …)`
  → `cause: PostgresError: column "type_version" of relation "audience_assignment_history" does not exist (42703)`.
  Stack: `audiences/adapters/postgres.ts:448` ← `audiences/service.ts:209` ← `forms/outbound.ts:139`.
- **Source (verified against the live DB):**
  - DB column is **`definition_version`** — created by `packages/server/drizzle/0000_baseline.sql:277`.
  - The TS schema declares **`typeVersion: integer("type_version")`** —
    `packages/server/src/domains/audiences/schema.ts:188` (and `:217` for the assignments table, which *is* `type_version`
    in the DB, so only the history table drifted).
  - The insert names it through the schema: `audiences/adapters/postgres.ts:449-455`.
  - Same class as **DEF-WF-2**: the L34/RUNTIME-NAMING rename changed code and (partly) the database, and no migration
    renamed `audience_assignment_history.definition_version` → `type_version`. `audience_assignments` has `type_version`
    while its history sibling has `definition_version`, which is why nothing failed until a real assignment was attempted.
- **Consequence:** L39's acceptance ("membership ≥ 1") is unreachable in this environment and in any install on this
  schema; every membership assignment is lost and its receipt is stuck `pending` (2 pending at hand-off: my
  `c32d4455…` and an older `1989ec2a…`). It also means W-F4-2 is only *partly* PASS: apply/activate/diff/second-apply
  all pass, membership does not.
- **Repro:** task `d2e303a4-…` → draft `50fb7dc6-…` → approve → apply 200 → activate v1 → `POST
  /api/capabilities/forms.submit` on published form `58d6f30f-…` (v1) → submission `c32d4455-…` accepted; receipt stays
  `pending`; `select * from audience_assignment_history where activity_id='c32d4455…'` → nothing; API log carries the
  42703 above.
- **Fix shape (for a fix lane, not this one):** either rename the column with a migration
  (`ALTER TABLE audience_assignment_history RENAME COLUMN definition_version TO type_version`, plus the pre-L34 rows
  keep their values) or point the drizzle schema at `definition_version`; then re-run the same probe and assert one
  `audience_assignments` row for `repeat-buyers-60d` + `readReportDataset audiences.members {filters:{audienceKey}}` ≥ 1.
  Add the drift sweep L52 ran for enums to **columns** too.

### Not found / not changed

No other defect surfaced. The three L52 fixes behaved as their docs claim; the only mismatch is the recipe shape in
OBS-WG-1. **No product code was changed by this lane.**

## Observations (classified)

- **OBS-WG-2 (P3)** — the second apply's 409 reuses `details.code:"AGENT_DRAFT_NOT_APPROVED"` with `status:"applied"`.
  The status code (409) is right; the inner code name is now slightly off for the "already applied" case. Cosmetic.
- **OBS-WG-3 (P3)** — my first probe of the workflow-authoring script published `chase-unpaid-invoices-complete` v1 and
  the corrected run published v2; both are `published` (`chase-unpaid-invoices-complete` v1/v2,
  `chase-unpaid-invoices-start` v1). Not a product issue — the lifecycle allows versions — recorded so nobody reads v2 as
  a duplicate bug.
- **OBS-WG-4 (P3)** — approving the three ops propose tools back-to-back left the run parked again for the third tool
  (the resume raced the last approval). One extra `PUT …/tool-approvals` resumed it. Same class as walk-f's note that
  approvals resume asynchronously; a driver should re-read the task and re-approve any still-listed tool.
- **OBS-WG-5 (P3)** — the mock's translation double always returns `{title, body}`; for a non-page type the extra field
  is rendered as `$.body` in review (DEF-WF-3's projection is schema-free by design) and then silently dropped by the
  locale write. The reviewer sees one field that will not be written. Defensible, worth a note in the applier comment.
- **OBS-WG-6 (P3)** — the edge refuses `POST /api/workflows/runs` from a client that does not present the tenant `Host`
  header: the path is public (scoped-token capable), so the edge skips JWT resolution and answers
  `400 {"error":"org id required (JWT, URL path, or Host)"}` (`workers/routes/proxy.ts:235`). Node's `fetch` silently
  drops a `host` header, `curl.exe -H "Host: …"` works. Recorded so the next walk does not chase a "workflow start" bug.
- **OBS-WG-7 (P3)** — `GET /api/tenants/tenant_settings/default` (the path walk-f's driver probes) is **404**; the live
  route is `GET /api/documents/tenant_settings/default` (200: `{locales:["en-US","fr-FR"], defaultLocale:"en-US",
  publishableKey:"pk_test_cG_enb68_…"}`). Plan text vs route name; the driver was fixed for this lane.

---

## Stack state at hand-off

- **One API** (`:3100`) started **without** env overrides at ~12:57Z: `/health` **200**
  (`{"status":"ok","role":"worker","redis":{"degraded":false},"analytics":{"ready":true}}`); `POST
  /api/ai/generate-form` → **503 `AI_PROVIDER_UNAVAILABLE`**; analyst task `8158652b-8cf6-4b6d-8e81-acb8de889e9d`
  `completed` with `model:"mock-orchestrate"`, 5 steps. This is the shipped state.
- **One edge** (`:8787`) and one client (`:5173`), untouched by this lane. Port-forward `8080`/`30900`/`30124` alive.
- **`.env` untouched** (hash prefixes identical to walk-f's hand-off). No product code changed, nothing committed; the only
  new repository file is this document.
- **Review queue left clean:** the one throwaway localization probe draft was `reject`ed; the ops audience draft
  (`9debcb65-…`) stays `draft` by design; nothing else is pending.
- `agent_drafts` after the walks: layout 1 draft / 1 approved / 3 applied · content 2 draft / 5 applied / 1 rejected ·
  aggregate_type **1 applied** · audience 1 draft / 1 approved / **1 applied** · template **2 applied**.

## Evidence index

- Driver: `.dsh/scratch/walkg.mjs` (`setup|reg|cycle|task|approve|drafts|draft|approve-draft|apply|raw`), token mint
  `.dsh/scratch/walkg-login.mjs` → `.dsh/scratch/walkg-token.txt` + `walkg-token-meta.json`.
- Request log (every call, status + body head): `.dsh/scratch/walkg/log.txt`; response captures
  `.dsh/scratch/walkg/<seq>-<METHOD>-<path>.json`.
- Run inputs: `.dsh/scratch/walkg/input-frFR.json`, `input-frCA.json`, `input-frFR-notype.json`, `run-start.json`,
  `run-welcome.json`, `cap-render.json`, `cap-submit.json`.
- Storefront reads: `.dsh/scratch/walkg/storefront-product-frFR.json`, `storefront-product-enUS.json`.
- Workflow half: `.dsh/scratch/walkg-ops-workflow.mts` (translator → draft → publish), captures
  `.dsh/scratch/walkg/workflow-run-start.json`, `welcome-run-events.json`.
- AI/env proofs: `.dsh/scratch/walkg/04-POST-_api_ai_generate_form.json` (mock double, `mode:"mock"`),
  `.dsh/scratch/walkg/ai-after-restore.json` (shipped 503), `.dsh/scratch/walkg/post-restore-analyst.json`.
- Port-forward logs: `.dsh/scratch/walk-g-pf-{zitadel,s3,ch}.{log,err}`.
- DB rows quoted above: `audience_type_versions`, `audience_definitions`, `audience_activity_receipts`,
  `aggregate_types`, `documents`, `workflow_definitions`, `agent_drafts`, `pg_enum`/`drizzle.__drizzle_migrations`.

## Resume

> **Next action (in order).**
> 1. **File DEF-WG-1 as a fix lane (P1).** Decide the direction (DB column → `type_version` via a rename migration, or
>    schema → `definition_version`), then re-run the membership probe:
>    `node .dsh/scratch/walkg.mjs cycle audience "…named repeat-buyers-60d"` → approve → approve-draft → apply (expect
>    `repeat-buyers-60d@v2` now that v1 is active) and `POST /api/capabilities/forms.submit` (form `58d6f30f-87f1-49bf-a46a-d66b1dc64df6`
>    v1, consent `{granted:true,version:"v1",at:<now>}`, header `Idempotency-Key`, `Host: yogastore.localhost`) → expect
>    `audience_assignments` 1 row for `repeat-buyers-60d` and `readReportDataset audiences.members` with
>    `filters.audienceKey` ≥ 1. Clear the 2 pending receipts afterwards.
> 2. **W-F4-4 / W-F4-5 are closed** on `cb4e75a5`; nothing to re-run unless the workflow recipe (OBS-WG-1) is meant to be
>    a product behaviour — then it is a design question for the ops/automation lane, not a walk.
> 3. **Amend `docs/progress/walk-f.md`?** No — this file supersedes its §3–§5 verdicts; walk-f stays as the record of the
>    pre-L52 state.
>
> **Start from:** `cb4e75a5` (or later). Run `git log -1` first.
> **Stack to reuse:** the single API on `:3100` is already in the shipped state. For a mock walk, kill that **one** watcher
> tree and start one `MASTRA_ORCHESTRATE_MOCK=true OPENAI_API_KEY=' ' OPENAI_BASE_URL=' ' COMMS_TEST_MODE=1 node scripts/dev.mjs --only api --timeout 300`,
> then restore with plain `node scripts/dev.mjs --only api`. Port-forwards needed: zitadel 8080, clickhouse 30124, s3 30900.
> **Driver to reuse:** `.dsh/scratch/walkg.mjs` (commands above) and `.dsh/scratch/walkg-login.mjs` for the token.
