# Observability phase 2 — unified errors, Sessions, Requests and browser spans

Status: active owner request (2026-12-30). Extends the merged L161/L162 wave described in
`docs/2026-12-29/OBSERVABILITY-WORKBENCH.md`.

## Final status (2026-12-30)

**Merged and pushed; wave gate green.** The three requested slices are in `origin/main`:

- **L163 unified error occurrences/issue lifecycle/release:** implementation `a05a673f`, review fixes
  `30badab0` + `0fd74423`; merged at `4c3c9d86`.
- **L164 sanitized browser spans + observable span store + HTTP tracing flake fix:** implementation
  `9f5eca08`, review fixes `50dc37f0` + `903c0777`; merged at `8da6056f`.
- **L165 Sessions workbench + Requests technical view:** rebased final branch HEAD `e5be5466`; merged
  by the lead service at `17df3c5f` (merge-train request `myapno5q-bd7acdeb`, affected gates exit 0,
  pushed). Current observed `origin/main`: `74b1cf8e` (includes the L168 docs merge on top).
- **Wave gate:** lead-service request `myaqs3ch-de70474b` passed `bun run verify` (exit 0) and
  `bun run build` (exit 0) on `74b1cf8e` (tree `b7149f4574fc6163f6d780691abf849f360f359e`).
- **Migrations:** ClickHouse `0005_error_occurrences` and `0006_observability_spans` applied to the
  dev ClickHouse; Postgres `0037_freezing_vermin` applied to the dev app DB. The real
  `postgres-issues.integration.test.ts` passed 3/3 after the raw-Date/timestamptz fix.
- **Reviews:** L163/L164/L165 each passed Standards + Spec/DDD dual review; delta reviews passed on
  every fix; final L165 rebase integration delta passed. Accepted residuals are recorded as D-rows
  `D-049`–`D-057` and `D-059`; the L165 candidate findings that were temporarily called D-048 and
  D-058 were fixed instead (the existing D-048 row is an unrelated agent-token finding).
- **AI explainer:** owner paused/rescinded it; no AI code or lane ran.
- **Stack for walk:** lead-service `stack_reset` request `myar1qka-f6155d5d` completed from
  `74b1cf8e`; API `/health` reports `analytics.ready=true`, ClickHouse schema head
  `0006_observability_spans`, applied 6/6. Stack generation was 61 at handoff.
- **Live walk:** not run by the coordinator; owner checklist is
  `docs/2026-12-30/OBSERVABILITY-PHASE-2-WALK-LIST.md`. The service owns the stack; the fresh
  reset+seed request is recorded in the handoff.

## Inputs

- Contract: `docs/AGENT-OPERATING-CONTRACT.md`
- Design of record: `docs/2026-12-29/OBSERVABILITY-WORKBENCH.md`
- Coordinator ledger: `docs/progress/coordinator.md`
- Run state: `.dsh/runs/2026-12-26-admin-ux-rollout/state.json`
- Base: local `main` `3d17d2a3` (includes the merged L161/L162 wave and the locally merged
  admin work-first lane). `origin/main` is `23191a34`; the locally merged lane is not pushed
  until this wave's gate is green.
- Lease holder: `lead` / `2026-12-26-admin-ux-rollout`
- Full gate: `bun run verify`; build: `bun run build`.
- Live UI gate: owner-owned live walk (standing instruction from the previous wave), run after
  the merged head is restarted by the owner. Lanes never start the stack or browser.

## Decisions

