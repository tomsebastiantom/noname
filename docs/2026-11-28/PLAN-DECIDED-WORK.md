> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Implementation plan — the three decisions taken on 2026-12-01

Each section is one round: it starts with the code, ends with the change-scoped browser evidence the goal now requires. Order is by
risk and dependency: the SDK switches first (self-contained), then eval identity (deployment-touching), then the purge saga (data-
touching, needs the tenant-registry surface for its status).

---

## A. `BSDK-02` — wire every accepted-but-ignored option

**Decided:** wire all six dead leaves. The audit found exactly six (`analytics.enabled`, `errors.enabled`,
`errors.breadcrumbsEnabled`, `performance.enabled`, `flags.enabled`, `replay.enabled`). Every other option in `BrowserSDKOptions` is
already consumed — `privacy.respectDNT`/`respectGPC` were fixed earlier and have their own tests. `trace.enabled` already works.

**Steps**

1. `packages/browser-sdk/src/disabled.ts`: export the six no-op modules individually (`noopAnalytics`, `noopErrors`, `noopTrace`,
   `noopPerformance`, `noopFlags`, `noopReplay`) instead of only composing them in `disabledBrowserSDK()`. No new abstractions — they
   already exist as private constants.
2. `packages/browser-sdk/src/modules/errors.ts`: add a `breadcrumbsEnabled = true` parameter after `captureConsoleError`; when false,
   `breadcrumb()` records nothing and `capture()` omits the array. Nothing else changes.
3. `packages/browser-sdk/src/index.ts`, per subsystem, one expression each:
   - `analytics`: `options.analytics?.enabled === false ? noopAnalytics : createAnalyticsModule(…)`
   - `errors`: `… ? noopErrors : createErrorsModule(…, options.errors?.breadcrumbsEnabled ?? true)`
   - `performance`: `… ? noopPerformance : createPerformanceModule(…)`
   - `flags`: `… ? noopFlags : createFlagsModule(…)`
   - `replay`: `… ? noopReplay : await createReplayModule(…)` — this is the one with a real side effect (the recorder starts), so the
     guard must short-circuit *before* the await.
   - `trace`: already gated.
4. Keep `sdk.enabled` as the master switch (`init({enabled:false})` and DNT/GPC still return the whole disabled SDK).
5. Tests, one per subsystem, in `packages/browser-sdk/src/init-subsystems.test.ts`: stub `fetch`, call the public method (track/pageView,
   `window.onerror` dispatch, flags `evaluate`, replay `start`, performance vitals), assert **no fetch** to that endpoint; plus one
   breadcrumbs test asserting a captured report has an empty/absent `breadcrumbs` when disabled.
