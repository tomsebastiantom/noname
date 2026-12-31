# Discoveries — defects found while building or verifying

One row per observation, classified per [AGENT-OPERATING-CONTRACT §6b](../AGENT-OPERATING-CONTRACT.md). A row
with no class, severity, owner or target is an **open triage item**, not a decision. The coordinator writes here;
lanes may add a row for something outside their scope but do not fix it.

| ID | Found | Surface | Expected | Seen | Class | Sev | Owner | Target | Status |
|---|---|---|---|---|---|---|---|---|---|
| **D-001** | 2026-12-04 live DSH walk | `/admin/orders` (demo admin) | panel renders with order data | "You do not have access to this panel" | **In-scope architecture gap** (edge identity omitted vertical roles) | P0 (was) | coordinator | done | **CLOSED** — merged `e270ae43`, edge restarted; `admin_orders` `dropped: []`; regression 6/6; live panel renders |
| **D-002** | 2026-12-04 lane L3 gate | `pnpm -r typecheck` in a lane worktree | green | client errors (`browser-sdk` unbuilt, `folder-tree` "missing") | **Environment / tooling** (false positive; main green) | P2 | coordinator | rule recorded | **CLOSED** |
| **D-003** | 2026-12-04 L1 outside-scope report | `packages/client/src/data/folder-tree.ts` | tracked source file | untracked; `.gitignore` `data/` matched `packages/client/src/data/`, so a required module existed only in the main worktree | **Repo integrity** | **P0** — a fresh clone/worktree cannot typecheck | coordinator | fixed | **CLOSED** (`51c57b8d`) |
| **D-004** | 2026-12-04 D-001c review | service roles in the edge assertion | a service role's permissions are assertable | `resolveIdentityFromTokenPayload` is platform-only; service roles were never asserted (pre-existing, unchanged by D-001c) | **Out-of-scope defect** | P2 | auth/edge owner | when a service consumer needs a projected surface | **CLOSED** — L97 (`c8585082`, tag `l97-merged`): origin-authoritative resolver keyed `(org, subject, project)` in `kernel/auth/role-grants.ts`, shared by schema permissions/guards/platform guard/capability invoke; edge never asserts service keys; tests cover role-less tenant service account (`eval_reader` → `runtime:read`) and platform-org preservation. |
| **D-005** | 2026-12-04 D-001c review | assertion org vs project-grant org | a role granted for org A is not assertable for org B | `roleKeysFromTokenPayload` ignores the per-grant `orgId`; the assertion org is the request's org, and the proxy lets host/path beat the token org (pre-existing for `admin`, not widened by D-001c) | **Out-of-scope defect** (cross-tenant authorization) | **P1** | security/coordinator | before the first production deploy that enables a vertical | **CLOSED** — L97 (`c8585082`): org-keyed claim parser + acting-org filtering at edge and origin on token and assertion paths, assertion v2 exact version, public optional-auth lanes exempt, lookup only when no token role claim; two-org parser/proxy/guard/schema tests and parent-red proof in `L97.md`. Accepted 30 s revocation cache window documented in the L97 ADR. |
| **D-006** | 2026-12-05 L3 live smoke | `/api/releases/:id/gate` | the gate route is reachable | **404** — only the **attestation** router was mounted at `/api/releases` (`/:id/record`); the release control-plane router (create/list/prune/rollout/gate) was never mounted, so `/` and `/gate` were dead | **In-scope gap** (missing composition wiring) | **P1** | coordinator | fixed | **CLOSED** — control-plane router mounted at `/api/releases` (`e29183b0`); the mount guard now lists the path as deliberately composed with attestation (`ca61d875`); `/api/releases` 200, gate 403 for a tenant admin (fail-closed) |
| **D-007** | 2026-12-05 L2 merge | `packages/server/src/bootstrap.ts` | the composition root shrinks | C1's three read ports + the audit sink raised the line ratchet 753 → 765 | **Tech debt** (composition root) | P2 | coordinator | the `composition/reports.ts` extraction commit, which must return ≤753 | **SKIPPED — owner 2026-12-25: tooling debt, do not fix.** |
| **D-008** | 2026-12-05 full server suite | `packages/server/src/tracing-start.test.ts` | passes under the suite | 15 s timeout under the 413-file parallel run; passes alone in ~10–13 s; the same file is red on the base commit too | **Environment / tooling** (load-sensitive flake) | P2 | SRV-C-09 | shared-infra commit: explicit 30 s `testTimeout` or stub the OTel auto-instrumentation barrel | **CLOSED** — `756bf57b` added a per-test 30 s timeout; `aa335634` raised both tests to 60 s (`tracing-start.test.ts:40,60`), above the 15 s global ceiling. |
| **D-009** | 2026-12-05 L5 wiring | `packages/server/src/bootstrap.ts` | the composition root shrinks | B2 capture wiring (contact/checkout ports, capture block, settlement subscriber) raised the line ratchet 765 → 861 | **Tech debt** (composition root) | P2 | coordinator | the `composition/forms.ts` extraction commit, which must return this to ≤765 | **SKIPPED — owner 2026-12-25: tooling debt, do not fix.** |
| **D-010** | 2026-12-05 L7 | send.params.userId | the runner sends to the step user | the grammar accepts it but executeSend ignores it; only input.to addresses a send | **In-scope gap** (workflows grammar/runner) | P2 | workflows owner | wave 4 (L7 follow-up or the A1 consumer) | **CLOSED** — fixed in `a4be4ce5` (2026-12-25 audit): `executeSend` now prefers `step.params.userId` before the input/facts subject (`runner.ts`), the builder note no longer says "ignored", and a runner test proves the override. |
| **D-011** | 2026-12-05 L16 | `packages/catalog/src/admin-actions.ts` | every admin action a component executes is declared in the catalogue vocabulary | `loadFormShareAdmin`, `loadFormExportPresetsAdmin`, `saveFormExportPresetAdmin`, `deleteFormExportPresetAdmin` and this lane's `generateFormDraftAdmin` / `applyGeneratedFormAdmin` / `applyGeneratedPatchAdmin` are registered handlers with **no** catalogue schema; the panel can execute them, but a spec cannot author them (three prior lanes left the same gap) | **Out-of-scope defect** (catalogue vocabulary) | P2 | coordinator | one catalogue pass: declare the forms admin actions, then delete the gap note in `L16.md` | **CLOSED** — all seven declared (`catalog/src/admin-actions.ts`) and ratcheted by `packages/client/src/core/actions/admin-action-schemas.test.ts`, so the next undeclared handler fails a test instead of a review |
| **D-012** | 2026-12-05 L16 gate | `pnpm check:surface` | green on the lane's base | red on **`b943fae9`** with identical findings (ports-over-120 budget 9 → 15, two value-import cycles, five deep `auth/http/*` imports); reproduced in a clean worktree at the base, so it is not this lane. The five deep imports are **fixed**; the remaining 16 large port files and two value cycles are **accepted as a no-growth baseline** in `scripts/check-import-surface.mjs` (any new over-120 port or cycle still fails). | **Out-of-scope debt, retired as a ratchet** | P2 | coordinator | split the named ports and break the two cycles in a dedicated architecture slice; the baseline only forbids growth | **CLOSED (ratcheted)** |
| **D-013** | 2026-12-05 L16 environment | `scripts/ensure-sdk.mjs`, `packages/browser-sdk/dist` | the SDK rebuilds its declarations so `pnpm --filter @noname/client typecheck` resolves `@noname/browser-sdk` | TypeScript 7's native `tsc` and `biome --write` fail with `Access is denied (os error 5)` on every write in this lane's sandbox, so `ensure-sdk` cannot emit `dist/*.d.ts`; worked around locally with a **gitignored** `dist/index.d.ts` = `export * from "../src/index"`, which typechecks the real source | **Environment / tooling** (sandbox denies native-binary writes) | P2 | coordinator | lane-gate rule: record the workaround, never commit the shim; a rebuild on an unrestricted host replaces it | **CLOSED** (workaround used, nothing committed) |
| **D-014** | 2026-12-05 L16 review | `PUT /api/forms/:formId` (server forms domain) | a save that the caller believed was based on revision N cannot silently replace revision N+1 | the route accepts a **whole definition** and has no `baseHash`, `revision` or `If-Match`; two admins editing one form means last-write-wins, and the loser's field edits **and** distribution `settings` (`marketing`, `captcha`, `partialCapture`, `closeAfter`, `notifyEmails` — L14 D10) are reverted. **Pre-existing**, not introduced by L16 | **Out-of-scope defect** (lost update / no optimistic concurrency on a shared authoring surface) | **P1** | forms owner (coordinator dispatches) | next forms-domain change: add `baseHash` (or `expectedRevision`) to the update body and answer `409 FORM_PATCH_STALE` before writing — the same shape Handoff A in `L16.md` needs, so one change closes both | **CLOSED** — `3a9abe5e` added the optional `baseHash` check; `a4be4ce5` made it required on `PUT /api/forms/:formId` (400 when omitted), had the editor carry the digest from the row it opened and send it on save/publish (`logic-model.ts`, `FormsAdmin.tsx`), and added client/route tests. |
| **D-015** | 2026-12-05 L16 review | `packages/client` test toolchain | an admin panel's entry points and effects are covered by an interactive test | the package has no DOM test environment (`happy-dom` is a transitive `.pnpm` entry, not a dependency) and `@json-render/react`'s `useActions`/`useStateValue` need a provider, so `FormsAdmin` can only be rendered statically — the entry/effect logic is therefore extracted into pure functions (`missingViewTarget`) with tests, and the container wiring stays covered by the action tests | **Environment / tooling** (no DOM harness in the client package) | P2 | coordinator | when the client gets a DOM test environment, replace the predicate test with a render-and-click test of the list → AI → apply path | **SKIPPED — owner 2026-12-25: tooling debt, do not fix.** |
| **D-016** | 2026-12-07 L23 build | RFC-WORKFLOW-004 decision rows D16/D17 | a decision row describes the shipped behaviour | D16 still said a `wait` inside `foreach` is refused at publish (closed by L4 on 2026-12-05) and D17 still said a parking callee is refused at call time (closed by L23); the executor and tests had moved on | **In-scope documentation drift** (same RFC, §7 already recorded the closures — the decision table was missed) | P2 | L23 | fixed in this lane | **CLOSED** — both rows now carry a dated "superseded" pointer to §7, and the step/test tables match the shipped behaviour |
| **D-017** | 2026-12-07 L23 gate | `pnpm --filter @noname/server typecheck:test` | a lane can run the test-inclusive typecheck | red on the lane base with dozens of pre-existing errors (e.g. `consumer.test.ts` "Expected 4 arguments, but got 3", mocks not assignable to port types, `rootDir` violations for `packages/client`/`packages/workers`) — not caused by this lane, and not part of `pnpm -r typecheck` (which excludes `*.test.ts`) | **Environment / tooling** (the test-inclusive typecheck is not a maintained gate) | P2 | coordinator | a "tests typecheck" pass over `packages/server` (or delete the script so it stops reading as a gate); until then lane gates use `typecheck` + the scoped vitest run | **SKIPPED — owner 2026-12-25: tooling debt, do not fix.** |
| **D-018** | 2026-12-07 L23 spec review | `/admin/workflows` run panel (`RunHistory`) | a parent parked on a sub-workflow is explainable and links to the child | the panel renders "Waiting, with no deadline recorded" and ignores `parked.subWorkflow` / `parentRunId`, so the child run is unfindable from the parent panel. The **API timeline is correct**: `parked.subWorkflow = { runId, name }` and `GET /runs/:id` on the child shows `parentRunId`/`parentStepId` | **Out-of-scope defect** (client surface; this lane's scope excludes `packages/client`) | P2 | panel owner (A2 workflows panel) | next workflow-panel change: render "waiting for child run `<id>` (`name`)" plus a link to that run; no wire change needed, the data is already in the event | **CLOSED** — `a4be4ce5`: the run panel reads `parked.subWorkflow` from the timeline (`runs.ts`), shows "waiting for child run …", and offers an Open action that loads the child run (`RunHistory.tsx`); pure and component tests added. The new label needs a label-seed republish on existing tenants. |
| **D-019** | 2026-12-08 L25 build | RFC-WORKFLOW-005 §D7 ("an agent may author a draft") | a non-human identity can hold the capability the draft-only rule would need | **no non-human actor can hold `machines:define`**: agent tokens intersect with `AGENT_ALLOWED_PERMISSIONS` (`packages/auth/src/actors.ts:50-72`, no machines key) and the HTTP guard re-intersects with the recorded grant (`kernel/auth/http/guards.ts:152-157`), while service-account project roles do not carry it (`packages/auth/src/permissions.ts:219-239`). The delivery decision is therefore **D7 not delivered** (the lifecycle declares authoring human-only) rather than a route mode no real authorization path can reach | **Out-of-scope gap** (authorization model, not the workflows domain; needs a security review) | P2 | coordinator + auth owner | a security-reviewed **draft-only** capability (a new `workflows:draft` key granted to agents — never `machines:define`, which also gates the legacy machine definitions); then D7 becomes one row in the lifecycle table plus a route mode | **CLOSED** — L99 (`6d715e6b`, tag `l99-merged`): tenant-grantable `workflows:draft` (admin + agent allowlist; editor/publisher unchanged), author transition human/agent, publish/retire/start human `runtime:define`; route/component gates, seedKey human-define lock, draft audits; tests cover agent draft plus 403 on publish/retire/start/resume/cancel/events/token. Live agent-token mint was blocked by the dev ZITADEL `invalid_client` (recorded as a residual, not a D-019 authority defect). |
| **D-020** | 2026-12-08 L34 gate | `pnpm docs:check` (docs-site anchors/links/cited paths) | green on `main` | red on the lane base with **13 cited-path errors**, every one a path that does not exist at `HEAD` either (`packages/client/src/catalog.ts`, `packages/server/src/shared/org.ts`, `packages/workers/src/renderer.ts`, `packages/workers/src/routes/public-routes.ts`, `packages/server/src/domains/auth/verified-token{,.test}.ts`), so the docs site has drifted from the tree independently of this lane. L34 fixed the two errors it caused (the renamed concepts-page link, and ADR-0005 citing the composition file by its new name) | **Out-of-scope defect** (documentation drift) | P2 | coordinator | one docs pass: repoint or delete the six dead paths (`catalog.ts` moved, `shared/org.ts` → `platform/org.ts`, `workers/renderer.ts` and `routes/public-routes.ts` no longer exist, `auth/verified-token*` moved), then make `docs:check` part of a wave gate | **CLOSED** — `a4be4ce5` repointed the last stale citation (`concepts/admin-and-editor-surfaces` → `packages/client/src/auth/admin-routes.ts`) to `packages/auth/src/capabilities.ts`; `pnpm docs:check` now exits 0 (60 pages, 0 errors, 49 warnings, 51 notes). `docs:check` is still not part of `pnpm verify`. |

| **D-021** | 2026-12-09 L57 dual review | admin lifecycle: `/session`, last-admin lock, audit rows, MFA reset | one authority + a lock that holds across replicas + human audit labels + no false-success reset | round 1 was in-process only, labelled human rows as service/token, and could return 200 `removed:false` after a failed factors read; round 2 fixed all three (DB advisory lock, `user`/`user`, removal-first) | **In-scope gap** (closed P1s; residuals listed in §D-021) | P2 (residuals) | coordinator / L59 | audit atomicity/order, DB-gated lock test in the gate, unknown MFA state, locked/suspended guards, pool cost | **CLOSED** — L100 (`76666f0f`, tag `l100-merged`): durable attempts `0028`/`0029`, request-intent identity + ambiguous provider reconciliation, occurredAt ordering, `verify:db` in CI, tri-state MFA end-to-end, dedicated lock pool + polling, audit sink tests, LOCKED unlock route/client; live unlock of an ACTIVE user returned typed 409, full `verify:db` 135 passed. Residuals documented (30 s grant cache window, retained attempts no sweep, lock pool size 2, SUSPENDED has no unlock). |
| **D-022** | 2026-12-10 L59 dual review | account page / team drawer / shared DataTable | one authority, keyboard-complete lifecycle UI, spec-owned copy, no shared-surface surprise | mergeable with walks owed; `DataTable` keyboard widening is additive but only the team table is tested; drawer focus is not restored on close; object access is a link not a membership summary; account page can read `/session` twice; two round-2 tests pin weaker properties than their titles; `accountSecurityHref` and `useAdminRouteAccess` remain as recorded cleanup | **In-scope gap / deferred** | P2 | L59 follow-up / L58 cleanup / coordinator walk | focus restore + non-team keyboard test; membership summary slice; delete dead helper; walk notes for read-filter disabling | **CLOSED** — L101 (`e581d1b9`, tag `l101-merged`; comment nit `5e7bdad6`): Keto subject→object reverse read including direct Document grants, slot-matched folder expansion, discriminated cursor contract, truthful hint + `admin_access` seed migration; live admin drawer showed Teams/Folders/Documents for the direct grant and the API returned the document entry (grant removed after). Residual: whole-tenant catalog reads/uncapped document batch recorded in `L101.md`. |
| **D-023** | 2026-12-22 owner question | `/admin/settings/agents` registry Owner column | each agent's owner shown by name/email | raw ZITADEL subject id from `owner_user_id` (`registry-card.tsx:79-82`); owner id is the JWT `sub` stored at registration; list route never joins the roster | **Out-of-scope defect** (identity presentation) | P2 | coordinator | next registry identity slice | **CLOSED** — fixed by L88 (`541ce5ca`..`dae3f14a`): the route resolves the distinct owner ids and gates email, and the card renders `UserIdentity`; ISSUES AG-01 records the same fix. |
| **D-024** | 2026-12-22 agent trace | `generateContentDraft` for custom content types | first generation satisfies the content type schema | first attempt omits required fields (`productId`, `price`, `name`, `provider_key`); content prompt has only common fields and live providers ignore `req.context`, so the schema is learned only from retry errors | **Out-of-scope defect** (prompt/context gap) | P2 | coordinator | content-draft generation slice | **CLOSED** — fixed by L88 (`541ce5ca`..`dae3f14a`): the compact content-type schema and locale are appended to the generation prompt; test `generate-content-draft.test.ts` covers required fields. ISSUES AIG-01 records the same fix. |
| **D-025** | 2026-12-22 agent trace | run token total / cost ceiling | refused draft attempts charge their tokens | `tokens.add` runs only after `generateDraft` resolves; `AgentGenerationInvalidError` carries no tokens, so the executor's `chargedTokens + pipelineTokens` misses both attempts while `ai_specs` still records them | **Out-of-scope defect** (cost accounting) | P2 | coordinator | agent budget slice | **CLOSED** — fixed by L88 (`541ce5ca`..`dae3f14a`): `AgentGenerationInvalidError` carries attempts+tokens and refused attempts are charged through `refuseAgentGeneration`; executor/content tests cover the ceiling. ISSUES AIG-02 records the same fix. |
| **D-026** | 2026-12-22 route-preview walk | layout write/publish validation | every stored layout is a json-render spec (`root` + `elements`) | `validateLayoutSpec` returned `{ok:true}` when `elements` was missing, so two AI-generated React-like trees (`community-pottery-studio`, `sycamore-yoga-landing`) published and rendered an empty page | **In-scope gap** (write-time spec validation) | P1 | coordinator | fixed | **CLOSED** — validator now requires `root`/`elements` and a root element; both layouts converted and republished (revision 4); `/test` renders |
| **D-027** | 2026-12-24 L87 page-flow walk | `generateContentDraft` / `prepareContentWrite` media+reference validation | a bad ref/media value yields a clean validation problem (or is rejected before any DB call) | the run's content draft died as `invalid_output` with `problems:["Failed query: select \"id\", \"org_id\", \"type\", \"key\", \"version\", …"]`; reproduced by `prepareContentWrite(auth_provider, {icon:"path/to/hero-image.jpg"})` → Postgres `invalid input syntax for type uuid` (the raw drizzle `Failed query` text is returned to the model as a validation problem); a UUID value returns a clean `referenced document … does not exist` | **In-scope defect** (documents ref validation) | P2 | documents/agent owner (next content-draft slice) | validate the ref id shape (UUID) in `checkDocumentRef` and/or map storage errors to a validation problem; test non-UUID media/reference payloads | **CLOSED** — fixed in `bf25d6e0`: `checkDocumentRef` UUID-shape guard before the store lookup (clean `ValidationError`, no DB call); tests reject non-UUID media+reference with lookup not called; uuid-shaped fixtures. Evidence `walk-evidence-l87-fixes/gates.txt`; live model run with a media field not exercised (page type is text/longText) |
| **D-028** | 2026-12-24 L87 page-flow walk | first apply / first publish from the run page | an action response that fits the edge budget is reported once, and the run page reflects the new state | first **apply** (~10 s: `agent.draft.applied` 20:24:38.7 → `agent.run.drafts.applied` 20:24:48.3) and first **publish** (~10 s; `agent.page.published` 20:31:21.288) surfaced in the browser as `Upstream unavailable` while the server completed; the page stayed "Not applied" / "Draft — not public yet" without a success notice or `View live page` until **Refresh**. A second publish via edge took **502 ms** (200); duplicate retry is 409/already-applied (no duplicate route) | **In-scope UX/operational gap** (edge 10 s origin budget vs slow first agent write; stale after action) | P2 | coordinator + agent/L87 owner | measure the slow first write; consider an edge budget for agent apply/publish (like auth flow) and/or action response handling + auto-refresh after apply/publish so an operator does not retry a completed action | **CLOSED** — fixed in `bf25d6e0`: edge agent-write budget (`AGENT_WRITE_UPSTREAM_TIMEOUT_MS`, default 30 s, 15–60 s) for apply/publish + client reconcile of ambiguous failures, already-applied retries and 409 ownership; browser re-walk run `c954ac03…` apply 7.7 s wall / publish 6.2 s wall, no 503/stale, both drafts Applied → Live; original ~10 s spike not reproduced (root cause un-isolated). Evidence `walk-evidence-l87-fixes/browser-walk.txt` |
| **D-029** | 2026-12-24 L87 page-flow walk | fresh `seed:demo` tenant content types vs the page flow | a fresh demo can walk the full layout + content draft → page publish flow | `document_types` seeds only `auth_provider`, `editor_prefs`, `notification_email` (no generic `page` type); `site_builder`'s `generateContentDraft` picked a media-bearing unrelated type (only `auth_provider` has `media` — inferred) and failed (D-027), so the Saffron run proposed only a layout and the page published `contentRef:null` | **Walk coverage / seed gap** (pre-existing seed shape; content draft optional by design) | P2 | coordinator / seeding + L87 follow-up | seed a `page` content type for the demo (or state the fresh-demo page flow is layout-only) and re-walk the content half | **CLOSED** — fixed in `bf25d6e0` + `e0a0794c`: built-in Page type stays removed (`a8df0f02`); `site_builder` no longer forces/primes `page` (registered page-fitting type; layout-only + reason when none fits); `generateContentDraft` refuses unregistered types. Fresh-demo run `ad74c811…` layout-only with reason; tenant-registered `page` run `c954ac03…` / direct `d1b842e5…` content draft page/en-US → `contentRef:"page:…"`, content published. Evidence `walk-evidence-l87-fixes/` |
| **D-030** | 2026-12-24 L87 page-flow walk | run page Page card after publish | live page card copy matches its state | the static sentence "This page is private until you publish it." remained above `Live` / `Layout Applied` / `View live page` after the page was published | **In-scope polish defect** (panel copy) | P3 | agent panel / L87 follow-up | make the page-card description state-aware in the panel label/spec | **CLOSED** — fixed in `bf25d6e0`: `pageLiveDescription` prop + conditional page-card description; `seed:admin-registry` republished `admin_agents_run` rev 4; live card shows "This page is published and visible at its address." and not the private sentence. Evidence `walk-evidence-l87-fixes/browser-walk.txt` |
| **D-031** | 2026-12-25 B1 W5b legacy org create | `ensureEvalAccount` reuse on a reused/legacy org | an existing eval machine account is reused | lookup filtered on a non-existent `aggregate` field; management v1 returns `machine`; re-run POSTed `/users/machine` → 409 → `eval_account` failed and the run stayed `failed` | **In-scope defect** (L89 idempotency) | P2 | B1 coordinator | fixed | **CLOSED** — `d07e5c19` uses `machine`; `zitadel.test.ts` 47 tests; W5b re-create reached `ready` |
| **D-036** | 2026-12-25 Create with AI walk (originally recorded as D-032 before the B1 W2 row took that id) | agent review queue, run workspace, run-history reviewer | people are shown by name/email | raw `requestedBy` / `record.actorId` ids render (`AgentReviewQueue.tsx:100`, `AgentRunWorkspace.tsx:633-635`, `task-columns.tsx:19-24`) | **Out-of-scope defect** (identity presentation) | P2 | coordinator | next review-surfaces identity slice: project resolved displayName/email on `requestedBy` and reviewer ids, render with neutral copy never raw id | **CLOSED** — `e3cf4e11` projected actor objects with the roster email gate; strict follow-up `0fcf8e1c` removed legacy audit `actorId`/`onBehalfOf`/optional actor and routes `decidedBy`, draft audits, kill-switch `updatedBy` and notification requester through the shared projection with neutral copy. Gates: focused 18/209, broader 143/1207, live-verification checklist `docs/2026-12-25/LIVE-VERIFY-AGENT-ACTORS.md` (owner-run) |
| **D-032** | 2026-12-25 B1 W2 signup owner | one-time first-admin bootstrap password vs ZITADEL complexity | bootstrap create cannot fail on a password draw | bare base64url can lack a symbol ZITADEL accepts → 400 `Password must contain symbol` (hit on W2; signup invite failed) | **In-scope defect** (L89) | P2 | B1 coordinator | fixed | **CLOSED** — `01331151` appends `Aa1!`; default-password test asserts upper/lower/digit/symbol/one-time; W2 owner ACTIVE + mail |
| **D-033** | 2026-12-25 B1 W5b repair apply | project-owning tenant (`yogastore`) in repair scope | repair completes without failing on a tenant that needs no grant | demo tenant owns `ZITADEL_PROJECT_ID`; `ensureProjectGrant` POST answered 400 `Project Grant is invalid` → apply exit 1 | **In-scope defect** (L91 scope) | P2 | B1 coordinator | fixed | **CLOSED** — `a4b260d4` reads project owner and reports owner tenant grant-complete (no read/write/truth-up); `repair.test.ts` 30; second apply exit 0 |
| **D-034** | 2026-12-25 B1 W3 Team invite | fresh platform-provisioned tenant welcome notification | welcome notification unchanged (delivered) alongside set-password mail | fresh tenant has no published `welcome` `notification_email` template (`seed:demo` seeds templates for the demo tenant only), so `notifications.notify` throws NotFound and `inviteTeamUser` warns; only set-password is queued. Pre-existing; L90 kept the call unchanged | **Out-of-scope / pre-existing boundary** (notification template provisioning) | P3 | coordinator | seed notification_email templates during tenant provisioning or make welcome-template presence explicit | **CLOSED** — L102 (`a94d4120`, tag `l102-merged`): shared `@noname/notification-defaults`, `notification_templates` provisioning step, idempotent ensurer with org lock bound to tx, repair route/action, typed invite warnings surfaced in UI, ordered live loader. Live fresh signup `walk-d034-2472911` reached `ready` with step done and a published `welcome` row in `notification_email`; real-DB integration 2/2. Residuals: tenant-editor live race, synchronous large-estate repair, closed signup step vocabulary. |
| **D-035** | 2026-12-25 B1 merge | shared main worktree git index | a B1 docs commit contains only B1 files | `be7cd542` swept 5 staged L92 renames (shared index); main briefly inconsistent until L92 `cb22631c`; B1 fix `91fbdbaf` kept L92's staged renames uncommitted via `--only` | **Process/tooling** (shared worktree) | P2 | coordinator | always `git add <own files>` + `git commit --only <own paths>` in the shared worktree | **CLOSED** — L92 completed renames; rule applied for all later B1 commits |
| **D-043** | 2026-12-25 combined walk B5.5 | AI & LLM API keys: Fetch models / `POST .../providers/:id/models:preview` | an invalid draft key produces a typed failure and no preview | `sk-invalid-walk` and `sk-this-is-definitely-not-a-real-key-1234567890` both returned **200 ok:true, 490 models**; UI said "Connection test passed — 490 models in 2246 ms." OpenRouter's `/api/v1/models` is public (200 with no/invalid bearer), so the preview proves only the model list, not the key | **In-scope verification gap** (credential validation semantics) | P2 | coordinator / AI settings | next LLM credential-validation pass: validate via an authenticated endpoint or label discovery as model-list-only and never "Connection test passed" | **CLOSED** — L96 (`af8eeb57`, tag `l96-merged`): provider verification profiles (OpenRouter authenticated `/api/v1/key`; auth-gated models for OpenAI/Anthropic; `none` reports `credentialVerified:false`), typed `LLM_CREDENTIAL_REJECTED`, truthful UI; live invalid-key preview returned **400 `LLM_CREDENTIAL_REJECTED`** and stored-key test returned `credentialVerified:true`, `authenticated-endpoint`. |
| **D-044** | 2026-12-25 combined walk B7.2 | AI & LLM: Refresh models / Models table | refresh returns the fetched/marked-unavailable notice and the table reflects it | `POST .../credentials/:id/models:refresh` returned **503 `origin_timeout` / "Upstream unavailable" at 10053 ms**; retry returned 503 at 10 s; UI showed the error and no notice. Server completed the import: 458 fetched + 2 manual org models, global 462, allowlist still 2 | **Operational/UX** (edge origin budget vs slow full-catalogue import; no client reconcile) | P2 | coordinator / edge + LLM | give model refresh a longer/async budget and reconcile an ambiguous failure; record the completed state | **CLOSED** — L96 (`af8eeb57`): durable BullMQ refresh + attempt GET/202, per-credential coalescing, atomic single-statement apply (real-Postgres test), probe edge budget, client reconcile/poll; live refresh POST returned **202 in 475 ms**, GET reached **succeeded (461 fetched, 0 unavailable)** with no 503. Residuals: concurrent terminal-replace race; domain tests import composition root. |
| **D-045** | 2026-12-25 combined walk C5 | `/admin/settings/agents/policy` kill switches | the switch row displays the acting admin in the updated/changed column; API already returns the actor object | Agent switch table renders `ZITADEL Admin 12/25/2026, 9:37:59 PM` under a column labelled **Changed** (not "Updated"); the **tenant switch card** shows state/reason/timestamp only and omits the actor | **UI identity/copy gap** | P3 | coordinator / agents UI | include `updatedBy` in the tenant-switch card; align the checklist/column label | **CLOSED** — L98 (`ac6dd9f7`, tag `l98-merged`): shared `AuditStamp` + actor in the tenant card + "Updated" vocabulary with seed migration; live tenant switch showed **"ZITADEL Admin · 12/26/2026, 5:49:58 AM"** after enabling (then cleared); `admin_agents_policy` re-seeded rev 4. |
| **D-046** | 2026-12-25 combined walk A3 | folder-only marketing editor: `/admin/layout/home` + `/?edit=true` | editor loads without a folder/403 error and edit/save works | Allows edit/save (UI PUT **200**, API PUT **200**), but `/admin/layout/home` shows "Folders could not be loaded." because `GET /api/auth/yogastore/scope/collections?limit=25` is **403**; the storefront editor also gets 403 on `audiences/definitions`, `documents/snapshots?limit=200`, `collab/layout/ticket` and document-ops and shows "DocHandle is not ready" | **Degraded UX / permission surface** (ancillary features) | P3 | coordinator / Access + editor | hide or gracefully degrade scope/audience/snapshot/collab controls for folder-only editors | **CLOSED** — L98 (`ac6dd9f7`): folder picker permission-gated/read-only, audience/snapshot/collab gates, collab terminal 4000/4403 + attempt guards; live marketing `/admin/layout/home` shows **"Your role can keep this folder but cannot browse the folder list."** with no folder error; storefront editor shows the truthful audience/changeset lock copy and no "DocHandle is not ready"; save works. |
| **D-047** | 2026-12-25 combined walk A3 | `/admin/layout/home` Save draft | the displayed status matches the server row | Save draft returns `PUT` **200** with server `status:"published"` and the admin sees the change, but the page sets its local label to `Status: draft` / "Layout saved as draft."; reload returns to published | **UI state/copy drift** | P3 | client / layout owner | set the status from the server response or label the action truthfully | **CLOSED** — L98 (`ac6dd9f7`): layout actions return the saved DTO, admin/editor status comes from the server, neutral copy; live `/admin/layout/home` showed **`Status: published`**, **"Save changes"**, and **"Layout saved."** after save. |
| **D-048** | 2026-12-26 open-discoveries live walk | agent token mint (`POST /api/agents/registry/:id/token`) on the dev stack | a freshly registered agent can mint its delegated token | `401 Agent token exchange rejected` / `invalid_client` for a new agent owned by the demo admin; no D-019 route code changed; the agent registration itself succeeded | **Environment / identity setup** | P2 | coordinator / owner | re-provision the ZITADEL agent client credentials (`init:zitadel` / agent client) and retry the agent token + draft walk | **OPEN** — blocked the live D-019 agent-token check; D-019 authority is covered by tests/code review. |

## Verification pass — 2026-12-25 (`a4be4ce5`)

Owner request: confirm this ledger still exists, re-check every OPEN row against HEAD, mark what is actually fixed,
fix what could be fixed in this pass, and report the rest.

- **Ledger:** still `docs/progress/discoveries.md`; no move was needed — the operating contract §6b cites this path.
- **Re-checked against HEAD `93d4976a`:** D-004, D-005, D-007, D-008, D-009, D-010, D-014, D-015, D-017, D-018, D-019,
  D-020, D-021, D-022, D-023, D-024, D-025, D-034. D-039–D-042 added by the concurrent L94 doc commit are untouched.
- **Fixed in this pass (`a4be4ce5`):** D-010 (workflow `send.params.userId` honoured), D-014 (forms `PUT` requires
  `baseHash` and the editor sends the digest it opened), D-018 (workflow run panel names and opens the parked child
  run), D-020 (docs cited path repointed).
- **Already fixed; stale rows closed on code/commit evidence:** D-008 (`756bf57b`, `aa335634`), D-023/D-024/D-025
  (L88 `541ce5ca`..`dae3f14a`).
- **Still open:** D-004, D-005 (**P1 cross-tenant**), D-007, D-009, D-015 (partial: DOM tests exist, `happy-dom`
  undeclared, `FormsAdmin` render/click test owed), D-017 (590 `error TS` in `typecheck:test`), D-019, D-021
  (residuals), D-022 (membership summary), D-034.
- **Checks run by this pass:** focused vitest for the changed forms/workflow/client files (140 + 126 tests green across
  the two runs); `pnpm -r typecheck` **exit 0**; `pnpm check:contracts` **exit 0**; `pnpm docs:check` **exit 0** (60
  pages, 0 errors); biome check clean on all changed files. **Not run in this pass:** full `pnpm verify` and a live
  browser walk.

## D-001 — demo admin loses the orders panel

**Evidence (read, not inferred):**

- session `GET /api/auth/yogastore/session` for the signed-in demo admin: `teamRole: "admin"`,
  `roles: ["admin"]`, permissions do **not** include `commerce:orders_view`.
- the seed expects `admin` **+** `commerce:operator`:
  `DEMO_ADMIN_ROLE_KEYS = ["admin", COMMERCE_ROLE_KEYS.OPERATOR]` (`packages/seeding/src/profiles/platform/demo-users.ts:144`),
  granted by `ensureDemoAdminRole` (`.../platform/index.ts:96`) when `ZITADEL_PROJECT_ID` is set — it **is** set in
  `.env`.
- the orders panel/nav is classified by the commerce vertical key `commerce:orders_view`
  (`packages/verticals/src/commerce/capabilities.ts:64,90,135`), and a platform role cannot hold a vertical key by
  construction (`packages/auth/src/permissions.test.ts` — "a platform role cannot hold a vertical key").

**Root cause.** The demo ZITADEL user holds only `admin`; the vertical grant has not been applied to the running
tenant (the seed was last run before the VER-03 role split). The seed's grant is best-effort: it warns and
returns when the project id or user is missing, and nothing verifies the *resulting* role set, so `seed:demo` can
"succeed" while the demo admin is locked out of a panel the product requires.

**Action.**

1. ~~**Remediate now:**~~ **done** — the ZITADEL project lacked the vertical role keys (`Role.NotFound`), so the
   demo admin's grant could never apply. Added `commerce:viewer`/`commerce:operator` to the project, granted
   `["admin","commerce:operator"]`; a fresh login now carries both role keys and the session permissions include
   `commerce:orders_view`.
2. **Seed post-condition (G-001):** still open as a follow-up — the seed/init should verify the demo admin's
   project roles after the grant and fail loudly when a required key is missing, with a test for the check.
3. **Assertion propagation (the remaining root cause): done and merged** (`e270ae43`, tag `d001c-merged`). The edge
   now carries declared vertical role keys (`verticalRoleKeysFromJwt`), one `ALL_VERTICAL_MANIFESTS` list is shared
   by edge/origin/eval, and the `app.ts` registration is tested through the entry point. Edge restarted;
   `GET /api/edge/schema?template=admin_orders` → `dropped: []`, `OrdersAdmin` present; **regression 6/6**; the live
   DSH walk renders the Orders nav and panel; full suite on main **617 files / 2984 tests passed**.

**Why it looked like a code defect.** The panel's guard is correct; it projected the surface away because the JWT
did not carry the key. The defect is in the demo's data/role provisioning, not in the projection.

## D-021 — L57 lifecycle residuals (P2; owner coordinator/L59)

Dual review closed the P1s (cross-replica advisory lock, human audit labels, false-success MFA reset); these
residuals are recorded with an owner and target rather than left in lane prose.

- **Audit after the write is not atomic.** A ZITADEL action can succeed and the evidence append fail (5xx); a retry
  now hits the 409 state guard with no row. Owner: coordinator, target: audit outbox or an observed-state row
  before L60 closes.
- **Audit order can invert** against state order because the row is written after the org lock is released. Owner:
  coordinator/L59 if the drawer renders an ordered timeline; target: pass `occurredAt` captured inside the lock.
- **The cross-replica proof is DB-gated and skipped by default.** Owner: coordinator, target: run
  `composition.lock.integration.test.ts` with `DATABASE_URL` in the gate (it passed alone and in parallel on
  review); a future key/scope regression must not stay green by skipping.
- **`before.mfaEnrolled` can be false on a failed factors read** (the roster read still swallows). Owner: L57
  follow-up, target: omit or null the field when unknown.
- **LOCKED/SUSPENDED targets** pass the exact-match state guards and become a provider 503; there is no unlock
  surface. Owner: L59 drawer + L57 follow-up, target: allow-list guards and a typed 409 naming the state.
- **`resetMfa` depends on ZITADEL answering 404 for "no factor".** Owner: coordinator walk, target: add
  "reset MFA with no factor → 200 `removed:false` + audit" to `W-ADMIN-LIFECYCLE`.
- **The lock holds one pool connection across IdP calls**; password-reset additionally acquires tenant settings
  from the same pool on a cold cache. Owner: coordinator, target: dedicated lock pool or move password-reset out
  of the lock if saturation is measured.
- **Bootstrap audit defaulting is code-proven only.** Owner: coordinator, target: composition-level test when the
  harness exists.
- **Session identity fields stay optional** until L59 tightens them and updates the two client fixtures (plan
  updated; L59 owns the contract edit).

## D-002 — lane-worktree typecheck false positives

L3 reported `pnpm -r typecheck` red on `main` from `packages/client` (missing `data/folder-tree`, missing
`browser-sdk` `dist`). Checked on `main` at `5a656f9f`: the file exists, `pnpm -r typecheck` is **green**.

Cause: a worktree is a fresh checkout — gitignored build artefacts (`packages/browser-sdk/dist`) are absent, and
any stale error from before a reset can be misread as a main defect.

**Rule (recorded):** a lane that needs a generated artefact builds it in its worktree
(`pnpm --filter @noname/browser-sdk build`) or reports it as environment; the coordinator verifies every
"pre-existing on main" claim on `main` before acting on it. Class **environment/tooling**, P2, closed.

## D-038 — access scope authorization check paths still use unscoped ids (P1, pre-existing)

Found while validating L93 Access: collection-team bind/read, team membership, and the content/agent
permission checks use different Keto id shapes. The check paths (`kernel/auth/document-edit.ts`,
`auth/http/deny-unless-document-access.ts`, `agent/scope.ts`, `agent/registry-service.ts`,
`collab/{layout,richtext}-access.ts`) pass bare Collection slugs and Document UUIDs, while the scoped
namespace contract requires `orgId:id`. A binding can be written and listed yet still deny the
non-admin editor. Owner: coordinator; target: next auth-scope lane, with a real Keto allow/deny test.
**CLOSED — fixed in `2cd7df31` (L95, tag `l95-merged`).** Every Collection/Document check path now carries
`orgId` and scopes the object id; the Keto adapter rejects unscoped check objects and unscoped
Collection/Team subjects; agent registry grants, Collection parent subjects and seeded Document tuples
are scoped. Dual review PASS (final delta `e65c184d`); `pnpm -r build` and `pnpm check:surface` exit 0;
`pnpm verify` passed 1136/1137 test files (one load timeout in `platform.test.ts`, passing 11/11 alone).
The live allow/deny walk is owed in `docs/2026-12-25/LIVE-VERIFY-AFTER-L95-MERGE.md` (Walk A).

## D-037 — colon-bearing slugs escape the org-scoped Keto namespace (P0, pre-existing)

`scopedId(orgId, id)` treats any id containing `:` as already scoped
(`auth/scope/helpers.ts`); `normalizeCollectionSlug` accepts any nonempty string and the create
contracts take `z.string()` (`contracts/src/scope.ts`). A tenant manager can create a slug such as
`other-org:marketing` and address another org's Keto object/subject, violating the SRV-ID-02
tenant-isolation invariant. Owner: coordinator; target: next auth-scope lane (reject colon-bearing
slugs at both creation and scoped-id boundaries, add two-org tenant test). **OPEN — P0, blocks
advertising content-access write as safe.**
**CLOSED — fixed in `2cd7df31`.** `scopedId` now lives in `kernel/auth/scoped-id.ts`, accepts only the
current org's prefix and rejects any other colon-bearing id; `slugOrThrow` rejects `:` in tenant slugs;
the Keto adapter refuses unscoped Collection/Team subjects. Two-org and slug-boundary tests are in
`tenant-isolation.test.ts`, `authorization-service.test.ts` and `authorization.test.ts`. The colon-slug
negative API check is part of Walk A in the combined checklist.

## D-039 — preview-selected LLM models import through the manual model path (P2)

L94's Add-key flow imports each selected fetched model with the existing `addLlmModel` action before
creating the credential. This is fail-safe (no unrestricted credential can persist on a failed import)
but each row is `source: "manual"` and N selected models require N sequential adds; a batch
fetched-source import endpoint is not implemented. Owner: coordinator; target: next model-catalogue
lane (batch import recording fetched source, refresh retirement, and failure ordering). **OPEN** —
non-blocking; live Walk B records the rows as **Manual**.

## D-040 — AI & LLM console copy remains English in fr-CA (P3)

L94 translated the Integrations panel/tab copy and moved Agents routes to section `IA`, but the new
`admin_ai` panel labels (AI tabs, providers, keys, models, policy, usage, picker controls) are not in
the fr-CA pack and fall back to English. Owner: coordinator; target: next admin-language pack pass
(add `admin_panel.admin_ai` vocabulary and the AI tab/picker labels). **OPEN** — non-blocking.

## D-041 — tenant edit/policy/member pickers still list unavailable catalogue rows (P2)

L94 excludes unavailable catalogue rows from the Add-key picker (and preview collisions), but the key
edit picker and org/member policy allowlists still use the catalogue choices without that filter. The
tenant Models table is paged/searchable/filterable (25/page); the pickers remain paged/searchable
(20/page). Owner: coordinator; target: next model-picker pass; if seen in the combined Walk B, record
it against this entry rather than blocking the walk. **OPEN** — non-blocking.

## D-042 — platform LLM console Models table remains unbounded (P2, documented exemption)

L94 paged, searched and provider-filtered the tenant Models table and pickers, but deliberately left
the platform console's Models table unbounded (decision exemption). Owner: coordinator; target:
platform console pass (apply the shared pager/search/filter). **OPEN** — non-blocking; not a Walk B
failure.

## D-043 — Fetch models reports success for an invalid key (P2)

Found live in the combined walk: `POST /api/integrations/yogastore/llm/providers/:id/models:preview`
with a draft key is only a model-list read. On OpenRouter the model list is public: both
`sk-invalid-walk` and `sk-this-is-definitely-not-a-real-key-1234567890` returned **200 ok:true** with
**490 models**, and the UI displayed "Connection test passed — 490 models in 2246 ms." The real `.env`
key returned 460 models at 604 ms. This is not a replayable credential check, and the UI copy claims a
connection test that did not happen. Owner: coordinator / AI settings; target: validate a draft key
through an authenticated request (or label the action as a read-only model-list fetch and never
"Connection test passed"). **OPEN** — P2; Walk B5.5 acceptance not met. Evidence
`docs/2026-12-25/walk-evidence/walk-b-models.json`; direct `GET https://openrouter.ai/api/v1/models`
also returns 200 with no auth or an invalid bearer.

## D-044 — Refresh models returns edge 503 while the server completes the import (P2)

Clicking **Refresh models** on the Walk OpenRouter key returned **503** with
`{"code":"origin_timeout","error":"Upstream unavailable"}` after **10053 ms**; a retry returned the
same at ~10 s. The UI showed the error and no fetched/marked-unavailable notice. The server did
complete the full-catalogue import: 458 fetched + 2 manual models for the org provider (462 total with
the two platform rows), and the key allowlist stayed the two selected IDs. The first import exceeds
the edge origin budget and the client does not reconcile the completed slow write. Owner:
coordinator / edge + LLM; target: give model refresh an adequate/async budget and reconcile ambiguous
completion; record the applied state. **OPEN** — P2; Walk B7.2 acceptance not met. Evidence
`walk-b-tables.json` (503) and `walk-b-tables-after.json` (imported state).

## D-045 — Tenant kill-switch card omits the acting admin (P3)

The kill-switch API returns `updatedBy` as an actor object on GET and PUT, and a temporary agent-switch
row renders `ZITADEL Admin 12/25/2026, 9:37:59 PM` in the **Kill switches** table (column label is
**Changed**, not "Updated"). The separate tenant-switch card renders state, reason and timestamp but
not the actor. Owner: coordinator / agents UI; target: include `updatedBy` in the tenant card and align
the checklist/column wording. **OPEN** — P3, non-blocking, no raw id leak. Evidence
`walk-c-agent-actors.json` and `walk-c-agent-switch-extra.json`.

## D-046 — Folder-only layout editor gets ancillary 403s and a folder-load error (P3)

The marketing user can load `/admin/layout/home` and save (UI PUT **200**, API PUT **200**), and gets
**403** on an outside-folder layout as required. However `/admin/layout/home` shows "Folders could
not be loaded." because `GET /api/auth/yogastore/scope/collections?limit=25` is 403, and the
storefront editor also gets 403 on `audiences/definitions`, `documents/snapshots?limit=200`,
`collab/layout/ticket` and document-ops and shows "DocHandle is not ready". Owner: coordinator /
Access + editor; target: hide or gracefully degrade those controls for folder-only editors. **OPEN**
— P3, non-blocking; save path verified. Evidence `walk-a-access.json`.

## D-047 — Layout Save draft displays status draft while the server row stays published (P3)

For a folder-only marketing save, `PUT /api/documents/layout/:id` returned 200 with server
`status:"published"` and the admin saw the changed spec, but the admin Layout page set its local
label to `Status: draft` and "Layout saved as draft."; reload showed published again. Owner: client /
layout; target: set the displayed status from the server response or label the action truthfully.
**OPEN** — P3, non-blocking. Evidence `walk-a-access.json` (`marketing.uiSave`).

## L165 accepted residuals — 2026-12-30

Found by the L165 dual review @ `69b349cb` (Spec and Standards/Architecture), accepted by the lead
fix round and recorded here under R1. The coordinator's candidate **D-048** (session-filtered trace
aggregate undercount) and **D-058** (unknown session returned an empty page instead of 404) were
fixed in the L165 fix round, so they have no open row. D-048 is already used by the earlier
2026-12-26 agent-token row; no existing row was edited. The remaining rows keep the candidate
numbers assigned by the coordinator. Every row below is **OPEN**.

