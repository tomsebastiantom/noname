# lead — workflow authoring UX (RFC-WORKFLOW-008 follow-up)

**State:** Round 2 (Option A + UX revamp + S1) implemented, both review rounds' findings fixed, live walk done, DB
migrated to 0004 and reseeded. Sections 1–77 are Round 1 (merged `ff481d39`); the current state is **Round 2** below.
**Branch / SHA:** main @ `1f2fcbc7` (HEAD == origin/main); the Round 2 work set is **uncommitted on top of it**.
**Owns:** `packages/contracts/src/{workflows,ai}.ts`, `packages/server/src/domains/{workflows,ai-generation}/**`, `packages/server/src/bootstrap.ts`, `packages/server/drizzle/0001_dapper_reptil.sql` + `0002_whole_moon_knight.sql` + meta, `packages/client/src/core/workflows/{grouping,graph,wire}.ts` + tests, `packages/client/src/core/actions/workflows.ts`, `packages/client/src/core/admin-state.ts`, `packages/client/src/admin/components/workflows/**`, `packages/catalog/src/{admin-actions,workflows-admin-labels}.ts`, `packages/layout-defaults/src/labels.ts`, `docs/2026-12-15/DECISION-WORKFLOW-AUTHORING-UX.md`.
**Updated:** 2026-12-15T19:55-05:00

## Done

1. **Decision doc** — `docs/2026-12-15/DECISION-WORKFLOW-AUTHORING-UX.md` (Option A: three nullable provenance columns, no backfill; D2 one origin per family; D3 grouping; D4 compiled read-only; D5 dialogs; D6 React Flow canvas; D7 AI proposes/human publishes; D8 verification), plus a review follow-up section.
2. **Server provenance** — `workflow_documents` got nullable `source_state_machine`, `source_state_machine_version`, `source_event`; migration `0001_dapper_reptil.sql` generated and applied. `store.ts` reconstructs `source` and throws `StorageError` on a partial triple; `memory-store.ts` copies it and its raw `createDocument` also refuses mixed origins. One-origin-per-name is enforced atomically: `createDocumentGuarded` allocates `max(version)+1` and checks the family under a Postgres transaction with `pg_advisory_xact_lock(hashtext(org), hashtext(name))`; memory store mirrors it without an interleaving await. `nextVersion` was removed from the port and both stores (it had no production caller). A Drizzle check constraint `workflow_documents_source_triple_check` (migration `0002_whole_moon_knight.sql`, generated + applied) refuses partial provenance at the database. `compile-apply.ts` passes `{ source }`, and both its `reuse` and crash-window `publish` arms verify the stored row carries the exact compiled source (`sameSource` / `carriesSource`). `WorkflowService.createDraft` maps mixed-origin conflicts to `409 WORKFLOW_COMPILED_FAMILY` / `WORKFLOW_HAND_AUTHORED_FAMILY`; `publish` accepts an optional `{ source }` and refuses a manual publish of a compiled draft, a compile publish of a hand-authored draft, and a mismatched source.
3. **Contracts** — nullable `source` on the workflow document DTO; `WORKFLOW_DOCUMENT_NAME_PATTERN` shared and pinned; error codes `compiledFamily`, `handAuthoredFamily`. `document.ts` exports `DOCUMENT_NAME_PATTERN` / `STEP_ID_PATTERN`, reused by the generation prompt context.
4. **AI workflow proposal** — `POST /api/ai/generate-workflow` (`runtime:define`), `AIPipeline.generateWorkflow`, contracts `GeneratedWorkflowDto`, target `"workflow"` with a dev mock response, `workflows/generation-context.ts` builds the grammar prompt from capabilities and validates with `validateWorkflowDocument`; two bounded attempts, provider errors not retried, `mode:"live"|"mock"` reported. Workflow SDK regenerated, drift tests pass.
5. **Client grouping/graph** — `core/workflows/grouping.ts` (compiled grouped by machine+version, newest first; manual separate; `forkName` bounded), `core/workflows/graph.ts` (layered layout: next/switch cases/catch/foreach/timeout/end; catch edges now emitted for `switch` too via shared `addCatchEdge`; unknown targets dropped).
6. **Client builder** — `WorkflowDialogs.tsx` (`ModalDialog` with role/aria-modal/Escape/first-control focus/Tab trap/focus restore, `ConfirmDialog`, `AddStepDialog`, `StepEditDialog`, `RawJsonDialog`), `WorkflowCanvas.tsx` (React Flow; source handles only for `allowsNext`; terminal `end` target; switch case/default + timeout edge labels; read-only allows selection), `WorkflowBuilder.tsx` (list/canvas toggle; read-only step rows and nodes inspect params without opening a dialog; Save/Publish confirmations; `Validate now` opens a validation-result dialog showing Validating/error/Publishable/issue list), `WorkflowDocumentsList.tsx` (compiled groups collapsed by default, View + Copy as workflow only; copy dialog validates the document-name pattern and duplicate names; manual table Edit as draft + Publish), `WorkflowAiPanel.tsx` (proposal summary, mock sample disabled Apply, "includes current draft" note), `WorkflowsAdmin.tsx` (wiring, read-only view, copy, AI panel in the editor and on the definitions landing, Fix-N-issues with the issue list as prompt, error codes mapped to label-owned family messages).
7. **Raw JSON** — local parse is applied only when `documentFromDefinition` → `serializeDocument` is deep-equal to the parsed object (`specValueEqual` from `@noname/collab/spec-equal`); otherwise the dialog refuses with `rawJsonUnrepresentableLabel`. `try` wraps only `JSON.parse` so parent callback errors are not reported as invalid JSON. The server's publish gate remains the judge.
8. **Shared status tones** — `runs.ts` exports `STATUS_TONE_CLASS` / `documentStatusTone`; `RunHistory`, `WorkflowsAdmin`, `WorkflowDocumentsList` share it.
9. **Labels** — all new flat keys exist in `catalog/src/workflows-admin-labels.ts` and defaults in `layout-defaults/src/labels.ts`; dead keys removed. Copy is label-owned.
10. **Pre-existing verify ratchets fixed** — `contracts/src/workflows.test.ts` fixture gained `source: null`; `analytics/replay-availability-cache.ts` module-scope cache moved into `moduleState`; `analytics/replay-sessions.ts` catch now calls `noteSwallowed("analytics.replay-cursor", cause)`.
11. **Tests added/updated** — server service provenance/publish refusals, compile-apply (incl. refusing to adopt a hand-authored draft), AI service/routes, projection contract-name pin; client grouping, graph (incl. switch catch), model retry bounds, wire, dialogs (invalid, lossy-refusal, add step), actions, runs; existing fixtures gained `source: null`.

