# Durable notification-template repair runs (D-034 residual b)

**Status:** implemented in lane L111 (`lane/L111-repair-async`, base `db0c62a1`), pending coordinator
review/merge. **Decision owner:** L111; **affected areas:** tenant-registry provisioning, platform routes,
contracts, platform console client, migration `0034` (journal entry idx 34, after L109 `0033`).

## Mechanism being fixed

`POST /api/platform/tenants/notification-templates/repair` awaited a synchronous estate walk in one HTTP
request: it loaded every directory tenant, awaited the per-tenant ensurer one by one, embedded every result
in the audit, and kept no progress state, cursor or restart safety. One request owned an unbounded estate
walk; a double click could start two walks, and a proxy timeout or process restart lost the work with no
way to tell what had been repaired. The design assumption was "the estate is small enough for one request",
which the synchronous route never enforced.

## Shape of the fix

1. **Durable state.** `notification_template_repair_runs` holds the actor, lifecycle
   (`queued`/`running`/`completed`/`completed_with_failures`/`failed`), a keyset `cursor` (last committed
   directory slug), cumulative counts (`processed`, `examined`, `ensured`, `failed`, `noRecord`, `skipped`)
   and timestamps. `notification_template_repair_results` holds one row per processed tenant
   (`run_id`, `org_id`, `slug`, `ok`, `step_recorded`, `report`, `error`), unique on `(run_id, org_id)`.
   There is no backfill: runs are new operational history and old synchronous calls simply have no run row.
2. **One active run as a DB invariant.** A partial unique index on `active_slot` where
   `state IN ('queued','running')` makes the second concurrent POST lose the insert and return the existing
   active run. The double-click dedupe is therefore enforced by Postgres, not by a client or check-then-act.
3. **Dedicated BullMQ queue and job.** `BULLMQ_QUEUES.NOTIFICATION_TEMPLATE_REPAIR` has a job keyed by run
   id. The worker walks the directory in 25-tenant keyset pages (`slug > cursor`, directory keyset port added
   additively to `TenantListFilter`/adapter), calls the same per-tenant ensurer/step recorder as the sync
   route (per-org advisory lock preserved), and reports committed counts through `job.updateProgress`.
   The job retries from the committed cursor; a stalled worker is retried under `maxStalledCount`; the durable
   run is marked `failed` only on the job's final attempt (or a BullMQ failed event that cannot run the body).
4. **Atomic batch commits.** Each page's result rows, cursor and count increments are written in one
   transaction with an optimistic `expectedCursor` guard. A crash before the commit reprocesses the same page
   (the ensurer is idempotent and results are unique per run/org); a crash after it resumes at the next slug.
   Completed pages are never counted twice. Per-tenant failures are recorded in the result row and the batch
   continues; the run terminal state is `completed_with_failures` when any tenant failed.
5. **Bounded audit.** Start audits `platform.tenants.notification_templates_repair_started` with
   `{runId, reused}`; completion audits `platform.tenants.notification_templates_repair_completed` with the
   run id, terminal state and counts only. The pre-existing sync route's audit now carries counts only too
   (its response keeps the per-tenant rows for small estates).
6. **Additive route surface.** `POST .../notification-templates/repair-runs` returns **202** `{runId}`;
   `GET .../notification-templates/repair-runs/:runId` returns the durable status contract. The existing
   synchronous `POST .../notification-templates/repair` route remains for small estates.
7. **Client polling.** `runNotificationTemplateRepair` in the client follows the repo's LLM-refresh polling
   pattern: start, bounded poll of the run status (transient read failures retried inside the bound, typed
   4xx stops), progress counts rendered with the existing repair notice copy, then a row reload on terminal
   states. A permanently non-terminal run leaves the last known progress notice instead of spinning.

## Decisions and alternatives

