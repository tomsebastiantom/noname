# L8 — SWEEP group C (analytics/replay, documents assets/snapshots/ops/storefront, schedules)

**State:** implemented in shared `main` worktree; focused tests + package typechecks green; uncommitted (coordinator integrates)
**Branch / SHA:** `main` @ `113302fb` + uncommitted work (shared worktree also holds other lanes' content/search/runtime changes; those files were not edited by this lane)
**Wave:** 2 — L8
**Updated:** 2026-12-16T14:44:00-05:00

## Done — converted endpoints

All responses are the shared strict `{ items, nextCursor }` page; all requests use shared `limit`+opaque encrypted `cursor`; legacy `offset`/`sessions`/`runs` list fields are rejected (400) or removed.

- **`GET /api/analytics/events`** — ClickHouse keyset `ORDER BY timestamp DESC, toString(event_id) DESC`, position `[isoTimestamp, eventId]` (self-contained, no boundary re-read), kind `analytics.events`; all event filters + orgId + sort are in the fingerprint; new `analyticsEventsQuerySchema` (default 50/max 200, rejects offset/unknown fields, accepts+ignores orgId query; tenancy always from trusted context). `AnalyticsStorage.query` takes typed `cursor` and no longer OFFSETs; returns `limit+1`; service `listEvents` builds page with shared `pageFromRows`/codec.
- **`GET /api/analytics/replay/sessions`** — envelope `items`+`nextCursor` + sibling `retention`+`storage`; private base64 `encode/decodeReplayCursor` deleted; shared codec bound to kind `analytics.replay.sessions` + normalized userId/userEmail/from/to fingerprint; position `[lastTimestamp, sessionId]`; old `sessions` field gone. Client `fetchReplaySessions` now parses `items`, and replay actions use shared `CursorPager` (Next/Previous history, filter reset, stale-response discard) while keeping retention/storage state.
- **`GET /api/documents/assets`** — `{items,nextCursor}` via `cursorPageSchema(assetDtoSchema)`; keyset `created_at DESC, id ASC` on exact `to_char(..., US)` cursor literal; kind `documents.assets`; service/store page requests (`AssetDocumentStore.listAssetPage`); grant/org check unchanged; `documentAssetListQuerySchema` strict.
- **`GET /api/documents/snapshots`** — `{items,nextCursor}`; keyset `(created_at DESC, id DESC)` on exact microsecond literal (`content_snapshots`); kind `documents.snapshots`; storage port takes typed page request; route builds page with shared codec; preview client `loadOpenSnapshots` reads `items`.
- **`GET /api/documents/document/:id/ops`** — `{documentId, items, nextCursor}`; keyset on `server_version ASC` (`server_version > cursorVersion`), existing inclusive `from_version` filter retained and included in the cursor fingerprint; kind `documents.ops`; `documentOpsQuerySchema` strict; client `listDocumentOps` returns `items` and `use-document-activity` consumes it.
- **`GET /api/storefront/content/:type`** — `{items,nextCursor,locale}`; offset removed; keyset `created_at DESC, id ASC` over published slices only, kind `documents.storefront-content`; fingerprint includes org/type/collection/locale/defaultLocale/q+field shape; `storefrontContentQuerySchema` strict (default 24/max 100); public key/tenant side unchanged.
- **`GET /api/platform/schedules`** — `{items,nextCursor,definitions}`; keyset `(created_at DESC, id DESC)` with service-owned shared codec; kinds `schedules.list`; platform-operator+`PLATFORM_AUDIT_READ` guard unchanged; `ScheduleService.listAll()` is an internal worker registration read (not an HTTP list).
- **`GET /api/platform/schedules/:id/runs`** — `{items,nextCursor}`; keyset `(started_at DESC, id DESC)` bound to schedule id; kind `schedules.runs`; old limit-only `runsFor` store method removed.
- **Clients** — analytics admin component/actions/data use shared URL builder + `parseCursorPage` + `CursorPager`, with new Previous/Next labels; schedules admin component/actions use `CursorPager` with Previous/Next and reads `items`; extensions commerce storefront `fetchPublishedContent` sends `limit`/`cursor`, parses `{items,nextCursor,locale}`, listing action keeps visited-cursor stack + stale-response guard, Pagination uses Next/Previous; catalog schema replaced `offset` with `cursor`+`pageAction`. Added `nextCursor`/`pageCursors` admin-state keys for analytics; catalog/layout-defaults labels for both admin panels.
- **Contracts** — `analyticsEventsSchema`, `replaySessionsSchema`, `assetsDtoSchema`, `snapshotsDtoSchema`, `documentOpsDtoSchema`, `publicContentPageDtoSchema`, `scheduleListSchema`, `scheduleRunsSchema` now shared page shapes (strict; strictObject used where extras are siblings). New query schemas exported through `contracts/src/index.ts` (small additions only; file also carries other lanes' uncommitted edits).

## Tests added/updated

- Contracts: `analytics-query.test.ts`, `analytics-routes.test.ts` (page envelope, strict extras rejection, query limit cap/default/reject offset+empty cursor, replay items shape).
- Server analytics: new `http/routes/pagination.test.ts` (events walk limits 1/2, tied timestamps, boundary-row deletion, limit change, wrong-filter/org cursor, invalid limit/offset/malformed/tampered cursor, cap); updated `query-routes`, `replay-routes`, `replay-sessions`, `read-auth`, `clickhouse` tests (event keyset SQL/no OFFSET, replay page `items`).
- Server documents: new `assets-pagination.test.ts`, `snapshots-pagination.test.ts`, `document-ops-pagination.test.ts` (envelope, microsecond ties/ordering, limit change, fromVersion binding, wrong-kind cursor, invalid limit/offset, permissions); updated `storefront-content.test.ts` and `api-permissions.test.ts`; updated `content-publication.test.ts` mock for new published filter.
- Server schedules: new `pagination.test.ts` (schedule/runs walking across microsecond ties, limit change, wrong query/kind, invalid limit/offset/cursor, read permission); updated `api.test`, `api-routes.test`, `postgres-store.test`.
- Client: new `core/actions/analytics.test.ts`; rewrote `core/actions/replay.test.ts` for shared pager (first/next/prev/filter reset/stale/error); updated extension commerce `actions.test` and `catalog-schemas.test`.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-16 | Analytics events total order | offset (parent) vs timestamp-only cursor vs composite timestamp+eventId | `timestamp DESC, event_id DESC`; cursor `[isoTimestamp,eventId]`; kind+fingerprint AES-GCM | Google AIP-158 opaque token + PostgreSQL/ClickHouse keyset; timestamp ties are the RFC correctness case | pre-release direct replacement |
| 2026-12-16 | Replay page | private base64 JSON field `sessions` vs shared codec | shared `items`/`nextCursor`, position `[lastTimestamp,sessionId]`, extras siblings | RFC §1.3/§7; shared CursorPager on client | direct replacement |
| 2026-12-16 | Cursor timestamp precision | JS Date ms only vs exact DB literal | exact `to_char(...US)` literal from store plus id | Postgres timestamps are microseconds; ties in the same millisecond otherwise skip rows | bump cursor kind/version pre-release |
| 2026-12-16 | Storefront/asset order | createdAt desc then id desc vs asc tie-break | `created_at DESC, id ASC` for storefront/assets; snapshots/schedules `desc,id desc`; ops `serverVersion ASC` | preserves existing storefront order and deterministic unique tie-breakers; ops log replays ascending | change sort + fingerprint kind |
| 2026-12-16 | Codec ownership/wiring | env codec in each adapter vs lazy shared codec + injectable route/service options | per-domain `pagination.ts` lazy wrapper around `cursorCodecFromEnv`, injected for tests; HTTP resolves once and passes same codec | first/final pages without a cursor need no env key at module load; missing key still fails loud when a cursor is produced/consumed | internal only |

## Gates (commands actually run)

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Scoped server+contract tests | `pnpm exec vitest run <analytics+documents+schedules files listed above> --config vitest.config.ts` | 0 | 26 files, 167 tests passed |
| Scoped client+extension tests | `pnpm exec vitest run packages/client/src/core/actions/{replay,analytics}.test.ts packages/client/src/admin/components/replay/SessionReplayAdmin.test.tsx packages/extensions/src/commerce/{actions,catalog-schemas}.test.ts --config vitest.config.ts` | 0 | 5 files, 33 tests passed |
| Contracts typecheck | `pnpm --filter @noname/contracts typecheck` | 0 | clean |
| Server typecheck | `pnpm --filter @noname/server typecheck` | 0 | clean (after fixing our filter callers; other lanes' transient errors cleared) |
| Client typecheck | `pnpm --filter @noname/client typecheck` | 0 | clean |
| Extensions/catalog/layout-defaults typecheck | `pnpm --filter @noname/extensions typecheck; pnpm --filter @noname/catalog typecheck; pnpm --filter @noname/layout-defaults typecheck` | 0 | clean |

No full suite, build, DB apply/reset/seed, stack, browser, commit or push was run (lane restrictions). No migration created.

## Evidence

- Events test proves tie walk `e1,e0,e2,e3` at limit 1 and 2, cursor survives deletion of boundary `e0`, limit change continues at `e0`, wrong `eventType` and other-org cursor both 400 `INVALID_CURSOR` `wrong_query`, invalid limits named `INVALID_PAGE_LIMIT`, offset/malformed/tampered rejected.
- Replay session test decodes shared cursor to `["2026-12-04T11:00:00.000Z","s2"]`; route test asserts standard page schema parse with retention/storage extras.
- Assets/snapshots walks prove microsecond tie order; document-ops walk `[1]`, then `[2,3]`, `from_version=2` walk, wrong-filter/kind 400. Storefront test asserts exact keys `items,locale,nextCursor`, limit cap 100 → store limit 101, search 161 chars 400, offset rejected.
- Schedules test proves exact `(createdAt DESC,id DESC)` list order including same-ms microsecond ties, runs full 3-row walk at limits 1 and 2, cross-schedule/query cursor 400 `wrong_query`, runs cursor on list 400 `wrong_kind`, invalid limit/offset/cursor, read permission 403.
- Client tests prove first page omits cursor, Next uses server `nextCursor`, Previous replays saved cursor (including through two pages), filter reset clears history, stale first-page response ignored, failed Next keeps current items and shows error; extension tests prove storefront listing actions consume `{items,nextCursor,locale}` and catalog schema accepts cursor/pageAction.

## Residual / index DDL for coordinator (not applied)

- **Postgres indexes (not added; latest migration still `0009_content_admin_search_index.sql`; do not race journal):**
  ```sql
  CREATE INDEX IF NOT EXISTS documents_org_type_created_id_idx
    ON documents (org_id, type, created_at DESC, id ASC);
  CREATE INDEX IF NOT EXISTS documents_org_type_status_env_created_id_idx
    ON documents (org_id, type, status, environment, created_at DESC, id ASC);
  CREATE INDEX IF NOT EXISTS content_snapshots_org_created_id_idx
    ON content_snapshots (org_id, created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS schedules_created_id_idx
    ON schedules (created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS schedule_runs_schedule_started_id_idx
    ON schedule_runs (schedule_id, started_at DESC, id DESC);
  ```
  `document_ops` already has unique `(org_id, document_id, server_version)` which serves the ascending op keyset. Drizzle snapshot/schema declarations must be generated from the real schema by the coordinator.
- **ClickHouse scale residual:** `analytics_events` table `ORDER BY (org_id, event_type, timestamp)` lacks `event_id` and global timestamp ordering for org-wide queries. The new `(timestamp, toString(event_id))` keyset predicate is correct and uses no OFFSET, but org/eventType-wide paging still sorts matching rows; adding `event_id`/timestamp order needs a projection or table rebuild migration (not done). No ClickHouse DDL applied.
- **Unconverted analytics surfaces:** `/api/analytics/aggregations` and `/api/analytics/segment-events` remain bounded top-N analytical aggregates (limit-only, not browsable); `/api/analytics/conversions` is a grouped analytical summary with no explicit cap (pre-existing, not a browsable list; flagged for sweep). `/api/analytics/traces` remains Jaeger bounded top-N limit+lookback (allowed by RFC; do not fake pagination). Replay retention usage/sweep internal reads remain bounded internal scans.
- **Client residuals:** media asset picker action loads only the first 200 asset page and no `mediaAssets` consumer/UI pager was found; preview snapshot selector loads only first 200 snapshots (no pager UI there); schedule runs API has no admin UI consumer. All server endpoints are fully cursor-paged. Extensions commerce keeps its own cursor history in listing state (separate package cannot import client `CursorPager`) but sends only `limit`/`cursor` and guards stale responses.
- `ContentService.listPublished` (internal edge storefront state, not an HTTP collection) now forwards optional cursor and keeps its bounded `limit` read.
- Shared worktree has other lanes' uncommitted files; integrate only this lane's paths. `contracts/src/index.ts` received only the new export names and also contains other lanes' edits.

## Resume here

> Branch from `main @ 113302fb` plus this lane's uncommitted files (or the integrated commit). Read RFC-API-PAGINATION §§3–5. Re-run the two scoped vitest commands above; then coordinator adds the forward index migration, applies EXPLAIN/ClickHouse projection check and runs real-browser walks for events/replay/storefront content and admin schedules/analytics pager controls.
