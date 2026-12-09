# walk-e — final walk lane: W7 (F1 draft park→approve→apply) + W14 browser half (replay panel)

**Lane:** walk-e (final walk lane; **read-only on product code** — no file under `packages/**`/`apps/**` was
changed by this lane and nothing was committed; the only new file is this document).
**Date:** 2026-12-09 (America/New_York). All timestamps below are **UTC** unless marked local.
**Start SHA:** `391cccfe6d9522da334391eed03912f02101d00e` (`main`), working tree then carrying another lane's
uncommitted `packages/server/src/domains/agent/mastra/**` edits (see §"Tree moved under the walk").
**Stack:** API `127.0.0.1:3100` · edge `127.0.0.1:8787` · client `http://yogastore.localhost:5173` ·
Postgres `:30432` (`app`, `noname`/`noname_dev`) · S3 `127.0.0.1:30900` · ClickHouse `127.0.0.1:30124` ·
tenant `yogastore.localhost` · admin `admin@zitadel.localhost` / `NonameAdmin1!`.

## Verdict

| # | Walk | Result | One-line evidence |
|---|---|---|---|
| W7 | F1: park a draft → per-task tool approvals → worker resumes → `agent_draft` → human approve → apply; applied document + audit row | **PASS (API-driven, with the AI-provider mock staged)** | task `3934cf6c-…` parked `awaiting_approval` for `generateLayoutDraft, generateContentDraft` → both `PUT …/tool-approvals` 200 → run **completed** (`model: mock-orchestrate`, 3 steps) → draft `f4b030e9-…` (`layout`, `draft`) → `POST …/approve` 200 `approved` → `POST …/apply` 200 **`applied`, `appliedRef 95cd1e13-9e4d-4fbb-b4ae-5fbf55ec4d2d`**; DB `documents` row `layout / walk-e-page` at `09:32:02.049`; **3 `evidence_audit_events` rows** (`proposed`/`approved`/`applied`, the last carrying `metadata.appliedRef`); re-apply and re-approve both **409** |
| W14 | browser half: replay panel shows the current tenant policy + list; purge path | **PASS on the read half; FAIL on the write half (no control rendered)** | `/admin/settings/replay` renders **20 visitor rows** and the retention card with **`Policy source: tenant · days 90, cap 10 GB`**, `Usage: 28 sessions · 187 chunks · 583 MB (+81 of unknown size)`, `Object storage: http://127.0.0.1:30900`; the card shows **"Changing retention needs the tenant administrator role."** and the two inputs are **disabled**, although `GET /api/auth/yogastore/session` returns `tenant:manage` (5× 200 in one load) → **DEF-WE-2**; the purge was therefore driven through the API (41 chunks / 1 session / 41 blobs removed at a 5-day window) and the panel was read back afterwards |

The previously recorded W7 blocker ("retired planner model") is **partly** what WALKS assumed: with
`MASTRA_ORCHESTRATE_MOCK=true` the **planner** is replaced, but the two draft tools still call the
`ai-generation` pipeline, which with `OPENAI_*` configured calls the retired model and fails. The chain runs
end-to-end only when the **AI provider** is also the deterministic double (`mode:"mock"`, the no-credential
path in `providers.ts:151`). How that was staged is in §Environment — it is a two-switch staging, not one.

---

## Environment changes this lane had to make (read before re-running)

1. **The running API did not have the mock planner.** `.env` has `MASTRA_ORCHESTRATE_MOCK=true`, but the
   process serving `3100` was a child of a **stale duplicate watcher** from walk-b's 01:48 local start
   (`pnpm --filter @noname/server dev` → `tsx watch`, pid tree 168584/168868). `node scripts/dev.mjs --only
   api` frees the port by killing the **listener pid**, so that watcher survived and kept respawning a
   non-mock child on `3100` — which is exactly why an "approved mock" restart appeared not to take effect.
   Fix used here: `taskkill /PID 168584 /T /F` (the stale pnpm tree) before starting the API this lane owns,
   then `node scripts/dev.mjs --only api --timeout 300` with the env below. **Only one API watcher exists now.**
