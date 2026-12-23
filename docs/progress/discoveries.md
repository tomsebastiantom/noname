# Discoveries — defects found while building or verifying

One row per observation, classified per [AGENT-OPERATING-CONTRACT §6b](../AGENT-OPERATING-CONTRACT.md). A row
with no class, severity, owner or target is an **open triage item**, not a decision. The coordinator writes here;
lanes may add a row for something outside their scope but do not fix it.

| ID | Found | Surface | Expected | Seen | Class | Sev | Owner | Target | Status |
|---|---|---|---|---|---|---|---|---|---|
| **D-001** | 2026-12-04 live DSH walk | `/admin/orders` (demo admin) | panel renders with order data | "You do not have access to this panel" | **In-scope architecture gap** (edge identity omitted vertical roles) | P0 (was) | coordinator | done | **CLOSED** — merged `e270ae43`, edge restarted; `admin_orders` `dropped: []`; regression 6/6; live panel renders |
| **D-002** | 2026-12-04 lane L3 gate | `pnpm -r typecheck` in a lane worktree | green | client errors (`browser-sdk` unbuilt, `folder-tree` "missing") | **Environment / tooling** (false positive; main green) | P2 | coordinator | rule recorded | **CLOSED** |
| **D-003** | 2026-12-04 L1 outside-scope report | `packages/client/src/data/folder-tree.ts` | tracked source file | untracked; `.gitignore` `data/` matched `packages/client/src/data/`, so a required module existed only in the main worktree | **Repo integrity** | **P0** — a fresh clone/worktree cannot typecheck | coordinator | fixed | **CLOSED** (`51c57b8d`) |
| **D-004** | 2026-12-04 D-001c review | service roles in the edge assertion | a service role's permissions are assertable | `resolveIdentityFromTokenPayload` is platform-only; service roles were never asserted (pre-existing, unchanged by D-001c) | **Out-of-scope defect** | P2 | auth/edge owner | when a service consumer needs a projected surface | **OPEN** |
| **D-005** | 2026-12-04 D-001c review | assertion org vs project-grant org | a role granted for org A is not assertable for org B | `roleKeysFromTokenPayload` ignores the per-grant `orgId`; the assertion org is the request's org, and the proxy lets host/path beat the token org (pre-existing for `admin`, not widened by D-001c) | **Out-of-scope defect** (cross-tenant authorization) | **P1** | security/coordinator | before the first production deploy that enables a vertical | **OPEN** |
| **D-006** | 2026-12-05 L3 live smoke | `/api/releases/:id/gate` | the gate route is reachable | **404** — only the **attestation** router was mounted at `/api/releases` (`/:id/record`); the release control-plane router (create/list/prune/rollout/gate) was never mounted, so `/` and `/gate` were dead | **In-scope gap** (missing composition wiring) | **P1** | coordinator | fixed | **CLOSED** — control-plane router mounted at `/api/releases` (`e29183b0`); the mount guard now lists the path as deliberately composed with attestation (`ca61d875`); `/api/releases` 200, gate 403 for a tenant admin (fail-closed) |
| **D-007** | 2026-12-05 L2 merge | `packages/server/src/bootstrap.ts` | the composition root shrinks | C1's three read ports + the audit sink raised the line ratchet 753 → 765 | **Tech debt** (composition root) | P2 | coordinator | the `composition/reports.ts` extraction commit, which must return ≤753 | **OPEN** |
| **D-008** | 2026-12-05 full server suite | `packages/server/src/tracing-start.test.ts` | passes under the suite | 15 s timeout under the 413-file parallel run; passes alone in ~10–13 s; the same file is red on the base commit too | **Environment / tooling** (load-sensitive flake) | P2 | SRV-C-09 | shared-infra commit: explicit 30 s `testTimeout` or stub the OTel auto-instrumentation barrel | **OPEN** |
| **D-009** | 2026-12-05 L5 wiring | `packages/server/src/bootstrap.ts` | the composition root shrinks | B2 capture wiring (contact/checkout ports, capture block, settlement subscriber) raised the line ratchet 765 → 861 | **Tech debt** (composition root) | P2 | coordinator | the `composition/forms.ts` extraction commit, which must return this to ≤765 | **OPEN** |
| **D-010** | 2026-12-05 L7 | send.params.userId | the runner sends to the step user | the grammar accepts it but executeSend ignores it; only input.to addresses a send | **In-scope gap** (workflows grammar/runner) | P2 | workflows owner | wave 4 (L7 follow-up or the A1 consumer) | **OPEN** |
| **D-011** | 2026-12-05 L16 | `packages/catalog/src/admin-actions.ts` | every admin action a component executes is declared in the catalogue vocabulary | `loadFormShareAdmin`, `loadFormExportPresetsAdmin`, `saveFormExportPresetAdmin`, `deleteFormExportPresetAdmin` and this lane's `generateFormDraftAdmin` / `applyGeneratedFormAdmin` / `applyGeneratedPatchAdmin` are registered handlers with **no** catalogue schema; the panel can execute them, but a spec cannot author them (three prior lanes left the same gap) | **Out-of-scope defect** (catalogue vocabulary) | P2 | coordinator | one catalogue pass: declare the forms admin actions, then delete the gap note in `L16.md` | **CLOSED** — all seven declared (`catalog/src/admin-actions.ts`) and ratcheted by `packages/client/src/core/actions/admin-action-schemas.test.ts`, so the next undeclared handler fails a test instead of a review |
| **D-012** | 2026-12-05 L16 gate | `pnpm check:surface` | green on the lane's base | red on **`b943fae9`** with identical findings (ports-over-120 budget 9 → 15, two value-import cycles, five deep `auth/http/*` imports); reproduced in a clean worktree at the base, so it is not this lane. The five deep imports are **fixed**; the remaining 16 large port files and two value cycles are **accepted as a no-growth baseline** in `scripts/check-import-surface.mjs` (any new over-120 port or cycle still fails). | **Out-of-scope debt, retired as a ratchet** | P2 | coordinator | split the named ports and break the two cycles in a dedicated architecture slice; the baseline only forbids growth | **CLOSED (ratcheted)** |
| **D-013** | 2026-12-05 L16 environment | `scripts/ensure-sdk.mjs`, `packages/browser-sdk/dist` | the SDK rebuilds its declarations so `pnpm --filter @noname/client typecheck` resolves `@noname/browser-sdk` | TypeScript 7's native `tsc` and `biome --write` fail with `Access is denied (os error 5)` on every write in this lane's sandbox, so `ensure-sdk` cannot emit `dist/*.d.ts`; worked around locally with a **gitignored** `dist/index.d.ts` = `export * from "../src/index"`, which typechecks the real source | **Environment / tooling** (sandbox denies native-binary writes) | P2 | coordinator | lane-gate rule: record the workaround, never commit the shim; a rebuild on an unrestricted host replaces it | **CLOSED** (workaround used, nothing committed) |
| **D-014** | 2026-12-05 L16 review | `PUT /api/forms/:formId` (server forms domain) | a save that the caller believed was based on revision N cannot silently replace revision N+1 | the route accepts a **whole definition** and has no `baseHash`, `revision` or `If-Match`; two admins editing one form means last-write-wins, and the loser's field edits **and** distribution `settings` (`marketing`, `captcha`, `partialCapture`, `closeAfter`, `notifyEmails` — L14 D10) are reverted. **Pre-existing**, not introduced by L16 | **Out-of-scope defect** (lost update / no optimistic concurrency on a shared authoring surface) | **P1** | forms owner (coordinator dispatches) | next forms-domain change: add `baseHash` (or `expectedRevision`) to the update body and answer `409 FORM_PATCH_STALE` before writing — the same shape Handoff A in `L16.md` needs, so one change closes both | **OPEN** |
| **D-015** | 2026-12-05 L16 review | `packages/client` test toolchain | an admin panel's entry points and effects are covered by an interactive test | the package has no DOM test environment (`happy-dom` is a transitive `.pnpm` entry, not a dependency) and `@json-render/react`'s `useActions`/`useStateValue` need a provider, so `FormsAdmin` can only be rendered statically — the entry/effect logic is therefore extracted into pure functions (`missingViewTarget`) with tests, and the container wiring stays covered by the action tests | **Environment / tooling** (no DOM harness in the client package) | P2 | coordinator | when the client gets a DOM test environment, replace the predicate test with a render-and-click test of the list → AI → apply path | **OPEN** |
| **D-016** | 2026-12-07 L23 build | RFC-WORKFLOW-004 decision rows D16/D17 | a decision row describes the shipped behaviour | D16 still said a `wait` inside `foreach` is refused at publish (closed by L4 on 2026-12-05) and D17 still said a parking callee is refused at call time (closed by L23); the executor and tests had moved on | **In-scope documentation drift** (same RFC, §7 already recorded the closures — the decision table was missed) | P2 | L23 | fixed in this lane | **CLOSED** — both rows now carry a dated "superseded" pointer to §7, and the step/test tables match the shipped behaviour |
| **D-017** | 2026-12-07 L23 gate | `pnpm --filter @noname/server typecheck:test` | a lane can run the test-inclusive typecheck | red on the lane base with dozens of pre-existing errors (e.g. `consumer.test.ts` "Expected 4 arguments, but got 3", mocks not assignable to port types, `rootDir` violations for `packages/client`/`packages/workers`) — not caused by this lane, and not part of `pnpm -r typecheck` (which excludes `*.test.ts`) | **Environment / tooling** (the test-inclusive typecheck is not a maintained gate) | P2 | coordinator | a "tests typecheck" pass over `packages/server` (or delete the script so it stops reading as a gate); until then lane gates use `typecheck` + the scoped vitest run | **OPEN** |
| **D-018** | 2026-12-07 L23 spec review | `/admin/workflows` run panel (`RunHistory`) | a parent parked on a sub-workflow is explainable and links to the child | the panel renders "Waiting, with no deadline recorded" and ignores `parked.subWorkflow` / `parentRunId`, so the child run is unfindable from the parent panel. The **API timeline is correct**: `parked.subWorkflow = { runId, name }` and `GET /runs/:id` on the child shows `parentRunId`/`parentStepId` | **Out-of-scope defect** (client surface; this lane's scope excludes `packages/client`) | P2 | panel owner (A2 workflows panel) | next workflow-panel change: render "waiting for child run `<id>` (`name`)" plus a link to that run; no wire change needed, the data is already in the event | **OPEN** |
| **D-019** | 2026-12-08 L25 build | RFC-WORKFLOW-005 §D7 ("an agent may author a draft") | a non-human identity can hold the capability the draft-only rule would need | **no non-human actor can hold `machines:define`**: agent tokens intersect with `AGENT_ALLOWED_PERMISSIONS` (`packages/auth/src/actors.ts:50-72`, no machines key) and the HTTP guard re-intersects with the recorded grant (`kernel/auth/http/guards.ts:152-157`), while service-account project roles do not carry it (`packages/auth/src/permissions.ts:219-239`). The delivery decision is therefore **D7 not delivered** (the lifecycle declares authoring human-only) rather than a route mode no real authorization path can reach | **Out-of-scope gap** (authorization model, not the workflows domain; needs a security review) | P2 | coordinator + auth owner | a security-reviewed **draft-only** capability (a new `workflows:draft` key granted to agents — never `machines:define`, which also gates the legacy machine definitions); then D7 becomes one row in the lifecycle table plus a route mode | **OPEN** |
| **D-020** | 2026-12-08 L34 gate | `pnpm docs:check` (docs-site anchors/links/cited paths) | green on `main` | red on the lane base with **13 cited-path errors**, every one a path that does not exist at `HEAD` either (`packages/client/src/catalog.ts`, `packages/server/src/shared/org.ts`, `packages/workers/src/renderer.ts`, `packages/workers/src/routes/public-routes.ts`, `packages/server/src/domains/auth/verified-token{,.test}.ts`), so the docs site has drifted from the tree independently of this lane. L34 fixed the two errors it caused (the renamed concepts-page link, and ADR-0005 citing the composition file by its new name) | **Out-of-scope defect** (documentation drift) | P2 | coordinator | one docs pass: repoint or delete the six dead paths (`catalog.ts` moved, `shared/org.ts` → `platform/org.ts`, `workers/renderer.ts` and `routes/public-routes.ts` no longer exist, `auth/verified-token*` moved), then make `docs:check` part of a wave gate | **OPEN** |

| **D-021** | 2026-12-09 L57 dual review | admin lifecycle: `/session`, last-admin lock, audit rows, MFA reset | one authority + a lock that holds across replicas + human audit labels + no false-success reset | round 1 was in-process only, labelled human rows as service/token, and could return 200 `removed:false` after a failed factors read; round 2 fixed all three (DB advisory lock, `user`/`user`, removal-first) | **In-scope gap** (closed P1s; residuals listed in §D-021) | P2 (residuals) | coordinator / L59 | audit atomicity/order, DB-gated lock test in the gate, unknown MFA state, locked/suspended guards, pool cost | **OPEN** |
| **D-022** | 2026-12-10 L59 dual review | account page / team drawer / shared DataTable | one authority, keyboard-complete lifecycle UI, spec-owned copy, no shared-surface surprise | mergeable with walks owed; `DataTable` keyboard widening is additive but only the team table is tested; drawer focus is not restored on close; object access is a link not a membership summary; account page can read `/session` twice; two round-2 tests pin weaker properties than their titles; `accountSecurityHref` and `useAdminRouteAccess` remain as recorded cleanup | **In-scope gap / deferred** | P2 | L59 follow-up / L58 cleanup / coordinator walk | focus restore + non-team keyboard test; membership summary slice; delete dead helper; walk notes for read-filter disabling | **OPEN** |
| **D-023** | 2026-12-22 owner question | `/admin/settings/agents` registry Owner column | each agent's owner shown by name/email | raw ZITADEL subject id from `owner_user_id` (`registry-card.tsx:79-82`); owner id is the JWT `sub` stored at registration; list route never joins the roster | **Out-of-scope defect** (identity presentation) | P2 | coordinator | next registry identity slice | **OPEN** — ISSUES AG-01, design recorded 2026-12-22 |
| **D-024** | 2026-12-22 agent trace | `generateContentDraft` for custom content types | first generation satisfies the content type schema | first attempt omits required fields (`productId`, `price`, `name`, `provider_key`); content prompt has only common fields and live providers ignore `req.context`, so the schema is learned only from retry errors | **Out-of-scope defect** (prompt/context gap) | P2 | coordinator | content-draft generation slice | **OPEN** — ISSUES AIG-01 |
| **D-025** | 2026-12-22 agent trace | run token total / cost ceiling | refused draft attempts charge their tokens | `tokens.add` runs only after `generateDraft` resolves; `AgentGenerationInvalidError` carries no tokens, so the executor's `chargedTokens + pipelineTokens` misses both attempts while `ai_specs` still records them | **Out-of-scope defect** (cost accounting) | P2 | coordinator | agent budget slice | **OPEN** — ISSUES AIG-02 |
| **D-026** | 2026-12-22 route-preview walk | layout write/publish validation | every stored layout is a json-render spec (`root` + `elements`) | `validateLayoutSpec` returned `{ok:true}` when `elements` was missing, so two AI-generated React-like trees (`community-pottery-studio`, `sycamore-yoga-landing`) published and rendered an empty page | **In-scope gap** (write-time spec validation) | P1 | coordinator | fixed | **CLOSED** — validator now requires `root`/`elements` and a root element; both layouts converted and republished (revision 4); `/test` renders |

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