## D-049 — `hasRecording` is window-agnostic and expired replay chunks are still attempted (P2)

**Found:** L165 dual review (Spec) @ `69b349cb`.
**Seen:** `packages/server/src/domains/observability/read-service.ts` — `hasRecording`/replay
metadata read any stored replay-chunk row for the session across all time, not the selected
window; the replay payload lists expired chunks and `ReplayPlayer` still attempts them, reporting
missing/partial at playback.
**Class:** Review residual / coverage.
**Sev:** P2.
**Owner:** coordinator / analytics + replay.
**Target:** observability phase 2 follow-up slice (window-accurate recording availability; filter
or mark expired chunks so playback never requests them).
**Status:** OPEN — non-blocking.

## D-050 — Outbound HTTP client spans are lost after `HttpInstrumentation` was removed (P2)

**Found:** L165 dual review (Standards) @ `69b349cb`, inherited from L164.
**Seen:** `packages/server/src/kernel/http/http-tracing.ts` — the Hono boundary owns the SERVER span
without module-load instrumentation; no HTTP client instrumentation remains, so outgoing
server/worker HTTP calls produce no client spans in Requests.
**Class:** Review residual / coverage.
**Sev:** P2.
**Owner:** coordinator / tracing.
**Target:** tracing hardening slice (capture outbound client spans with sanitized attributes and
propagated W3C context).
**Status:** OPEN — non-blocking.