## Gates (commands actually run)

| Gate | Command | Exit / result |
|---|---|---|
| Full verify | `pnpm verify` | **PASS** — 885 files passed, 21 skipped; **5985 tests passed**, 70 skipped; exit 0 after the DDD-review fixes (job `pwsh-102eef2c85624d71`). The earlier post-review run (`pwsh-6e0ada9af83f44c4`) was 5982 passed. |
| Full build | `pnpm -r build` | **PASS** — exit 0, warnings only (browser-sdk import.meta, client bundle size) — final job `pwsh-da73c7e09dc446dc` (after DDD fixes). |
| DDD-fix targeted suites | `pnpm exec vitest run packages/server/src/domains/ai-generation packages/server/src/domains/workflows packages/server/src/domains/runtime/http/routes/publish.test.ts packages/server/src/domains/runtime/cutover.test.ts` | exit 0 — 51 files passed, 4 skipped; **546 tests passed**, 19 skipped |
| Targeted client + server workflow/AI tests | `pnpm exec vitest run packages/client/src/core/workflows packages/client/src/admin/components/workflows packages/client/src/core/actions/workflows.test.ts packages/server/src/domains/workflows packages/server/src/domains/ai-generation` | exit 0 — 60 files passed, 4 DB-gated skipped; 640 passed, 19 skipped |
| Typecheck | `pnpm --filter @noname/{client,catalog,layout-defaults,server} typecheck` | exit 0 each |
| DB migrate | `pnpm --filter @noname/server db:migrate` | 0000, 0001, 0002 applied to the dev DB |
| DB reseed | `pnpm seed:demo:full` | exit 0 — `cart v1 published: 13`, `inventory_reservation v1 published: 4` |
| Biome | `pnpm exec biome check --write <changed files>` | exit 0; only two pre-existing `noTemplateCurlyInString` warnings in `layout-defaults` form labels |
| Dev stack | `pnpm dev:stack` | API :3300 `/health` 200, edge :8787 `/health` 200, client :5173 200 |
| Earlier broken verify (pre-fixes) | `pnpm verify` (job `pwsh-d5e7a9776897437d`) | failed only on the new switch-catch test; that test passes since the graph fix (`graph.test.ts` 7 tests). |

## Reviews (two axes, delta re-reviews)

- **Standards (first round + delta):** findings addressed — one-origin invariant now enforced on raw `createDocument` in both stores; `nextVersion` removed; duplicated source equality replaced by `sameSource`; duplicated status-tone maps replaced by shared `STATUS_TONE_CLASS`; terminal id `__end` is unreachable by the step-id pattern (accepted as a non-issue). Delta: `sameJson` replaced with canonical `specValueEqual`; JSON `try` narrowed to `JSON.parse`; validate result no longer uses a cancel/confirm pair (single Done, `ModalDialog`); validate dialog now opens with `validating` set synchronously and shows the API error when no verdict exists. The `generateProposal` stale-closure concern was checked: the callback is recreated every render and the panel button is clicked from the current render, so `base` is the current draft; no `draftRef` needed.
- **Spec (first round + delta):** delta findings addressed — switch `catch` edge (with test); read-only step/node parameter inspection; lossy raw-JSON apply refused (with test); validation-result modal dialog (with transient/error states); D8 evidence recorded here and committed. Earlier findings on provenance/one-origin/migration-check/publish/compile-reuse/grouping-collapse/focus-trap/AI validation were already fixed.
- **Live walk:** see below; done on the uncommitted tree with the built client dev server. The merged-stack re-check after commit is the final step (see Resume).

## Live browser walk (DSH agent Chrome via wincu, logged in as `admin@zitadel.localhost`)

URL: `http://yogastore.localhost:5173/admin/workflows` (tenant by host; `127.0.0.1:5173` renders "This address does not point at a store"). Walk re-run after the review fixes:

