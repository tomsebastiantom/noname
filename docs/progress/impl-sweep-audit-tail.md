# impl-sweep-audit-tail — remaining audit GET collections (flags, audiences, releases)

**State:** COMPLETE for the three domains below; auth/documents/integration residuals recorded and NOT edited.
Baseline `main @ f4863131`. Shared worktree also carries the concurrent client-pager lane's uncommitted
forms/notifications/agents changes; I did not edit its pager internals or those domains' files. My only shared
file edit was adding the flag/audience state keys to `packages/client/src/core/admin-state.ts` (the other lane
also has changes there; both sets are preserved).
No commit, push, stack, browser, full suite, build or DB/migration-journal edit.
**Updated:** 2026-12-16T17:57:00-05:00

## Converted endpoints (7)

All accept strict `limit` + opaque `cursor` only (`offset`/unknown → `400 VALIDATION_ERROR`;
`limit=0` → `400 INVALID_PAGE_LIMIT`; malformed/wrong-kind/wrong-fingerprint → `400 INVALID_CURSOR`), with
auth/org checks before page construction. Default 50, max 200. Old array route schemas and response shapes
were removed (no compatibility mode). Cursor codecs are the shared AES-GCM codec, lazy env-configured
(`PAGINATION_CURSOR_KEYS`/`ACTIVE_KEY`) per consumer, with kind + normalized query fingerprint.

| Endpoint | Contract | Page / position | Server + client |
|---|---|---|---|
| `GET /api/flags` | `flagsPageSchema`; strict `flagListQuerySchema` with `status`/`type`/`schemaId` filters | `key ASC, id ASC`; `[key, uuid]`; fingerprint binds all three filters and any/is-null/eq schemaId | `flags/adapters/{postgres,mock}.ts` keyset `(key,id) >`; `service.listPage`; route parses contract → `parsePageRequest`; client `data/flags.ts` uses `buildPageUrl`, `core/actions/flags.ts` uses shared `CursorPager`, `FeatureFlagsAdmin` Prev/Next; seeding flag lookup now follows pages |
| `GET /api/flags/public` | `publicFlagsPageSchema`; strict page-only query | active flags `key ASC, id ASC`; separate `flags.public` kind/fingerprint | projected safe five-field items after page; `browser-observability.ts` consumes all pages via cursor (layout flag map); no client caller still expects an array |
| `GET /api/flags/:id/evaluations` | `evaluationHistoryDtoSchema = cursorPageSchema(evaluationRecordSchema)`; strict query with validated `from`/`to` dates + subject kind | `evaluated_at DESC, id DESC`; `[exact US timestamp literal, uuid]` from store `to_char`; fingerprint binds flag id + from/to/subjectKind | Postgres keyset + `limit+1`; mock parity formats microseconds without `Z`; `service.listEvaluationsPage` strips cursor field before DTO; no client caller existed |
| `GET /api/audiences/definitions` | removed array `audienceDefinitionsSchema`; new `audienceDefinitionsPageSchema`; strict `audienceDefinitionListQuerySchema` | `key ASC, id ASC`; `[key, uuid]`; kind `audiences.definitions` | Postgres fetches keyset definitions then versions only for page rows; mock parity; `service.listDefinitions(orgId, page)`; route decodes; client `listAudiences` returns `CursorPage`; actions use shared `CursorPager`; `AudiencesAdmin` Prev/Next; workflow picker and preview key loader walk pages |
| `GET /api/releases` | `releasesPageSchema`; strict `releaseListQuerySchema` | `created_at DESC, id DESC`; `[exact US timestamp literal, uuid]` | Postgres keyset + artifacts for page rows; `service.listPage`; route decodes with `releases.list`; no client consumer exists in this repo |
| `GET /api/releases/channels` | `releaseChannelsPageSchema`; strict `releaseChannelListQuerySchema` | `channel ASC, id ASC`; `[channel, uuid]` | removed store `.limit(100)` truncation; Postgres keyset + mock/store parity not present; `channel-service.listPage`; route decodes; no client consumer |
| `GET /api/releases/environments` | `releaseEnvironmentsPageSchema`; strict `releaseEnvironmentListQuerySchema` | `name ASC, id ASC`; `[name, uuid]` | Postgres keyset (previously unordered); `environment-service.listPage`; route decodes; no client consumer |

Contracts also gained strict query schemas on the route descriptors (`query?` on release/audience tables and
`RouteDescriptor` in flags); the public client no longer imports removed array schemas.

## Decisions