## D-051 — Browser action context is lifetime-scoped, not lineage-exact (P2)

**Found:** L165 dual review (Standards) @ `69b349cb`, inherited from L164.
**Seen:** `packages/browser-sdk/src/modules/trace.ts` — `runAction`/`runBackground` use a scope
stack (push/pop for the function lifetime), so nested or concurrent work inherits whichever scope
is current rather than an async-local parent span; fetch/action parentage can be approximate.
**Class:** Review residual / coverage.
**Sev:** P2.
**Owner:** coordinator / browser SDK.
**Target:** tracing hardening slice (async-context span lineage with explicit parent spans).
**Status:** OPEN — non-blocking.

## D-052 — SpanStore evicts at 5,000 trace identities and first non-empty `request.id` wins (P2)

**Found:** L165 dual review (Standards) @ `69b349cb`, inherited from L164.
**Seen:** `packages/server/src/platform/tracing/observability-spans.ts` — `MAX_TRACE_IDENTITIES =
5000` evicts the oldest trace identity (later spans of an evicted active trace lose propagated
identity), and `fillMissingIdentity` keeps the first non-empty session/request id for a trace, so a
later authoritative `request.id` cannot replace it.
**Class:** Review residual / coverage.
**Sev:** P2.
**Owner:** coordinator / tracing.
**Target:** tracing hardening slice (eviction policy with active-trace protection; explicit
identity precedence/refresh rules).
**Status:** OPEN — non-blocking.

