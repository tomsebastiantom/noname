# impl-sweep-agents-evidence — agent tasks/drafts, evidence/audit, webhook lists

**State:** done for the high-impact slice below; focused tests and four package typechecks green.
Residual endpoints are listed honestly at the end. No commit/push.
**Branch / SHA:** `main` @ `cf2a27e7` + shared uncommitted worktree changes (other lanes concurrently
edited workflows/documents/migrations; none were touched by this lane).
**Wave:** 2 — remaining SWEEP (L9)
**Owns:** `packages/server/src/domains/{agent,evidence,webhooks}/**`, their contracts/tests, consuming
client agent/webhook actions/components, this file.
**Updated:** 2026-12-16T15:40:00-05:00

## Done — endpoints converted (server contract → store keyset → client)

All converted lists accept strict `limit` + opaque `cursor` and return `{ items, nextCursor }`.
`nextCursor` is built from `limit + 1` fetched rows (shared `pageFromRows`) and only from the last
**returned** row. Every order ends in the row id; positions carry the store's `to_char(... 'US')`
microsecond literal plus the uuid, so equal timestamps page by id and deleting the boundary row
leaves a valid position. Strict query schemas reject `offset`/unknown keys; invalid limit is
`400 INVALID_PAGE_LIMIT` and malformed / wrong-query / wrong-kind cursors are `400 INVALID_CURSOR`.
Each list has its own cursor kind + `pageCursorFingerprint` including normalized domain filters
and, for agent lists, the permission-derived owner scope. Cursors are decoded with the shared
`parsePageRequest`; codecs are lazy env-derived (`PAGINATION_CURSOR_KEYS`) and injectable for tests.

### Agent tasks + drafts

| Endpoint | Contract | Server | Client |
|---|---|---|---|
| `GET /api/agents/tasks` | `agentTaskListQuerySchema` (`status`, `type`, `layoutDocumentId`, `limit` default 50 / max 100) → `agentTaskPageSchema`; `agentRouteTable.tasks.query/response`; removed `agentTasksDtoSchema` | `ports.AgentTaskFilters.ownerUserId` + typed `AgentListPageRequest`/`AgentTaskListRow`; `service.list(orgId, filters, page)` returns `CursorPage`; `adapters/postgres.ts` keyset `(created_at, id) < (pos::timestamp, id::uuid)`, `ORDER BY created_at DESC, id DESC`, owner scope as a tenant-scoped `REGISTERED_AGENTS` subquery before the page; route decodes/validates cursor (`pagination.ts`) | `auth/agents.ts` `fetchAgentTasks()` returns `CursorPage<AgentTask>`, `buildPageUrl` (cursor omitted on page one); `core/actions/agents.ts` stores `tasks` + `tasksNextCursor` + `tasksCursors`, writes reset to page 1; `AgentsAdminForm` Next/Previous cursor stack; `core/actions/agent-review.ts` approval queue and `editor/hooks/use-editor-agent-panel.ts` consume the page items |
| `GET /api/agents/drafts` | `agentDraftListQuerySchema` (`status`, `kind`, `taskId`, default 50 / max 100) → `agentDraftPageSchema`; removed `agentDraftsDtoSchema` | `draft/ports.ts` `AgentDraftListRow` + typed page request, `draft/service.ts` list page builder, `adapters/postgres.ts` keyset `ORDER BY created_at DESC, id DESC`, owner subquery before page; route validates strict query + cursor and scopes non-admin to `ownerUserId` | `auth/agents.ts` `fetchAgentDrafts()` returns page; `core/actions/agent-review.ts` loads one unfiltered newest-first draft page (all statuses, status badge shows actionable state) with cursor history, writes reset to page 1; `AgentDraftsAdmin` Next/Previous for drafts and approval queue |

### Evidence / audit