| Decision | Alternatives considered | Why chosen / rollback |
|---|---|---|
| Durable run + results tables and partial unique active index | (a) keep the sync route with client-side page loops; (b) keep state only in Redis/BullMQ progress; (c) put the run state on the provisioning record | (a) fails crash/restart, duplicate start and auditable progress, and couples an operator to proxy timeouts; (b) loses durable progress on Redis eviction and has no idempotent active-run invariant; (c) provisioning records are per-tenant, not an estate-run object, and would overload their steps. Tables are expand-only and rollback can leave them dormant. |
| Dedicated queue `{notification-template-repair}` | reuse the `{tenant-provisioning}` queue with a different job name | provisioning is a per-org retry domain with its own concurrency/failure assumptions; an estate repair shares none of them. Separate queue = separate failure domain. Rollback: remove the queue constant/worker wiring, leaving the durable tables. |
| 25-tenant keyset pages over slug | offset paging (the sync route's `listAllTenants`), or one huge page | offsets shift while the directory changes and silently skip/duplicate rows; the directory slug is unique and ordered, so `slug > cursor` is a stable continuation. Repair remains idempotent/rerunnable for concurrent lifecycle changes. |
| Atomic page commit with optimistic cursor | persist counts per tenant, or update counts after inserting results | per-tenant commits multiply write load; a crash between result insert and count update would either lose progress or double count. One transaction makes the page either wholly committed or wholly retried. |
| Sync route kept, audit bounded for both routes | remove the sync route; leave the old per-tenant audit | the brief requires the synchronous route to stay additive for small estates; the old audit grew with the estate. The sync response still carries per-tenant rows, but audit metadata no longer does. |
| Failure list not embedded in status | embed all failed rows in `GET` status | the brief makes paginated failures optional; embedding every row makes the poll response unbounded. Rows remain in `notification_template_repair_results` for a bounded/paged listing if operators need it. |
| Failed attempt vs run state | mark the run `failed` on the first worker error | a transient directory/content failure must resume from the cursor; only the final BullMQ attempt (or a job failure that bypasses the body) marks the durable run failed. |

OSS precedent: BullMQ job progress (the worker reports committed counts), Kubernetes Job status/backoff
semantics (durable terminal state + retry of a Job), Stripe 202 + operation polling (POST returns an
operation id; GET reads its progress), and the repo's own provisioning queue / LLM-refresh attempt pattern.
The unique-active-run invariant matches Django conditional `UniqueConstraint` / Rails partial unique index
usage: the database decides a race, not application check-then-act.

## Operational limits and deferred items

- **Retention:** terminal runs and their result rows are retained; this is deferred rather than hidden.
  Repair is an operator-initiated, low-frequency action and each run is O(estate) rows, but a future
  scheduled sweep (e.g. delete terminal runs older than a documented window, cascade results) is the
  practical cleanup. No schedule is added in this slice; the durable rows are useful history meanwhile.
- **Failure listing:** the status route carries counts/state/cursor; per-tenant failure rows are durable but
  no bounded listing route is added (the brief marked paginated failures optional).
- **Sync route:** still walks the whole estate in one request for small estates; operators of large estates
  use `repair-runs`. No truncation or silent partial sync exists.
- **Migration order (resolved against final L109):** `origin/main` at `fd08a865` (L109 final merge) is
  merged into this lane. L109's final `0033_notification_template_live_key_unique` (idx 33) has
  `when = 1798307728532` and snapshot id `3854a2c3-e695-4bc7-b644-2ee61be8807c` with the full JS-trim
  charset expression. Our migration is `0034_notification_template_repair_runs` (idx 34) with
  `when = 1798309911655` (above L109's), and its snapshot `0034_snapshot.json` has `prevId` =
  `3854a2c3-e695-4bc7-b644-2ee61be8807c` and contains both the final L109 expression/index and the repair
  tables/indexes. A `migration-journal.test.ts` assertion now requires journal `when` values to be strictly
  increasing, so a future branch cannot regenerate a lower timestamp and be silently skipped by Drizzle.
- **Migration classifier:** `pnpm migrations:classify` reports `PROMOTABLE` (0 destructive, 4 unsafe
  non-concurrent index statements on the two newly created, empty tables). That matches earlier new-table
  migrations (e.g. `0019`/`0020`); `--block-unsafe` would reject them because the classifier does not
  distinguish a new table from an existing one.

## Rollback

Remove the route/queue/worker/client polling wiring and revert the schema/journal/contracts changes; the
expand-only tables can remain dormant (no data loss, no backfill to undo). Existing tenant content rows and
the synchronous repair route are unaffected. The active-run slot is released naturally when no row is
`queued`/`running`.

## Review round 1 fixes (Spec + Standards)

- **P1 migration skip / fork:** merged final `origin/main` (`fd08a865`, L109 `0033` idx 33 with snapshot
  `3854a2c3…`, `when 1798307728532`, full trim charset), regenerated our migration as
  `0034_notification_template_repair_runs` (idx 34) with `when = 1798309911655`, chained
  `0034_snapshot.json.prevId` to `3854a2c3-e695-4bc7-b644-2ee61be8807c` and verified the snapshot contains
  both final schema change sets. Added a strictly-increasing journal `when` assertion to
  `migration-journal.test.ts`; `db:check` passes.
- **P2 client timeout:** the repair action now checks `result.timedOut`: a bounded poll leaves the last
  progress notice and never writes the completed notice or reloads rows as if finished; added an action test
  with fake timers asserting the progress notice and no list reload.
- **P3 completion audit ordering / audit-once:** the processor calls `finish` first; `finish` now returns
  `null` when another finisher already consumed the active → terminal transition, so only the transition
  winner audits. The winner writes the completion audit before the final progress update, so a throwing
  progress sink cannot cause a retry to skip the audit. A retried job sees the terminal row and does not
  duplicate the audit; an audit-sink failure is counted (`noteSwallowed`) and cannot turn a completed run
  into a failed one. Added tests pinning `finish` → `audit` → final progress, progress-sink throw still
  auditing once, no audit when a concurrent finisher won, and audit-failure tolerance.
- **P1 stalled/Unrecoverable terminal failure:** the Worker `failed` event now treats `job.finishedOn !==
  undefined` or an `UnrecoverableError` as terminal instead of comparing `attemptsMade` to `attempts`,
  because `maxStalledCount` exhaustion can terminal-fail with `attemptsMade < attempts`. Added tests for
  finishedOn and UnrecoverableError terminal failures with `attemptsMade < attempts`.

## Evidence limits

Lane scope ran unit/scoped tests, typecheck, biome, `check:surface`, migration classification and a real
Postgres scratch-DB integration test; full verify/build, dual review, DDD review and the live browser walk
are coordinator-owned post-merge gates.
