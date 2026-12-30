# Observability Sessions and Requests (L165) — target shape and decisions

Status: implemented on `lane/L165-observability-sessions` (base `8da6056f`, local main with merged
L163 + L164), then amended in the lead dual-review fix round and the final pre-merge fix, and
rebased cleanly onto `origin/main` `454c6c42` (L168 + L169); the final lane SHAs and gate evidence live in
[`docs/progress/L165.md`](../progress/L165.md). The merge-gate module-state fix `99c6952c` scoped
the ClickHouse read client to the store instance (no module-scope mutable client). This is the
dated record for the public read shapes, permission boundaries and stored-query choices
introduced by L165.

## Read model

One read adapter (`domains/observability/adapters/clickhouse-read.ts`) serves the new routes. It
reads the merged stores directly and invents no second source of truth:

- `analytics_events` — product events and replay chunk rows;
- `error_occurrences FINAL` — the L163 unified browser/server/worker occurrence store;
- `observability_spans FINAL` — the L164 sanitized browser/server span store, with
  `expires_at > now64(3)` on every read;
- the tenant's existing replay retention object (never per-row R2 probes) for session replay
  metadata.

`FINAL` is used on every `ReplacingMergeTree` read. Spans with no valid UUID session (including the
nil UUID) are excluded from Sessions; they remain visible in Requests as traces with a null/opaque
session. All reads are scoped by the trusted edge org; no client-supplied org is read.

### Routes (descriptors in `packages/contracts/src/observability-{sessions,requests,errors}.ts`)

| Route | Permission | Notes |
|---|---|---|
| `GET /api/observability/sessions` | any-of `analytics:view`, `session:replay` | concrete `from`/`to` (≤30 days), `q` (session UUID, verified user id, or email resolved server-side), `limit`/`cursor`; returns `items`, `nextCursor`, `previousCursor` |
| `GET /api/observability/sessions/:sessionId` | any-of `analytics:view`, `session:replay` | identity, window, allowed sections; replay references only when `session:replay`; restricted sections/counts are omitted |
| `GET /api/observability/sessions/:sessionId/timeline` | `analytics:view` | deduplicated product events (excluding `session_replay.chunk` and legacy `frontend.error`; **no event `meta` in the contract, query or response**), occurrences FINAL, one marker per request trace only when the caller also has `traces:view`; a marker selects traces involving the session (same org/window/`FINAL`/expiry) and aggregates **all spans of those traces**, including session-less children; error markers carry `traceId` only with `traces:view`; ascending timestamp/kind/id keyset; unknown/out-of-window session is 404 |
| `GET /api/observability/sessions/:sessionId/errors` | `analytics:view` | sanitized occurrences FINAL, newest first, keyset; `traceId`/`spanId`/`requestId` are null without `traces:view`; unknown/out-of-window session is 404 |
| `GET /api/observability/sessions/:sessionId/requests` | `traces:view` | trace summaries filtered to session; unknown/out-of-window session is 404 |
| `GET /api/observability/requests` | `traces:view` | per-trace aggregate over spans FINAL: root null-parent first then earliest, worst outcome (error > rejected > ok), duration, span count, session/user/route; `sessionId`/`userId` are null unless the caller also has `analytics:view` or `session:replay`; filters outcome/route/min-max duration/trace/session; session filter requires a known session (404) and aggregates **all spans of the matching traces**, including session-less children; keyset `(startTime, traceId)` |
| `GET /api/observability/requests/:traceId` | `traces:view` | summary + span tree with depth, relative start offsets, effective parent, stored safe attributes only; `sessionId`/`userId` and span `session.id`/`user.id` attributes are removed unless the caller also has `analytics:view` or `session:replay`; explicit `truncated` at the 1000-span cap; a one-sided `from`/`to` window is bounded to 30 days |
| `GET /api/observability/errors/:issueId` | `analytics:view` | issue state plus sanitized occurrences; `message`/`stack` always stay; occurrence `sessionId` is null without `session:replay`; `traceId`/`spanId`/`requestId` are null without `traces:view`; nullable correlation fields are in the contract |

Every route requires a **human** actor (`resolveObservabilityAccess`) and a trusted org. An agent or
service principal is refused even with a matching grant.

### Counts and privacy

- `eventCount`, `pageCount`, `errorCount` require `analytics:view`; `requestCount` requires
  `traces:view`; `hasRecording` and the replay payload require `session:replay`. Omitted fields are
  absent, never zero. `eventCount`/`pageCount` exclude `session_replay.chunk` **and legacy
  `frontend.error`**, matching the timeline's product events.
- Identity: latest verified user id from spans/occurrences, then analytics meta; email/display name
  only through the authorized directory resolver.
- Server-side permission gating is by field, not by UI: timeline request markers are omitted and
  timeline error markers drop `traceId` without `traces:view`; session errors drop
  `traceId`/`spanId`/`requestId` without `traces:view`; Requests list/detail drop `sessionId`,
  `userId` and the `session.id`/`user.id` span attributes without `analytics:view` or
  `session:replay`. Issue-detail occurrences drop `sessionId` without `session:replay` and
  drop `traceId`/`spanId`/`requestId` without `traces:view` (the detail route already requires
  `analytics:view`); the sanitized message and stack are never redacted. Replay chunk payloads
  are never in timeline/request markers.