## D-053 — Unused editor agent-failure trace labels and schema props remain (P3)

**Found:** L165 dual review (Standards) @ `69b349cb`.
**Seen:** `packages/catalog/src/editor-components.ts` and
`packages/layout-defaults/src/labels.ts` still declare `agentFailureTraceLabel` and
`agentFailureOpenTraceLabel`, but the L165 trace-link removal deleted their only renderer
(`trace-url.ts` and the diagnostics link); no surviving component reads them.
**Class:** Review residual / docs.
**Sev:** P3.
**Owner:** coordinator / editor.
**Target:** editor-catalog cleanup slice (remove the dead label props from catalogue schema,
seeds and the language pack in one change).
**Status:** OPEN — non-blocking.

## D-054 — Conflicting trace identity drops later spans of the first tenant too (P2)

**Found:** L165 dual review (Standards) @ `69b349cb`, inherited from L164.
**Seen:** `packages/server/src/platform/tracing/observability-spans.ts` — once
`identityConflicts` marks a trace `conflicted` (different org or known user for the same
client-supplied trace id), `applyIdentitySource` ignores all later identity input and `onEnd`
drops every later span. Fail-closed is deliberate (never cross-tenant attribution), but the
original tenant loses the rest of its own trace, not only the conflicting claimant's spans.
**Class:** Review residual / security (fail-closed coverage loss).
**Sev:** P2.
**Owner:** coordinator / tracing.
**Target:** tracing hardening slice (freeze per-span verified identity; reject only the conflicting
claimant's spans while preserving the first tenant's).
**Status:** OPEN — non-blocking.