1. **Grouped list** — "Generated from state machines": `cart v1` (`13 of 13 events published`, `Read-only`, `13 events`) and `inventory_reservation v1` (`4 of 4`, `4 events`) are **collapsed by default**; expanding `cart v1` shows the 13 event rows with **View** and **Copy as workflow** only. Hand-written table: `cart-addtocart-copy v3 published`, v2/v1 drafts (`Not published`), `welcome-series v1 published 7`. No Edit/Publish on compiled rows.
2. **Compiled View** — opened `cart-addtocart` earlier in this round: fields disabled, compiled hint `Generated from cart v1 for event addToCart. Change the state machine and publish to update it.`, no Edit JSON/Add/Save/Publish, canvas rendered `dispatch → effect_active → settle_active → End` with case/default branches and Zoom controls. (Latest tree also allows read-only step selection to inspect params — verified by unit path/typecheck; the live canvas/step click was not re-clicked after the last change.)
3. **Copy dialog validation** — opened Copy for `cart-addtocart` (default `cart-addtocart-copy-2`): typed `Bad Name!` → invalid-name hint and disabled "Create draft copy"; typed `welcome-series` → "That name is already used by another workflow."; Cancel closed and restored focus. No copy was created in this final pass.
4. **Manual editor** — opened `welcome-series` via Edit as draft: seven step rows (hello, pause, member, route, returning, newcomer, done), Validating → **Publishable**, Save/Publish enabled, "Generate a draft" AI panel present inside the editor; clicking `hello` opened "Edit step hello" with the schema-driven fields and live "Publishable" verdict; Close returned to the list. (Earlier in the round: add step, edit trigger, raw JSON round-trip, Save draft v2, Publish v3 were exercised on `cart-addtocart-copy`.)
5. **AI panel** — earlier in the round, Generate returned the server-surfaced provider error `Generation failed: the OpenAI LLM provider answered 404 Not Found` (local `.env` OpenRouter model `openai/stealth/ox-alpha`; environment, not a route bug). Mock mode shows a labelled sample with disabled Apply.
6. No runs were started and no real mail was sent.

### Post-merge walk (merged SHA `ff481d39`, stack restarted from it)

After the commit was pushed (`ff481d39`, `HEAD == origin/main`), `pnpm -r typecheck`, `pnpm check:contracts` and `pnpm check` all exited 0, the stack was restarted (`api :3300`, `edge :8787`, client :5173 all 200), and the browser walk was re-run on the merged build:

- Grouped list: `cart v1` and `inventory_reservation v1` collapsed by default with `13 of 13 events published Read-only` / `4 of 4 ...`; hand-written table unchanged (`cart-addtocart-copy` v3 published, v1/v2 drafts; `welcome-series` v1).
- Compiled `cart-addtocart` View: read-only fields disabled, compiled hint present, no edit/save controls; step list rendered dispatch/effect_active/settle_active/rejected. **Clicking `dispatch` in read-only view selected it and showed its parameters** (`[ { "goto": "effect_active", "when": { "state": "active" } }, { "goto": "rejected" } ]`) without opening a dialog. Canvas toggle showed the React Flow application with the read-only hint (step params panel now also renders below the canvas for a selected step).
- `welcome-series` Edit as draft: Validating → Publishable; `Validate now` opened a **Validation result** modal that showed `Validating…` then `Publishable`, with a single **Done** button; Done restored focus to `Validate now`. AI panel "Generate a draft" remains inside the editor.
- Follow-up tweak committed separately: the canvas view now keeps the selected step's parameters visible below the canvas (`WorkflowBuilder.tsx`), and the select-step hint says "inspect" (label default). Checked: `pnpm --filter @noname/client typecheck` exit 0, `pnpm --filter @noname/layout-defaults typecheck` exit 0, `pnpm exec vitest run packages/client/src/admin/components/workflows packages/client/src/core/workflows packages/layout-defaults/src` 13 files / 117 tests passed, `pnpm --filter @noname/client build` exit 0.

### DDD review pass (after merge, before final close)

`review-ddd` reviewed the server diff (`993b0ccc..ff481d39`) and found:

1. **P1 — plan/apply provenance mismatch across machine versions.** The planner reused a stale compiled row by content fingerprint for a new machine version, and compile-apply's exact-source check then refused the entire apply. Reproduced with a `cart` v1 → v2 script (plan `reuse`, apply refused). Fixed at root cause: `CompilationTarget` now carries `source`, the planner only matches targets whose source equals the planned `(machine, version, event)`, and `PlannedDocument` carries `source`. Test: `compile-plan-build.test.ts` — identical content with another version's provenance plans `new-version`; all affected fixtures/tests updated (workflow 51 files / 546 tests passed incl. AI, plus publish/cutover).
2. **P2 — form-specific error code on workflow prompt rejection.** `FormPromptRejectedError` now takes a target (`form` | `workflow`); `/generate-workflow` answers `WORKFLOW_PROMPT_REJECTED` (422), forms keep `FORM_PROMPT_REJECTED`. Tests in service and route suites. The comments in `contracts/src/ai.ts` and `form-generation.ts` say which code each target returns.
3. **P3 — prompt-injection scan did not cover `base`.** Both `generateForm` and `generateWorkflow` now scan `base` too; workflow test added. (Forms share the same detector.)
4. **P3 judgement — compile-only publish gate is data equality, not a capability.** Accepted as-is: the source triple is the compile path's evidence and the HTTP route never supplies it; no separate capability token was invented. Recorded here so a future caller does not mistake it for an authorization check.

Final gates after these fixes: `pnpm verify` (exit 0, 885 files / 5985 tests) and `pnpm -r build` (exit 0), recorded in the Gates table. The fixes are committed and pushed as the commit after `c4c44421`.

## Blockers

- None for code. Live AI generation cannot be exercised in this environment because the configured OpenRouter model returns 404; the route, validation, mock mode and error path were exercised. The live provider config is environment, not a code change in scope.

## Round 2 — Option A identity + UX revamp + S1 (implemented, gates green, commit now)

Owner approved **S1** (one editable working draft; Publish freezes the next numbered version) on 2026-12-15 after the
UX review. `docs/2026-12-15/UX-REVIEW-WORKFLOW-IDENTITY.md` records the approval (status closed). Goal objective
revised (rev 4) to remove the pending-S1 condition. Branch `main`, starting SHA `1f2fcbc7`.

### Implemented (working tree on top of 1f2fcbc7)