| Endpoint | Contract | Server |
|---|---|---|
| `GET /api/evidence/records` | new `contracts/src/evidence.ts`: `evidenceRecordListQuerySchema` (type/subjectType/subjectId/correlationId, default 50 / max 100) → `evidenceRecordsPageSchema` | `evidence/pagination.ts`; `EvidenceService.listRecordsPage(query, page)` (new); Postgres keyset `(recorded_at, id) < (...)`, `ORDER BY recorded_at DESC, id DESC`; permission-derived denials are **store predicates** `excludeTypes`/`excludeSubjectTypes` (not post-slice JS filtering); route returns strict page envelope; `findRecord`/links detail untouched |
| `GET /api/evidence/audit` | `evidenceAuditListQuerySchema` (subjectType/subjectId, default 50 / max 100) → `evidenceAuditPageSchema` | `listAuditPage(orgId, query, page)`; keyset + `excludeSubjectTypes` permission predicate before page; route returns page |
| `GET /api/platform/audit` | `platformAuditQuerySchema` (existing filters + from/to + format, `limit` default 50 / max 100) → `evidenceAuditPageSchema` | `listAuditAcrossPage(query, page)` cross-org keyset; JSON `{items,nextCursor}` (old `{count,events}` removed); NDJSON exports one page with `x-next-cursor` header; platform guard unchanged |

No client consumer existed for evidence/audit routes in `packages/client`.

### Webhooks

| Endpoint | Contract | Server | Client |
|---|---|---|---|
| `GET /api/webhooks/subscriptions` | `webhookSubscriptionListQuerySchema` (default 50 / max 200) → `webhookSubscriptionsPageSchema`; removed array schema; route table declares query/response | `WebhooksStorage.listSubscriptions(orgId, page)`; keyset `ORDER BY created_at DESC, id DESC`; `service.listSubscriptions` maps `hasSigningSecret` per row, strips internal key; route strict parse + cursor | `auth/webhooks-settings.ts` page-returning loaders with `buildPageUrl`; `core/actions/integrations.ts` stores items + nextCursor + cursor history per list (writes reset to first page); `WebhookSubscriptionsAdmin` Next/Previous for subscriptions and outbound deliveries |
| `GET /api/webhooks/outbound/deliveries` | `webhookOutboundDeliveryListQuerySchema` (default 50 / max 200) → `webhookOutboundDeliveriesPageSchema`; old numeric `limit` parsing removed | `WebhooksStorage.listOutboundDeliveries(orgId, page)`; keyset `ORDER BY created_at DESC, id DESC`; `service.listOutboundDeliveries` page builder | same client surface |

## Decisions

| Date | Decision | Options considered | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-16 | Agent owner scoping under pagination | (a) keep route fetching `registry.list(orgId)` and filtering owned ids in JS, (b) paginate registry first, (c) store predicate on owner | (c): `ownerUserId` filter compiled to a tenant-scoped subquery on `registered_agents` before the keyset | aligns with RFC P2/P6 "permissions before the page boundary"; removes an unbounded registry read from the hot task/draft path; the AIP/Postgres keyset pattern | pre-release direct replacement; remove `ownerUserId` branch and revert route filter |
| 2026-12-16 | Evidence permission filtering under pagination | (a) post-filter a SQL page in JS (short pages, can lose rows), (b) fetch pages in a loop, (c) push denied type/subject-type lists into the SQL predicate | (c) `excludeTypes`/`excludeSubjectTypes` predicates | one page query; permission filter precedes limit/nextCursor; no client loops; same "filter before page" rule as runtime/orders precedent | internal: remove exclusions from where clause and restore `filterVisibleAudit` (not recommended) |
| 2026-12-16 | Internal evidence top-N reads | (a) break `release`/`auth`/`tenant`/`admin-overview` callers outside lane, (b) keep a compatibility facade, (c) keep narrow internal bounded helpers implemented via the paged method | (c): `listRecords`/`listAudit`/`listAuditAcross` stay array-returning internal top-N reads (cap 100), HTTP routes use `*Page` methods | these are domain-internal bounded reads (latest 5 gate rows, latest audit rows), not browser list APIs; RFC §7 allows top-N internally; avoids cross-domain edits and dual query code | can migrate callers later to explicit `list*Page({limit, position:null})` |
| 2026-12-16 | Draft review queue filter | (a) client merges two per-status pages (breaks single global order/pagination), (b) two independent per-status pagers, (c) one unfiltered newest-first page | (c) single page, all statuses, status badge shows actionable state | one deterministic server order and one cursor stack; reviewer sees history too; avoids JS filtering/merging | add a server multi-status filter later if product requires hide-history |
| 2026-12-16 | Platform audit NDJSON | (a) remove format, (b) loop pages internally (unbounded), (c) export one standard page + header continuation | (c) JSON is `{items,nextCursor}`; NDJSON = one page (max 100) with `x-next-cursor` | keeps export path bounded and cursor-consistent; RFC says true exports are jobs (not built here) | dedicated streaming export job later |

## Gates actually run