2. **W7 mock staging (both switches, shell-level, nothing edited in the repo):**
   ```powershell
   $env:MASTRA_ORCHESTRATE_MOCK='true'   # replaces the planner
   $env:OPENAI_API_KEY=' '                # a SPACE, not '': PowerShell removes a variable assigned ''
   $env:OPENAI_BASE_URL=' '               # so dotenv (override:false) cannot inject the live OpenRouter key
   node scripts/dev.mjs --only api --timeout 300 *> .dsh/scratch/we-api-mock2.log
   ```
   Proof the two switches did what they claim (probe run, removed afterwards):
   `provider.kind = mock`, `KEY => " " BASE => " " MOCK => true`.
   Why the space matters: `load-env.ts` loads root `.env` first with `override:false`, and
   `envOpenAiApiKey()` (`llm-env.ts:20-27`) also fabricates `sk-local` whenever `OPENAI_BASE_URL` is set and
   `NODE_ENV !== "production"`. Both `OPENAI_*` must be **present but blank** for `createLLMProvider()` to
   return the mock double.
3. **Port-forwards that had died** and were re-established for this walk (each a background job):
   `svc/zitadel 8080:8080` (login/session verification — without it `POST /api/auth/…/login` returns 500),
   `svc/clickhouse 30124:8123` (`CLICKHOUSE_URL`), `svc/s3 30900:9000` (replay storage / "Check storage").
4. **The API was restarted several times** by `tsx watch` because *other lanes merged into `main` during this
   walk* (L37 `45882ccc`, L43 `c7266ba5`, L38 `2a235c1e`, L39 `d590cb05`). Each restart costs ~40–100 s, and
   during that window the edge answers **503 / 504** for every API call (see §Environment churn).

---

## Tree moved under the walk (state this honestly against the evidence)

