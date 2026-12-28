# Lead — vocabulary + publish-compiles (RFC-WORKFLOW-008)

**Status:** **done and committed** as `ff085419` on top of the previous `HEAD`.
**Owner:** lead · **Scope:** one change set (375 files), plus the documents it produced.

## What this lane did

1. **Vocabulary** (RFC-008 §1): `aggregate*` → `state_machine*`, `workflow_definitions` →
   `workflow_documents`, `translation`/`backfill`/`estate` → `compile*`, `document-computer` →
   `document-interpreter` (`interpretDocumentTransition`). The old naming ADR is superseded for these
   tables; the reason and the precedents are in the RFC and in `CONTEXT.md` (which now states only the
   current words).
2. **Publish compiles** (D1–D6): `state_machine_versions` carries `status`/`created_by`/
   `published_at`; `POST /api/runtime/definitions/:name/publish` compiles **that version only** through
   the RFC-005 lifecycle as the caller, refuses with 409 before writing, and a re-publish is `reused`.
   The seeder calls the route; there is **no compile CLI** (`packages/server/scripts/` deleted, no npm
   entry), so recovery is re-publish.
3. **Migrations squashed** to `0000_baseline.sql` (dev-only decision): the hand-written `pg_trgm` +
   `form_submissions_search_text` are in the baseline's prelude, and the trigram index the search
   actually reads is now declared in `schema.ts` so a regenerated baseline keeps it.
4. **ClickHouse process**: `packages/server/clickhouse/migrate.ts` next to the SQL, `--status` gate,
   the pre-existing `clickhouse-migrate` Job repointed, `dev:stack` preflight, and `/health` reports
   `analytics.schema`.
5. **Fixed while resetting the DB**: `upsertPublished` awaits async body builders; the seed CLI closes
   its pool and exits 0. Deleted `compile-run.ts` and `estate-measure.ts` (dead after the CLI went);
   the retention CronJob repointed to `packages/server/tools/check-retention-triggers.mts`.
6. **Two-axis review applied**: the vocabulary gate now scans the whole tree (and the live docs it
   caught are fixed), publish parses its body, the duplicate `unchanged` field is gone, the plan's
   fields are `stateMachine`/`stateMachineVersion`, and a test pins "no compile command survives".

## Evidence (commands actually run)

| Check | Result |
|---|---|
| `pnpm test` | **856 files passed, 5810 passed / 68 skipped, exit 0** |
| `pnpm -r typecheck` | exit 0 |
| `pnpm check` (biome) | clean |
| `pnpm check:contracts` | exit 0 |
| `pnpm test:deploy` | 90 pass / 0 fail |
| fresh `db:migrate` (scratch DB, then `app`) | 76/76 tables, 0 missing columns, 1 baseline |
| `seed:demo:full` | exit 0 — `cart v1 published: 13`, `inventory_reservation v1 published: 4` |
| live re-publish over HTTP | `{stateMachine:"cart", version:1, published:0, reused:13, refused:[]}` |
| browser walk (DSH sidebar) | storefront shows **1 item · Payment successful**, admin shell renders |
| `/health` | `analytics.schema {head:"0002_safe_upgrades", applied:2, total:2, pending:[]}` |

The payment was confirmed without Stripe: the checkout capability needs a live integration, so
`.dsh/scratch/synthetic-money-path.mts` performs the capability's two transitions and then sends the
provider's `checkout.session.completed` through `processProviderEventJob` — the function the webhook
route calls — against the real database and engine. The cart ends `paid` with `paymentRef` set. A real
Stripe webhook was never involved, which is the point.

## Recorded follow-ups (not done here)

- No publisher UI exists, so the client does not yet parse the publish response (RFC §5.6 partial).
- `planCompilation` (the whole-tenant form) has no production caller left.
- The ClickHouse journal read is duplicated between the analytics adapter and `clickhouse/migrate.ts`.
- The provider-correlation keys (`aggregateInstanceId`) stay as an external format by decision.

## Resume

Nothing pending in this lane. If the stack is cold: `pnpm dev:stack` restores API/edge/client (and runs
the ClickHouse schema step); the cluster port-forwards for ZITADEL `:8080`, ClickHouse `:30124` and S3
`:30900` are what a long-running session loses first.

## 2026-12-12 — dev loop made deterministic; user-facing error copy moved out of the transport

Session drove this from the owner's terminal: `.\dev.cmd` failing on `client` readiness, a login form that
reported "Please sign in to edit this page (admin@zitadel.localhost …)" on a *refused* sign-in, and three
boot lines that read as crashes but were dependency-state noise.