| Gate | Command | Exit | Counts / result |
|---|---|---|---|
| Focused tests (first run) | `pnpm exec vitest run packages/contracts/src/agent.test.ts packages/contracts/src/pagination-sweep.test.ts packages/server/src/domains/agent/list-pagination.test.ts packages/server/src/domains/agent/http/routes/tasks-list.test.ts packages/server/src/domains/agent/http/routes/drafts-routes.test.ts packages/server/src/domains/webhooks/list-pagination.test.ts packages/server/src/domains/webhooks/http/routes/subscriptions-list.test.ts packages/server/src/domains/evidence/http/routes.test.ts packages/server/src/domains/evidence/http/platform-audit.test.ts packages/client/src/core/actions/agent-review-queue.test.ts --config vitest.config.ts` | 1 | 7 files pass / 3 fail; 56 of 61 tests passed. All 5 failures were new test fixtures using non-UUID ids (`id-1`, `draft-a`, `audit-1`) rejected by the position assertion — fixture bug, fixed fixtures to real UUIDs (no product assertion was rolling back behavior). |
| Focused tests (rerun, fixed fixtures) | `pnpm exec vitest run packages/server/src/domains/agent/list-pagination.test.ts packages/server/src/domains/webhooks/list-pagination.test.ts packages/server/src/domains/evidence/http/platform-audit.test.ts --config vitest.config.ts` | 0 | 3 files, 12 tests passed (the earlier 7 files were already green and unchanged after fixture fix). |
| Contracts typecheck | included in command below (`pnpm --filter @noname/contracts --filter @noname/server --filter @noname/client --filter @noname/catalog typecheck`) | 0 | `tsc --noEmit` clean |
| Server typecheck | same | 0 | clean |
| Client typecheck | same | 0 | clean |
| Catalog typecheck | same | 0 | clean |

Heavy budget used: **2 scoped command invocations** (first vitest batch; second = fixed-fixture rerun then the 4-package typecheck). No full suite, build, DB apply/reset, stack, browser, commit or push. Shared worktree also contained other lanes' changes during these checks; typechecks covered all four packages as they stood.

## Index DDL needed (NOT applied; migration journal not edited)

Keyset orders now rely on `(tenant, timestamp DESC, id DESC)` indexes. Suggested forward migration:

```sql
-- agents
CREATE INDEX IF NOT EXISTS agent_tasks_org_created_id_idx
  ON agent_tasks (org_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS agent_tasks_org_status_created_id_idx
  ON agent_tasks (org_id, status, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS agent_tasks_org_type_created_id_idx
  ON agent_tasks (org_id, type, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS agent_tasks_org_registered_created_id_idx
  ON agent_tasks (org_id, registered_agent_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS agent_drafts_org_created_id_idx
  ON agent_drafts (org_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS agent_drafts_org_status_created_id_idx
  ON agent_drafts (org_id, status, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS agent_drafts_org_task_created_id_idx
  ON agent_drafts (org_id, task_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS registered_agents_org_owner_idx
  ON registered_agents (org_id, owner_user_id);

-- evidence: tenant records/audit and the cross-org platform audit
CREATE INDEX IF NOT EXISTS evidence_records_org_recorded_id_idx
  ON evidence_records (org_id, recorded_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS evidence_records_org_type_recorded_id_idx
  ON evidence_records (org_id, type, recorded_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS evidence_records_org_subject_recorded_id_idx
  ON evidence_records (org_id, subject_type, subject_id, recorded_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS evidence_records_org_correlation_recorded_id_idx
  ON evidence_records (org_id, correlation_id, recorded_at DESC, id DESC)
  WHERE correlation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS evidence_audit_org_recorded_id_idx
  ON evidence_audit_events (org_id, recorded_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS evidence_audit_org_subject_recorded_id_idx
  ON evidence_audit_events (org_id, subject_type, subject_id, recorded_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS evidence_audit_recorded_id_idx
  ON evidence_audit_events (recorded_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS evidence_audit_action_recorded_id_idx
  ON evidence_audit_events (action, recorded_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS evidence_audit_actor_recorded_id_idx
  ON evidence_audit_events (actor_type, actor_id, recorded_at DESC, id DESC);

-- webhooks
CREATE INDEX IF NOT EXISTS webhook_subscriptions_org_created_id_idx
  ON webhook_subscriptions (org_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS webhook_outbound_org_created_id_idx
  ON webhook_outbound_deliveries (org_id, created_at DESC, id DESC);
```