6. Evidence: the SDK is consumed by the client; walk the storefront with the browser and confirm no requests to
   `/api/analytics/track` or `/api/flags/evaluate` when the demo inits with a leaf off (the demo page can pass the option through a query
   flag if needed — otherwise assert via the page's network panel through `browser_page` eval on `performance.getEntriesByType("resource")`).

**Acceptance:** each of the six leaves, when false, produces zero requests and zero handlers for that subsystem; `trace.enabled` and the
master switch unchanged; no option renamed or removed.

**Open, non-blocking:** should breadcrumbs auto-capture (clicks/navigation/console) at all? Today the buffer fills only from explicit
`errors.breadcrumb(...)` calls. This plan wires the switch to the existing behaviour; changing the behaviour is a separate finding.

---

## B. `EVAL-08` — Kubernetes workload identity for eval

**Decided:** `VAULT_AUTH_MODE=kubernetes`. Provisioning writes the tenant key; eval authenticates as itself; no credential crosses process
boundaries. ADR: `ADR-EVAL-WORKLOAD-IDENTITY.md`.

**Steps**

1. `packages/eval/src/vault-auth.ts`: in `vaultAuthFromEnv`, when `NODE_ENV === "production"`, reject `token` and `approle` with an error
   naming the allowed modes (`kubernetes`, `agent`). Keep dev behaviour untouched.
2. Delete the per-org AppRole map (`config.credentials`) and its branch in `getVaultToken`, plus the `mode:orgId` cache entry for that
   mode. `kubernetes` keeps its per-org role lookup (`roles[orgId] ?? defaultRole`) and its lease cache.
3. `deploy/base/app/api.yaml`: add `serviceAccountName: noname-eval` at pod level for the app Deployment (the `worker` container is the
   eval host); leave `deploy/base/browser/deployment.yaml`'s `automountServiceAccountToken: false` alone and add a comment that it must
   stay.
4. Deployment docs: record the Vault role binding (`noname-eval` SA → policy scoped to `noname/orgs/*/eval/*`) next to the deployment
   manifest, so the wildcard-vs-tenant-scoped question is reviewable where the binding lives.
5. Tests: production rejects `token`/`approle`; a missing tenant key raises `VaultSecretNotFoundError` (already the shape, now asserted at
   the job boundary in `domains/eval/job.ts`); the `kubernetes` path uses the projected token file rather than a per-org secret.
6. Evidence: eval is a worker job, so the change-scoped walk is the **admin eval/checks surface** if it exists, otherwise the storefront
   with a check run triggered from the CLI — record the URL, the run's output, and the fact that no `approle` env is needed.

**Acceptance:** production startup fails fast on a forbidden mode; the worker authenticates with its SA token; deleting the AppRole env
map does not change local dev (token mode still allowed outside production).

---

## C. `SRV-ID-07` — purge becomes a resumable saga with recorded progress

**Decided:** option (b), with the purge status exposed on the tenant-registry admin surface.

**Why not (a):** one transaction cannot include `deleteZitadelOrg` (external, irreversible), so the only step that actually loses data
would still sit outside; and the documents delete can touch tens of thousands of rows, making a single transaction a lock/WAL problem.

**Steps**

1. Schema (additive migration, no destructive DDL): add `purge_state jsonb` to `tenant_directory`, default `null`; shape
   `{ steps: { documents: "pending"|"running"|"done"|"failed", idp: …, provisioning: …, directory: … }, startedAt, updatedAt, lastError }`.
2. `bootstrap.ts purgeTenant`: replace the straight sequence with a runner:
   - read `purge_state` (or initialise it once, guarded so two concurrent purges cannot both start — a conditional update sets
     `documents: "running"` only when it was `pending`/`failed`);
   - **documents**: delete in batches (e.g. 5 000 ids per statement, ordered by id) and update progress between batches, so a crash
     resumes mid-table rather than from zero;
   - **idp**: call `deleteZitadelOrg`; treat "already gone" (404/410) as success — this is what un-wedges the current failure mode;
   - **provisioning**, **directory**: as today, each marking `done` in the same transaction as its delete;
   - write the platform audit event **before** the directory row is removed, so evidence outlives the row.
3. Status read: `GET /api/platform/tenants/:orgId/purge` on the tenant-registry admin surface returning the state, `lastError` and
   timestamps. Contract it like every other admin response (descriptor + `parseWire`), since the surface is being touched anyway.
4. Keep the route's `{ purged: boolean }` response for the command, extended with the state so a caller can tell "finished" from
   "started, resume me".
5. Tests (`tenant-purge-*`): a failure injected after the `idp` step resumes at `provisioning` and finishes; a 404 from the IdP delete is
   success; the documents delete batches and records progress; the status endpoint reports a stuck purge; the audit row exists even if the
   directory delete fails.
6. Evidence: create a throwaway tenant in the demo stack, delete it, purge it, then open the admin tenant page and show the purge status
   reaching `done` — plus a screenshot of a deliberately interrupted purge showing `failed` at the right step if cheap to arrange
   (otherwise state that the interruption is covered by the injected-failure test).

**Acceptance:** a purge interrupted between any two steps resumes to completion on retry without repeating the external delete; an operator
can see where it stopped; no destructive DDL; the storefront stops answering as soon as the documents step commits (already true and
tested).

---

## Ordering and shared rules

1. **A**, then **B**, then **C** — each is one round with its own review and commit. C touches stored data, so it lands last and behind a
   test that exercises batching on a seeded tenant.
2. Each round follows the two-process rule now in the goal: gates, then a **change-scoped** browser walk (A: storefront network evidence;
   B: eval surface; C: admin tenant purge status).
3. Each round leaves the register row PARTIAL until its acceptance criteria are met, and PARTIAL rows always keep the literal
   `Remaining:` so the guard stays honest.

---

## D. `LAY-06` — one constant for the `home` layout key

**Decided:** one exported constant, guard test, recorded precedence. **Not** in scope: preventing overwrites (a re-seed replacing the same
key is correct), and the re-seed-versus-published-edits policy (Discovered entry).

**Steps**

1. `packages/layout-defaults/src/keys.ts` (new): `export const HOME_LAYOUT_KEY = "home";` plus a short comment recording the
   precedence — *starter < platform demo < commerce; the last profile seeded owns `home`* — and why (three legitimate pages, one key).
2. Replace every hand-written spelling: `packages/seeding/src/profiles/platform/index.ts` (`upsertLayout("home", demoSpec, …)`),
   `packages/seeding/src/profiles/commerce/index.ts` (`publishCommerceLayout("home", …)`, `PUT /api/documents/page/home`,
   `layoutRef: "home"`), the page-tree seed entries, and any admin/editor reference that means the *layout* key (not the nav item
   `{ id: "home", href: "/admin" }`, which is a different "home" and must stay untouched — say so in the guard's allowlist).
3. Guard test (`packages/layout-defaults/src/key-single-source.test.ts` or next to the existing label guard): scan source files for the
   literal `"home"` used in a layout/page context outside the package, and fail with the offending file. Mirror the existing
   `label-single-source-guard` shape so there is one convention.
4. Seeder log line: when a profile writes `home`, print `home ← <profile> (precedence n/3)` so an overwrite is visible in the seed output.
5. Test that documents the rule rather than enforcing a ban: seed platform then commerce into a fixture store, assert exactly one `home`
   row exists and holds the commerce spec.
6. Evidence: run the demo seed, then open the **storefront `/`** and the **visual editor's Home layout** in the browser and confirm both
   show the same page (this is exactly the divergence the typo caused). Screenshot of both.

**Done 2026-12-01.** `packages/layout-defaults/src/keys.ts` owns `HOME_LAYOUT_KEY` with the precedence recorded (`starter < platform demo <
commerce`); the catalogue entry, both seeding profiles (including the page document and its `layoutRef`) and the client's new-page default
use it, and each profile logs `home ← <profile> (precedence n/3)` so an overwrite is visible in the seed output. Guard:
`server/src/home-layout-key-guard.test.ts` fails on a hand-written spelling (`upsertLayout("home"`, `publishCommerceLayout("home"`,
`layoutRef: "home"`, `/api/documents/page/home`, `key: "home"`) outside `layout-defaults`, and asserts the nav item `{ id: "home", href:
"/admin" }` is still a literal — it is a navigation id, not a layout key. Step 5 was implemented one level up: the profiles talk HTTP, so
`packages/seeding/src/home-layout-precedence.test.ts` asserts the rule where it is expressible without a fake server (one constant, one
catalogue entry, commerce later than platform) rather than seeding into a fixture store that does not exist. Step 6's browser walk could not
run: the embedded browser pane was unresponsive this round (30 s timeouts), so the storefront/editor comparison is stated as missing evidence.

**Acceptance:** no module outside `layout-defaults` spells the layout key; a mistyped key is a test failure; re-seeding still replaces
`home` (unchanged behaviour); the nav item whose id happens to be "home" is untouched.

---

## E. `SRV-ID-04` — move the auth-provider secret into the secret store, one-shot

**Decided:** option (a), **one migration that ends at the final state** — no dual-write, no read-flip phase. Justified by the environment:
one demo tenant, no live users, and every step is idempotent and re-runnable.

**What already exists (verified, not assumed):** `domains/secrets` is wired and in production use for **three** kinds —
`llm` and `comms` via `integrations/service.ts` (`hasOrgSecret`/`putOrgSecret`) and `notifications` (`resolveCommsCredentials`),
`webhooks` via `webhooks/outbound-worker.ts` (`getOrgSecret(orgId, "webhooks", subscriptionId)`). An earlier suspicion that the store was
unused came from grepping the *port* names while the domains call the *service* wrappers; it was disproved and must not be re-recorded as
a discovery.

**Final state**

| surface | before | after |
|---|---|---|
| `documents.data` for `type='auth_provider'` | contains `client_secret` / `private_key` | keeps `client_id`, issuer, scopes, redirects, `secretRef: "auth_provider/<provider>"` |
| secret store | no `auth_provider` kind | `getOrgSecret({kind:"auth_provider", provider})` returns `{ client_secret, private_key }` |
| `GET /document/:id/ops` | historical payloads can contain the secret | payloads hold only `secretRef` |
| auth-provider resolver | reads the field from `data` | reads via the store using `secretRef`, falling back to the field only for un-migrated rows (removed at the end) |

**Steps**

1. **Backup first:** `pg_dump`-style copy of the `documents` rows with `type='auth_provider'` (and the `document_ops` rows for those
   documents) to a timestamped file; print the path. Nothing destructive happens before this exists.
2. Add `"auth_provider"` to `OrgSecretKind` and a `secretRef`-aware read in
   `documents/content-types/auth-provider/content.ts`; the resolver prefers the store, falls back to the inline field.
3. Write path: when an auth-provider document is created/updated, extract `client_secret`/`private_key`, `putOrgSecret(...)`, and persist
   only `secretRef` in `data`.
4. Migration script (idempotent, dry-run flag): for every `auth_provider` document — if `data` has a secret, `putOrgSecret` then rewrite
   `data` to the final shape; print counts.
5. **Scrub history:** `UPDATE document_ops SET payload = jsonb_set(...)` replacing `client_secret`/`private_key`/`clientSecret`/`privateKey`
   values with `"<redacted: migrated to secret store>"` for the affected documents. Print the row count before and after; the rollback is
   the step-1 backup.
6. Verify: `SELECT` shows no secret in `documents`; `getOrgSecret` returns it; `GET /document/:id/ops` shows only the marker; the login
   screen still authenticates against the provider (the real end-to-end proof).
7. Remove the fallback branch from the resolver, so the inline field cannot come back.
8. Contract note: `documentOpsDtoSchema.payload` stays open (`z.record`), because ops payloads are heterogeneous; the scrubbing is
   behavioural, and a test asserts a payload with a secret-like key is rejected by the write path.

**Tests**

- write path: creating an auth-provider doc stores the secret and leaves only `secretRef` in `data` (fails on the parent: the parent
  leaves the plaintext);
- migration script: a fixture row with a secret is migrated to the final shape, and running it twice changes nothing (idempotence);
- op history: a payload written before the change is scrubbed; a payload written after contains no secret;
- resolver: reads from the store when `secretRef` is present; the fallback branch is deleted, so no test may depend on it.

**Evidence (change-scoped):** open the **login screen** on the demo stack (`http://yogastore.localhost:5173/login`), sign in with the
ZITADEL demo admin, and show the admin page loading — that exercises the auth-provider config end to end after its secret moved. Then
`GET /api/documents/document/<id>/ops` for the auth-provider document and show the redacted payload. Screenshot of the signed-in page.

---

## F. `SRV-EX-09` — agent spend ceilings (enforce, alert at 80 %, block at 100 %)

**Decided:** option (a), with the policy itself **set by the operator per org** rather than baked in. Per-run ceiling **and** per-org
budget, operator-visible; **new runs are refused** once the budget is exhausted; the 80 % threshold fires an audit/operator notice; and
what happens to a task **already running** when the budget runs out is a per-org setting, not a platform default — the admin chooses
whether in-flight work is allowed to finish (spending) or stopped at the next step. The audit event records which policy was in force.

**Where the money goes today:** `domains/agent/mastra/executor.ts:323` sums `totalUsage.totalTokens` plus pipeline tokens and stores them
on the task (`agent_tasks.tokens`) **after** the run. No ceiling exists; the only limit in the domain is a credential-minting rate limit,
which does not touch LLM spend.

**Defaults (config, not constants)**

| setting | default | why |
|---|---|---|
| per-run ceiling | `AGENT_RUN_TOKEN_CEILING=150000` | typical layout run is well under this; a loop is stopped in minutes |
| per-org budget | `AGENT_ORG_TOKEN_BUDGET=5000000` | hundreds of runs per period; small enough to notice a runaway same-day |
| period | calendar month, UTC | matches the reporting surfaces already in admin |
| behaviour at ceiling | refuse new runs (`429`, coded, message names the budget) | the platform does not decide about in-flight work |
| in-flight task when the budget is exhausted | **per-org setting** `inflightOnExhaustion: "stop" \| "finish"`, default `"stop"` | spending money is the admin's call, so the safe value is the default and the other value is one switch away |
| warn threshold | per-org `warnAtPercent`, default `80` | an operator with a big month may want 90 |
| behaviour at the warn threshold | audit event + operator notice, once per period | early warning without blocking |

These are provisional and must be checked against reality in the implementation round by summing `agent_tasks.tokens` per org over the last
30 days on the demo tenant — if the real distribution says a normal month is 20 % of 5M, the default stands; if not, the measured number
replaces it and the commit says so.

**Steps**

1. Aggregate: `SELECT org_id, SUM(tokens) FROM agent_tasks WHERE created_at >= <period start> GROUP BY org_id` — start with the query, not a
   new table; add an index on `(org_id, created_at)` only if `EXPLAIN` says it is needed (same rule as `SRV-DO-10`).
2. Read the ceiling/budget from env with the defaults above; validate they are positive integers at boot, failing fast on nonsense.
3. **Per-org policy store** (tenant settings, not env-only): `agentBudget: { monthlyBudget, runCeiling, warnAtPercent,
   inflightOnExhaustion }`, with the env defaults above used only when a tenant has no policy. Read it in the same place the other tenant
   settings are read, so the admin surface and the guard cannot disagree.
4. Guard before enqueue in the task service: compute period spend; if `spend >= monthlyBudget`, refuse with a coded error naming the
   budget and the period; if `spend >= warnAtPercent % of budget`, emit the warn audit event **once** per period (idempotent by period
   key), recording the threshold in force.
5. Guard during the run: compare accumulated tokens against `runCeiling`; when exceeded, stop with `stoppedReason: "token_ceiling"` and a
   user-facing summary ("this run hit its cost ceiling"), rather than silently truncating. Separately, before each step, if the org budget
   is now exhausted, honour `inflightOnExhaustion` — `"stop"` ends the run with `stoppedReason: "budget_exhausted"`, `"finish"` lets it
   proceed and the audit row records that the policy allowed it.
6. Record the outcome: the task keeps its `tokens`; add `usageBudgetState` (`ok` | `warned` | `blocked` | `stopped`) so the admin surface
   can render it without recomputing.
7. Admin surface: show period spend / budget, the state, and an editor for the four policy fields (budget, run ceiling, warn threshold,
   in-flight behaviour). If no agent usage page exists today, the closest is the agent tasks list — add the numbers and the editor there
   rather than inventing a page.
8. Tests: under budget → runs; at the warn threshold → one audit event, not one per run; at budget → refused with the coded error and
   **no** enqueue; in-flight over `runCeiling` stops with the ceiling reason; **in-flight at an exhausted org budget stops or finishes
   according to the tenant policy, both cases asserted**; a second run after exhaustion is still refused; the aggregate query respects the
   period boundary; an org with no policy falls back to the env defaults.
9. Evidence (change-scoped): open the admin agent surface, show spend vs budget and the policy editor; set `inflightOnExhaustion` to
   `"stop"`, push the budget to current spend, start a run, and show it stopping with the budget reason; flip the policy to `"finish"`,
   repeat, and show it completing. Screenshot both, then restore the budget.

**Acceptance:** spend is bounded per run and per org; the 80 % notice fires once per period; exhaustion blocks new runs only; every
refusal is a coded error rather than a generic 500; the numbers on the admin surface equal the aggregate query.

---

## G. `SRV-CM-05` — four modules **inside** the notifications domain (no new bounded context)

**Decided:** option (a), taken in two steps, with the boundary explicitly untouched. After the split the domain still has **one** `index.ts`,
one `createNotificationsDomain`, one `ports.ts`, the same postgres adapters, the same HTTP router and the same 22 contracted responders.
`bootstrap.ts` gains no wiring and the contract census does not move. If a future decision wants delivery to become its own domain (it
would be right once other contexts ask it to deliver), that is a separate change with its own ports — not this one.

**Current shape:** `service.ts` is 33 KB and holds `notify()` (the ~320-line orchestration), enqueueing, deliveries, retry, provider
webhooks, broadcast + batch, contacts, devices, timezone, scheduled sends and preferences; `outbound.ts` (named after sending) owns
`resolveTemplateId` and `resolveChannels` — the trigger→template→channel policy.

**Step 1 — `broadcast/`** (least coupled, most isolated)
1. Move `broadcast`, `getBroadcastStatus`, `runBroadcastBatch` and the fan-out helpers into `broadcast/service.ts` with an explicit input
   (`{ storage, notify }`) instead of `this.notify.bind(this)`.
2. `service.ts` keeps the same three methods as one-line delegates, so the public surface is unchanged.
3. Tests: the existing broadcast tests move with the code; add one asserting the delegate and the module return the same shape.

**Step 2 — `message/` + `template/` + `delivery/`**
4. `template/`: `resolveTemplateId`, `resolveChannels`, the purposeful default-channel rules — the policy that currently has no home. Pure
   functions with their own unit tests (channel resolution has none today).
5. `message/`: `notify()` decomposed into named steps (`resolveTemplate`, `resolveChannels`, `loadPreferences`, `render`, `prepareContact`,
   `enqueue`) in `message/notify.ts`, so the orchestration is readable and each step is testable in isolation.
6. `delivery/`: enqueue paths, delivery attempts, retry, provider webhook handling, status transitions — last, because the retry/webhook
   path is the most entangled.
7. `service.ts` ends as a facade: every method one line, no business logic.

**Acceptance criteria**
- `pnpm -r typecheck` clean, all notifications tests green after each step;
- the contract census unchanged (`check:contracts` prints the same validated count);
- `git diff --stat` for each step is dominated by moves — if it is not, the step changed behaviour and must be split;
- no file in the domain above ~250 lines, and `service.ts` under ~150.

**Honest evidence limitation.** This round changes structure, not behaviour, so Process B cannot prove much: the browser walk is a
**smoke check** of the surfaces the domain serves — open the admin notification preferences and the inbox/deliveries list, confirm they
render before and after the move — and that limitation is stated in the commit rather than dressed up as verification. The real evidence
is the test suite staying green plus the census being unchanged.

**Sequencing note.** Do step 1 in its own round (small, revertible). Step 2 can be one round or two; `delivery/` must be its own if the
diff stops looking like moves.

---

## H. `SRV-DO-05` — dedicated `WORKFLOW_EXPORT` permission for the workflow export seam

**Decided:** option (b), built now rather than waiting for a first authored export step. A workflow export is exfiltration-shaped — a file
leaves the system — which is why reports already separates `REPORTS_EXPORT` from `REPORTS_READ`. Reusing `WORKFLOW_READ` would be the
wrong key: it gates reading a workflow, not extracting a dataset.

**Current state:** `bootstrap.ts:897` wires the seam and passes `[]` as the actor permissions to `reports.service.createExport` and
`downloadLink`, so every export step fails closed with `export: …`. Nothing in the product authors an export step today (no seeded
workflow, no admin editor step, only schema tests), so this is pre-building a gate rather than restoring a used feature.

**Steps**

1. `packages/auth/src/permissions.ts`: add `WORKFLOW_EXPORT: "workflow:export"` with a doc comment stating it authorises producing a file
   from workflow-run data and does **not** imply any dataset's read permission.
2. Role mapping: grant it to the same roles that can already author/publish workflows (operator/admin), **not** to viewers; record the
   mapping in the same place the other role→permission bundles live, and add the key to any `PermissionKey` exhaustive map (the compiler
   will point at them).
3. Carry the run actor's permissions into the step context: `WorkflowRunContext` gains `actorPermissions: readonly PermissionKey[]`,
   populated at run start from the trigger's actor (user, service or schedule — a schedule run must carry an explicit service actor, not an
   empty list).
4. `runner.ts` export step passes `context.actorPermissions` to `context.export(...)`; the port signature gains the permissions parameter so
   the seam cannot be called without them.
5. `bootstrap.ts` handler forwards them to `createExport`/`downloadLink` instead of `[]`. The service keeps its own dataset check, so both
   gates apply: `WORKFLOW_EXPORT` **and** the dataset permission. Failing either throws 403 and the runner reports it visibly.
6. Tests: a run actor without `WORKFLOW_EXPORT` → step fails with a 403-shaped error; with `WORKFLOW_EXPORT` but without the dataset
   permission → fails; with both → the export row is created and the download link is minted; a schedule-triggered run carries its service
   actor's permissions; the port cannot be called with an empty list (type-level).
7. Contracts: no wire change — the export step's response is internal to the run's facts. If the failure reason reaches a client, it travels
   through the existing run-status shape.
8. Evidence (change-scoped): this has no user surface today. The walk is the closest consuming surface — the admin workflow list/run view —
   confirming it still renders; the real evidence is the tests, and the commit says the UI has no export step yet so the browser walk is a
   smoke check, not verification of the gate.

**Acceptance:** the seam can no longer be invoked without actor permissions; an unauthorised export fails closed with a visible reason; an
authorised export in a test produces a row and a link; `PermissionKey` stays a closed union with the new member.

---

## I. `SRV-C-09` — tracing preload and request id on every log line

**Decided:** option (a). Two defects, one round: instrumentation installs too late, and the request id exists but is unused.

**Why the preload is required (not a style choice).** ESM evaluates every `import` before the first statement, so in
`packages/server/src/index.ts` the call to `startTracing()` runs *after* `@hono/node-server`, `pg`, `ioredis` and the AWS SDK have been
loaded and have captured their module references. OpenTelemetry patches at load time, so anything already loaded — and everything built by
`createApp()` — escapes instrumentation. The missing spans are exactly the startup and first-burst ones.

**Steps**

1. `packages/server/src/tracing-preload.ts`: calls `startTracing()` at module scope; must be **no-throw** when tracing is not configured
   (no OTLP endpoint reachable, missing env) so a missing collector can never prevent the server from starting — it logs and continues.
   Keep `startTracing()` idempotent so the existing call sites stay harmless.
2. Start scripts: the preload is the **first import** of both entrypoints rather than a `node --import` flag (recorded deviation —
   equivalent here because only `load-env` precedes it, and it works from source where the container runs). `start`/`start:worker` now run
   `tsx src/index.ts` / `tsx src/worker.ts`; the compiled entrypoints cannot run at all until their ESM specifiers are fixed (Discovered).
3. Logger: a small `platform/logger.ts` that stamps every line with `requestId` (from the existing `AsyncLocalStorage`) and
   `traceId`/`spanId` (from the active span when one exists). Replace the bare `console.error`/`console.log` calls in `platform/` first —
   domains can follow without another decision, but the platform ones are where startup and request handling logs live.
4. Span attribute: `requestIdMiddleware` sets `request.id` on the active span (when a span exists), so a trace can be searched by the id
   the client was given.
5. Tests: preload ordering (a sentinel module records that instrumentation initialized before the entry module's first line); a log line
   produced inside a request carries the same id the response header returned; a request-scoped span carries `request.id`; the preload
   does not throw when `OTEL_EXPORTER_OTLP_ENDPOINT` is unset or unreachable.
6. Evidence (change-scoped): boot the API with the new start script, make one request, then open the admin traces surface
   (`TRACES_VIEW` exists, "Jaeger-lite distributed traces in admin") and show a span for that request carrying `request.id`, plus the log
   lines for the same id. Screenshot of the traces view and the log lines side by side.

**Acceptance:** instrumentation is active before the app module loads; a request's logs, span and audit row share one id; a missing
collector cannot stop the process; both entrypoints use the preload.

**Risk, stated because it is the one that breaks deploys:** this changes startup order. The preload must fail open (log, continue), the
start scripts are asserted by a smoke check, and the round's evidence must include a successful boot *without* a reachable collector.

---

## J. `SRV-CM-12` — named operations, not URLs (`a+`)

**Decided:** the stronger form of the allowlist. Callers name a **canonical operation**; the provider path exists only inside a per-provider
binding. The free-path `proxyProvider` is **deleted**.

**Re-scoped 2026-12-01, with evidence: "zero callers" was wrong.** `packages/verticals/src/commerce/capabilities.ts` declares
`proxyProvider: ProviderProxy` (line 53) and passes it to the checkout and refund provider adapters (lines 895 and 1124), and those adapters
build the provider paths themselves. So deleting the free-path proxy is not a deletion — it is a migration of the commerce vertical's
provider adapters onto named operations first (steps 1–3), and only then the removal (step 4). That makes §J a cross-package round
(`contracts` + `integrations` + `verticals`) rather than a small one, and it is scheduled after the verticals work instead of before the
data-touching §C/`E` rounds. The decision itself is unchanged; only its size was misjudged.

**Why not the plain allowlist:** a path list is still supplied by the caller and validates no parameters, so
`GET /v1/customers?limit=10000` passes any list containing `/v1/customers`. Named operations remove the URL from the API surface entirely
and put the parameter bounds in the same entry.

**Layers (so more integrations reuse rather than duplicate)**

| layer | home | owned by |
|---|---|---|
| canonical operations + input schemas | `@noname/contracts` (e.g. `commerceOperations`) | one vocabulary for every provider |
| per-provider bindings (path template, method, input→params map) | `domains/integrations/operations/<provider>.ts` | one data file per provider |
| connection + credentials | Nango (behind `IntegrationOAuthPort`) | transport, unchanged |
| which providers a tenant enabled | tenant settings `integrations` map | tenant |

```ts
await integrations.call(orgId, "checkout.create", { amount, currency, successUrl });
// → tenant's connection for the capability's provider → binding → zod input → Nango proxy
```

Adding PayPal = one binding file. **No new permission key, no new call site, no provider-specific vocabulary.**

**Rules that keep the duplication out**

1. permission keys stay capability-level (`commerce:orders_manage`), never provider-level — otherwise `VER-03` repeats once per provider;
2. a binding must reference a canonical operation from the contract; a test fails on an unknown id;
3. every canonical operation needs at least one binding (no dead vocabulary);
4. provider-only operations live under a provider prefix (`stripe:balance.read`) and never enter the canonical set;
5. a test asserts two bindings for the same canonical operation accept the same input shape.

**Steps**

1. Define the canonical operation set for what exists or is imminent (checkout create/read, refund create; Slack post) in contracts with zod
   inputs.
2. `domains/integrations/operations/stripe.ts` (+ the second provider when it lands) with method, path template, and an input→request map.
3. `integrations.call(orgId, operationId, input)`: resolve tenant connection → binding → validate input → proxy. Unknown operation or
   disabled provider is a coded 403/404, never a generic error.
4. Delete `proxyProvider` from the port, the service and the Nango adapter's public surface; update the two callers that exist in tests.
5. Tests: unknown operation rejected; a binding path cannot be overridden by input (no path injection through params); `limit`-style bounds
   enforced by the schema; the same canonical operation works against two providers with different paths; a tenant without the connection
   gets the coded error.
6. Evidence (change-scoped): the integrations admin panel still lists providers with their connected state (browser walk) — the catalogue
   change has no new UI, and the commit says so rather than implying a visual change.

**Honest limits:** only modelled operations are callable (that is the point, but it means a new endpoint is a PR); provider API changes edit
the binding; parameter bounds are only as good as each schema.

## K. Queued follow-up — tenant-level provider toggle (UI)

**Not part of `SRV-CM-12`.** The code catalogue is developer policy and must not be editable from an admin screen; what a tenant *should*
control is which providers it enables. The existing `IntegrationsOAuthForm` already lists the catalog with connected state, so the work is a
small extension, not a new page.

- Screen: the existing integrations admin panel, one `enabled` switch per provider row, showing which capabilities the provider serves.
- Data: `tenant settings.integrations[id].enabled`, enforced in `integrations.call` (a disabled provider answers the same coded error as an
  unconnected one).
- **UI must go through the spec pipeline**, per `spec-driven-ui`: layout document → edge schema → json-render component, catalog props **flat**
  and read `props-contract.md` before changing schemas or seeds. First action of that round is loading that skill; do not hand-write a
  React route for it.
- Evidence for that round: browser walk of the integrations panel, toggling a provider off and confirming a capability call is refused,
  then back on.

---

## L. `SRV-C-08` — kernel extraction, staged and interleaved

**Decided:** extract the kernel (option a), executed in **stages interleaved with the other decided rounds** — not deferred to the end. Only
the stage that depends on `DurableRun` waits for §53; the rest can land whenever a round is free. Boundary and target tree:
`RFC-KERNEL-BOUNDARY.md`.

**Stage order is by risk, not by elegance — smallest fan-out first, so a mistake stays local**

| stage | moves | fan-out today | depends on |
|---|---|---|---|
| **1** | pure helpers → `platform/utils/` | low (few importers) | nothing — can start immediately |
| **2** | `kernel/http` (`respond`, `parsed-response`, `request-context`, `request-id`) + `kernel/errors` (`domain-error`, `error-handler`, `postgres-errors`) | high but mechanical: `domain-error` 139 files, `respond` 57, `parsed-response` 29 | nothing; do it in one round with a scripted import rewrite and a full typecheck |
| **3** | `kernel/auth` (guards + `PermissionKey`) and `kernel/documents` (ports only) | 40 and 54 files; these are the *real* kernel | nothing, but land them one at a time — each is a round |
| **4** | `kernel/run` (`DurableRun`) + `kernel/runtime` (queue, cache, storage, identity, event bus, metrics, lifecycle) | — | **§53** for the run contract; runtime after the decided §H/§I/§J rounds touch it |

**Rules per stage (unchanged, from the RFC)**

1. no re-export shims — the old path disappears in the commit that updates its callers;
2. add the layering guard tests **with the first stage**, not at the end: a pure utility importing `platform/` infrastructure or a domain
   fails (landed: `pure-helpers-guard.test.ts`); a domain importing a kernel adapter instead of its port fails — **deferred to stage 3**,
   because it needs the `kernel/` ports to name an adapter *of*, and until then `platform/layer-direction.test.ts` already guards the
   infrastructure→feature direction (deferral recorded rather than silently dropped);
3. each stage is a move-only diff: if a hunk changes behaviour, it is split out;
4. `pnpm -r typecheck` plus the full suite after each stage; the census and contract gate must be unchanged (they do not depend on layout, so
   a change there means something else moved).

**Evidence per stage:** structure-only, so the browser walk is a smoke check of the surface the moved files serve (stage 1–2: any admin page —
they all go through the response envelope; stage 3: login + a content page for guards/ports). The commit says it is a smoke check, not
verification; the guard tests and a green suite are the real evidence.

**Stage 1 — done 2026-12-01, with two deviations recorded rather than papered over.** Five helpers moved to `platform/utils/` (`csv`,
`canonical-json`, `ttl`, `slugify`, `late-bound`), 9 importers rewritten, old paths deleted. Two §L candidates stayed:
`pagination` takes a Hono `Context` and reads its query, so it is an **HTTP adapter**, not a leaf — it belongs to stage 2's `kernel/http`;
`metric-labels` imports the domain-event vocabulary, so it belongs to stage 4's `kernel/runtime`. The extraction target stayed
`platform/utils/` (the plan's own alternative) rather than a new top-level `utils/`, so `platform/` keeps the two-layer story the RFC
describes. Guard: `server/tools/layering.ts` + `pure-helpers-guard.test.ts` assert the leaf rule — including bare and dynamic imports — and
the infrastructure→feature direction is **not** re-implemented there because `platform/layer-direction.test.ts` already owns it.

**Stage 1 is small enough to be the first code round after the remaining decisions**, and it proves the mechanical rewrite pattern before the
139-file stage.

---

## M. `EXT-02` — private, content-addressed packs with short-TTL signed URLs

**Decided:** option (a), implemented the way npm / OCI registries / S3-backed marketplaces do it — the artifact is private, content-addressed,
and reachable only through a URL minted after an authorisation check. Revocation means **no new loads**; code already running is out of scope
by design, which every ecosystem in this space accepts (npm cannot uninstall `node_modules`, Docker cannot stop a running container).

**Current state:** `createCatalogBundleStorage` (`domains/tenant/adapters/r2.ts`) uploads and returns `${R2_PUBLIC_URL}/${key}` — a public URL.
Pack signing (integrity) is done and tested; the gap is that disabling a pack edits the manifest while the bytes stay downloadable.

**Steps**

1. **Infrastructure prerequisite — separate the bucket.** Packs get their own R2 bucket with **no public base URL**. Today `R2_PUBLIC_URL`
   is shared with assets and replay blobs, so this is the one step that is not code. Until it exists, the change ships behind a config flag
   that refuses public URLs (`PACK_BUCKET_PRIVATE=true`), and the row stays PARTIAL — no half-state where the code believes it is private.
2. **Content-addressed keys**: `packs/${name}/${version}/${sha256}.js`. The digest is the key, so re-publishing cannot change bytes, and the
   signature the client already verifies covers the same tuple (`name`, `version`, `hash`).
3. **Storage adapter**: `put` keeps its signature; `publicUrl` is **deleted**; `signedUrl(key, ttlSeconds)` added using
   `GetObjectCommand` + the existing `createS3Client`. TTL from `PACK_URL_TTL_SECONDS`, default 600, capped at 3600.
4. **Mint after authorisation**: the manifest endpoint checks the pack is enabled for the requesting tenant (`privateEntry`), then mints. A
   disabled or unknown pack answers the same coded 404 as a missing one — no oracle for "this pack exists but is revoked".
5. **Client unchanged**: the pinned-key verification stays the layer that protects against URL leakage or tampering — that is why this is
   defence in depth rather than secrecy.
6. **Tests**: a minted URL expires (time-travel the clock or set TTL=1 and wait); a disabled pack yields no URL; keys are digest-addressed so a
   re-publish of different bytes produces a different key; a public URL can no longer be produced (type-level — `publicUrl` is gone);
   an unknown pack and a revoked pack both answer 404; the existing signature tests still pass unchanged.
7. **Evidence (change-scoped)**: admin catalog/pack surface in the browser — load a tenant pack and show it registering, then disable it and
   show the next load failing; a screenshot of the network panel showing the presigned URL (`X-Amz-Signature`, short expiry) rather than a
   public one.

**Honest limits**

- already-loaded pack code keeps running until reload — stated in the row so nobody expects a remote kill;
- the private bucket requires an infra change; the code refuses to run in the public configuration rather than pretending;
- short TTL trades revocation latency for request volume — 10 minutes is the assumed ceiling, matching the ecosystems compared;
- (b) "delete the object and trust the CDN" is explicitly rejected: caches and clients retain copies and the outcome is unverifiable.

---

## N. `AUTH-05` — extract `@noname/http` (separate package)

**Decided:** option (a), separate package. The install objection is gone; the repo's own placement rule (`packages/shared/README.md`: "HTTP /
fetch wrappers → consumer package or `@noname/auth`") rules out shared, and a subpath import keeps client/workers depending on `auth` just to
make an HTTP call.

**Target**

```
packages/http/                 no dependencies of its own
  src/fetch.ts                 fetchWithTimeout + body caps (moved verbatim in behaviour)
  src/budgets.ts               HTTP_BUDGETS = { default: 10_000, prefetch: 20_000, jwks: 5_000, provider: 15_000 }
  src/index.ts                 barrel: fetchWithTimeout, HTTP_BUDGETS, ReadCappedError…
```

Nine call sites move — client 2, server 3, workers 4 (jwks-cache, resolve-slug, routes/proxy, routes/storefront) — and `@noname/auth` itself
imports from `@noname/http` rather than owning the code.

**Steps**

1. Create `packages/http` (package.json `@noname/http`, tsconfig, barrel), no runtime dependencies.
2. Move `fetch-with-timeout.ts` and its body caps; keep behaviour identical (same defaults, same errors) so the move is verifiable.
3. Add `HTTP_BUDGETS` and replace the per-call-site magic numbers with a **name** — a naked number at a call site should fail review. The
   three existing values (20 s client prefetch, 10 s default, JWKS-specific) become `prefetch`, `default`, `jwks`; the provider call gets
   `provider` at its current effective value.
4. Manifests: add `@noname/http: workspace:*` to `client`, `server`, `workers`, `auth`; run `pnpm install --offline` (all workspace links).
5. Delete the moved file from `auth` and drop `fetchWithTimeout` (and the caps) from auth's barrel — **no re-export**, so a stale
   `@noname/auth` import fails loudly instead of working by accident.
6. Tests: the moved module keeps its cap/timeout behaviour (port the existing tests); a budget name resolves to the documented value; a body
   over the cap throws the same error type; a guard test asserts no file outside `packages/http` defines its own `fetchWithTimeout`.
7. Evidence (change-scoped): the admin panel prefetches through the client path — open an admin page in the browser, confirm it loads (network
   requests succeed) — plus the workers path by loading a storefront route that resolves a slug. Screenshot of the admin page loading.

**Acceptance:** no package outside `@noname/http` defines or re-exports a fetch wrapper; client and workers no longer depend on `auth` for HTTP;
timeouts are named budgets; `pnpm -r typecheck` + full suite green; a `grep` for the old import path returns nothing.

---

## O. `SEED-01` — demo evidence is written by a server-side script, not by the seeder

**Decided:** option (a). The commerce seeder stops opening its own database connection; the demo-evidence step moves into a server-side script
invoked after seeding. The seeder stays API-only, and the platform gains no write endpoint that exists only for demos.

**Current state:** `packages/seeding/src/profiles/commerce/index.ts` calls `createDatabase(DATABASE_URL)` and drives the evidence service
directly, so the API-only seeder carries schema knowledge and a second connection path.

**Steps**

1. New script `scripts/seed-demo-evidence.mts` (or `packages/server/tools/seed-demo-evidence.ts`) that constructs only what it needs — database
   client + evidence service — and writes the same demo evidence the seeder writes today, taking `--org-id` (or resolving the demo tenant by
   slug) and an idempotency key so re-running does not duplicate rows.
2. Delete the direct-connection block and the `createDatabase` import from the commerce profile; the profile keeps everything that is
   API-shaped (catalog, layouts, content, pages).
3. `package.json`: `"seed:demo": "<existing seed command> && tsx scripts/seed-demo-evidence.mts"` so the runbook stays one entry point even
   though it is two processes; the script prints the ids it wrote so the operator can verify.
4. Idempotency: reuse the evidence service's own idempotency (or a marker row) so `seed:demo` twice does not double-write evidence.
5. Tests: the script writes the expected evidence rows for a fixture org and is idempotent on a second run; the seeder no longer imports a
   database client (a guard test asserting `seeding/src/profiles/**` has no `createDatabase`/`drizzle` import — this is the regression that
   matters, since the current state is easy to reintroduce); the existing seeding tests still pass without the evidence step.
6. Evidence (change-scoped): run `pnpm seed:demo` against the dev stack, then open the tenant's **evidence/audit** surface in the browser (or the
   admin activity view) and show the demo rows present; run it a second time and show the count unchanged.

**Acceptance:** the commerce profile contains no database client; `seed:demo` produces the same evidence as before; a second run is a no-op;
the guard test fails if a seeding profile imports a DB client again.

---

## P. `SRV-EX-01` — `DurableRun`: one lifecycle contract over the existing tables

**Decided:** option (b). Delivery home is the **workflow-engine EPIC** ([`docs/2026-11-25/EPIC-WORKFLOW-ENGINE.md`](../2026-11-25/EPIC-WORKFLOW-ENGINE.md)
§5a), because `workflow_runs` already *is* the lifecycle the other run kinds lack; the audit row stays the finding's status of record rather
than moving into the epic. This section is the pointer and the sequencing, the EPIC carries the acceptance criteria.

**Scope (settled):** adapters for workflow runs, agent tasks, capability executions, and delivery/schedules where the columns already fit.
**Machines are excluded** — the same EPIC's DoD item 4 deletes `domains/machines`, so building it an adapter would be building for a removed
subsystem.

**Vocabulary is borrowed:** `RunStatus = pending | running | waiting | done | failed | cancelled` (the runner's own set). `completed` maps to
`done`; `approved`/`rejected` are domain outcomes stored beside the lifecycle, not lifecycle states.

**Order**

1. Port + `RunStatus` + the workflow adapter (no migration, `trace_id` only) — proves the contract against the implementation that already
   conforms.
2. Agent adapter + additive columns on `agent_tasks`; backfill so existing stuck `running` tasks become reclaimable — this is the live bug
   (nothing reclaims them today).
3. Capability adapter, same five columns.
4. Delivery/schedule adoption only where it removes code rather than adding an adapter for symmetry.

**Evidence:** a test that claims a run, simulates the worker dying, and proves `reclaimStale` recovers it exactly once; plus a browser walk of
the surface that shows run status (admin workflows list / agent tasks) confirming the mapped vocabulary renders.

**Why not one table (a):** it buys only cross-kind SQL, which nothing needs, and costs a destructive migration plus forcing a cart's context to
be a workflow's step cursor. **Why not (c):** aligning words leaves the stuck-run bug untouched — the missing piece is the lifecycle.
