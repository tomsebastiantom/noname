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

## Resume

Nothing pending. Start the stack with `.\dev.cmd` (or `pnpm dev:stack`); one run owns the ports, and a second
run stops the first instead of racing it. Next decision queued for the owner: the production env contract
(one schema validated at boot, required only when `NODE_ENV=production`, values declared per overlay).