## D-055 — Sessions `q` has no directory display-name search (P2)

**Found:** L165 dual review (Spec) @ `69b349cb`.
**Seen:** `packages/server/src/domains/observability/read-service.ts` — `q` matches the session
UUID, verified user id, or an email resolved server-side; it deliberately does not resolve
directory display names, so searching a person by name finds no sessions.
**Class:** Review residual / coverage.
**Sev:** P2.
**Owner:** coordinator / analytics.
**Target:** observability phase 2 follow-up slice (documented directory-name search or explicit
product decision not to support it).
**Status:** OPEN — non-blocking.

## D-056 — No slow-request policy (duration/outcome filters only) (P2)

**Found:** L165 dual review (Spec) @ `69b349cb`.
**Seen:** `packages/server/src/domains/observability` Requests filters and
`packages/client/src/admin/components/requests/RequestsAdmin.tsx` — only duration bounds and
outcome are offered; no owner threshold exists for a "slow" label or filter, so the UI invents
none.
**Class:** Review residual / product decision.
**Sev:** P2.
**Owner:** owner / coordinator / analytics.
**Target:** product decision slice (owner-defined slow threshold, then a server-side policy and
consistent labelling).
**Status:** OPEN — non-blocking; current UI stays truthful.

## D-057 — `analytics_events` MergeTree session counts may overcount retried writes (P2)