`git rev-parse HEAD` at lane start: `391cccfe`. The W7 run (09:31:40–09:32:02Z) was served by `tsx watch`
over that commit **plus another lane's uncommitted edits** in `packages/server/src/domains/agent/mastra/**`
(they appeared at 09:33–09:34 and were later reverted/committed by that lane). The `/admin/settings/agents`
**agent review UI merged at 09:48Z (L37 `45882ccc`), i.e. after the W7 apply**, so W7 was necessarily driven
through the API (the walk brief allows this: "if the UI surface is incomplete, drive it through the API and
say so"). W14 ran 09:43–10:07Z while L37/L43/L38/L39 were landing; it is a browser read of a **moving tree**.

---

## W7 — F1 park → approve → apply — **PASS** (API-driven)

Driver script: `.dsh/scratch/we-w7.mjs` (phases `start` / `approve` / `draft`); raw request log
`.dsh/scratch/we-w7-requests.log`; state `.dsh/scratch/we-w7-state.json`; completed task snapshot
`.dsh/scratch/we-task-completed.json`.

Auth: `POST http://127.0.0.1:8787/api/auth/yogastore/login` with
`{email:"admin@zitadel.localhost",password:"NonameAdmin1!",codeVerifier:<64 alnum>,clientId:"399159788279169070",
redirectUri:"http://localhost:5173/auth/callback"}` and `Host: yogastore.localhost` → 200,
`data.accessToken` (1536 chars) in `.dsh/scratch/we-token.txt` (expiresIn 43199 s).

### 1. Register the writer agent and park a run

```
POST /api/agents/registry  → 201
  {"slug":"398655937176469540:walk-e-writer-mxfxi9ni","label":"Walk E writer","agentType":"site_builder"}
  → id fa8b0524-5e4d-4aaa-a303-ff860dd7a0f6
      allowedTools ["readContentInventory","generateLayoutDraft","generateContentDraft","readDocument"]

POST /api/agents/tasks {"type":"orchestrate","prompt":"Create a simple landing page named walk-e-page",
                        "registeredAgentId":"fa8b0524-…"}                         → 201, status pending
GET  /api/agents/tasks/3934cf6c-ca1a-4ba4-916a-a7c0408a7ad1  (+6 s)
  → status "awaiting_approval",
    error "Awaiting approval for: generateLayoutDraft, generateContentDraft"
GET  /api/agents/tasks/3934cf6c-…/tool-approvals               → {"approvals":[]}
```

The park is the *requested allowlist* hitting `AGENT_GUARDED_TOOLS` **before** any model call
(`executor.ts:157-168`) — i.e. it is deterministic and does not depend on the planner.

### 2. Per-task tool approvals → the worker resumes the queue job

```
PUT /api/agents/tasks/3934cf6c-…/tool-approvals {"tool":"generateLayoutDraft","decision":"approved"}  → 200
PUT /api/agents/tasks/3934cf6c-…/tool-approvals {"tool":"generateContentDraft","decision":"approved"} → 200
GET /api/agents/tasks/3934cf6c-…  (+~1 s) → status **completed**
  model "mock-orchestrate", tokens 0, output.summary
  "Mock site_builder script finished (3 steps). Create a simple landing page named walk-e-page"
  steps: 0 readContentInventory ok 32 ms · 1 generateLayoutDraft ok 171 ms · 2 generateContentDraft ok 173 ms
  artifacts: [{"kind":"layout","label":"walk-e-page","draftId":"f4b030e9-09ea-4d29-b79f-a71959037899"}]
DB agent_tasks: 3934cf6c-… | orchestrate | completed | model mock-orchestrate | 09:31:52.807
DB agent_approvals: generateLayoutDraft approved 09:31:51.892 · generateContentDraft approved 09:31:52.023
```

### 3. The run produced a real `agent_draft`

```
GET  /api/agents/drafts?taskId=3934cf6c-…  → 200, one draft
  f4b030e9-09ea-4d29-b79f-a71959037899 | kind layout | status draft | summary 'Create layout "walk-e-page"'
  payload {"operation":"create","templateName":"walk-e-page",
           "spec":{"type":"container","props":{"style":"flex flex-col gap-4 p-4"},
                   "children":[{"type":"heading","props":{"text":"Generated Layout","level":1}},
                               {"type":"text","props":{"content":"Create a simple landing page named walk-e-page"}}]}}
  createdBy {"actorType":"agent","actorId":"fa8b0524-…","onBehalfOf":"398655937177124900","at":"09:31:52.478"}
GET  /api/agents/drafts/f4b030e9-…/  (review) → 200 with diff
  entries: $.children added · $.props added · $.type added; baseHash null; drifted false
```

### 4. Human review path: approve → apply

```
POST /api/agents/drafts/f4b030e9-…/approve → 200, status "approved",
     approvedBy {"actorType":"human","actorId":"398655937177124900","at":"2026-12-09T09:32:01.846Z"}
POST /api/agents/drafts/f4b030e9-…/apply   → 200, status "applied",
     appliedRef "95cd1e13-9e4d-4fbb-b4ae-5fbf55ec4d2d",
     appliedBy {"actorType":"human","actorId":"398655937177124900","at":"…09:32:02.139Z"},
     applyClaimedAt null   (claim released on completion)
```

### 5. Assertions against the database

```sql
-- the applied document (created by apply, not by the agent)
documents: 95cd1e13-9e4d-4fbb-b4ae-5fbf55ec4d2d | layout | key walk-e-page | org 398655937176469540 | 09:32:02.049
agent_drafts: f4b030e9-… | layout | applied | applied_ref 95cd1e13-… | apply_claimed_at NULL | 09:32:02.141
agent_tasks:  3934cf6c-… | orchestrate | completed | mock-orchestrate | 09:31:52.807
```

Audit/evidence projection (`evidence_audit_events`, queried by `subject_id`):

```
action                actor_type actor_id             subject        idempotency_key                                   occurred      metadata
agent.draft.proposed  service    fa8b0524-…(agent)    agent_draft    agent.draft.proposed:f4b030e9-…                   09:31:52.513  kind layout, writerActorType agent
agent.draft.approved  user       398655937177124900   agent_draft    agent.draft.approved:f4b030e9-…                   09:32:01.880  kind layout, writerActorType human
agent.draft.applied   user       398655937177124900   agent_draft    agent.draft.applied:f4b030e9-…:ef2c802a-3855-…    09:32:02.154  appliedRef 95cd1e13-…, kind layout, taskId 3934cf6c-…
```

### 6. Negative controls (state machine holds on the applied draft)

```
POST …/apply  (again) → 409 {"error":"Draft f4b030e9-… is applied, not applyable","code":"CONFLICT",
                              "details":{"code":"AGENT_DRAFT_NOT_APPROVED","status":"applied"}}
POST …/approve (again) → 409 {"error":"Draft f4b030e9-… is applied; another decision won the approve transition",
                              "code":"CONFLICT","details":{"code":"AGENT_DRAFT_STATE_CONFLICT","status":"applied"}}
```

**Verdict: PASS.** Park → per-task approvals → queue-driven resume → `agent_draft` → human approve → apply →
real `documents` row + three audit rows, with the two "apply without/after approval" paths refused. What the
chain needed beyond the WALKS recipe is recorded in §Environment (2) and **OBS-WE-3**.

---

## W14 — browser half (session-replay panel) — **PASS read / FAIL write affordance**

Route found in the admin nav (OBSERVABILITY → **Session replay**): **`/admin/settings/replay`**
(`platform-routes.test.ts:40` lists it; the nav link resolves to it). Screenshots:
`.dsh/scratch/we-w14-replay-panel.png` (90 d policy), `.dsh/scratch/we-w14-replay-panel-restored.png`
(same policy after the purge round-trip).

### 1. Panel shows the current tenant policy — PASS

Loaded with the admin session (token placed in `sessionStorage['noname:access_token']` + the
`.localhost` cookie through the page's own login fetch — no product change). Retention card text, read
straight from the DOM:

```
Policy source: tenant · updated 12/8/2026, 11:39:29 PM · days 90, cap 10 GB
Usage: 28 sessions · 187 chunks · 583 MB (+81 of unknown size)
Object storage: http://127.0.0.1:30900
```

That is exactly `GET /api/analytics/replay/retention`:
`{"policy":{"retentionDays":90,"maxBytes":10737418240,"source":"tenant","state":"ok","updatedAt":"2026-12-09T04:39:29.478Z"},…}`
— i.e. **90 days / 10 GiB / source tenant**, the state walk-c left behind. The two number inputs were seeded
`90` and `10`.

### 2. The replay list renders — PASS

**20 visitor rows**, columns `User · Session · Chunks · Last activity · Storage`, each row with
`Sessions` and `Check storage`. Identity comes from ZITADEL: row 19 is
**`ZITADEL Admin <admin@zitadel.localhost>` / `398655937177124900` / 8 sessions / 79 chunks / 12/5/2026, 3:52:15 PM`**.
Expanding that row shows `ZITADEL Admin <admin@zitadel.localhost> · 8 session(s)`, and per session
`7 chunks · 12/5/2026, 3:52:15 PM`, `Identified mid-session`, `Play session`, `Check storage`, the chunk keys
(`replays/398655937176469540/<session>/<ts>-<hash>.json.gz`) and a **`stored`** badge — the storage probe
answered against `http://127.0.0.1:30900`.

### 3. The purge path is **not reachable from the panel in this build** — FAIL (DEF-WE-2)

The retention card renders **read-only for this admin session**:

```
retention card buttons: []                        (no "Save", no "Apply retention now")
number inputs:  {"value":"90","disabled":true} · {"value":"10","disabled":true}
body text:      "Changing retention needs the tenant administrator role."
```

…although the same session holds `tenant:manage`: `GET /api/auth/yogastore/session` → **200**
`{"roles":["admin"],"permissions":[…"session:replay","tenant:manage",…],"teamRole":"admin"}` (26 permissions).
Measured over a clean hard reload with a 500 ms DOM poll for **25 s**: the control **never appeared**, while the
page issued **five** `/api/auth/yogastore/session` requests, **all 200** (durations 6.2 s, 1.9 s, 7.7 s, 14.2 s,
8.4 s), and the retention projection itself rendered (usage/policy present). So the panel's `session` state ends
up `null` even though the call succeeds → `canManageRetention` is false → no write affordance. The mechanism is
in §DEF-WE-2.

Because there is no control, the purge was exercised through the API (walk-c's route) and the panel was read back:

| Step | Action | Result |
|---|---|---|
| baseline | `POST /api/analytics/replay/retention/apply` at the current 90 d policy | 200 `expiredChunks 0, expiredSessions 0, removedBlobs 0, removedRows 0, removedBytes 0` (nothing is 90 days old — **no data lost**) |
| window | `PUT /api/analytics/replay/retention {"retentionDays":5,"maxBytes":10737418240}` | 200, `usage.expiredSessions: 1` |
| purge | `POST …/retention/apply` (5 d) | 200 **`expiredChunks 41, expiredSessions 1, removedBlobs 41, failedBlobs 0, removedRows 41, removedBytes 458401, evictedSessions 0`** |
| panel after purge | reload `/admin/settings/replay` | **`Policy source: tenant · updated 12/9/2026, 4:53:54 AM · days 5, cap 10 GB`**, `Usage: 27 sessions · 147 chunks · 583 MB (+40 of unknown size)`, inputs `5` / `10` (still disabled), still read-only |
| restore | `PUT …/retention {"retentionDays":90,"maxBytes":10737418240}` | 200, `updatedAt 2026-12-09T10:06:20.101Z`, usage `27 sessions · 147 chunks · 611249964 B (+40 unknown)`, oldest `2026-12-04T14:17:51.704Z` |
| panel after restore | reload `/admin/settings/replay` | **`Policy source: tenant · updated 12/9/2026, 5:06:20 AM · days 90, cap 10 GB`**, `Usage: 27 sessions · 148 chunks · 583 MB (+40 of unknown size)`, 20 rows |

Consistency of the purge numbers: sessions 28 → 27, chunks 187 → 147 with one chunk recorded concurrently
(147 = 187 − 41 + 1); the byte figure in the card (583 MB) does not visibly move because 41 chunks are
447 KB — below the card's MB rounding; the panel does show the unknown-size count fall from **+81** to **+40**,
which is the same 41 chunks. The purged object is gone from storage (walk-c already proved a purged chunk
answers 404; not re-run here).

### 4. Environment noise recorded as observed, not a defect

During the W14 pass the panel twice rendered `HTTP 504` / `HTTP 500` error text (and once the whole page
rendered `Error: HTTP 504`) because the API was restarting for the L37/L43/L38/L39 merges. Those are edge
origin-timeout surfaces of a cold/restarting origin, not the replay panel's own bug — recorded so a reader does
not mistake them for W14 findings.

**Verdict: read half PASS (policy + list + identity + expansion); write half FAIL (no control rendered).** The
purge itself is proven at the API (walk-c) and re-proven here with counts, and the panel's projection tracks
both the policy change and the purge.

---

## Defects / observations

### DEF-WE-1 (P2) — a refused agent registration still inserts the agent row (orphan, unowned)

- **Observed:** `POST /api/agents/registry {"slug":"walk-e-writer-mxfwpyxm","label":"Walk E writer",
  "agentType":"site_builder"}` → **400** `{"error":"Validation failed for objectId: Agent object ids must be
  org-scoped (org:slug), got \"walk-e-writer-mxfwpyxm\"","code":"VALIDATION_ERROR"}`, **and yet**
  `GET /api/agents/registry` lists that agent (`id 89b382b7-465d-4341-b729-96d392c8476a`, `slug
  walk-e-writer-mxfwpyxm`, created `2026-12-09T09:09:39.385Z`). walk-c's earlier `walk-c-writer` orphan
  (`8637caa6-…`, 04:41:27) is the same rows-before-check artefact.
- **Cause (code read):** `registry-service.ts:169-176` inserts the row, then `:178-183` calls
  `authorization.grant({namespace:"Agent", objectId: agent.slug, relation:"owners", …})`; the Keto adapter
  refuses an unscoped object id **after** the insert (`domains/auth/adapters/keto/authorization.ts:18-26`,
  `ORG_SCOPED_NAMESPACES` includes `Agent`). Nothing deletes the row on that failure.
- **Impact:** an agent with no owner tuple exists, i.e. a registration that "failed" is visible and usable in
  lists; the error names a Kubernetes-ish contract ("object ids must be org-scoped") that a UI user cannot map
  to their input. Fix: validate the slug shape before `storage.create` (or delete on grant failure) and say
  "the agent id must be `<orgId>:<slug>`".
- **Repro:** `POST /api/agents/registry` with `{"slug":"probe","label":"probe","agentType":"site_builder"}` →
  400 + a new row in `GET /api/agents/registry`.

### DEF-WE-2 (P1 for the W14 acceptance; the retention UI is unusable for every admin) — the panel's retention write controls never appear

- **Observed:** on `/admin/settings/replay`, an admin session that returns `tenant:manage` from the session
  endpoint gets the **read-only** card: no `Save`, no `Apply retention now`, both number inputs `disabled`, and
  the line "Changing retention needs the tenant administrator role." Reproduced over a hard reload with a
  25 s poll; five `/api/auth/yogastore/session` calls in that window **all returned 200**.
- **Suspected cause (code read, `packages/client/src/admin/components/replay/SessionReplayAdmin.tsx`):**
  `canManageRetention = sessionHasPermission(session, PERMISSIONS.TENANT_MANAGE)` (`:191`) reads a `session`
  state that is only ever set by one mount effect (`:288-308`). That effect dispatches two actions **and**
  starts `fetchAuthSessionStatus()` under a `cancelled` flag, guarded by `loadedRef.current` — and its
  dependency is `[execute]`. `execute` (`useActions()`) is not a stable identity; the actions that
  `listReplaySessions` / `loadReplayRetention` dispatch update json-render state → the component re-renders →
  the effect re-runs → cleanup sets `cancelled = true` → the second run returns early at
  `if (loadedRef.current) return` and never refetches → the in-flight session result is discarded at
  `if (!cancelled) setSession(status)` → `session` stays `null` forever. The retention projection
  (usage/policy) does render, which is the visible signature: one of the two effects' results survived, the
  other did not.
- **Impact:** the retention budget / expiry cannot be raised or applied from the console at all — the W14
  acceptance ("raise the replay budget and see it honoured, then expiry removes rows and blobs") is unreachable
  through the UI even for the tenant admin. The `readOnly` line is also misleading: it tells the tenant admin
  they lack a role they hold.
- **Suspected fix:** keep the session fetch in its own effect with no `loadedRef` guard (or move it to the
  shared `useAdminSession()` with the 8 s bound + stale-while-revalidate that OBS-4 introduced for
  `canViewReplay`), and don't tie it to the one-shot load effect's `cancelled` flag; additionally decide
  whether a failed session read should render "read-only" or a retry affordance.
- **Repro:** sign in as `admin@zitadel.localhost` on `yogastore.localhost:5173`, open
  `/admin/settings/replay`, wait for the list: the retention card has no Save/Apply and the inputs are
  disabled, while `GET /api/auth/yogastore/session` (with the page's bearer) includes `tenant:manage`.

### OBS-WE-1 (P3) — under the mock provider a **content** draft is refused as `invalid_output`

The completed site_builder mock run's third step returned
`{"proposed":false,"reason":"invalid_output","problems":["field 'title' is localizable — expected a locale map",
"field 'body' is localizable — expected a locale map"]}`. The mock provider's `devResponse` for the `content`
target (`ai-generation/targets.ts`) does not satisfy the content validator's locale-map shape for a
multi-locale tenant (`en-US`,`fr-FR`), so with the deterministic double the layout draft is proposable but a
content draft never is. The layout path is enough for W7; worth one look so the mock exercises the content kind
the same way.

### OBS-WE-2 (P3) — the tool-approval `PUT` can answer **503 `origin_timeout`** while the write succeeds

On the first (non-mock) attempt both `PUT /api/agents/tasks/:id/tool-approvals` calls returned
**`503 {"error":"Upstream unavailable","code":"origin_timeout"}`** from the edge, yet both approval rows were
recorded (`agent_approvals` 09:10:30.925 / 09:10:41.029) and the run was re-enqueued (`status pending → failed`
on the model, i.e. the resume happened). Same class as walk-c's **D-04** (edge origin timeout on the first write
after a cold start), now observed on a second route: a 503 that does not mean "refused". Retries are safe here
(the approval is idempotent per tool), but a client cannot know that from the response.

### OBS-WE-3 (P3, environment) — "the mock is enough" is two switches, and `.env` has a duplicate trap

- `packages/server/.env` carries `MASTRA_ORCHESTRATE_MOCK=false` **and** a duplicate `OPENAI_API_KEY`/
  `OPENAI_BASE_URL`/`MASTRA_PLANNER_MODEL`, while the root `.env` has `MASTRA_ORCHESTRATE_MOCK=true`. Load order
  (`load-env.ts:23-40`, root first, `override:false`) makes the root win, so the duplicate is currently inert —
  but it is the exact shape that made walk-c record "the mock is off", and a future edit to the wrong file will
  silently invert the flag. Walk-c's **D-05** should be read as *"the planner mock was not the blocker; the AI
  provider was"*: with the mock planner on and `OPENAI_*` intact, the run still fails inside
  `generateLayoutDraft` → `aiPipeline.generateDraft` → retired `openai/stealth/ox-alpha` (404). The walk needs
  `MASTRA_ORCHESTRATE_MOCK=true` **plus** no provider credential (blank both `OPENAI_*`, see §Environment).
- Related: the failure phase label is inferred from the error text, and `/openai/` maps to **"LLM planner"**
  (`agent-failure-phase.ts:18-20`), which is why a tool-level provider failure reads as a planner failure.

### OBS-WE-4 (environment) — concurrent lane merges repeatedly restarted the API under this walk

`tsx watch` restarted the API at 09:33:44, 09:34:04, 09:48:52, 09:59:04, 09:59:31, … as L37 (`45882ccc`), L43
(`c7266ba5`), L38 (`2a235c1e`) and L39 (`d590cb05`) merged into `main`. During each ~40–100 s boot the edge
answered **503/504** (one whole panel load failed with `Error: HTTP 504`; two others showed `HTTP 504`/`HTTP 500`
inside the card). Also found and killed a **stale duplicate API watcher** (walk-b's 01:48 tree) that kept
respawning a non-mock child on `3100` after `dev.mjs` killed the listener pid — that is the mechanism that makes
a mock restart look like it "did not apply" (§Environment 1).

---

## State this lane left in the shared stack

- **Agent**: `fa8b0524-5e4d-4aaa-a303-ff860dd7a0f6` — slug `398655937176469540:walk-e-writer-mxfxi9ni`, type
  `site_builder` (owner tuple granted). **Orphans from the 400**: `89b382b7-465d-4341-b729-96d392c8476a`
  (slug `walk-e-writer-mxfwpyxm`, no owner tuple — DEF-WE-1's evidence; left in place so the defect is
  reproducible; it can be removed with `DELETE /api/agents/registry/89b382b7-…` once the fix lands).
- **Tasks**: `3934cf6c-…` `completed` (`mock-orchestrate`); two earlier failed orchestrate runs on the non-mock
  API (`2eab222e-…` at 09:10, `65fd0501-…` at 09:18) — both "the OpenAI LLM provider answered 404".
- **Drafts**: `f4b030e9-…` `layout` **`applied`**, `applied_ref 95cd1e13-…`; three `evidence_audit_events` rows.
- **Document**: `95cd1e13-9e4d-4fbb-b4ae-5fbf55ec4d2d` — `layout`, key **`walk-e-page`** (draft, not published —
  apply deliberately does not publish; publishing is the separate human gate).
- **Replay data**: one old session purged (41 chunks / 41 blobs / 458,401 B) at a temporary 5-day window;
  policy **restored to 90 days / 10 GiB, source tenant** (`updatedAt 2026-12-09T10:06:20.101Z`); usage
  `27 sessions · 147 chunks · 611,249,964 B (+40 unknown)`, oldest chunk `2026-12-04T14:17:51.704Z`. No other
  policy was left short: **do not leave a 5-day window active** — it is restored.
- **Environment**: API `3100` running (the mock-staged instance is gone; the process now runs the configured
  `.env`: `MASTRA_ORCHESTRATE_MOCK=true`, live `OPENAI_*` → AI generation answers
  `AI_PROVIDER_UNAVAILABLE` again, which is the shipped local behaviour); edge `8787` restarted by this lane
  (`node scripts/dev.mjs --only edge`, log `.dsh/scratch/we-edge.log`); port-forwards
  `zitadel 8080`, `clickhouse 30124`, `s3 30900` re-established; stale duplicate API watcher killed.
- No product code changed, nothing committed, no other lane's progress file touched.

## Raw evidence

`.dsh/scratch/we-*`: `we-login.json`, `we-token.txt`, `we-w7.mjs`, `we-w7-requests.log`,
`we-w7-state.json`, `we-task-completed.json`, `we-q-final.sql`, `we-q-audit.sql`, `we-q-appr.sql`,
`we-replay-retention-before.json`, `we-replay-apply.json`, `we-retention-after-5d.json`,
`we-replay-apply-5d.json`, `we-retention-restored.json`, `we-w14-replay-panel.png`,
`we-w14-replay-panel-restored.png`, `we-api.log`, `we-api-mock.log`, `we-api-mock2.log`, `we-edge.log`.

## Resume

1. **State to start from:** `main` is **moving** — L37 (`45882ccc`), L43 (`c7266ba5`), L38 (`2a235c1e`), L39
   (`d590cb05`) landed during this walk and L44 (`4de5312a`) right after it, so re-read `git log -1` rather than
   trusting a SHA here. Stack up and healthy at hand-off: API 3100, edge 8787, client 5173, forwards 8080 /
   30124 / 30900 (all `200`). Health first:
   `curl -s -o NUL -w "%{http_code}" http://127.0.0.1:3100/health`, `…:8787/health`,
   `http://yogastore.localhost:5173/`, `http://127.0.0.1:30900/`, `http://127.0.0.1:30124/ping`,
   `http://localhost:8080/.well-known/openid-configuration`.
2. **Coordinator:** W7 moves to **VERIFIED** on this evidence (F1 park→approve→apply with the audit row), with the
   caveat recorded that the run needed the *AI-provider* mock as well as the planner mock (OBS-WE-3), and that
   the human review was driven through the API because the `/admin/settings/agents` review UI merged at 09:48Z
   (after the apply). W14's **read half** is verified; its **write half** must stay open as **DEF-WE-2** until
   the retention controls render for a `tenant:manage` session — then re-walk "raise the budget from the panel,
   apply from the panel".
3. **Fix-lane seeds:** DEF-WE-1 (`registry-service.ts:169-183` — validate before insert / delete on grant
   failure) and DEF-WE-2 (`SessionReplayAdmin.tsx:191,288-308` — the session fetch's `loadedRef`/`cancelled`
   combination drops the status when `execute` re-renders). OBS-WE-1 (`targets.ts` content `devResponse` vs the
   locale-map validator) and OBS-WE-2 (edge origin timeout on a write route, D-04's class) are lower priority.
4. **To re-run W7:** stage both mock switches exactly as in §Environment (2) — the space-instead-of-empty trick
   for `OPENAI_*` is what makes `createLLMProvider()` return the mock; then
   `node .dsh/scratch/we-w7.mjs start|approve|draft`. Check first that only **one** `@noname/server` watcher
   exists (`Get-CimInstance Win32_Process -Filter "Name='node.exe'"`), or the port will be answered by a
   non-mock child.
5. **Browser lease:** handed back as **one tab** at `http://yogastore.localhost:5173/login`, signed out
   (`sessionStorage['noname:access_token']` removed and the `.localhost` `access_token` cookie cleared). No
   extra tabs were opened during the walk; nothing left in edit mode.
6. This file is the evidence; do not commit it. `docs/progress/WALKS.md` is the coordinator's to update.
