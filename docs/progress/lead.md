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

## Resume

Nothing pending. Start the stack with `.\dev.cmd` (or `pnpm dev:stack`); one run owns the ports, and a second
run stops the first instead of racing it. Next decision queued for the owner: the production env contract
(one schema validated at boot, required only when `NODE_ENV=production`, values declared per overlay). The copy
ratchet in `AUDIT-HARDCODED-COPY.md` is the queued follow-up if the owner picks it up before the env contract.