- **Contracts** (`packages/contracts/src/workflows.ts`): `workflowDtoSchema` / `workflowsDtoSchema` — a workflow item
  is id, name, createdBy, createdAt, updatedAt, source {stateMachine,event}|null, versions[]; `workflowDocumentDtoSchema`
  gained `workflowId`; run DTOs/summaries gained `workflowId`; start body `{workflowId}`; token mint `{workflowId}`;
  token DTOs `workflowId`; list query `workflowId`; old `workflowDocumentsDtoSchema`/legacy `/definitions*` route table
  entries removed. Routes: GET/POST `/api/workflows`, GET `/api/workflows/:workflowId`, PUT `/:workflowId/draft`,
  POST `/:workflowId/publish`, POST `/:workflowId/versions/:versionId/retire`; `POST /api/workflows/validate` now takes
  optional `workflowId` (self-call check). Display name: `WORKFLOW_DISPLAY_NAME_MAX=80` +
  `workflowDisplayNameSchema` (duplicates allowed); old name pattern removed. SDK regenerated
  (`workflows-sdk/generated.ts`, example, tests).
- **Starter templates** — `packages/contracts/src/workflow-templates.ts` (`WORKFLOW_STARTER_TEMPLATES`: welcome,
  abandoned-cart, order-confirmation; ordinary hand-written documents) + package export `./workflow-templates`; the
  gallery in `/admin/workflows/new` renders them; server test validates all three through `validateWorkflowDocument`.
  They are **not** seeded into the DB — the gallery is their home (C1 wording "gallery").
- **Server schema/migration** — `workflows` table (uuid pk, org_id, name non-unique, created_by/at, updated_at,
  source_state_machine, source_event, unique(org,machine,event), pair check); `workflow_documents` gained
  `workflow_id` NOT NULL + `updated_at`, unique(workflow_id,version), partial unique index one draft per workflow, old
  name unique index removed; `workflow_runs` gained `workflow_id`. Migration `packages/server/drizzle/0003_next_roughhouse.sql`
  (+ meta journal/snapshot). DB dropped/recreated and migrated (fresh DB only, no backfill).
- **Ports/stores** (`ports.ts`, `store.ts`, `memory-store.ts`): WorkflowRow/WorkflowView/WorkflowOrigin/
  CreateWorkflowInput/SaveDraftInput; listWorkflows, getWorkflow, findWorkflowByOrigin, getWorkflowView, createWorkflow,
  saveDraft; guarded-create removed; runs carry workflowId. **Bug fixed live:** `createWorkflow`'s advisory-lock key
  used a NUL-joined string → Postgres "invalid byte sequence for encoding UTF8: 0x00" (seed publish 500). Now
  `JSON.stringify([stateMachine, event])`. `saveDraft` updates the one draft row in place, or appends max+1.
- **Service** (`service.ts`): createWorkflow, saveDraft, createGeneratedWorkflow, saveGeneratedDraft, publishWorkflow,
  listWorkflows, getWorkflow; publish checks workflow origin matches version origin/source; startRun resolves by
  workflowId; retire blast radius via workflowId; deliverEvent takes workflowId. Publish re-validation and
  validate/save paths pass `selfWorkflowId` (self-call parity). `createWorkflow` etc. validate before writing.
- **Compiler** (`compile-plan-build.ts`, `compile-plan.ts`, `compile-apply.ts`, `state-machine-version-map.ts`,
  `compile.ts`): plan identity by (org, state machine, event, machineVersion); PlannedDocument carries workflowId|null;
  targets carry workflowId + draft flag (S1 in-place draft). **Fix:** compile-apply reuses one generated workflow per
  event across two machine versions in ONE plan (`workflowByOrigin` map, workflowId from document or map); new test.
- **HTTP/projection/tokens/runner** (http/api.ts, projection.ts, caller.ts, token*.ts, event-queue.ts, event-worker.ts,
  delivery-callback.ts, definition-audit.ts): new routes; token claim `workflowId`; queue job workflowId; audit events
  carry workflowId. `workflow` step params now `{workflowId: uuid, input?}`; SubWorkflowLink.workflowId;
  self-call check via options.selfWorkflowId.
- **Seeding** (`packages/seeding/src/profiles/platform/workflow-flow.ts` + `index.ts`): workflow-id API
  (listWorkflows → createWorkflow / saveDraft / publishWorkflow); welcome-series idempotent without minting versions;
  `workflow-flow.test.ts` rewritten against the REAL service (in-memory store): 12 tests covering grammar, create +
  publish, re-seed unchanged, draft→publish, key-order equality (jsonb), new version when live differs, operator draft
  left alone, runWith branches, starter templates.
- **Client core** — `core/workflows/wire.ts` rewritten to workflow-id routes; `core/actions/workflows.ts` actions
  (loadWorkflowsAdmin, refreshWorkflows, loadWorkflowCurrent, validateWorkflowDraft {document,revision,workflowId?},
  createWorkflow, saveWorkflowDraft, publishWorkflow, retireWorkflowVersion, startWorkflowRun, loadWorkflowRuns/Run,
  resume/cancel, generateWorkflowProposal); `core/admin-state.ts` workflows slice; `core/workflows/grouping.ts`
  (`workflowTime`, `liveOf`, `draftOf`, `workflowStatus`, `manualWorkflows`, `groupGeneratedWorkflows`,
  `forkName`/`forkDocument`); `core/workflows/save-command.ts` (new — S1 save-then-publish guard, 3 tests).