The migration lane should pick the supported filter/sort combinations after `EXPLAIN`; the required
core is the tenant + descending timestamp/id indexes for tasks, drafts, evidence records, audit
events, webhook subscriptions and webhook outbound deliveries.

## Residual (NOT converted by this lane; exact files)

1. **`GET /api/agents/registry`** — still unbounded `registry.list(orgId)` returning `{...}[]`
   (`contracts/src/agent.ts` `agentRouteTable.registry.response = registeredAgentsDtoSchema`):
   `packages/server/src/domains/agent/http/routes/registry.ts`,
   `registry-service.ts` `list()`, `adapters/registry-postgres.ts` `list()` (currently JS
   `slug.localeCompare` sort, no tie-break beyond unique slug), client `auth/agents.ts`
   `fetchRegisteredAgents()`, `AgentsAdminForm` registry labels/selectors, `agent-review.ts`
   policy labels, `editor/hooks/use-editor-agent-panel.ts`. Task/draft scoping no longer depends
   on fetching all registry rows (owner predicate is in SQL), so converting this is isolated.
2. **`GET /api/agents/tasks/:id/tool-approvals`** — still `{ approvals: [...] }` unbounded,
   `ORDER BY created_at DESC` without id tie-break:
   `packages/contracts/src/agent.ts` (`agentToolApprovalsDtoSchema`),
   `packages/server/src/domains/agent/ports.ts` `listToolApprovals`,
   `adapters/postgres.ts` `listToolApprovals`, `http/routes/tasks.ts` GET + PUT resume read,
   client `auth/agents.ts` `fetchToolApprovals`, `core/actions/agents.ts` /
   `core/actions/agent-review.ts`, `admin/components/agents/task-detail.tsx` and
   `AgentDraftsAdmin` approval cards. Its table is unique per `(task_id, tool)` so the number of
   distinct tools is small today; still needs a hard-bound/convert decision.
3. **`GET /api/agents/kill-switches`** — `{ switches: [...] }` bare array, fixed map of one tenant
   row + one row per registered agent (not product-hard-bounded):
   `contracts/src/agent.ts` `agentKillSwitchesDtoSchema`, `http/routes/kill-switches.ts`,
   `kill-switch/service.ts` `list`, `adapters/postgres.ts` `listKillSwitches`
   (`ORDER BY scope, created_at`, no id tie-break), client `auth/agents.ts`
   `fetchAgentKillSwitches`, `core/actions/agent-review.ts` policy surface.
4. **`GET /api/evidence/links/:recordId`** — still a bare array, built by two unbounded queries
   concatenated in `evidence/adapters/postgres.ts` `listLinks` (no order/id tie-break). It also
   needs an endpoint-visibility join for permission-filtered paging; route `http/routes.ts`
   `/links/:recordId`. No direct client consumer found; commerce order evidence linkage is a
   separate consumer in `contracts/src/commerce-orders.ts`/its server caller that needs review.
5. **Internal evidence top-N reads intentionally kept** — `listRecords`, `listAudit`,
   `listAuditAcross` return bounded arrays (cap 100) for internal callers (release verdict/gate,
   admin overview `composition/admin-overview.ts`, previews, tenant directory, platform access,
   site-domain). They are implemented via the new page methods; HTTP routes do not use them.
   `listAuditChainPage(orgId, afterSequence, limit)` is a specialized ascending chain-verifier
   feed (sequence cursor), not a page and unchanged.
6. **DDL** — none of the indexes above applied; migration journal intentionally untouched.
7. **i18n** — agent pager buttons use literal "Previous"/"Next"; webhook pager labels are optional
   props with English fallback (older layout seeds need no change). Seed/translation update can
   follow the product copy lane.
8. **No browser walk / full suite / build / DB apply** — coordinator gate only.

## Resume

Start from `main @ cf2a27e7` plus this shared worktree (preserve other lanes' changes). Next, if
continuing L9: convert `GET /api/agents/registry` then `GET /api/agents/tasks/:id/tool-approvals`
and `GET /api/agents/kill-switches` using the same `pagination.ts` + `pageFromRows` +
`parsePageRequest` pattern and the pager state already added to `admin-state`/components (a new
cursor kind/fingerprint per list; registry order must add an id tie-break). Then
`GET /api/evidence/links/:recordId` (needs endpoint visibility). Run focused vitest for each edited
file set and the four package typechecks. Ask the migration owner to add the DDL above to the
forward migration. Do not commit/push or run stack/browser/full suite from this lane.