- The admin UI additionally gates session/replay links with the UUID session-id contract: a
  non-UUID/opaque id is never turned into a Sessions link. Errors shows `Session hidden` /
  `Trace hidden` without `session:replay` / `traces:view` (even when the server sends null), and
  `No session` / `No trace` only when the permission exists but the value is absent.
- No invented "slow" policy: no owner threshold exists, so Requests shows truthful duration and
  outcome filters rather than labelling a request slow.

## Pagination

The list surfaces are URL-owned: filters, selection, tab, replay seek timestamp (`at`) and opaque
cursors live in the URL, so reload and Back/Forward restore them. Filter changes reset cursors.
Server cursors are bidirectional keyset positions: `fetchCursorPageWithPrevious` returns a real
`previousCursor` for the page before the current one. The client never keeps cursor history and does
not use the client-only `CursorPager` for Sessions/Requests. `previousCursor` is a new extension of
the strict page contract (`cursorPageWithPreviousSchema`); the existing forward-only
`cursorPageSchema` is unchanged. Required list windows are concrete and at most 30 days; the trace
detail's optional `from`/`to` pair is validated the same way, and a one-sided bound derives the
other end 30 days away (`from` → `to = from + 30d`; `to` → `from = to − 30d`).

## Replay playback seek

`ReplayPlayer` accepts `seekToTimestampMs` (an absolute epoch millisecond moment from the timeline)
and calls rrweb's `goto` with `max(0, target − firstStoredEventTimestamp)`. The offset is computed
from the first stored rrweb event, not a browser wall clock; a pending seek is applied when the player
finishes loading.

## Replacement and retirement

- Removed in place (no alias): tenant `GET /api/analytics/traces` and its Jaeger read client,
  standalone `GET /api/analytics/replay/sessions` + replay-sessions contracts/client list, the
  `SessionReplayAdmin` / `TracesAdmin` components, their catalogue schemas, registry entries,
  actions, admin state, specs, seeds, nav links and label keys. Replay chunk/retention/privacy routes
  and engineering OTLP export remain.
- Added `SessionsAdmin` / `RequestsAdmin` at `/admin/settings/sessions` and
  `/admin/settings/requests`. Retention and privacy moved into the Sessions workbench.
- `admin_sessions` / `admin_requests` panels and `sessions` / `requests` routes replace the old
  seeded records in place. `seedAdminRegistry` additionally archives the explicit retired seed keys
  `admin_route.replay`, `admin_route.traces`, `admin_panel.admin_replay`, `admin_panel.admin_traces`
  after publishing the replacements (routes first, then unreferenced panels), and reports retired
  counts. Navigation seed replacement drops the old replay/traces nodes. A panel still referenced by
  an operator-created route is kept and reported.
- The editor agent-failure diagnostics no longer build a raw Jaeger UI link; Jaeger remains an
  optional engineering/OTLP sink only.

## Residual risks

- ClickHouse SQL is shape-tested against a fake client; no live ClickHouse was available in the lane.
  The coordinator must apply `0006_observability_spans.sql` (and confirm `0005`) and run the live
  walk.
- `analytics_events` is a MergeTree (no FINAL): timeline product events are deduplicated by
  `event_id`, while session event/page counts count stored rows. Retried analytics writes could
  overcount event totals, not timeline entries (D-057).
- A session's `hasRecording` is based on any stored chunk row (all time), not the window, and
  expired chunks remain in the playback attempt (D-049).
- Request `route` filters match the trace's summary route (root route, else earliest route), not
  any child span route. No "slow" policy exists (D-056).
- The 1000-span trace-detail cap is explicit; callers receive `truncated: true` and the total
  `spanCount`. Session list pages cap at 100 rows and windows at 30 days.
- Sessions `q` matches the resolved (latest verified/meta) identity, not every historical identity;
  directory-name search is not supported (D-055).

## Accepted review residuals (2026-12-30)

The L165 dual review @ `69b349cb` left these accepted residuals, recorded as **OPEN** rows in
[`docs/progress/discoveries.md`](../progress/discoveries.md): D-049 (window-agnostic recording
availability / expired chunks attempted), D-050 (outbound HTTP client spans absent after
`HttpInstrumentation` removal), D-051 (browser action context lifetime-scoped rather than
lineage-exact), D-052 (SpanStore 5,000-trace eviction / first-wins `request.id`), D-053 (unused
editor agent-failure trace labels/schema), D-054 (a conflicting trace identity drops the first
tenant's later spans too), D-055 (no directory-name search), D-056 (no slow-request policy),
D-057 (`analytics_events` MergeTree counts may overcount retried writes), D-059
(`stripOrgFromPublicJsonBody` leaves bare arrays untouched). Candidate D-048 (session-filtered trace
aggregate undercount) and D-058 (unknown session returned an empty page) were fixed in this round
and have no row; D-048 is already used by the earlier 2026-12-26 agent-token entry. The final
pre-merge review findings — issue-detail occurrence correlation disclosure and timeline marker
session-less child undercount — were fixed in `8e2749ba` (pre-rebase `a97b7489`); no D-060 was
opened and the accepted residual list above is unchanged. After the L168 rebase the
merge-resolution test update is `6e116f24`.