- **Client UI** — new `WorkflowEditorAdmin.tsx` (route `/admin/workflows/:workflowId`; `/new` gallery with Blank,
  3 templates, Generate with AI), `WorkflowHistory.tsx` (V1 history tab incl. read-only version preview), rewritten
  `WorkflowsAdmin.tsx` (L1 table, G1 Generated tab grouped by state machine with collapsed events, Run history tab),
  `WorkflowBuilder.tsx` (E1 split-pane inline inspector — no step dialog), `WorkflowDialogs.tsx`, `RunHistory.tsx`
  (run list + detail; §8 current workflow name link by workflow id with frozen name beside it), `WorkflowAiPanel.tsx`;
  `WorkflowDocumentsList.tsx` deleted. Editor header: click-to-rename name, status, Save draft/Publish, Editor/Version
  history tabs; AI opens on demand. Run start/run history stays reachable inside the editor.
  Routes/templates: `admin_workflows_editor` catalogue entry re-added (was dropped), auth capability
  `WorkflowEditorAdmin`, platform routes + matcher.
- **Labels** — catalog `workflows-admin-labels.ts` + defaults `layout-defaults/src/labels.ts`: new keys for tabs,
  columns, editor, history, gallery, AI; this pass added `historyPreviousLabel` (older live versions show "previous",
  not "live"), `historyPreviewStepsLabel`, `historyPreviewEmptyLabel`, `runFrozenNameTemplate`. No hardcoded copy.
- **Review fixes this pass** — selected step state wired to the inline inspector; draft-only header no longer says
  "Draft · Draft vN"; Copy as workflow available for any workflow and navigates to the new id; history "live" only for
  the newest published version; run-history summary no longer duplicates "Details"; shared `workflowTime`; forkName
  docstring fixed; capabilities typed (no `as never`); self-call validation parity on all three paths; compile-apply
  one-workflow-per-origin; S1 save→publish failure guard (save refused ⇒ never publish the older stored draft);
  `/new` AI card wired (generate → proposal → Create workflow, mock disabled); §8 run page current-name link; E1 header
  click-to-rename; V1 read-only version preview (step list + params, not raw JSON dump); create failure shown on /new.

### Gates actually run (this pass, after the last edits)

| Gate | Command | Result |
|---|---|---|
| Full verify (final, after DDD fixes) | `pnpm verify` | **exit 0** — 887 files passed / 21 skipped; **6018 tests passed** / 72 skipped; 10m03s (job `pwsh-9f3b6040a6064a2b`, log `.dsh/scratch/verify-round2-final.txt`) |
| Full build (final) | `pnpm -r build` | **exit 0** (job `pwsh-6beb97b440794b83`, log `.dsh/scratch/build-round2-final.txt`) |
| Repo biome (final) | `pnpm exec biome check --write .` | 2441 files, 0 fixes needed, 7 pre-existing warnings |
| DB-gated workflow integration tests | `DATABASE_URL=…/app pnpm exec vitest run …/{store,store-lifecycle,compile-plan,compile-apply}.integration.test.ts` | **exit 0 — 4 files, 19 tests passed** against the migrated dev Postgres |
| Full verify (before DDD fixes) | `pnpm verify` | **exit 0** — 887 files passed / 21 skipped; **6014 tests passed** / 70 skipped (job `pwsh-f262ac4687df44df`, log `.dsh/scratch/verify-final.txt`) |
| Full build (before DDD fixes) | `pnpm -r build` | **exit 0** (job `pwsh-fb5b0e8846644377`, log `.dsh/scratch/build-final.txt`) |
| Typecheck | `pnpm --filter @noname/{client,catalog,layout-defaults,contracts,server,seeding} typecheck` | exit 0 each |
| Biome | `pnpm exec biome check --write <changed files>` | 94 files, 0 fixes needed; 2 pre-existing warnings (layout-defaults labels template-curly) |
| Targeted tests | `pnpm exec vitest run packages/client/src/admin/components/workflows ... packages/contracts/src/workflows.test.ts` | 22 files, 205 tests passed |
| New save-command tests | `pnpm exec vitest run .../save-command.test.ts .../actions/workflows.test.ts` | 2 files, 12 tests passed |
| Seed | `pnpm seed:demo:full` | exit 0 — platform + commerce; 18 workflows (welcome-series published; cart v3 13 events; inventory_reservation v3 4) |
| Contracts/route checks | `pnpm check:contracts` | exit 0 (routes 355) |
| Repo check | `pnpm check` | exit 0 (7 pre-existing warnings) |

### Live browser walk (Chrome CDP :9333, profile `.dsh/scratch/chrome-e2e`, admin@zitadel.localhost, stack :3300/:8787/:5173)

On the current tree with seeded data (screenshots `.dsh/scratch/walk-*.png`, scripts walk-step*.mjs):

- `/admin/workflows` — My workflows table: one row per workflow (`welcome-series` Live v1); tabs My workflows /
  Generated / Run history; New workflow, Refresh, search, status filter. Generated: `cart · v3 · 13 events` and
  `inventory_reservation · v3 · 4 events`, Read-only, collapsed; expanding cart shows 13 event rows with View + Copy as
  workflow.
- Editor `/admin/workflows/<id>` — header name click-to-rename turns into an input (focused; Escape restores the stored
  name, Enter commits); status `Live v1 · Draft v2`; AI / Save draft / Publish; Editor | Version history; trigger +
  description fields; Step list / Canvas / Edit JSON; Publishable; 7 steps. Clicking a step fills the inline inspector.
- Save in place: edited description → Save draft → "Live v1 · Draft v2" + "Draft saved."; renamed → saved again → still
  "Live v1 · Draft v2" (same draft). Publish → "Live v2", notice "welcome series (renamed) v2 published." History tab:
  v2 live, v1 previous; View on v1 opens the read-only preview (trigger, description, steps with params).