| Date | Decision | Options | Chosen | Why |
|---|---|---|---|---|
| 2026-12-30 | Error occurrences | Keep read-time grouping over `analytics_events`; new occurrence table | One ClickHouse `error_occurrences` table plus Postgres `error_issues` catalog/state | L161 grouping cannot hold worker/server errors, release or lifecycle state; a single occurrence shape makes browser/API/worker counts comparable |
| 2026-12-30 | Issue identity | Keep L161 browser-only SHA | One normalizer with service included; no backfill | Server/worker errors need stable grouping across services; old dev rows are disposable per contract |
| 2026-12-30 | Issue lifecycle | Read-only; auto-open on regression; local state | Postgres open/resolved/snoozed with operator PATCH; a new occurrence reopens resolved and respects a live snooze | Operators need a durable workflow; Sentry-style regression reopening matches expected error-tracker behavior |
| 2026-12-30 | Browser spans | Keep dormant Jaeger provider; direct ClickHouse only; both | Sanitize at SDK output and server ingest; store directly in ClickHouse; remove the unsafe separate OTLP provider | The prototype corrupts IDs and bypasses the server redactor; the admin read model needs queryable server-owned rows |
| 2026-12-30 | Server span storage | Jaeger only; dual export | Keep OTLP/Jaeger optional, add a sanitized ClickHouse span processor | Requests needs org-scoped cursor reads and joins; Jaeger cannot supply totals or app joins |
| 2026-12-30 | Release metadata | Per-content release tables; process release | Server-owned `DEPLOYMENT_RELEASE` (dev fallback `dev`) and `NODE_ENV` stamped on occurrences, spans and issue rows | Deployment release is not content release; browser metadata is untrusted |
| 2026-12-30 | Error API path | Keep `/api/analytics/errors`; move to target path | Replace in place with `/api/observability/errors` and update every caller | Contract forbids aliases/compatibility routes; the new read model is observability-owned |

## Lanes and ownership

### L163 — unified error occurrences, issue lifecycle and release

Worktree `C:\Workspace\noname-lane-L67`, branch `lane/L163-observability-errors`, base
`3d17d2a3`. Owns:

- shared error sanitizer/identity extraction and the new error occurrence domain
- ClickHouse migration `0005_error_occurrences.sql` and occurrence adapter/queries
- Postgres `error_issues` schema/migration and its adapter/service
- browser `/api/analytics/error` direct occurrence path; server HTTP 5xx/unhandled boundary;
  worker final-failure boundary
- `/api/observability/errors` list/detail and `PATCH /api/observability/errors/:issueId`
- Errors admin panel: status/release/service display and filters, resolve/reopen/snooze actions
- contracts, client data/actions, labels, tests and ledger `docs/progress/L163.md`

Must replace, not parallelize: `frontendErrorIdentity`/`enrichFrontendErrorMeta` special case,
`frontend.error` analytics write/read branches, and the old `/api/analytics/errors` handlers/callers.

### L164 — sanitized browser spans and the observable span store

Worktree `C:\Workspace\noname-lane-L69`, branch `lane/L164-observability-spans`, base
`3d17d2a3`. Owns:

- ClickHouse migration `0006_observability_spans.sql` plus sanitized span store/adapter
- server span processor that stores finished sanitized spans; OTLP/Jaeger stays optional
- browser SDK trace module: strict safe spans, per-action roots, concurrent fetch parenting,
  sampling, session correlation and page/action instrumentation
- edge manifest policy for anonymous `/api/analytics/spans`; strict server ingest and sanitizer
- replace the unsafe `browser-span-export` provider/ID corruption; no compatibility path
- root-cause and fix the pre-existing `http-tracing.test.ts` cold/parallel flake (baseline
  full gate on `3d17d2a3` failed 7 tests with zero server spans)
- contracts, SDK/client tests, edge tests, docs and ledger `docs/progress/L164.md`

### L165 — Sessions investigation workbench and Requests

Starts only after L163 and L164 are merged so its read joins and route replacement are based on
the real stores. It owns the `/api/observability/sessions*` and `/api/observability/requests*`
read APIs, the admin Sessions and Requests surfaces (including replay/timeline/waterfall),
URL-owned cursor state, nav/route/label/seed replacement of the standalone Replay and Traces
surfaces, and tests/ledger. Worktree slot will be assigned when the foundation merges.

## Gates and evidence

- Baseline: `bun run verify` on local `main` `3d17d2a3` exited 1: 9,611 pass / 163 skip / 7 fail;
  all 7 are `http-tracing.test.ts` server spans missing in the parallel run. Re-run alone was
  nondeterministic (6 fail once, 8 pass next), so the flake is real and L164 must fix its
  mechanism with a test.
- Scoped lane gates only; full verify/build once after the wave merges. The coordinator records
  commands/exit codes in lane ledgers and this plan.
- Dual review (Spec/DDD + Standards) per lane, delta re-review on fixes. Owner live walk remains
  the UI gate; coordinator does not start/reset the stack while lanes are writing.
- Baseline already knows an `http-tracing` flake is not a product pass; baseline is not pushed
  as verified until the wave gate is green.