**Found:** L165 dual review (Spec) @ `69b349cb`.
**Seen:** `packages/server/src/domains/observability/adapters/clickhouse-read.ts` — timeline
product events are deduplicated by `event_id`, but session `eventCount`/`pageCount`/`errorCount`
count stored rows from the MergeTree table (it has no `FINAL`); a retried analytics write could
inflate those totals even though timeline entries stay deduplicated. Legacy `frontend.error` is
now excluded from `eventCount`/`pageCount` to match timeline product events.
**Class:** Review residual / coverage.
**Sev:** P2.
**Owner:** coordinator / analytics.
**Target:** analytics dedup slice (idempotent analytics storage or read-side dedup by event id
for session counts, with a matching schema/migration and test).
**Status:** OPEN — non-blocking.

## D-059 — `stripOrgFromPublicJsonBody` leaves bare top-level arrays untouched (P2)

**Found:** L165 dual review (Standards) @ `69b349cb`, inherited from L164.
**Seen:** `packages/workers/src/routes/strip-public-org.ts` — parsed top-level arrays return the
original body text unchanged, so a public ingest body shaped as a bare `[...]` array could carry
client-supplied `orgId`/`userId` through the edge; object bodies have those fields removed.
**Class:** Review residual / security.
**Sev:** P2.
**Owner:** coordinator / edge.
**Target:** edge sanitizer slice (scrub every array element or reject array envelopes at public
ingest routes, with tests for both).
**Status:** OPEN — non-blocking; current public SDK envelopes are objects.