- `/admin/workflows/new` — name field, Blank workflow card, "Start from a template" 3 cards (Welcome, Abandoned cart,
  Order confirmation) → Use this template → Create workflow → new id, "Draft v1", 4 steps, Publishable. A duplicate
  label got its own workflow with its own draft. AI card: prompt textarea + Generate draft; in this environment the
  configured model answers 404 and the card shows "Generation failed: the OpenAI LLM provider answered 404 Not Found"
  (environment, as in round 1); the control is wired, API-driven, and mock/sample proposals disable Create.
- Copy as workflow from a draft-only workflow → new id, name "... copy", navigated to the new editor.
- Generated workflow view — read-only, no Save/Publish/Edit controls, Copy as workflow present.
- Run history — a waiting probe workflow `run name probe` (wait-only, no sends) was created via the API and a run
  started (`POST /api/workflows/runs {workflowId, input:{to:"probe@example.invalid"}}`); the run pins the frozen name
  "run name probe" v1. After renaming the workflow, the run detail shows the **current** name "run name probe
  (renamed)" as a link plus "(frozen name: run name probe)"; clicking it opens that workflow's editor (Live v1 · Draft v2).
  The run list shows the frozen version name (history). No mail was sent; the probe run is still waiting (cleanup: DB
  reset + reseed after the commit).
- Run list initial load was empty until Refresh/reload in the walk (action-state timing); a reload shows the run.

### Reviews and findings

- **Standards review** (earlier pass): (1) progress doc was stale → fixed by this rewrite; (2) duplicated code —
  history live rule via `liveOf`, shared `workflowTime`, `forkName` docstring → fixed; (3) `as never` capability
  typing → fixed. Earlier false alarm about the publish audit workflowId was withdrawn (result.value is the WorkflowView).
- **Spec review** (earlier pass): findings fixed — compile-apply two machine versions in one plan; publish
  re-validation and POST /validate self-call id; C1 `/new` AI entry point (was a heading only) now generates and
  creates from the proposal; §8 run page current-name link; E1 header click-to-rename; V1 read-only version preview;
  S1 failed-save→publish safety. Judgement recorded: the third "Run history" tab and the Refresh controls stay (runs must
  be reachable; there is no separate run page); the editor embeds run start/history + a copy-name block as before.
- **DDD review** (round 2, `review-ddd`): four findings, all fixed in the same uncommitted round (see addendum).
  seed name lookup as identity; Postgres adapter invariants (owner existence/origin) not enforced like the memory store;
  `workflow` step callee not resolved at validation/publish; save/publish race.

### DDD finding fixes (same working tree)

1. **Seed identity is `seedKey`, never the display name.** `workflows.seed_key` (nullable) + partial unique index
   `workflows_org_seed_key (org_id, seed_key) WHERE seed_key IS NOT NULL`; `WorkflowRow.seedKey`; `CreateWorkflowInput.seedKey`;
   `createWorkflow(orgId, actor, document, {seedKey?})`; contracts `workflowDtoSchema.seedKey` (nullable optional) and
   `workflowCreateWorkflowBodySchema.seedKey` (1..80); projection/http/test row. `packages/seeding/.../workflow-flow.ts`
   finds `w.seedKey === WELCOME_SERIES_NAME` (never `w.name`) and passes the seedKey on create. New seeding test
   "never adopts an operator workflow that happens to carry the same display name (identity is the seedKey)".
   Memory store refuses a duplicate seedKey with `StorageError`; Postgres relies on the unique index.
2. **Postgres adapter invariants** — `createDocument` now runs in a transaction that requires the owning workflow row
   (else `StorageError "workflow not found for document"`) and refuses mixed origin in the owner's family
   ("workflow family already has a hand-authored version" / "…compiled version"); migration 0004 adds the FKs
   `workflow_documents.workflow_id → workflows.id`, `workflow_runs.workflow_id → workflows.id`,
   `workflow_runs.definition_id → workflow_documents.id`. Proved against the live dev Postgres (below).
3. **`workflow` step callee resolved at save/publish/validate.** `ValidateWorkflowOptions.knownWorkflowIds`;
   `WorkflowIssueCode "unknown_workflow_reference"` at `steps[i].params.workflowId`; service `validateInWorkspace` feeds
   `listWorkflows(orgId)` ids (and `selfWorkflowId`) into create/save/createGenerated/saveGenerated/publish re-validation;
   `POST /api/workflows/validate` does the same when a service is mounted (pure shape-only without one). Runtime
   `beginRun`/`runSubWorkflow` still use the pure validator. Tests: service refuses a missing callee at create with the
   coded issue; api `/validate` resolves a known id (uuid now required by the grammar) and refuses an unknown one;
   the old "publish a parent with a missing callee then expect a failed run" test was replaced by the authoring refusal
   (a published parent can no longer carry an unknown callee). Removed the unused `workflowReferences` helper.
4. **Save/publish race.** `saveDraft`'s in-place update is conditional on the row still being `draft` and `.returning()`;
   zero rows → fall through to allocate `max(version)+1` (the save is not lost). `markPublished` runs in a transaction,
   reads the owner `workflow_id`, takes `pg_advisory_xact_lock(hashtext(orgId), hashtext(owner.workflowId))` (same key as
   saveDraft) before its conditional update.

**Migration 0004** `packages/server/drizzle/0004_tranquil_bulldozer.sql` + meta snapshot/journal generated with
`db:generate`. Applied by dropping/recreating the dev `app` database (owner-approved fresh DB only, no backfill),
`pnpm --filter @noname/server db:migrate` → exit 0 ("migrations applied successfully"; 5 migrations recorded),
`pnpm seed:demo:full` → exit 0. Verified in SQL: exactly one `welcome-series` row with `seed_key='welcome-series'` and
the commerce workflow rows with `seed_key=null`. A second `seed:demo:full` exit 0 (skipped already-completed profiles).

