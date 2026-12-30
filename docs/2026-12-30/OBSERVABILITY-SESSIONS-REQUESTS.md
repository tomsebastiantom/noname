# Observability Sessions and Requests (L165) — target shape and decisions

Status: implemented on `lane/L165-observability-sessions` (base `8da6056f`, local main with merged
L163 + L164). This is the dated record for the public read shapes, permission boundaries and
stored-query choices introduced by L165. The binding lane brief and gate evidence live in
[`docs/progress/L165.md`](../progress/L165.md).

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

### Routes (descriptors in `packages/contracts/src/observability-{sessions,requests}.ts`)

| Route | Permission | Notes |
|---|---|---|
| `GET /api/observability/sessions` | any-of `analytics:view`, `session:replay` | concrete `from`/`to` (≤30 days), `q` (session UUID, verified user id, or email resolved server-side), `limit`/`cursor`; returns `items`, `nextCursor`, `previousCursor` |
| `GET /api/observability/sessions/:sessionId` | any-of `analytics:view`, `session:replay` | identity, window, allowed sections; replay references only when `session:replay`; restricted sections/counts are omitted |
| `GET /api/observability/sessions/:sessionId/timeline` | `analytics:view` | deduplicated product events (excluding `session_replay.chunk` and legacy `frontend.error`), occurrences FINAL, one marker per request trace; ascending timestamp/kind/id keyset |
| `GET /api/observability/sessions/:sessionId/errors` | `analytics:view` | sanitized occurrences FINAL, newest first, keyset |
| `GET /api/observability/sessions/:sessionId/requests` | `traces:view` | trace summaries filtered to session |
| `GET /api/observability/requests` | `traces:view` | per-trace aggregate over spans FINAL: root null-parent first then earliest, worst outcome (error > rejected > ok), duration, span count, session/user/route; filters outcome/route/min-max duration/trace/session; keyset `(startTime, traceId)` |
| `GET /api/observability/requests/:traceId` | `traces:view` | summary + span tree with depth, relative start offsets, effective parent, stored safe attributes only; explicit `truncated` at the 1000-span cap |

Every route requires a **human** actor (`resolveObservabilityAccess`) and a trusted org. An agent or
service principal is refused even with a matching grant.

### Counts and privacy

- `eventCount`, `pageCount`, `errorCount` require `analytics:view`; `requestCount` requires
  `traces:view`; `hasRecording` and the replay payload require `session:replay`. Omitted fields are
  absent, never zero.
- Identity: latest verified user id from spans/occurrences, then analytics meta; email/display name
  only through the authorized directory resolver.
- Timeline and request markers never expose replay chunk payloads. The admin UI hides trace IDs and
  session/replay links the caller cannot open; Errors IDs are hidden without the corresponding view.
- No invented "slow" policy: no owner threshold exists, so Requests shows truthful duration and
  outcome filters rather than labelling a request slow.

## Pagination

The list surfaces are URL-owned: filters, selection, tab, replay seek timestamp (`at`) and opaque
cursors live in the URL, so reload and Back/Forward restore them. Filter changes reset cursors.
Server cursors are bidirectional keyset positions: `fetchCursorPageWithPrevious` returns a real
`previousCursor` for the page before the current one. The client never keeps cursor history and does
not use the client-only `CursorPager` for Sessions/Requests. `previousCursor` is a new extension of
the strict page contract (`cursorPageWithPreviousSchema`); the existing forward-only
`cursorPageSchema` is unchanged.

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
  overcount event totals, not timeline entries.
- A session's `hasRecording` is based on any stored chunk row (all time), not the window.
- Request `route` filters match the trace's summary route (root route, else earliest route), not
  any child span route.
- The 1000-span trace-detail cap is explicit; callers receive `truncated: true` and the total
  `spanCount`. Session list pages cap at 100 rows and windows at 30 days.
- Sessions `q` matches the resolved (latest verified/meta) identity, not every historical identity;
  directory-name search is not supported.