## D-060 — Logout revocation failure clears cookies but reports `revoked:false` (P3)

**Found:** L173 docs close-out / L171 review residual @ `b64e1beb`.
**Seen:** `packages/workers/src/session.ts:516-533` — logout always clears `__Host-nn_session` (+ numbered
chunks) and `__Host-nn_csrf` with `Max-Age=0` and answers HTTP 200; when ZITADEL `/oauth/v2/revoke` fails or
the client/issuer is unconfigured, the body is `{ data: { revoked: false }, detail? }`. The browser cookies are
gone, but a copied cookie remains usable until access expiry/revocation (ADR accepted residual). The client
`postServerLogout` (`packages/client/src/auth/session-refresh.ts:32-48`) only checks HTTP `ok` and clears local
state, so `revoked:false` is not surfaced to the user.
**Class:** Review residual / auth (revocation).
**Sev:** P3.
**Owner:** auth / edge.
**Target:** next auth hardening (surface `revoked:false` to the caller; revisit a server-side session
store/denylist if stronger revocation is required).
**Status:** OPEN — non-blocking; recorded residual, never a pass for revocation.

## D-061 — `extensionFetch` has no invalid-session hook; a dead refresh token surfaces 401 in extension paths (P3)

**Found:** L173 docs close-out / L171 review residual @ `b64e1beb`.
**Seen:** `packages/extensions/src/shared/fetch.ts:36-40` calls `fetchWithSessionRecovery` with `refreshPath`,
`fetchImpl` and `origin` only — no `onInvalid`. On an explicit 401 `session_refresh_failed` (or a retried 401)
the shared helper returns the 401 without logging out or redirecting
(`packages/auth/src/session/recovery.ts:173-196`), so cart/orders extension calls can surface a 401 until a
client API call (which passes `clientSessionRecoveryOptions()` with the default `onInvalid`) logs out and
redirects. Client forms (`packages/client/src/core/forms-api.ts:77-85,166-177`) do pass
`clientSessionRecoveryOptions()`, which supplies the default `onInvalid`
(`packages/client/src/auth/session-refresh.ts:16-30`), so at this SHA the gap is the extension transport only.
**Class:** Review residual / client + extensions.
**Sev:** P3.
**Owner:** extensions / client.
**Target:** next extensions session-recovery slice (let `extensionFetch` accept the invalid-session callback so
cart/orders trigger the client terminate/logout-and-redirect flow).
**Status:** OPEN — non-blocking.

