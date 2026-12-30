# Observability errors — unified occurrence store and issue lifecycle (L163)

Status: implementation note for the phase-2 errors slice, **review-pending and not merged**
(fix round complete after dual review; awaiting re-review). Extends
`docs/2026-12-29/OBSERVABILITY-WORKBENCH.md`.

## Root cause this replaces

L161 accepted browser errors through the generic analytics event path
(`POST /api/analytics/error` → `service.track(eventType: "frontend.error")` → BullMQ →
`analytics_events`) and grouped those rows in ClickHouse at read time by a browser-only
`meta.issueFingerprint`. Server HTTP and worker failures had no occurrence path at all. The
read-time shape could not carry mutable issue state, release/environment/service, a stable
Postgres keyset, or authoritative occurrence/session counts.

## Chosen shape

- **One occurrence shape** (`domains/observability/occurrence.ts`) is built for browser, server
  HTTP and worker failures through the shared sanitizer/identity in
  `kernel/errors/error-identity.ts`.
- **ClickHouse `error_occurrences`** (migration `0005_error_occurrences.sql`) is an append-only
  `ReplacingMergeTree` keyed by `(org_id, issue_id, occurrence_id)` with a 90-day TTL. Queries use
  `FINAL`; insert first checks the idempotency key so a retried browser report does not upsert the
  issue or reopen an operator's lifecycle state. Duplicate keys are also deduplicated by the engine
  for concurrent retries.
- **Postgres `error_issues`** (migration `0037_freezing_vermin.sql`, Drizzle schema
  `domains/observability/schema.ts`) stores `(org_id, issue_id)` with status
  (`open`/`resolved`/`snoozed`), `snoozed_until`, first/last seen, first/last release,
  title/type/route/service. A new occurrence reopens `resolved`, keeps a live snooze, and reopens an
  expired snooze. The issue upsert runs **after** the occurrence insert.
- **Counts** come from ClickHouse for the returned issue ids: `occurrenceCount = count()` and
  `sessionCount = uniqExactIf(session_id, session_id != nil)`. The SDK's cumulative per-report
  `count` is stored on the occurrence as an attribute and is never summed into a total.
- **Issue list state** (filters, search, status/release/service, sort, keyset) runs in Postgres;
  the fixed order is `last_seen DESC, issue_id ASC`. Cursors are the shared encrypted
  `observability.errorIssues` kind bound to the normalized filters.
- **Release filter** matches the issue's current/latest release (`last_release`, the value shown in
  the Release column). `first_release` is retained for detail/audit but is not the list filter;
  this is deliberate and documented rather than silently treating it as a historical release set.
- **Identity** hashes `(service, type, normalized route, normalized message, top application
  frame)`. Worker routes are the stable `job:<queue>/<jobName>`; HTTP routes keep the method and
  matched route template; browser routes come from the sanitized URL.
- **Release/environment** are server-owned: `DEPLOYMENT_RELEASE` with development fallback `dev`
  (`platform/deployment.ts`), plus `NODE_ENV`. `.env.example` documents the variable. Browser
  release/environment/service/user/org claims are ignored.
- **API** is `GET /api/observability/errors`, `GET /api/observability/errors/:issueId` and
  `PATCH /api/observability/errors/:issueId` (open/resolved/snoozed with `snoozedUntil` for
  snooze). PATCH accepts the same `from`/`to` window as detail so its occurrence/session counts stay
  comparable. All use the existing `analytics:view` permission and trusted edge org. There is no
  `/api/analytics/errors` alias. Browser `POST /api/analytics/error` remains the SDK ingest path
  and writes directly to `error_occurrences`.
- **Boundaries**: `app.onError` records thrown 5xx/unhandled once; the middleware records direct
  5xx; a shared context flag prevents a second write. Worker `createTracedWorker` records only the
  terminal failure (`attemptsMade + 1 >= attempts`, `UnrecoverableError`, or `job.discard()`),
  skips `DelayedError`/intermediate retries, and requires an org id. `/health`, `/ready`, `/metrics`,
  and empty-org HTTP requests never create occurrences. Boundary writes are fire-and-forget;
  failures call `noteSwallowed`.

## Decisions, alternatives and precedent

| Decision | Alternatives considered | Why chosen | OSS precedent |
|---|---|---|---|
| One ClickHouse occurrence table + Postgres issue catalog | Keep read-time grouping; put occurrences in Postgres | Occurrences are high-volume append data with per-org filters/counts; issue state is small mutable operator data that must be transactional and keyset-paged in SQL | Sentry stores events and issue/group state separately; resolving a group and receiving a new event regresses it to unresolved. MongoDB/Sentry-style event-id dedup is the same idempotency-key idea. |
| Service included in the fingerprint | Browser-only fingerprint or message-only hash | Same error text in web/API/worker is a different failing component; release/worker boundaries must not merge into a browser issue | Sentry's grouping/fingerprinting is project/service scoped and configurable per platform. |
| New occurrence reopens resolved; live snooze survives | Auto-open every time; ignore state on regressions | Matches operator expectation for regression detection and avoids a duplicate retry reopening a resolved issue (duplicate check precedes upsert) | Sentry issue status regression reopens resolved groups; snooze/mute is time- or condition-bounded. |
| Server-owned release/environment | Trust browser metadata; use content release tables | Deployment release is process metadata, not tenant content; browser data is untrusted | OpenTelemetry `service.version` / `deployment.environment` are resource attributes, not per-event client claims. |
| In-place route move to `/api/observability/errors` | Keep analytics path or add alias | Contract forbids aliases; observability owns the read model and its lifecycle operation | REST resource naming convention; this repo's contract policy requires caller migration. |
| Dedup by stable occurrence id with existence check + `FINAL` | No dedup; rely only on eventual `ReplacingMergeTree` merge | Retries must not inflate counts or reopen state immediately; `FINAL` makes reads exact for the dedup key | Sentry `event_id` dedup; ClickHouse `ReplacingMergeTree` idempotent ingest patterns. |

No backfill is performed: pre-L163 `frontend.error` analytics rows remain analytics history and
never become occurrences. Old dev data is disposable per the operating contract.

## Operational notes

- Apply ClickHouse migration `0005_error_occurrences.sql` with the usual deploy migration step
  (`bun run clickhouse:migrate`); the API never runs DDL at boot.
- Apply Postgres migration `0037_freezing_vermin.sql` (Drizzle generated) before starting the API.
- `DEPLOYMENT_RELEASE` should be set to the deployment identifier; when unset the stamp is `dev`.
- `error_occurrences` retains 90 days. Issue rows remain until their org is purged; counts for a
  bounded issue detail window come from occurrences in that window.
- Tenant purge removes the org's `error_issues` rows in the same transaction as the final
  directory control step (the occurrence rows expire by TTL).