**Stale DB-gated integration tests repaired** (they had been skipped in every run since the Option A refactor and did not
compile against the new schema/ports): `compile-plan.integration.test.ts` and `compile-apply.integration.test.ts`
imported the removed `typeVersions` / `typeVersionMapping` (now `stateMachineVersions` / `stateMachineVersionMapping`;
parity field `stateMachineVersion`; refused row `stateMachineVersion`); `compile-apply` cleanup deletes documents and
workflow rows before closing; `store.integration.test.ts` and `store-lifecycle.integration.test.ts` now author a real
workflow + version per fixture run (FKs), scope events by workflow id, clean up in FK order.

| DB-gated suite (with `DATABASE_URL` pointed at the dev `app` DB) | Result |
|---|---|
| `vitest run …/store.integration.test.ts …/store-lifecycle.integration.test.ts …/compile-plan.integration.test.ts …/compile-apply.integration.test.ts` | **exit 0 — 4 files, 19 tests passed** (10 + 3 + 5 + 1) |
| after adding two lifecycle tests (Postgres owner/origin refusal; seedKey vs label) | **exit 0 — 5 passed** in `store-lifecycle.integration.test.ts` |

### Merged-SHA walk (commit `6e10baa5`, pushed; HEAD == origin/main)

- Fresh DB (drop/recreate + `db:migrate` → 5 migrations + `pnpm seed:demo:full` → exit 0). `/admin/workflows` after
  reload: one row `welcome-series` Live v1, trigger `workflow.welcome.requested`; Generated and Run history tabs present.
  Opening it shows the editor: Live v1, 7 steps, step inspector, Editor | Version history, Run history, Copy as workflow.
- Run history on a clean DB: "Showing 0–0 of 0 run(s). No runs yet." A probe workflow `run name probe` (wait-only,
  trigger `probe.event`) was created + published v1 and a run started via API → run `8f923232…` waiting on v1.
  **Finding:** the freshly opened Run history tab still showed the empty list from before the run existed until
  `Refresh` was clicked (then "Showing 1–1 of 1 run(s)."); after a page reload + tab open it shows the run without a
  Refresh. Same symptom as the earlier walk (the mount action result is not reflected until an explicit reload) — noted
  as a residual UI-timing follow-up, not fixed in this round.
- Renamed the workflow via `PUT /draft` → "Live v1 · Draft v2", name "run name probe (renamed v2)". Reload + Run history
  shows the run under its frozen name `run name probe v1`; opening it shows `run name probe (renamed v2) v1
  (frozen name: run name probe)` with the current name as a link; clicking it opens `/admin/workflows/3ecd1ae9…`
  showing "Live v1 · Draft v2". Screenshots `.dsh/scratch/walk-20…26-merged-*.png`.
- Final cleanup: DB reset + migrate + seed again after the walk → only seeded workflows (SQL: one `welcome-series`
  with `seed_key='welcome-series'`, 18 total) and 5 migrations recorded; `DATABASE_URL=… pnpm exec vitest run` of the
  four DB-gated suites then passed **21 tests** (19 + the 2 added lifecycle tests) and left the seeded DB untouched
  (org ids unique per run, cleaned up).

### Resume

- **Round 2 is committed and pushed:** `6e10baa5 feat(workflows): identity Option A, working draft (S1), admin UX revamp`
  on `main`, HEAD == origin/main. Working tree clean except ignored `.dsh`. Stack still running (API :3300, edge :8787,
  client :5173 from `.dsh/scratch/stack2.*.log`; Chrome CDP :9333 profile `.dsh/scratch/chrome-e2e`). DB is cleanly
  seeded and migrated to 0004. This progress update is committed separately (docs only).
- Next action (optional, outside this round): none blocking. Candidate follow-ups recorded above — Run history list
  not refreshing after a run is started elsewhere until Refresh/reload; `/validate` loads all workflow views per call;
  a duplicate `seedKey` on Postgres surfaces as a raw unique-violation error rather than a coded StorageError.
- Start from: `git log --oneline -3` (expect `6e10baa5` and this docs commit), `git status --short`.

---

## Round 3 — canvas is the default view + first-load canvas fixes (owner follow-up, 2026-12-16, uncommitted)

Owner direction after using the merged round: the canvas is the better view of a workflow and should be the
first/default view everywhere the step list was shown first; adjust the copy (the step-list description
does not fit the canvas) and give the builder a second canvas description. Then the owner reported that on
a first load the canvas looked empty and only filled in after switching Step list → Canvas.

### Changes (working tree on top of `3f9d7474`)

- **Canvas is the default and comes first.** `WorkflowBuilder` viewMode default `"canvas"`; toggle order is
  Canvas then Step list, both buttons have `aria-pressed`. The shared title is now the view-neutral
  **"Workflow builder"** (was "Step-list builder"). The description follows the view: `builderDescription`
  (step list: add/remove/reorder) or the new **`builderCanvasDescription`** — "The whole flow at a glance:
  each node is a step and each arrow follows next, switch cases, catch targets and timeouts." New label
  added to the catalogue schema, layout-defaults and the client `WorkflowBuilderLabelKey`.
- **Stale dialog copy fixed.** `canvasEditHint` now reads "Select a step to edit it in the panel on the
  right. Drag from a step's handle to set its next target." (the "edit dialog" has not existed since E1).
- **Add step reachable from both views.** The Add step button (with the step-limit message) moved into the
  shared toolbar beside Edit JSON; it used to live only inside the step list, so a default canvas had no
  way to add a step. A blank draft shows `emptyStepsLabel` instead of the read-only canvas hint; the
  duplicate `selectStepHint` under the list was removed (the right panel already shows it).