| Date | Decision | Options | Chosen | Why |
|---|---|---|---|---|
| 2026-12-16 | Flag/public/evaluation read shape | (a) keep adapter 500/limit caps, (b) client-side slicing, (c) standard cursor pages | (c) | tenant flags and evaluations grow without a product bound; public active flags follow editable flags; fixed caps were silent truncation |
| 2026-12-16 | Flag list order | (a) createdAt desc, (b) key asc with uuid tie | (b) | key is tenant-unique and the admin surface identifies flags by key; deterministic keyset |
| 2026-12-16 | Audience definition list | (a) sort in JS after loading all, (b) SQL keyset then page-local version load | (b) | no unbounded definition load; only page rows' version histories fetched, avoids N+1 |
| 2026-12-16 | Release collection orders | (a) preserve unordered/truncated reads, (b) explicit composite orders | (b) | releases newest-first with id tie; channels/environments by tenant-unique name with id tie; removes `.limit(100)` truncation |
| 2026-12-16 | Cursor defaults | (a) hardcoded key, (b) lazy env codec with injectable test codec | (b) | shared deployment key config; first page without keys still works; tests inject fixed-key codecs |

## Verification actually run

| Gate | Command | Exit | Result |
|---|---|---|---|
| Final focused tests (23 files) | `pnpm exec vitest run packages/contracts/src/flags-routes.test.ts packages/contracts/src/flags-evaluations.test.ts packages/contracts/src/audiences.test.ts packages/contracts/src/release.test.ts packages/server/src/domains/flags/contract.test.ts packages/server/src/domains/flags/http/routes/crud-routes.test.ts packages/server/src/domains/flags/http/routes/crud-pagination.test.ts packages/server/src/domains/flags/adapters/bounded-reads.test.ts packages/server/src/domains/audiences/http/routes/definitions-routes.test.ts packages/server/src/domains/audiences/service.test.ts packages/server/src/domains/release/service.test.ts packages/server/src/domains/release/channel-service.test.ts packages/server/src/domains/release/environment-service.test.ts packages/server/src/domains/release/adapters/postgres.test.ts packages/server/src/domains/release/http/api.test.ts packages/server/src/kernel/http/parsed-response.test.ts packages/client/src/data/flags-contract.test.ts packages/client/src/admin/audiences-contract.test.ts packages/client/src/admin/components/flags/FeatureFlagsAdmin.test.tsx packages/client/src/admin/components/audiences/AudiencesAdmin.test.tsx packages/client/src/admin/audience-admin.test.ts packages/client/src/core/workflows/wire.test.ts packages/seeding/src/upsert-published.test.ts --config vitest.config.ts` | 0 | 23 files / 186 tests passed |
| Flags focused (first pass) | `pnpm exec vitest run packages/contracts/src/flags-routes.test.ts packages/contracts/src/flags-evaluations.test.ts packages/server/src/domains/flags/contract.test.ts packages/server/src/domains/flags/http/routes/crud-routes.test.ts packages/server/src/domains/flags/adapters/bounded-reads.test.ts --config vitest.config.ts` | 0 | 5 files / 22 tests passed |
| Audience focused | `pnpm exec vitest run packages/contracts/src/audiences.test.ts packages/server/src/domains/audiences/http/routes/definitions-routes.test.ts packages/server/src/domains/audiences/service.test.ts packages/client/src/admin/audiences-contract.test.ts --config vitest.config.ts` | 0 | 4 files / 41 tests passed |
| Release focused | `pnpm exec vitest run packages/contracts/src/release.test.ts packages/server/src/domains/release/http/api.test.ts packages/server/src/domains/release/service.test.ts packages/server/src/domains/release/channel-service.test.ts packages/server/src/domains/release/environment-service.test.ts packages/server/src/domains/release/adapters/postgres.test.ts --config vitest.config.ts` | 0 | 6 files / 75 tests passed |
| Contracts typecheck | `pnpm --filter @noname/contracts typecheck` | 0 | clean |
| Server typecheck | `pnpm --filter @noname/server typecheck` | 0 | clean (final rerun after all source edits) |
| Client typecheck | `pnpm --filter @noname/client typecheck` | 0 | clean (final rerun; transient other-lane forms/comms errors were resolved by that lane) |
| Catalog typecheck | `pnpm --filter @noname/catalog typecheck` | 0 | clean |
| Seeding typecheck | `pnpm --filter @noname/seeding typecheck` | 0 | clean |

New coverage: flagged cursor walk with `limit=1` and opaque `pc1.test` prefix; rejects offset, invalid limit, malformed
cursor and cursor from a different flag filter (`INVALID_CURSOR`); evaluation newest-first paged with composite
timestamp/id cursor and microseconds; audience tenant-isolated key walk and wrong-fingerprint refusal; release
tenant-scoped two-page walk with nextCursor null; contract strictness for all new query/page schemas; client
limit/cursor URL encoding and strict page parsing.

## DDL needed (NOT applied; migration journal untouched)

```sql
-- flag admin/public active-filter keyset:
CREATE INDEX IF NOT EXISTS flags_org_status_key_id_idx
  ON flags (org_id, status, key ASC, id ASC);
-- evaluation history composite descending keyset:
CREATE INDEX IF NOT EXISTS flag_evals_flag_time_id_idx
  ON flag_evaluations (flag_id, evaluated_at DESC, id DESC);
-- release newest-first keyset (existing releases_org_created lacks id/direction):
CREATE INDEX IF NOT EXISTS releases_org_created_id_idx
  ON releases (org_id, created_at DESC, id DESC);
```