## D-062 — Shared-host session window applies admin 12h idle / 7d absolute to storefront (P3)

**Found:** L173 docs close-out / L171 decision @ `b64e1beb`.
**Seen:** `packages/auth/src/session/policy.ts:10-21` — `DEFAULT_SESSION_IDLE_SECONDS = 12 * 60 * 60` and
`DEFAULT_SESSION_ABSOLUTE_SECONDS = 7 * 24 * 60 * 60`, documented as applied to every session on the shared
host until host/origin separation. Storefront 7d idle / 30d absolute is not implemented. A deployment may tune
`SESSION_IDLE_SECONDS` / `SESSION_ABSOLUTE_SECONDS` on the auth origin, but that also changes admin sessions on
the shared host.
**Class:** Deferred policy / owner product decision.
**Sev:** P3.
**Owner:** owner/product + auth.
**Target:** after host/origin separation (separate admin and storefront cookie policies) or an explicit owner
decision / env override for the shared window.
**Status:** OPEN — non-blocking; deferred until host split.

## D-063 — Public OIDC `USER_AGENT` / `NONE` client retained; refresh/revoke use public `client_id` (P3)

**Found:** L173 docs close-out / L171 owner brief @ `b64e1beb`.
**Seen:** `scripts/init/zitadel-oidc.ts:274-278,309-311` creates/updates a public
`OIDC_APPLICATION_TYPE_USER_AGENT` app with auth method `OIDC_AUTH_METHOD_TYPE_NONE` and grant types
authorization-code + refresh-token. Edge refresh (`packages/workers/src/session.ts:94-104`) and revoke
(`packages/workers/src/session.ts:284-294`) send the public `client_id` only — no server-only client secret.
The owner brief kept the public client for this update; the weaker posture is accepted.
**Class:** Accepted security posture / owner decision.
**Sev:** P3.
**Owner:** owner + auth.
**Target:** confidential-client hardening (server-only secret; convert the ZITADEL app and worker secret
configuration) as a separate owner decision.
**Status:** OPEN — accepted; not a blocker for this update.

## D-064 — Notification SSE open stream survives logout and ticket expiry (P3)

**Found:** L173 docs close-out / ADR accepted residual @ `b64e1beb`.
**Seen:** the notifications stream is ticket-only: the edge marks `/api/notifications/stream` (and collab WS)
ticket-only and never injects a cookie-derived or raw Bearer there (`packages/workers/src/routes/proxy.ts:263-266`);
the stream ticket is validated at connect only, so an already-open connection stays open after logout, ticket
expiry or cookie-key rotation. Collab WebSocket closes when its ticket expires. No revalidation/close was added.
**Class:** Accepted residual / notifications + auth.
**Sev:** P3.
**Owner:** notifications / auth.
**Target:** next notifications/auth hardening slice (revalidate/close open streams on logout, ticket expiry or
cookie-key rotation) or owner sign-off to keep the accepted residual.
**Status:** OPEN — non-blocking; accepted ADR residual.

## D-065 — Stateless no-store residual set: multi-replica refresh race, no active-session list/logout-all/per-device revocation, copied cookie valid until expiry (P3)

**Found:** L173 docs close-out / ADR accepted residual @ `b64e1beb`.
**Seen:** no server-side session store (no per-login row or Redis record). Browser Web Locks/in-flight recovery
coordinates only within one browser (`packages/auth/src/session/recovery.ts:44,146-159`); the edge refresh
endpoint has no shared lock (`packages/workers/src/session.ts:403-419`), so two edge replicas can refresh the
same rotating refresh token concurrently and one may fail, forcing a re-login. There is no active-session list,
logout-all or per-device kill switch; a copied cookie remains valid until expiry/revocation (logout clears the
browser cookie only; existing access tokens remain valid until their own expiry). The local refresh cap is
`refreshExpiresAt = absoluteExpiresAt` (`packages/auth/src/session/policy.ts:37-44`); a rejected refresh is the
authority.
**Class:** Accepted residual / architecture (stateless session).
**Sev:** P3.
**Owner:** owner/product (+ auth).
**Target:** revisit if stronger revocation/active-session controls are required (owner decision; server-side
session store or denylist + shared refresh serialization).
**Status:** OPEN — accepted; deferred by owner decision.