| # | Change | Why it was wrong |
|---|---|---|
| D1 | `.dsh/run/dev-stack.pid` ownership + takeover in `dev.mjs` | `free()` kills by port, so two runs killed each other's freshly spawned children in a loop; neither reached readiness (observed 180 s client timeout, agent + human at once) |
| D2 | Start order `api → edge → client`, each waited for | the client bound 5173 and answered an open browser before the edge existed → `[HPM] … ECONNREFUSED` per request at every boot |
| D3 | Edge-JWKS warm: bounded retry (5/15/30 s, `unref`'d), silent attempts, one warning only if all fail | the API boots before the edge by design, so a single attempt printed a full stack every start |
| D4 | `swallowed.ts`: `unreachableCode` / `countSwallowed` / name-based `AbortError`/`TimeoutError`; edge-assertion reports *state changes* (outage once, recovery once) | a retry loop and a cold start logged a stack per attempt; "not up yet" is a state, not a defect |
| D5 | Replay probe budget 1.5 s → 5 s (`replay-storage.ts`) + classified | a cold signed `HeadBucket` through the `:30900` forward exceeded 1.5 s and reported a **healthy** store as unavailable |
| D6 | `lib/api.ts` reads the 401 envelope before classifying; copy moved to the label layer (`@noname/catalog`), codes stay in code | the canned "sign in to edit" string replaced the server's reason ("Invalid email or password"), and it named a demo account + dev port |
| D7 | `dev.cmd` launcher at the repo root | `pnpm dev:stack` required knowing the repo layout; double-click now works and a failure keeps the window readable |
| D8 | Replay list uses keyset `(lastTimestamp, sessionId)` pagination plus a bounded TTL/single-flight availability cache; manual apply and the scheduled sweep invalidate it | hard `LIMIT 500` made older sessions unreachable and repeated every refresh's `HEAD`s; `OFFSET` scans and shifts under inserts, while a stale "present" would offer a deleted recording |
| D9 | Replay switching uses explicit **First / Previous / Page N / Next** with a client cursor-history stack; "Load more" append was removed | the append control had no page number and no way back to page 1; the first append also replaced the list because handler state is nested (`stateAt` fixed that lookup) |

**Decision (D6), alternatives:** (a) map every failure code to a stored per-tenant document — rejected for login
because *"Login is shared product UI; the demo's branding is settings data, not a layout copy"*
(`seeding/src/profiles/platform/index.ts:280-288`); (b) keep copy in `lib/api.ts` — rejected: a transport module
must not own prose. Chosen: `errors` in the login label bundle, optional in the schema so a stored document that
predates it still parses, plus one `TRANSPORT_FALLBACK` for the case where the document itself cannot load.
Precedent: the repo's own label layer (`login-form-labels.ts` → `layout-defaults/specs.ts` → surface).

**Evidence:** edge-assertion 16/16 · boot-warm 4/4 · swallowed 4/4 · analytics 164/164 ·
client+catalog+layout-defaults 813/813 · typecheck 0 (client, catalog, layout-defaults, server) · `pnpm check` 0.
Live: ordered boot `api 28.6 s / edge 38.4 s / client 45.8 s`, `stack ready 45.8 s`, **0** ECONNREFUSED proxy
errors (was 4+ per boot; the remaining 4 are `ECONNRESET` on SSE streams, still logged by http-proxy-middleware);
api-only boot `ready 27.7 s` with 0 replay lines and 0 stack frames; takeover verified (a second run stopped
`pid 147356` and reached ready in 46.1 s); seed probe confirms `loginSpec.props.messages.errors`.

**Known limits recorded, not fixed here:** the client proxy still logs SSE resets (`on: { error }` was tried and
does not stop a fatal exit in this dev-server version — `rspack.config.mjs:37-42`); `deploy/` still sets
`NODE_ENV: development` in the base API manifest (F3) and leaves `SIGNUP_HASH_PEPPER`, `STORE_PUBLIC_ORIGIN`,
`STORE_PUBLIC_BASE_URL`, `PREVIEW_SESSION_SECRET` unset — an env-contract decision, not a dev-loop one.

## 2026-12-12 (later) — the hardcoded-copy class: one panel fixed, the pattern measured

Owner asked the follow-up question the dev-loop session raised: the agent failure panel was fixed (`bc252ba7`), but
was that one panel or the pattern? Answer: one panel.

- `bc252ba7` (applied): the classifier returns a **code** (`layoutCollab | llmPlanner | orchestratorDisabled |
  orchestrator`), the sentence comes from `agentFailurePhase*` labels, executor/queue stay values with
  `executorInferred`/`queueInferred` and `agentInferredSuffix`, and a server-reported phase passes through as data.
- Measured the class at `d8f210c6`: **328 literal sites in 53 of 147 non-test `.tsx`** — 288 JSX text nodes (50
  files), 27 `placeholder=` literals (18), 13 `title=`/`aria-label=` literals (8). Worst: `FormsAdmin` 48,
  `RunHistory` 34.
- The 2026-08-07 audit's named files are now clean (they were converted); the class **regrew in newer panels**.
  `FormsAdmin` consumes all 33 of its label props and still hardcodes 48 sites — the gap is adoption + no gate, not
  missing infrastructure.
- Wrote [`docs/2026-12-12/AUDIT-HARDCODED-COPY.md`](../2026-12-12/AUDIT-HARDCODED-COPY.md): the instance, the inventory,
  the four label channels (schema → `layout-defaults` label table → layout document → edge schema → props), the ratchet
  design (per-file allowlist, `boundary-casts` shape, four comparator negative cases), the per-file recipe and the
  conversion order. **The ratchet is not landed** — it is the first item in that document's Resume.
- Reconciled the older records instead of leaving them stale: §10 added to
  `FIXES-DEV-LOOP-COPY-ENV-TRACES.md` (the commit was missing from its table, which ended at `bcabb374`), and the
  copy-rule note in `2026-08-07/SPEC-DRIVEN-UI-COMPLIANCE.md` now points at the inventory while keeping its
  "no enforcement" claim, which is still true.

**Evidence (run, not copied):** `agent-task-diagnostics` 5/5 · editor + catalog + layout-defaults 98/98 (23 files) ·
`pnpm --filter` typecheck exit 0 for client/catalog/layout-defaults · `pnpm check` exit 0 (7 pre-existing warnings) ·
inventory re-derived twice with the patterns now recorded in the doc's §2.3.

**Next:** land `no-hardcoded-copy.test.ts` + seeded allowlist, then convert `FormsAdmin` (48 → 0 residue) lowering its
entry in the same commit. Start from `d8f210c6` + this session's docs commit.

## 2026-12-12 (later still) — the ratchet landed, and `FormsAdmin` converted

Follow-up to the entry above, on the owner's go-ahead.

- **Ratchet (landed).** `packages/client/tools/no-hardcoded-copy.ts` counts the three classes per file;
  `packages/client/src/lib/no-hardcoded-copy.allow.json` is the snapshot (seeded at 328 in 53);
  `packages/server/src/no-hardcoded-copy.test.ts` is the gate (8/8, five comparator cases); `scripts/no-hardcoded-copy.mts`
  seeds/lowers. Comparison is exact in both directions, so a conversion must lower its entry in the same commit and a
  lowered file cannot regrow to a stale number. Observed failing on a probe file, then green after deletion.
- **`FormsAdmin` converted.** 48 counted sites, plus the strings the counter cannot see (long sentences, `{…}`
  expressions, text under four characters, lowercase status codes, notices, an AI message, a duplicated validator
  heading) → **85 new label keys** (33 → 118 required props), reaching
  `Listview`/`EditorView`/`SubmissionsView`/`PasswordGateControl`. Status codes now render as words via `statusText`;
  wire values, ids and the field-type list stay data.
- Class **328 → 280 sites in 52 files**; the `FormsAdmin` allowlist entry is gone (the stale-entry rule enforces that).
- Still outside the file: `dateRangeProblem()` and `presetSummary()` return English from `core/components/forms/*`
  (shared modules) — recorded as an open item. New required keys need `pnpm layouts:reconcile` on an existing tenant DB.
  **Correction (same session):** that last sentence was wrong. Product-owned keys (every admin panel, login, shells)
  are never stored — `layout.resolve` serves them from the `@noname/layout-defaults` bundle at request time
  (`layouts.resolve.test.ts` pins it), so a deploy/restart is the whole delivery and there is no DB step. Reconcile
  applies to tenant-owned keys (`home`, commerce pages), which provisioning writes per org. Recorded properly in
  AUDIT §4.1; the audit doc's §7/§10.3 were corrected.
- **Not walked live:** the Docker daemon was unreachable (`docker ps` failed), so the panel is verified through
  `validateLayoutSpec` + 506 client tests + typecheck, not a browser render. Stated, not hidden.
- **The seed test did not cover the panels.** `validate-spec.test.ts` said "every seeded tenant layout" but filtered
  `owner: "tenant"`, and all 26 admin panels are `owner: "product"`. Added a panel-wide case; its negative case was
  observed (removing one label fails naming `admin_forms`/`describeHeading`). A full-catalogue run still fails
  `admin_shell` and `form_page` — pre-existing, recorded in the audit doc §10.6, not fixed here.
- **`2e90a981`** repairs the two ratchets `659a5e5f` broke (bootstrap 990 → 984 lines; the env-contract throw now a
  `DomainError` with code `ENV_CONTRACT_UNSATISFIED`). The tree was red at `d8f210c6` before this session touched it.
- That `DomainError` import is a new `platform → kernel` edge, and the kernel-boundary ratchet caught it (only in the
  full suite, not the targeted run): recorded in `KNOWN_EDGES` with the same reason as `production-secrets.ts`, since
  a boot refusal that reaches an error handler must carry a code. Lesson repeated from this repo's own docs: a
  targeted run can lie about "green".

### Follow-ups the owner asked for (done the same session)

- **Copy inside shared core modules.** `dateRangeProblem()` now returns `"fromAfterTo"` (a code) and
  `presetSummary()` became `presetSummaryParts()` (columns / status codes / window kind — data). `FormsAdmin` renders
  both from labels (`rangeFromAfterToMessage`, `presetDefaultStatusLabel`, `presetLastDaysTemplate`,
  `presetDateRangeLabel`, `presetNoDateLimitLabel`, `presetSummarySeparator`). No sentence is left in
  `core/components/forms/*`, and neither function had another caller.
- **Two seeded specs.** `admin_shell` now states `description: null` and `activeNav: ""` (a template: the panel supplies
  the description, the pathname the active nav); `form_page` states `honeypotName: null` (`FormBlock`'s documented
  `__hp` default). `validate-spec.test.ts` now validates **every** seeded layout, not the one `owner: "tenant"` entry;
  dropping either value was observed failing by name. That also subsumes the panel-only case from `f154fc72`.

**Evidence:** ratchet 8/8 · layout-defaults 11/11 · client admin/platform/core-forms 506/506 · editor+catalog+layout-defaults
107/107 · typecheck 0 for client/catalog/layout-defaults · `pnpm check` 0 (7 pre-existing warnings) · `node
scripts/no-hardcoded-copy.mts` → 280/52, exit 0 · **`pnpm test` 865 files / 5869 tests passed, 68 skipped, exit 0**.

**Next:** convert `RunHistory` (34), and decide then whether `statusText` belongs in the catalog as a shared helper.

## 2026-12-14 — a build-owned page is build-only (one ownership rule)

Follow-up to the 2026-12-12 label work (AUDIT-HARDCODED-COPY §4.1, §10.3), decided by the owner after the
"who wins: the build or an org row for a product key?" question.

- `orgMayOwnLayout(templateName)` in `layout-defaults/src/index.ts` is now the **one** answer used by all three
  callers: reader (`layouts.service.resolve`), writer (layout service) and housekeeping (`ensureLayoutDefaults`).
  Today: true only for tenant-owned / tenant-created keys; false for every build-owned page (admin panels, login,
  shells, form page, `no_access`).
- Writer refuses `create` / `update` / `publish` / `addVariant` for a build-owned key with a `ValidationError` naming
  it; `archive` stays allowed for any status on a build-owned row (a leftover is never a working layout) so a legacy
  row can be cleaned up.
- Reader never queries an org row for a build-owned key: the core spec is returned, so a leftover row is harmless and
  the store sees the shipped words.
- `layouts:reconcile` no longer exits 1 for `productDocs`; it reports non-archived leftover rows to archive
  (missing/conflicts still fail). `ensureLayoutDefaults`'s `productDocs` comment updated from "invariant violation"
  to leftover.
- The seam: a future "store customises a built-in page" feature changes `orgMayOwnLayout` (and the catalogue mark it
  reads), not the three call sites. Preferred shape when that day comes: per-key wording overrides in tenant settings
  (keyed by label name), not a whole-screen copy — so new required keys still arrive from the build.

**Evidence:** ownership.test.ts 2/2 · layouts.service.test.ts 8/8 (create/edit/publish/variant refused; archive cleans
a draft leftover) · layouts.resolve.test.ts 7/7 (published org row for a product key ignored, `findDocument` not
called) · documents + edge + layout-defaults 288/288 · server typecheck 0 · layout-defaults typecheck 0 · full
`pnpm test` 866 files / 5877 tests passed, 68 skipped, exit 0.

## 2026-12-14 — OpenUI Lang vs JSX-like authoring (evaluation only)

Owner asked whether to use an OpenUI-Lang-style compact syntax to shrink the JSON UI, leaning
toward JSX. Recorded the direction in
[`DECISION-SPEC-AUTHORING-SYNTAX.md`](../2026-12-14/DECISION-SPEC-AUTHORING-SYNTAX.md):

- Keep json-render `Spec` JSON canonical for runtime, persistence, editor and collab. Do not adopt
  OpenUI Lang's runtime or positional syntax.
- If a text syntax is pursued, use a restricted JSX-like named-props syntax compiled to `Spec`;
  no arbitrary JS, stable element ids, existing catalog validation, JSON stays canonical.
- OpenUI's positional arguments follow Zod key order and are unsafe for Noname's wide flat-props
  catalog. Its `$variables`/Query/Mutation/runtime overlaps json-render's state/actions, and its
  drop-invalid tolerance is wrong for persisted layouts.
- The AI editor currently injects the full spec (truncated at 14k chars) and requires the full
  spec back through `patchLayoutDraft`; incremental element-id patches likely matter more than
  syntax. The doc records this as option D, ahead of or alongside the JSX-like pilot.

**Evidence:** inspected OpenUI introduction/specification/architecture on 2026-12-14 plus
`specs.ts`, catalog schemas, `validateCatalogElement`, `LayoutEntryAdmin`, Automerge spec bridge,
`patchLayoutDraft` and the AI-editor system prompt. Documentation-only; no code, schema, prompt or
stored format changed, and no gate was run. Base `0cd2a42b`.

## 2026-12-14 (later) — admin overview: what `/admin` should show (analysis only)

Owner asked for investigation and a document, **not code**: the admin overview is useless; identify
what admins actually care about, which notification/schedule/billing/infrastructure sources exist,
research OSS admin homes, then write up options and a recommendation.

- **Docs written (no app code, layout, schema or contract changed):**
  `docs/2026-12-14/ANALYSIS-ADMIN-OVERVIEW.md`,
  `docs/2026-12-14/RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md` (subagent, 13 primary-source profiles,
  35 source URLs); both indexed in `docs/README-2026-12.md`.
- **Root cause of "useless":** `admin_home` is a 54-line `AdminHome` rendering 14 static cards
  (`adminHomeLinkConfig`) with no data mount, no role awareness and no domain awareness; it is a
  fourth nav list that has already drifted from the 21-id shell nav (omits `content`, `forms`,
  `workflows`, `orders`, `domain`, `traces`, `account`; adds `auth_providers`). The sidebar already
  answers "which doors exist", so the home should answer "what needs me now?".
- **What exists to draw from:** workflow `/backlog` (`waiting/due/oldestWaitingAt/parkedOnChild`)
  and runs `total`; per-form submission counts; comms deliveries with statuses + scheduled sends +
  observe report; webhook `consecutiveFailures` + outbound log; team `mfaEnrolled`; tenant audit
  `GET /api/evidence/audit` (`audit:read`, API-only today); commerce `commerce.orders.search`
  (page-only, no counts; `refund_pending`); platform `GET /api/platform/schedules` with `lastRun`;
  orchestrator `/health`, `/ready`, `/metrics` (not in any admin permission model).
- **Notifications:** full outbound comms stack; `/api/notifications/inbox` is strictly per-user
  (orgId+userId from session); form operator alerts are emails via `notifyEmails`
  (`form-submitted`); workflows can send `inbox` → `in_app` to a userId. There is **no org-wide
  staff notification/inbox model** and **no billing domain** (money = orders/form payments).
- **Recommendation:** O3 — one server-aggregated, permission-filtered `AdminOverview` endpoint +
  one spec-driven catalogue component replacing the link grid (sources contributed by
  domains/verticals, O4's server seam); sections: Needs attention → Set up → At a glance → Recent
  activity → Your notifications → Scheduled; platform operator overview (schedules/health) as
  separate O8; O9 permission-aware fallback for narrow roles; O7 org-wide staff inbox deferred.
  9 options compared with cost/blast radius/rollback; naming: keep "Overview", drop "Dashboard".
- **Owner decisions queued (§12):** notifications scope (computed alerts vs staff inbox), role
  landing, platform vs tenant split for schedules/infrastructure, new count queries, "Orders/
  Payments" wording, freshness/caching.
- **Evidence:** repo read at `d26e215b`; no stack/browser walk (API port closed; docs-only change,
  no gate run). OSS claims are citations in the research file, not a live run.

## 2026-12-14 (later still) — live admin overview + extension-owned admin panels (implemented)

Owner followed up the analysis with "fix it": the `/admin` overview should show what an admin cares about
(notifications/failed items, scheduled sends, orders needing action, infrastructure status) and any
extension/domain must be able to add an admin panel generically, not just commerce as a one-off.

- **Root cause named:** `admin_home` mounted no data and rendered 14 static cards from a fourth
  hand-maintained list (`adminHomeLinkConfig`) that had drifted from the shell nav; the commerce
  Orders panel's route, layout, labels, nav item and permission rules were all hard-coded in
  `layout-defaults`/`auth`, so an extension could contribute components but not a panel.
- **Decision + implementation:** [`DECISION-ADMIN-OVERVIEW-EXTENSION-PANELS.md`](../2026-12-14/DECISION-ADMIN-OVERVIEW-EXTENSION-PANELS.md).
  - `admin_home` mounts `loadAdminOverview`; `AdminHome` renders system status, needs-attention
    items, scheduled sends and the Go-to grid. Each source classifies independently
    (`ok`/`unavailable`/`error`); copy is in flat layout props; quick links derive from
    `adminShellNavConfig`, so they cannot drift. The duplicate "Dashboard" description render is gone.
  - New `GET /api/admin/status` (staff-only, coarse database/event-bus/analytics levels; no error
    text, role or metrics) feeds the status card.
  - New `@noname/extensions/admin-panels` pure contribution module. A panel declares key/path/route
    id/component/permission/spec/nav (+ optional overview probes). `layout-defaults` appends panels
    to the catalogue with `requiresExtension`; the edge merges extension permission rules, hides
    uninstalled extension nav/links and serves the no-access fallback for an uninstalled panel; the
    client's admin-affordance hooks merge the same rules; boot validates extension permission
    references. Commerce `OrdersAdmin` moved into the extension as the proof; adding a panel to a new
    extension needs no edit to `layout-defaults`, `auth`, client routes or the edge projection.
  - `AdminRouteId` is open to extension route ids; `rspack.config.mjs` includes `verticals/src` for
    the permission-key import; the no-access copy now names both permission and extension absence.
  - Verification-gate fix found on the way: `refreshWorkflowDefinitions` → `refreshWorkflowDocuments`
    (catalog + action + panel) to clear the pre-existing retired-vocabulary scan failure.
- **Evidence (run):** full workspace `pnpm -r typecheck` exit 0; `pnpm check` exit 0 (7 pre-existing
  warnings); `pnpm check:contracts` exit 0; targeted suites 31/31 (overview model, admin status,
  extension panels, layout nav, edge projection, extension gating, client bundle coverage, registry
  import graph, legacy vocabulary, nav rules, workflow actions, bootstrap size). Full `pnpm test`:
  872/893 files passed, 5886 tests passed, 66 skipped, 4 failed — all four are the MCP authorization
  tests in `domains/mcp/http/routes.test.ts` timing out at 15 s while the parallel suite hammered
  ZITADEL (`listProjectAuthorizations`); the same file rerun alone passed 22/22 in 5.7 s. Recorded as
  an environment/flaky external-IdP gate, not a code regression. Live walk on the dev stack (DSH sidebar,
  `yogastore.localhost:5173/admin`): Overview title + description once, System status Operational
  (Database / Event bus / Analytics) with last-checked time, Needs attention all-clear, Scheduled
  sends empty; a temporary `comms_scheduled` row rendered its time, `admin@example.com` and trigger
  (row deleted after the walk). Commerce disable → `/admin` sidebar and Go-to lost Orders and
  `/admin/orders` rendered the no-access panel; enable restored both (install revision 3).

**Open follow-ups (named, not hidden):** platform operator overview and org-wide staff inbox remain
separate workstreams.

## 2026-12-15 — admin overview: server aggregate, exact counts, review fixes

Owner approved the analysis recommendation; implemented on top of `2fa82509` (the first live overview).

- **One server aggregate:** `GET /api/admin/overview` (`composition/admin-overview.ts`; route thin).
  Sections: Needs attention, Set up, At a glance, Recent activity, Your notifications, Scheduled &
  upcoming, System status, Go to (now includes Account items). Builder moved from `routes/` to
  `composition/`; `readAdminStatus` to `composition/admin-status.ts`; `formContact` to
  `composition/form-contact.ts` (bootstrap stays under the 985-line ratchet).
- **Exact counts (core):** `notifications.countFailedDeliveries` with new storage `countDeliveries`;
  `webhooks.countFailedOutboundDeliveries` + `countFailingSubscriptions` (SQL + service);
  `formsService.countPublished` and `content.countPublishedByType` on new
  `DocumentRowStore.countDocuments`; form submission counts via `formSubmissions.counts`; team MFA only
  when the policy is on.
- **Review fixes (three independent reviews: standards, spec, DDD):**
  - P0 audit leak fixed: shared `filterVisibleAudit` + `evidenceAuditSubjectPermissions` used by
    `/api/evidence/audit` and the overview (`commerce.order` rows require `commerce:orders_view`).
  - P1 schedules removed from the tenant aggregate (global `/api/platform/schedules` needs the platform
    operator guard/`PLATFORM_AUDIT_READ`; belongs to the platform overview follow-on).
  - P1/P2 capped setup checks ended (`webhooks_failing` SQL count; published form/template existence via
    document counts instead of 200/50-row lists).
  - Email-provider setup uses `secrets.resolveCommsCredentials` readiness; publish setup items require
    `content:publish` (editors no longer see tasks they cannot complete).
  - `fetchAgentTasks` gained an explicit 100-row page (the agent probe's `+` is now truthful); metrics
    have hrefs; activity shows actor; dead labels removed; Go-to includes account links.
  - Production build fixed: `analytics/adapters/clickhouse.ts` imported `clickhouse/migrate.ts` outside
    `rootDir`, so `pnpm -r build` failed on main. Shared migration reader moved to
    `src/domains/analytics/adapters/clickhouse-migrations.ts`; CLI re-exports it.
  - Full-suite flake root-caused: the auth guard treated a token carrying only declared **vertical**
    role claims as a role-less service account and called ZITADEL `ListAuthorizations` for the
    requested org (MCP authorization tests timed out under load). It now falls back to ZITADEL only
    when both kernel and vertical permissions are empty; regression test in
    `kernel/auth/http/guards.test.ts`; the 22 MCP tests now run fast without IdP latency.
- **Known limits recorded in the decision doc:** agent/extension overview probes stay client-read and
  page-capped (100 / 50); platform overview remains separate; narrow roles (analyst/replay/trace/flags)
  get status + own inbox + links only (O9/analytics follow-up); partial failures show the page banner with
  retry; team MFA read is N+1 ZITADEL calls on load.
- **Evidence (run):** `pnpm -r typecheck` exit 0; `pnpm check` exit 0 (7 pre-existing warnings);
  `pnpm check:contracts` exit 0; `pnpm check:deploy` + `pnpm test:deploy` 93/93 exit 0;
  `pnpm -r build` exit 0 (full production build; server `rootDir` failure fixed);
  `pnpm clickhouse:migrate --status` exit 0.
  Targeted: `composition/admin-overview.test.ts` 11/11, `contracts/admin-overview.test.ts` 2/2,
  `client overview-model` 5/5, evidence routes 7/7, workflows store 4/4 + subworkflow-park 22/22,
  document partition 5/5, admin-nav 5/5, validate-spec 6/6, catalog completeness 4/4,
  no-hardcoded-copy both, admin status 4/4. Real Postgres (explicit `DATABASE_URL`):
  `routes/admin-overview-sources.integration.test.ts` 3/3 and
  `domains/workflows/store.integration.test.ts` 10/10 (13/13). Full `pnpm test` final run: **875 passed
  files + 21 skipped (896), 5906 tests passed / 70 skipped, exit 0** (the two earlier failures were fixed:
  `admin-nav` now derives from the account items; the MCP timeout was the vertical-role auth guard bug above).
- **Live walk (stack restarted; 3300 API / 8787 edge / 5173 client):** API `/api/admin/overview` as
  admin returns attention/metrics/setup/activity/notifications/scheduled/backlog all `ok`, setup 5,
  activity 8; analyst gets only status + own inbox (all domain sections `unavailable`); editor gets
  forms metrics/attention `ok`, setup `unavailable` (publish-gated), no audit/scheduled/backlog.
  Browser reload of `yogastore.localhost:5173/admin` renders all sections, "overview" title once, Go to
  now includes My account + Account security, activity shows actor, metrics have hrefs.

## Resume

Nothing pending in this lane. Start the stack with `.\dev.cmd` (or `pnpm dev:stack`); one run owns
the ports, and a second run stops the first instead of racing it. The production env contract (one
schema validated at boot, required only when `NODE_ENV=production`, values declared per overlay) is
still the next owner decision queued; the copy ratchet in `AUDIT-HARDCODED-COPY.md` remains the
queued follow-up if the owner picks it up first. The spec-authoring-syntax decision is recorded; if
picked up, start with the AI-editor incremental patch/truncation issue (option D) or the JSX-like
parser pilot (option C), not an OpenUI renderer migration.
The admin overview server aggregate + review fixes are implemented, verified and pushed in commit
`389b08a7` on `main` (full `pnpm test` 875/896 files, 5906 passed / 70 skipped, exit 0; `pnpm -r build`
exit 0; live walk done). This progress note is a docs-only follow-up. Nothing else pending.

## 2026-12-15 — remove the duplicate "Go to" grid from the admin overview

Owner feedback: the sidebar already lists every area the session can open (permission-projected), so the
overview's "Go to" card grid repeated the same navigation.

- **Removed the duplicate navigation:** `AdminHome` no longer maps/renders `links`; `adminHomeSpec` no
  longer passes `links`/`linksConfig`; the catalog `AdminHome` schema drops `links`, `linksConfig`,
  `linksTitle`, `linksDescription`; `adminOverviewLabels` drops the two labels.
- **Removed the dead quick-link vocabulary:** `adminHomeLinkConfig`, `adminHomeLinkLabels`,
  `adminHomeLinkSources`, `adminHomeLinkDescriptions`/`adminHomeExtensionDescriptions` and the export
  `extensionAdminNavDescriptions` are gone. The generic dashboard-links filter in the edge projection
  stays for other layouts.
- **Test updated:** `admin-nav.test.ts` now asserts the sidebar still carries the extension `orders` panel
  and that the overview spec has no `links`, `linksConfig` or `linksTitle` props.
- **Live verify:** reloaded `/admin` — "Go to" is gone; sidebar still shows all areas including Orders,
  My account and Account security; description now "What needs your attention right now, and what
  happened recently."
- **Gates (rerun after this change):** targeted 7 files / 36 tests passed; `pnpm check` exit 0 (7
  pre-existing warnings); `pnpm check:contracts` exit 0; `pnpm -r typecheck` exit 0; full `pnpm test`
  **875 passed files + 21 skipped (896), 5906 passed / 70 skipped, exit 0**; `pnpm -r build` exit 0.

## 2026-12-15 — merge Account security into My account

Owner feedback: the Account section had two links ("My account" and "Account security"); merge them.

- **One page:** `admin_account` now renders `AccountAdminForm` (identity, abilities, avatar/profile, password)
  followed by `AccountSecurityForm` (TOTP enrollment) and mounts `loadAccountSecuritySession`. The embedded
  security card shows its own title/description in admin mode; the old outbound "Account security" link,
  "Manage authenticator" hint and their labels/schema fields are gone. The duplicate Sign out button on the
  account page was removed (the sidebar keeps Sign out).
- **One destination:** `adminShellNavConfig.accountItems` / `adminShellNavLabels.account` have only the
  `account` entry. The `adminAccountSecuritySpec` and `admin_account_security` layout are retired;
  `/admin/settings/security` remains a compatibility alias path on `admin_account`. The public storefront
  `/account/security` layout/spec is unchanged.
- **Tests updated/added:** nav rules (one self-service item), platform routes (security alias resolves to
  `admin_account`), surface coverage (admin account rows include both components), account catalogue (inline
  security element validates + no `admin_account_security` layout), account-admin abilities/link assertions.
  Targeted 9 files / 103 tests passed.
- **Live verify:** `/admin/settings/account` and `/admin/settings/security` both render one "My account" page
  with identity, abilities, profile, Password and an inline "Two-factor authentication" card; the Account
  sidebar section shows only "My account".
- **Gates:** `pnpm -r typecheck` exit 0; `pnpm check` exit 0 (7 pre-existing warnings); `pnpm check:contracts`
  exit 0; full `pnpm test` **875 passed files + 21 skipped (896), 5905 passed / 70 skipped, exit 0**;
  `pnpm -r build` exit 0.

## 2026-12-15 — Dashboard naming and collapsible extension nav groups

Owner feedback: give the overview a better name, make the sidebar support expand/collapse per menu item, and allow
a group of extension-defined admin panels (Orders as a group).

- **Rename:** the landing page is now **Dashboard** in the sidebar and panel title (`adminShellNavLabels.nav.home` and
  `adminHomeSpec.title`); the route id stays `home`.
- **Nav tree:** `navItemConfigSchema` now accepts optional `href`, `children` and `defaultExpanded`; `AdminNav` renders
  link or collapsible group nodes with a chevron and `aria-expanded`; `AdminShell`/`resolveNavItems` recursively label
  the tree. The edge `filterNavItems` filters children recursively and prunes a group left with no visible child.
- **Extension groups/order:** `ExtensionAdminContribution` gains `groups` (`section`, `id`, `label`, `description?`,
  `order?`, `defaultExpanded?`); panel nav gains `group?`/`order?`. Groups and ungrouped panels are sorted by `order`
  (declaration order breaks ties); a panel referencing an unknown group or a duplicate group id fails loudly at
  composition. Commerce now declares an **Orders** group (`orders_group`, order 10, expanded) containing **All orders**
  (`orders` route `/admin/orders`, order 0).
- **Tests updated/added:** extension declaration/ordering/unknown-group tests; nav seed asserts the Orders group and
  labels; nav-rules recurses links for permission coverage; edge filter nested-group/prune test; AdminNav toggle test;
  parsed shell props nested-group test. Targeted 11 files / 70 tests passed.
- **Live verify:** `/admin` shows **Dashboard**; the sidebar shows an Orders group with **All orders**; clicking Orders
  sets `aria-expanded=false` and hides the child, clicking again restores it.
- **Gates:** `pnpm -r typecheck` exit 0; `pnpm check` exit 0 (7 pre-existing warnings); `pnpm check:contracts` exit 0;
  full `pnpm test` **875 passed files + 21 skipped (896), 5910 passed / 70 skipped, exit 0**; `pnpm -r build`
  exit 0.

## 2026-12-15 — sidebar sections, merged auth page, full-width cards

Owner feedback after testing the Dashboard/nav change:

- **Orders flat again:** reverted the commerce `Orders -> All orders` group. The generic extension grouping/order
  capability stays; commerce's single panel is a direct `Orders` link.
- **All labelled sections collapsible:** `AdminNav` renders Settings, Observability and Account headers as toggles
  (`aria-expanded`), using the same collapsible node machinery as extension groups. Edge filtering/nesting is
  unchanged.
- **Auth settings + Login appearance merged:** `adminAuthSpec` renders `AuthSettingsForm` and `LoginBrandingForm` on
  one page at `/admin/settings/auth`; `/admin/settings/login` is an alias on `admin_auth`, `admin_login` and the
  Login appearance nav item are retired. `AuthSettingsForm`'s outbound link and label/schema are gone;
  `LoginBrandingForm` renders its own full-width card, uses the `auth` write scope, and the stale "Publish to..."
  copy/unused publish labels were removed.
- **Full-width cards:** account security now uses `max-w-3xl` like the other account cards; auth/login branding cards
  use `max-w-3xl`.
- **Login layout style checked and fixed:** the server overlay already patched `AuthLayout.layout`; the split brand
  panel was `hidden lg:flex`, so below the 1024 px breakpoint it looked like centered. It now renders at all widths
  (stacked above the form on narrow screens); an `AuthLayout` test covers it. No setting was removed.
- **Commit:** `ce859aea` (`fix(admin): collapsible sections, merged auth page, full-width cards`).
- **Evidence:** targeted 13 files / 131 tests + AuthLayout 2/2; `pnpm -r typecheck` exit 0; `pnpm check` exit 0 (7
  pre-existing warnings); live walk showed one account page, merged auth page, flat Orders link, collapsible
  sections, and split login panel after Save.

## 2026-12-15 — resource_timing feedback loop + dev stack readiness

Owner showed Analytics → Events by type with `resource_timing` at 179,116 (193,043 in ClickHouse) and repeated dev
stack timeouts. Root cause and research are in
`docs/2026-12-15/DECISION-BROWSER-TELEMETRY-SELF-INSTRUMENTATION.md`.

- **Root cause:** the browser SDK's resource observer observed its own `/api/analytics/track` POST, emitting another
  `resource_timing` event and another batch; the loop flooded API/ClickHouse, raised API boot to ~190 s and helped
  push the Rancher node into NotReady/readiness-probe timeouts. `reportNavigation` also re-registered observers and
  `destroy()` never disposed them; web-vitals off disabled all performance observers.
- **SDK fix:** telemetry endpoints (configured analytics/errors/spans/flags/replay endpoints) are excluded from
  resource entries; `startObservers` is idempotent; navigation/resource observers are independent of web vitals;
  `dispose()` disconnects observers and `sdk.destroy()` calls it. This follows the self-transport exclusion practice
  used by Sentry/OpenTelemetry browser instrumentation.
- **Product fix:** `initBrowserObservability` opts out of `captureResourceTiming` (no product consumer), keeping web
  vitals/navigation timing. Removed 193,043 historical `resource_timing` rows from dev ClickHouse.
- **Dev launcher:** `scripts/dev.mjs` strips ANSI before the compile-line match, accepts an HTTP `/main.js` fallback
  (rspack serves it only after a compile), fails fast when a child exits before readiness, and defaults to a 300 s
  per-stage timeout. Verified: after the fix `stack ready in 66.6 s` (API 44.0 s, edge 56.4 s, client 66.6 s) vs
  API 189.7 s / stack 211.6 s before; the old API logs also showed ClickHouse timeouts and Postgres/Redis ECONNRESET
  from the runaway load.
- **Tests:** new `packages/browser-sdk/src/modules/performance.test.ts` 3/3 (telemetry endpoint ignored, observers
  registered once/disposed, capture flags independent); `init-subsystems` 8/8; `pnpm --filter @noname/browser-sdk
  build`, `pnpm --filter @noname/client typecheck`, `pnpm --filter @noname/client build`, `node --check
  scripts/dev.mjs`, `pnpm check` (7 pre-existing warnings) all exit 0. The full suite was cancelled at the owner's
  request (run only edited surfaces); the last full-suite run on the prior tree is recorded above.
- **Note:** existing browser tabs keep the old SDK until reloaded (Ctrl+Shift+R); reload open app tabs before judging
  the event count. Historical `resource_timing` rows were deleted manually from the dev cluster (not code).
- **Infra caveat (Rancher Desktop/WSL):** the cluster also went NodeNotReady during the investigation while the
  host was at ~85% CPU / ~500 MB free RAM and the 4 GB WSL VM was ~80% used; all pod readiness probes timed out
  together and Postgres restarted. The analytics loop is now fixed, but this machine still needs Rancher Desktop
  restarted / more free memory if the node goes NotReady again; that is the known E-01/E-02 local-stack issue in
  `docs/progress/ISSUES.md`.

## 2026-12-15 — replay retention sweep goes daily

Owner asked why the `replay-retention-sweep dry-run` lines appear every two minutes and decided it must run once a
day. Those lines were the scheduled retention-check job, not the Session Replay page; the old `*/2 * * * *`
cadence was demo-only and dry-run was (and remains) read-only.

- **Definition:** `replay-retention-sweep` now defaults to `30 4 * * *` (daily 04:30) and its description no longer
  promises a two-minute log stream. It still ships `dryRunDefault: true`; enabling deletion remains an owner action
  on the schedules surface.
- **Existing default rows:** `ScheduleDefinition` gained optional `retiredDefaultPatterns`; `ensureDefaults` now
  updates only auto-created (`isDefault`) rows still on a retired default pattern to the current default. Custom
  schedules and operator-chosen patterns are left alone. This avoids requiring a data migration while not silently
  rewriting an operator's schedule.
- **Live verify:** the existing dev row is now
  `00b0786d-... | replay-retention-sweep | 30 4 * * * | is_default=true | dry_run=true | paused=false`.
- **Tests:** schedules definitions, schedules HTTP surface and service tests **3 files / 15 tests**; server typecheck
  exit 0; `pnpm check` exit 0 (7 pre-existing warnings). Full suite not re-run (owner asked for edited surfaces).
- **Commit:** `e76cd87f`.

## 2026-12-15 — Session Replay UX proposal (approved; implementation below)

Owner reviewed the current Session Replay page, asked for a written document with all options and a
recommendation before any implementation, and will read/approve it.

- **Created:** `docs/2026-12-15/DECISION-SESSION-REPLAY-EXPERIENCE.md` (proposal, no application code).
- **Current-state inventory:** one page stacks the visitor table, nested session list, player card and
  retention card; `hasChunks` is metadata presence while `available` is a first-chunk HEAD; `Check storage`
  repeats that HEAD and the client also auto-probes on visitor expand; the player is rrweb-only.
- **Options:** do nothing, minimal cleanup, flat playable-session list + master-detail player
  (recommended), two-page list/detail, visitor-first master-detail, full evaluation workbench.
- **Recommendation:** Option B, with server-side playable-only flat session rows, human labels, `?session=`
  deep links, diagnostics drawer, retention tab, no hidden-session client cache, and bounded/cached
  availability later. Console/network/DOM evaluation is a separate capture phase because the current
  recorder only records rrweb.
- **Owner decisions:** the owner approved the recommended choices on 2026-12-15 and asked to implement them.
- **Commit:** `78371130` (docs only).

## 2026-12-15 — Session Replay Phase 1 implemented

Owner approved the recommendation and asked to implement it; also asked the decision doc to show the currently
implemented parts.

- **Server/API:** `listReplaySessions` returns a flat `sessions` list. It drops no-key rows and sessions past
  retention before probing, keeps only sessions whose first chunk is `present`, and throws a 503 storage-outage
  error instead of returning stale rows. The route returns 503 when replay storage is not configured. The
  contract adds `firstTimestamp` for duration, removes visitor grouping and `hasChunks`, and the route no longer
  accepts `hasChunks`.
- **Client:** one flat playable-session list + one player (master-detail on desktop, list/player views on
  mobile). Rows use person name/email or `Anonymous visitor #XXXX`, timestamp and duration; no UUID/chunk/column
  in the primary list. `?session=<id>` drives selection, deep links, reload and Back/Forward; opening a row
  updates the URL. Retention is a separate tab; Diagnostics is a collapsed disclosure with full id, chunk
  count/keys and copy. Selection is cleared when its session leaves the playable list.
- **Removed from main UI/actions/state:** `Show unavailable`, `Only sessions with stored chunks`, `Check
  storage`, `Load chunk`, Chunk column, chunk preview, per-row probes and blob-probe state; old actions
  `loadReplayChunk`/`probeReplayBlob` replaced by `clearReplayPlayback`. Labels/specs updated ("Playable recordings
  only..." and `Anonymous visitor`).
- **Docs:** `docs/2026-12-15/DECISION-SESSION-REPLAY-EXPERIENCE.md` updated with an implementation note showing
  the current API/UI and the Phase 1 scope; Phase 2 (timeline/pagination/cached availability) and Phase 3
  (console/network/DOM capture) remain follow-ons.
- **Evidence:** targeted replay/catalog/layout tests **16 files / 100 tests**; typechecks for server, contracts,
  client, catalog and layout-defaults; `pnpm check` exit 0 (7 pre-existing warnings). Live browser walk on the
  running stack: flat playable rows with labels/durations, direct `?session=` reload plays the recording, player
  shows 132 rrweb events, Diagnostics opens, Back returns to the list, mobile list/player split and Retention
  tab work. Full suite not re-run (owner asked for edited surfaces).
- **Commit:** `3cbdb991`.

## 2026-12-15 — Session Replay follow-ups M1/M2 (keyset pagination, availability cache, timeline)

Owner asked to continue the follow-ups one at a time, with proper scalable server-side pagination/cache rather than a
client/offset shortcut, then code review, fix findings, a sidebar-browser walk, and commit. M1 and M2 shipped; the
remaining milestones are queued in `docs/2026-12-15/RFC-SESSION-REPLAY-FOLLOWUPS.md`.

- **M1 server pagination:** `listReplaySessionRefs(orgId, {limit, from, to, cursor, userFilter})` replaces the two
  id-only reads. ClickHouse returns `(sessionId, lastTimestamp)` ordered by `max(timestamp) DESC, sessionId DESC`;
  the opaque `cursor` is `{lastTimestamp, sessionId}` and is applied in `HAVING` (keyset, no OFFSET). The user-filter
  path is a subquery over the same event table, so page order is the session's real last activity. The page asks for
  `limit + 1`; default 50, max 100; malformed cursor is `400 INVALID_CURSOR`; `nextCursor` is built from the last raw
  ref so hidden rows cannot skip a page.
- **M1 availability cache:** `replay-availability-cache.ts` is a bounded (20k, LRU) TTL (30 s) single-flight cache;
  only `present`/`missing` are cached, `unavailable` is retried, and `clear()` bumps a generation so an in-flight
  pre-purge probe cannot restore a stale "present". Route list uses bounded concurrency 8 via
  `platform/concurrency.mapWithConcurrency`; manual retention apply and the **scheduled sweep** both invalidate the
  shared cache (the sweep calls the same invalidation hook).
- **M1 contract/client:** `replaySessionsSchema` adds `nextCursor`; `limit` default 50/max 100. Client page controls
  are **First / Previous / Page N / Next** with a cursor-history stack (Next replaces the rows; Previous/First go
  back); a deep link walks pages until its session is found. The follow-up initially shipped "Load more" append; the
  owner rejected it because it had no page numbers/back control. The flat `state[path]` append lookup was also a
  latent bug (handler state is nested; `stateAt` now reads slash paths) before append was removed.
  Contract/server/agent callers updated; the agent read tool maps refs to ids.
- **M2 timeline:** `replay-timeline.ts` derives navigation/click/input/custom markers from rrweb events (safe
  pathname only; URL query tokens stripped; max 200; repeated chunk-checkout Meta events with the same pathname are
  deduped). The player renders the marker list only when non-empty and calls `rrweb-player.goto(offset, true)`.
  Labels are flat spec props; no unused startedAt/duration/empty-panel knob remains.
- **Review fixes:** dual Standards+Spec review run on the diff. Fixed hard findings (RFC claimed progress evidence
  before it was written; RFC lacked alternatives/precedent; the scheduled sweep did not invalidate the cache
  initially). Fixed judgement findings that mattered: reused `mapWithConcurrency`, named the list-options type,
  reused `toClickHouseTimestamp`, narrowed timeline labels, removed unused timeline fields, added cursor/user-filter
  adapter coverage, filtered-short-page coverage, manual-apply + scheduled-sweep invalidation tests, and a
  `ReplayPlayer` marker→goto test. Note: the three replay caches (retention, identity, availability) still share a
  TTL/single-flight shape; extracting one shared utility would touch two pre-existing caches and was left out of this
  milestone (no behaviour defect, judgement smell only).
- **Evidence:** final targeted run **22 files / 135 tests** (server replay sessions 17, cache 3, sweep 14, ClickHouse
  adapter 5, routes 25, read-auth 11, route contracts 6; contracts 3; client action 2, replay UI 10, timeline 2,
  ReplayPlayer 1, label encoding 2; catalog + layout defaults suites); affected typechecks server/contracts/client/
  catalog/layout-defaults exit 0; `pnpm check` exit 0 with 7 pre-existing warnings. Live sidebar-browser walk on the
  running stack: signed-in admin `/admin/settings/replay` showed 50 playable rows with human labels/durations; page
  controls showed `Page 1`, `Next` became page 2 (2 rows, Next disabled, First/Previous enabled), `Previous` returned
  to page 1 (50 rows), and `First` returned from page 2; direct `?session=` URL showed the player with 49 rrweb events;
  Timeline showed `Navigation · /login`, inputs and `Navigation · /admin/settings/replay` (duplicate chunk Meta
  suppressed); Diagnostics opened; Back returned to the list; Retention tab rendered. Browser-authenticated API probe
  at `limit=10` returned 10 first-page ids, a non-empty opaque cursor, and a disjoint second page. Full suite not
  re-run (owner asked to test edited surfaces).
- **Commit:** `c42ca053`.

### Decision (D8), alternatives

Chosen: keyset `(lastTimestamp, sessionId)` cursor, bounded page, and a bounded TTL/single-flight availability cache
with generation-scoped clear. Rejected: keeping `LIMIT 500` (older sessions unreachable, N probes per refresh);
`OFFSET` (ClickHouse scans the skipped groups, insert shifts duplicate/skip rows); no cache (repeated HEADs); and
persisted/bucket-listing availability (more write-path and adapter surface than needed now). Precedent: cursor APIs
such as GitHub REST and Stripe `starting_after`, and standard single-flight cache-aside (Go `singleflight`); the repo's
retention/identity caches already use TTL + single-flight shapes. Full option table is in RFC §6.

**Pagination UX correction (D9):** The first M1 client shipped "Load more" append. Live use showed the UX problem:
no page numbers and no way back to page 1; the append also replaced the list until the nested-state lookup was fixed.
The owner asked for page switching. Replaced with **First / Previous / Page N / Next** and a cursor-history stack
(`pageCursors`): Next pushes the server cursor and replaces rows, Previous pops, First requests page 1 through the
normal filter reset. State is reset on search/refresh/retention reload; URL selection is unchanged. The append code
and its action parameter were removed. Alternatives considered: keep append/infinite scroll (rejected: no page
identity/back control); numbered pages with OFFSET (rejected: same scan/shift problem D8 avoided); numbered pages
over keyset history (chosen, no total-page query required). Verified live with 50-row page 1 and 2-row page 2:
Next/Previous/First changed `Page N` and returned the correct rows; no Load more control remains.

## Resume

The admin overview server aggregate + review fixes are in commit `389b08a7`; the duplicate "Go to" grid
removal is in commit `9f13f251`; the Account security / My account merge is in commit `474e535b`; Dashboard
naming + collapsible extension nav groups are in commit `a15e5d31`; the sidebar/auth UX follow-up is in commit
`ce859aea`; the browser telemetry feedback-loop + dev launcher fix is in commit `d2054ebc` (this note is a
docs-only follow-up); the replay-retention sweep is now daily in commit `e76cd87f`; the Session Replay UX
proposal is in commit `78371130`; the owner approved the recommendation and Phase 1 is implemented in commit
`3cbdb991` (including the updated decision document); follow-up M1 (server keyset pagination + availability cache)
and M2 (interaction timeline) are in commit `c42ca053`, with remaining milestones queued in
`docs/2026-12-15/RFC-SESSION-REPLAY-FOLLOWUPS.md`; the numbered First/Previous/Page N/Next pagination correction
(replacing Load more) is in commit `6ceb5f8f`. The last full `pnpm test` on an
earlier tree (`a15e5d31`) was 875 passed files + 21
skipped (896), 5910 passed / 70 skipped, exit 0, with `pnpm -r build` exit 0. After the owner asked to test only
the edited surfaces, the final follow-up ran targeted tests (browser SDK performance 3/3 + init-subsystems 8/8,
admin/auth/status targeted suites earlier), typecheck, SDK/client builds and `pnpm check` — all green; the full
suite was cancelled and not re-run. Live walks covered Dashboard, collapsible sections, merged account/auth
pages, and a fresh dev stack `stack ready in 66.6 s`. The replay proposal is approved and Phase 1 is implemented.
No further Phase 1 work is pending. The M1/M2 follow-up is 22 files / 134 tests with affected typechecks and
`pnpm check` green; live walks covered the flat playable list, human labels, `?session=` reload, Timeline
navigation/input markers, Diagnostics, Back, Retention and browser-authenticated cursor pages. M3-M7
(console/network/DOM capture, error/trace markers, highlights/sharing) are queued one at a time in the RFC.
Next action: none for Phase 1 — restart the stack with
`.\dev.cmd` (or `pnpm dev:stack`) when needed, but first reload/hard-refresh existing app tabs so they pick up
the fixed browser SDK. The Rancher Desktop/WSL host remains memory-tight (known E-01/E-02), so if the node goes
NotReady again restart Rancher Desktop. The queued owner decisions in the earlier Resume (production env
contract, hardcoded-copy ratchet, spec-authoring syntax) remain unchanged.

---

## 2026-12-23 — AI-native evaluation (read-only, owner request)

Owner asked: evaluate whether Noname is AI-native from the ground up (docs + code, no infra, no test gate). Deliverable written to `docs/2026-12-23/AI-NATIVE-EVALUATION.md` (the folder already existed with only `EVALUATION-LOCALE-ROUTING.md`).

Method: pinned HEAD = `0974e10f` (CI `51136859989` on `e4555fe4` = success). Two verification agents ran: one traced the AI-native vision across 20 documents 2026-05 → 2026-12; one verified the 12-19 build plan's claims against the tree by grep/file reads at HEAD (gateway.ts, native/, run-tree schema, traces ClickHouse migration, agent-eval domain, authority, MCP routes, rate-limit). Cross-checked both against the project's own gate records (`ACCEPTANCE-MATRIX.md` re-checked 12-21, three run-state close snapshots 12-21/12-22, `WALK-UNIFIED-ALL-LANES.md`). The two agree on every row.

Verdict: **Yes on identity and process; yes, as of 2026-12-21/22, substantially on runtime architecture — with named gaps.** Key supports: "AI is Your Team Member" positioning since 2026-05-23 (`PRODUCT.md`); coordinator/lane/reviewer fleet under `AGENT-CONTROL-PLANE.md` + `AGENT-OPERATING-CONTRACT.md`; governed runtime merged and gated (Mastra removed, `git grep @mastra` = 0 hits; single invokeCapability seam; run-tree/budget envelopes mig 0018/0019; traces unified in ClickHouse, 36-span live tree; eval fixture 13/13 + live golden 2/2; approval authority + UI merged `fa1d7491`/`d5d29c1a`; MCP default-deny verified; legacy approvals dropped `ca7bdb6f`). Key gaps recorded, not hidden: AR-F1 fairness SLOs FAIL/unstable (advance p95 2,325 ms vs 25 ms, no scale claim); LLM provider/key/model governance RFC-only (no implementation, no spend attribution); autonomous mode deliberately nonexistent (11-07 migration doc); email notifications env-blocked; chain eval fixture-only; legacy executor remains for non-orchestrate task types; pre-existing `pnpm verify` blockers unchanged. Honest historical note: the Sept-14 authoritative roadmap contained zero agent work — the vision was demoted then re-promoted Nov–Dec and executed.

The stale "nothing implemented" header in `AGENTIC-RUNTIME-BUILD-PLAN.md` (12-19) is superseded by the 12-21 close (`goalComplete: true`, final `c963e3d7`) — noted in the doc.

Checks actually run this session: file reads + `Get-ChildItem` listings + git grep/log via the verification agent's report (all cited inline in the doc); no tests run, no infra touched, no source changed — read-only evaluation as scoped. Known unread ranged middles (declared in doc §8): `AGENT-CONTROL-PLANE.md` L61–189, build-plan L493–548.

## Resume

Evaluation is complete and delivered; no pending work from this request. Next action: none for this task — the owner may review `docs/2026-12-23/AI-NATIVE-EVALUATION.md`; its §7 checklist lists the re-evaluation steps (live golden re-run, AR-F1 load re-run, provider-governance decision, repo-wide `pnpm verify`). Start from HEAD `0974e10f` if picking up follow-ups. The earlier queued owner decisions (production env contract, hardcoded-copy ratchet, spec-authoring syntax) and M3–M7 replay milestones remain unchanged.

---

## 2026-12-24 — People & access width/unification analysis (read-only, owner request)

Owner asked whether Team members and Content access should be unified, why the tables/cards leave
the right side empty, and whether the fixed widths are the responsive problem. Scope was explicitly
analysis only, no code. Deliverable: [`docs/2026-12-24/ADMIN-PEOPLE-ACCESS-UX-ANALYSIS.md`](../2026-12-24/ADMIN-PEOPLE-ACCESS-UX-ANALYSIS.md).

Source findings: Team members root `max-w-3xl` at `UsersAdminForm.tsx:141` with invite card
`max-w-xl` at `:178`; Content access root `max-w-2xl` at `ScopeAdminForm.tsx:302`; shell is a
non-collapsing `w-56` aside plus fixed `p-8` (`AdminShell.tsx:31-46`). At 1440px the admin content
area is about 1152px, so those pages leave ~384px / ~480px empty on the right; at 375px the fixed
sidebar leaves ~87px of content after padding. Table wrappers already scroll (`table.tsx:9-13`),
so the failure is width choice and shell responsiveness, not clipping.

Verdict recorded: unify the **frame**, not the forms. Recommended one Access area with
People / Teams / Folder access tabs, shared full-width list container, capped form columns, invite
as a button/drawer, collapsible sidebar; keep the two authority models and deep links separate.
Rejected: widening only these two pages, removing every max width, or merging both into one long
CRUD page. Inner Content-access "Team members" label should be renamed to avoid collision with the
staff page. OSS precedent checked: Medusa (Users, Invites, Roles separate; row detail and invite
action), Directus (users vs access control), Grafana ("Users and access" grouped pages), Payload
(collapsible sidebar for horizontal space).

No tests, builds or live walks were run because no source changed; the browser was signed out, so
the width numbers are calculated from the layout classes. Next action: owner review of the analysis
and a decision on the recommended three-tab IA vs the conservative two-route option. Start from
HEAD `08fa3ea2` if implementing; no implementation was started.

---

## 2026-12-28 — operating contract: no shortcuts, no compatibility layers (owner instruction)

Owner updated the pre-production rule: solve the root cause with the scalable shape, no shortcuts,
and no backward compatibility. Updated [`docs/AGENT-OPERATING-CONTRACT.md`](../AGENT-OPERATING-CONTRACT.md):

- **§3 rules** now state: no shortcuts (fix the mechanism, design for the general case);
  no compatibility layer (pre-production: no shims, aliases, re-exports, legacy flags, fallback
  branches, dual read/write, deprecated fields or versioned endpoints); delete the old path and
  update every caller/contract/seed/test/doc in the same change; no backfills (forward schema
  migration plus dev reset/recreate and re-seed); go to the latest shape immediately with no
  deprecation window or parallel path.
- **§8 definition of done** gained the no-shortcut/no-compat/no-backfill check; **§9 forbidden**
  names shortcut patches, compatibility shims, legacy paths, dual read/write and data backfills.
- **`AGENTS.md`** binding summary now says "no shortcuts or compatibility layers".

Docs-only change; no tests, build or live walk run (no code or contract surface changed).
Base HEAD `624a25e5`.

## Resume

Nothing pending from this update. Next action: agents follow the updated §3 at their next change.
Start from this docs commit on `main`; earlier queued owner decisions (production env contract,
hardcoded-copy ratchet, spec-authoring syntax, admin People & access IA) remain unchanged.

---

## 2026-12-28 (later) — host leases and deterministic dev control CLI (owner approved)

Owner approved the coordination design: one environment lease + one integration lease per host, solo runs keep
review gates mandatory and uncapped, worktree cap 3, no DSH plugin, reset+seed only when the claim needs it.
Implemented:

- [`scripts/dev-control.mjs`](../../scripts/dev-control.mjs) — pure lease/worktree/reset helpers: explicit-release leases, monotonic
  generations, 3-slot worktree cap, token-owned registry lock with stale recovery, schema-reset SQL, host
  worktree parsing.
- [`scripts/dev.mjs`](../../scripts/dev.mjs) — single control entry point: `bun run env status|start|ensure|stop|restart|reset|lease|worktree`,
  `--json` stdout-clean output, explicit `--owner`/`--run` identity, primary-checkout host state, lease generation in
  `stack.json`, heartbeat/loss handling, `ensure` SHA+lease verification, safe process/port handling, reset
  dry-run/allowlist/stop verification and stack start for API-backed seeds. Root `env` script added; `dev:stack`
  remains the foreground launcher.
- [`scripts/dev-cli.test.mjs`](../../scripts/dev-cli.test.mjs) and [`scripts/dev-control.test.mjs`](../../scripts/dev-control.test.mjs) — 17 tests covering lease fencing,
  generation monotonicity, lock recovery, worktree cap, reset SQL, CLI identity/options/refusal/no-kill state safety.
- [`docs/2026-12-28/COORDINATION-AND-ENVIRONMENT-CONTROL.md`](../2026-12-28/COORDINATION-AND-ENVIRONMENT-CONTROL.md),
  contract §7/§8, AGENT-CONTROL-PLANE, COORDINATOR-CONTINUITY, AGENTS.md and the four Noname/backlog skills.
- `scripts/README.md` local commands now use Bun (no pnpm); `dev.cmd` removed (Bun is the entry point);
  `remote-infra wait` now requires explicit identity/held leases and starts via `bun run env start`.
- Stale duplicate `skills/noname-dev/SKILL.md` removed (`.dsh/skills` is canonical).

**Root cause found during verification:** an exploratory `env start --no-kill --only api` failed after
`startForeground` had already written the PID/state files, clobbering the live stack's PID file and state. Fixed
by moving the port preflight before claiming PID/state; added the no-kill regression test that proves existing
state is untouched. The accidental lease was released, the live PID file restored, and the bogus state removed
without stopping the healthy stack.

**Evidence (run on this tree):**

- `bun test scripts/dev-control.test.mjs scripts/dev-cli.test.mjs` — **17 pass / 0 fail**, exit 0.
- `bun lint --no-script` on the five changed scripts — clean; `bun fmt --no-script --check`/format clean;
  `node --check` on `dev.mjs`, `dev-control.mjs`, `remote-infra.mjs`.
- `bun run docs:check` — **60 pages, 0 errors**, 49 pre-existing staleness warnings.
- `bun run env status --json` — read-only, exit 0; live stack healthy, leases `lead/2026-12-26-admin-ux-rollout`
  active, worktree reservations active; existing stack state still lacks a lease generation because it was started
  before this change.
- `bun run env lease check both --owner lead --run 2026-12-26-admin-ux-rollout --json` — exit 0.
- Dual review by fresh standards + spec subagents; findings fixed (host-root state, explicit identity, option
  validation, lock ownership/stale recovery, non-expiring reservations, lease generation/heartbeat/ensure,
  primary-checkout worktree validation, JSON stdout, reset guards, tests). Remaining limits: launcher kill uses
  process image + recorded PID checks, not command-line/start-time identity; a failed start auto-releases only a
  lease this invocation newly acquired (an already-held lease remains for retry/release).

**Not run:** full `bun run verify` / `bun run build` and a live walk (the dev stack is in active use by another
coordinator; no destructive stop/reset was performed). The existing stack state will be upgraded by the next
`env ensure/restart` after writers stop.

## Resume

Implemented and pushed as `742f090a`. Nothing pending from this session's implementation. Next action: the active coordinator should inspect
`bun run env status --json` and, when writers stop, adopt the tracked generation with
`bun run env ensure --owner lead --run 2026-12-26-admin-ux-rollout` (it will restart the stack because the old
state has no lease generation/SHA match). Release worktree reservations when their lanes merge; keep the host
leases until handoff/closure. Start from `742f090a`. Do not run
`bun run env reset --yes` unless a schema/seed/from-scratch claim or the owner asks for it.

---

## 2026-12-28 (later still) — shared live-walk queue and common evidence doc (owner approved)

Owner approved the live-walk workflow after the proposal. Implemented:

- [`scripts/dev-control.mjs`](../../scripts/dev-control.mjs) — pure walk queue helpers: shared America/New_York
  date, request IDs, combined walk sessions, claim/complete state machine, fresh-reset enforcement, generated
  markdown rendering.
- [`scripts/dev.mjs`](../../scripts/dev.mjs) — `bun run env walk request|list|status|session|claim|complete|doc`:
  any lead/worker can request; only the environment lease holder claims/completes; claim requires a healthy stack at
  merged `main` SHA and is pinned to that SHA; multiple IDs share one walk session/browser pass; completion requires
  the same session/executor, result and evidence; failed/blocked walks are recorded, never rewritten as passed;
  `--fresh-reset` requests require `--fresh-reset-actual` for claim and for a passed completion.
- [`docs/progress/LIVE-WALKS.md`](LIVE-WALKS.md) — generated common queue/evidence document (initial empty render).
- Design doc §6, contract §6, backlog-coordinator/noname-backlog/noname-test skills, `scripts/README.md`.
- Tests: [`scripts/dev-control.test.mjs`](../../scripts/dev-control.test.mjs) and
  [`scripts/dev-cli.test.mjs`](../../scripts/dev-cli.test.mjs).

**Evidence (run):** `bun test scripts/dev-control.test.mjs scripts/dev-cli.test.mjs` — **23 pass / 0 fail**;
`bun lint --no-script` on changed scripts clean; `bun fmt --no-script --check` clean; `node --check` clean;
`bun run docs:check` — 60 pages, **0 errors**, 49 pre-existing warnings; `bun run env walk list --json` (read-only)
exit 0 with empty queue/doc path.

**Not run:** full `bun run verify`/`bun run build`/live walk (shared stack is in active use; no destructive
stop/reset). No real walk requests were created in the live host queue.

## Resume

Implemented and pushed as `acffd14f`. Nothing pending from the live-walk implementation. Next action: the active coordinator can `bun run env walk list`
at any point; lane/lead requests go through `bun run env walk request ... --owner <agent> --run <run>`, and the
environment lease holder claims/completes from a healthy merged-main stack. Start from `acffd14f`. Do not reset
unless requested/needed.