Existing unique indexes `flags_tenant_key (org_id,key)`, `audience_definitions_tenant_key (org_id,key)`,
`release_environments_org_name (org_id,name)` and `release_channels_org_channel (org_id,channel)` already supply
the tenant equality + ordered-name prefix; a migration owner should verify plans and append `id` explicitly only
if the planner shows a sort. `flag_evaluations` has no index ordered with `id`/desc, and releases has no matching
desc composite index, so those three statements above are the ones expected to matter.

## Residual / NOT converted (audit list items 4–6 + discoveries)

These were not edited due the lead's 17:49 timebox; they are **not exemptions** unless separately verified:

- **Documents** (audit 4): `GET /api/documents/content-types`, `GET /api/documents/layout/:id/versions`
  without `at`, `GET /api/documents/ref-backrefs` — untouched; need owner conversion or hard-bound proof.
- **Auth** (audit 5, all untouched): team roster `GET /api/auth/:orgId/users`; scope GETs
  `collections`, `teams`, `bindings`, `agent-bindings`, `team/users/:userId/access`,
  `team/:team/members`, `document/:documentId/editors`, `document/:documentId/publishers`.
  Team roster is ZITADEL-backed and `listOrgUsers` pages internally into a full array; authorization
  lists read Keto tuples / content-scope tables and several service methods fan out per collection.
  Converting these needs port-level keyset methods (ideally a local identity/authorization projection for
  ZITADEL ordering) and client consumers; no partial endpoint was edited.
- **Integrations** (audit 6): Nango connections GET, tenant extension-installs GET, preview comments GET —
  untouched.
- **Platform credential reconcile** (audit 6): returns one diff object with arrays; not converted and not
  formally classified/exempted here — verify whether it is a bounded canonical graph object before exempting.
- **Discovered outside the exact audit list:** `GET /api/audiences/definitions/:key/experience-bindings`
  returns an array; `GET /api/audiences/definitions/:key` and list items embed full `versions` arrays
  (per-definition history can grow). The list itself is paged, but version history remains unbounded;
  should be a follow-up or explicitly bounded/exempted by an owner.
- **Known internal limitation:** `service.evaluate` still calls `storage.list` (flag adapter default 500)
  to evaluate active flags; HTTP list paths are paged, but evaluation over a tenant with >500 flags is
  capped. This predates the lane and was not changed to avoid widening scope.
- No client release-list consumer exists; no client experience-bindings changes were made.
- No full-suite/build/stack/browser/DB/commit/push from this lane.

## Files changed (lane-owned; shared worktree has concurrent other-lane changes)

Contracts: `packages/contracts/src/{flags,audiences,release,index}.ts` + their tests.
Server: `packages/server/src/domains/flags/{ports,service,pagination}.ts`,
`flags/adapters/{postgres,mock}.ts`, `flags/http/{api.ts,routes/{crud,deps}.ts}`,
`flags/http/routes/{crud-routes,crud-pagination}.test.ts`, `flags/{contract,bounded-reads}.test.ts`;
`audiences/{activity-rules,service,pagination}.ts`, `audiences/http/routes/{definitions.ts,definitions-routes.test.ts}`,
`audiences/adapters/postgres.ts`, `audiences/service.test.ts`;
`release/{ports,service,channel-service,environment-service,pagination}.ts`,
`release/http/api.ts`, `release/adapters/postgres.ts`, `release/service.test.ts`;
`agent/mastra/tools/agents/read-tools.ts` (compile fix only: bounded read port no longer accepts limit);
`kernel/http/parsed-response.test.ts`.
Client: `data/{flags,audiences}.ts`, `core/actions/{flags,audiences}.ts`,
`admin/components/flags/{FeatureFlagsAdmin.tsx,FeatureFlagsAdmin.test.tsx}`,
`admin/components/audiences/AudiencesAdmin.tsx`, `admin/audiences-contract.test.ts`,
`data/flags-contract.test.ts`, `platform/browser-observability.ts`,
`editor/preview/preview-api.ts`, `core/workflows/wire.ts`, `core/workflows/wire.test.ts`,
and the flag/audience keys added to `core/admin-state.ts`.
Catalog/labels/seeding: `packages/catalog/src/{admin-actions,admin-components}.ts`,
`packages/layout-defaults/src/labels.ts`, `packages/seeding/src/profiles/platform/index.ts`,
`packages/seeding/src/upsert-published.test.ts`.

## Resume

Start from `HEAD f48631317fc151953937ae19c255694f761b5256` plus this shared uncommitted worktree.
1. Coordinator reviews/stages only this lane's files (other-lane client pager changes are concurrent).
2. Coordinator adds the three DDL statements above to the forward migration; do not edit the journal from here.
3. Next lane: convert or explicitly bound the residual audit items (documents/auth/integrations/reconcile) and
   decide the audience version/experience-bindings residual. Auth scope needs port-level keyset methods and
   client updates; do not attempt a JS slice of Keto/ZITADEL lists.
4. Rerun the final focused test command above and the 5 package typechecks after any merge.