- **Canvas edges were missing for switch cases / foreach bodies.** `WorkflowCanvas` only drew a source
  handle when the kind accepts `next` (`switch`, `foreach` and nested steps do not), so React Flow warned
  `Couldn't create edge for source handle id: "null"` and dropped every edge out of those nodes — the
  welcome-series graph showed 5 edges instead of 7. A source handle is now drawn for **any node with
  outgoing graph edges**; only an `allowsNext` node gets a connectable one (`isConnectable={false}`
  otherwise). New `WorkflowCanvas.test.tsx` pins handles for route/each/nested/send/end and the presence
  of route's edges.
- **First-load blank canvas root cause fixed.** `WorkflowBuilder` passed a new inline `allowsNextOf`
  callback on every render into `WorkflowCanvas`, where it is a `useMemo` dependency of the nodes array.
  Every unrelated editor render (the validation verdict arriving ~350 ms after mount, capabilities
  arriving) therefore recreated the nodes prop; React Flow then dropped its edges and the canvas stayed
  edge-less until it was remounted by switching views. `allowsNextOf` is now a `useCallback` whose only
  dependency is `capabilities`. Measured with CDP: before, reload gave 8 nodes / 0 edges; after, reload
  gives **8 nodes / 7 edges** and editing a draft field keeps 7 edges. No switch-view workaround needed.
- **Fit view clipped the ends of a long flow.** With the default `minZoom` 0.5 the 7-step welcome flow
  fitted at scale 0.5 with the first node at x=141 while the canvas starts at x=257 (and End beyond the
  right edge); after the reload it was scrolled differently again. `WorkflowCanvas` now passes
  `minZoom={0.2}` so `fitView` shows the whole graph (reload: `translate(28px, 154.68px) scale(0.32)`,
  **all 8 nodes inside the 568×358 canvas**).
- **Editor waits for the manifest.** `WorkflowEditorAdmin` renders the builder only when both the draft
  and `capabilities` are present (otherwise the existing `loadingWorkflowLabel`); before, the builder
  mounted while the manifest was null, where `stepAllowsNext` defaults to true for switch/foreach, and
  flipped their handles a moment later. This removes the capability race on a direct page load.

### Gates actually run (Round 3)

| Gate | Command | Result |
|---|---|---|
| Targeted workflow component tests | `pnpm exec vitest run packages/client/src/admin/components/workflows` | **exit 0** — 6 files, 44 tests passed (new `WorkflowBuilder.test.tsx` 4 + `WorkflowCanvas.test.tsx` 1) |
| Earlier targeted run (catalog, layout-defaults, client workflows) | `pnpm exec vitest run packages/catalog/src packages/layout-defaults/src packages/client/src/admin/components/workflows packages/client/src/core/workflows` | exit 0 — 20 files, 146 tests passed |
| Client typecheck | `pnpm --filter @noname/client typecheck` | exit 0 (also catalog and layout-defaults typecheck exit 0 after the label add) |
| Biome | `pnpm exec biome check --write packages/client/src/admin/components/workflows` | 19 files, 0 fixes, no new warnings |
| Full verify | `pnpm verify` | **exit 0** — 889 files passed / 21 skipped; **6023 tests passed** / 72 skipped; 12m17s (job `pwsh-c647df837c394460`, log `.dsh/scratch/verify-round3-final.txt`) |
| Full build | `pnpm -r build` | **exit 0** (job `pwsh-538b161de42049fa`, log `.dsh/scratch/build-round3-final.txt`) |

### Live walk on the working tree (Chrome CDP :9333, seeded `welcome-series`, stack :3300/:8787/:5173)

- After a full reload: Canvas pressed (`aria-pressed=true`), Step list not; header "Workflow builder |
  The whole flow at a glance: …"; old step-list description absent; no "edit dialog" text; toolbar shows
  Canvas · Step list · Add step · Edit JSON; nodes 8, **edges 7**, all 8 inside the canvas, viewport
  `translate(28px, 154.68px) scale(0.32)`. (Repeated reload → same.)
- Clicking a canvas node (`hello`) opens the inline inspector with the `send` parameter fields; the
  label `hello · send` is shown.
- Step list toggle shows the step-list description + Up/Down/Remove; back to Canvas keeps 8 nodes / 7
  edges. Clicking "Add step" from the canvas toolbar opens the picker ("Add a step", 10 kinds); Close.
- Editing the Description field (draft change, no save) keeps 7 edges before and after validation.
- Opening the editor from the workflow list after the list page loaded also yields 8 nodes / 7 edges.
- The Chrome tab is shared with the owner (it was navigated to /admin/forms and /admin/layout between
  runs); scripts re-navigate via `history.pushState` and should not assume the tab stayed put.
- Environment note: the tsx watcher restarted the API when a layout-defaults label changed, and the
  wrangler edge process exited with pnpm's recursive failure; restarted only the edge with
  `node scripts/dev.mjs --only edge --no-kill` (log `.dsh/scratch/edge-restart.log`, 9.1 s to ready).

### Resume (Round 3)

- All Round 3 edits were uncommitted on top of `3f9d7474`; the working tree includes the two new test
  files plus label/schema changes. `pnpm verify` and `pnpm -r build` both exit 0; committed and pushed
  right after this line (commit `see git log -1`), then a clean-state check.
- Screenshots: `.dsh/scratch/walk-33-canvas-default-with-edges.png` (pre-fix reload),
  `.dsh/scratch/walk-36-canvas-node-inspector.png`, `walk-37-canvas-back.png`,
  `walk-38-canvas-add-step.png`. Scripts `walk-step28…41*.mjs`.
