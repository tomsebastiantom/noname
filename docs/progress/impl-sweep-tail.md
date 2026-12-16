# impl-sweep-tail — remaining agent/evidence HTTP collections + repo GET audit

**State:** owned scope converted end to end (contracts → server store keyset → client). Focused tests green.
No commit/push/stack/browser/full suite/build/DB. Shared worktree (`main @ 5f089f84` + other lanes'
uncommitted documents/content work); only files listed under Owned files were edited by this lane.
**Updated:** 2026-12-16T16:42:00-05:00

## Owned endpoints converted

All four now accept strict `limit` + opaque `cursor` only (`offset`/unknown → `400 VALIDATION_ERROR`;
`limit=0` → `400 INVALID_PAGE_LIMIT`; malformed/wrong-kind/wrong-query cursor → `400 INVALID_CURSOR`)
and return `{ items, nextCursor }` via `cursorPageSchema`. Keyset runs in the store with `limit + 1`
rows and `pageFromRows`; every order ends in `id`. Codecs are fresh env-derived per call (`agentCursorCodec` /
`evidenceCursorCodec`; no module cache) and injectable for tests.

| Endpoint | Contract | Server | Client |
|---|---|---|---|
| `GET /api/agents/registry` | `registeredAgentsPageSchema`; `agentRegistryListQuerySchema` (`mine=true` optional + page fields); old array schema removed | `registry-service.ts` `list(orgId, pageRequest, {ownerUserId?})` builds page; `adapters/registry-postgres.ts` SQL keyset `(slug, id) > (pos0, pos1::uuid)`, `ORDER BY slug ASC, id ASC`, owner predicate before page; route parses cursor with kind `agents.registry` + fingerprint incl. owner scope. Paused lookup uses `kill-switch.service.pausedAgentIds` = tenant row (enabled) or enabled per-agent rows for just this page's agent ids | `auth/agents.ts` `fetchRegisteredAgents(limit?, cursor?, {mine?}) → CursorPage`; `agents` action loads registry page + `mine` one-row probe (`hasOwnedAgents`) + tasks page independently; `AgentsAdminForm` and `RegistryCard` have Next/Previous registry cursor history; task pagination preserved; `use-editor-agent-panel` reads `page.items` (limit 100) |
| `GET /api/agents/tasks/:id/tool-approvals` | `agentToolApprovalsPageSchema`; `agentToolApprovalListQuerySchema`; old `{approvals}` schema removed | `AgentTaskStorage.listToolApprovals(orgId, taskId, page)` keyset `(created_at, id) < (pos0::timestamp, pos1::uuid)`, `ORDER BY created_at DESC, id DESC`; route builds page with kind `agents.tool-approvals` + fingerprint bound to `taskId`; task still resolved org-scoped first. PUT resume now uses bounded `rejectedTools(orgId, taskId, APPROVAL_GUARDED_TOOLS)` instead of reading all decisions | `fetchToolApprovals(taskId, limit?, cursor?) → CursorPage`; `agents` actions keep approvals items + nextCursor + cursor history; `TaskDetail` Prev/Next; approval queue fetch uses first page limit 100 (guarded tool set is fixed; bounded read) |
| `GET /api/agents/kill-switches` | `agentKillSwitchesPageSchema`; `agentKillSwitchListQuerySchema`; old `{switches}` schema removed | `AgentKillSwitchService.list(orgId, pageRequest)` builds page; storage keyset over `(scope DESC, created_at ASC, id ASC)` (tenant row first), exact `to_char` microsecond literal + id; kind `agents.kill-switches` | `fetchAgentKillSwitches(limit?, cursor?) → CursorPage`; `loadAgentPolicy` / `setAgentKillSwitch` read `items`/`nextCursor`; new `loadAgentPolicyKillSwitches` action + `AgentPolicyForm` Prev/Next cursor history; policy labels `previousLabel`/`nextLabel` added to flat catalog props + layout-defaults labels * |
| `GET /api/evidence/links/:recordId` | `evidenceLinksPageSchema`; `evidenceLinkListQuerySchema` | `EvidenceService.listLinksPage(orgId, recordId, query, page)` replaces `listLinks`; storage single query with `(org_id, from_id=record OR to_id=record)` and keyset `(created_at, id) < (…US::timestamp, id::uuid)`, `ORDER BY created_at DESC, id DESC`; permission exclusions are `NOT EXISTS` predicates on either endpoint's `evidence_records` row before the limit; kind `evidence.links`, fingerprint bound to `recordId`; root-record permission check unchanged | no client consumer exists in `packages/client` |

\* The policy form still joins the loaded registry page with the loaded kill-switch page; both server reads
are bounded/paged and switches have Prev/Next, but the policy form's registry lookup is first-100 only and
its join is page-local. Full registry paging in that form is not wired (see Residual).

### Key decisions
| Date | Decision | Options | Chosen | Why |
|---|---|---|---|---|
| 2026-12-16 | Registry authorization under pagination | (a) derive ownership from one registry page, (b) drop non-admin create/review UI, (c) one-row server-scoped `mine=true` probe | (c) store owner predicate + fingerprint-bound filter | a page no longer represents the tenant's agents; a server-scoped one-row query preserves non-admin create/review without an unbounded read |
| 2026-12-16 | Registry paused flag with paged switches | (a) read all switches, (b) per-agent `check` N+1, (c) bounded tenant + page-id lookup | (c) `pausedAgentIds(orgId, pageIds)` | authorization/state derivation stays before the page display without an unbounded read |
| 2026-12-16 | Parked-run blocked check | (a) read all decisions, (b) bounded read of guarded tools only | (b) `rejectedTools(..., APPROVAL_GUARDED_TOOLS)` | only guarded tools can block; answer bounded by fixed catalogue |
| 2026-12-16 | Evidence link visibility | (a) fetch page then JS-filter, (b) loop pages, (c) SQL `NOT EXISTS` on either endpoint | (c) exclusions before limit | a short page/leaked cursor would be possible otherwise; matches evidence records/audit pattern |

## Owned files

Contracts: `packages/contracts/src/agent.ts`, `packages/contracts/src/evidence.ts`.
Server: `domains/agent/{pagination.ts,ports.ts,registry-service.ts,adapters/registry-postgres.ts,adapters/postgres.ts,kill-switch/{ports,service}.ts,http/api.ts,http/routes/{registry,kill-switches,tasks}.ts}`;
`domains/evidence/{pagination.ts,ports.ts,adapters/postgres.ts,http/routes.ts}`.
Client: `auth/agents.ts`, `core/admin-state.ts`, `core/actions/{agents,agent-review}.ts`,
`admin/components/agents/{AgentsAdminForm.tsx,registry-card.tsx,task-detail.tsx,AgentPolicyForm.tsx,agent-policy-labels.ts}`,
`editor/hooks/use-editor-agent-panel.ts`.
Catalog/labels: `packages/catalog/src/admin-components.ts`, `packages/layout-defaults/src/labels.ts` (AgentPolicyForm prev/next only).
Tests updated/added: `contracts` (existing agent/evidence tests unaffected), server `agent/list-pagination.test.ts`,
`agent/http/routes/{registry-routes,drafts-routes,tasks-resume}.test.ts`, new `agent/http/routes/tool-approvals-list.test.ts`,
`agent/registry-service.test.ts`, `agent/kill-switch/service.test.ts`, `agent/kill-switch-enqueue.test.ts`,
`agent/{approvals,agent-drafts}.integration.test.ts` (signature updates only), `evidence/http/routes.test.ts`,
new `packages/client/src/auth/agents-pagination.test.ts`; `client/core/actions/agent-review-queue.test.ts` updated for
`{items,nextCursor}` + task bound `limit=100` URL.

## Gates actually run

| Gate | Command | Exit | Result |
|---|---|---|---|
| Focused tests (final) | `pnpm exec vitest run packages/server/src/domains/agent/list-pagination.test.ts packages/server/src/domains/agent/http/routes/tool-approvals-list.test.ts packages/server/src/domains/agent/http/routes/registry-routes.test.ts packages/server/src/domains/agent/http/routes/drafts-routes.test.ts packages/server/src/domains/agent/http/routes/tasks-resume.test.ts packages/server/src/domains/agent/kill-switch/service.test.ts packages/server/src/domains/agent/registry-service.test.ts packages/server/src/domains/evidence/http/routes.test.ts packages/client/src/auth/agents-pagination.test.ts packages/client/src/core/actions/agent-review-queue.test.ts --config vitest.config.ts` | 0 | 10 files / 71 tests passed |
| Focused tests (earlier, same files minus new tests) | same 7-file set | 0 | 7 files / 58 tests passed |
| Server typecheck (while worktree was clean for documents) | `pnpm --filter @noname/server typecheck` | 0 | clean at that moment |
| Client typecheck (while worktree was clean for documents) | `pnpm --filter @noname/client typecheck` | 0 | clean at that moment |
| Catalog typecheck | `pnpm --filter @noname/catalog typecheck` | 0 | clean at that moment |
| Final 4-package typecheck (after other lanes edited documents) | `pnpm --filter @noname/contracts --filter @noname/server --filter @noname/client --filter @noname/catalog typecheck` | 1 | failures only in concurrent other-lane documents/content files (`content-entry-editor.tsx`, `auth/auth-settings.ts`, `content-assets.ts`, `content.ts`, `content-entries.ts`, `editor-prefs-api.ts`, `server/domains/documents/test-helpers.ts`, `kernel/documents/ports/partition.ts`); no agent/evidence/file-in-this-lane error in output |

Test coverage added: tied timestamps walked with limit 1 for tool approvals + kill switches; deleting boundary
row validity is covered by task tests (same pattern); registry owner-scope and collection/query cursor binding;
tool-approval cursor bound to `taskId`; evidence link cursor bound to `recordId`; invalid/legacy query named
400s; registry paused lookup bounded to page ids; kill-switch paused derivation; authenticated org passed to
service/store and cross-org task 404; client wire parses pages, URL limit/cursor/mine, refuses removed array
shapes.

## DDL needed (NOT applied; migration journal untouched)

```sql
CREATE INDEX IF NOT EXISTS registered_agents_org_slug_id_idx
  ON registered_agents (org_id, slug, id);
CREATE INDEX IF NOT EXISTS agent_approvals_org_task_created_id_idx
  ON agent_approvals (org_id, task_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS agent_kill_switches_org_scope_created_id_idx
  ON agent_kill_switches (org_id, scope DESC, created_at ASC, id ASC);
CREATE INDEX IF NOT EXISTS evidence_links_org_from_created_id_idx
  ON evidence_links (org_id, from_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS evidence_links_org_to_created_id_idx
  ON evidence_links (org_id, to_id, created_at DESC, id DESC);
```

Also keep the earlier lanes' DDL from `impl-sweep-agents-evidence.md` (tasks/drafts/records/audit/webhooks).
Migration lane should add these to the coordinator's forward migration; this lane did not edit the journal.

## Repository-wide read-only GET audit — remaining exact findings

Verified by reading route + contract/service (not modified; outside owned scope). These still return a raw
array or an array field with no explicit limit/cursor bound:

1. **Flags** — `packages/server/src/domains/flags/http/routes/crud.ts`:
   `GET /api/flags` (`flagsRouteTable.list.response` = `flagDtoSchema.array()`, service.list with filters),
   `GET /api/flags/public` (`publicFlagsSchema` array), `GET /api/flags/:id/evaluations`
   (`evaluationHistoryDtoSchema` array, service.listEvaluations). Contracts: `packages/contracts/src/flags.ts`.
2. **Audiences definitions** — `packages/server/src/domains/audiences/http/routes/definitions.ts`
   `GET /api/audiences/definitions` (`audienceDefinitionsSchema` array; service.listDefinitions).
   (`GET /api/audiences/activity-types` is a code-registry vocabulary, not tenant data — bounded by code.)
3. **Releases** — `packages/server/src/domains/release/http/api.ts`: `GET /api/releases` (`releasesDtoSchema`),
   `GET /api/releases/channels` (`releaseChannelsDtoSchema`), `GET /api/releases/environments`
   (`releaseEnvironmentsDtoSchema`). Contracts `packages/contracts/src/release.ts`.
4. **Documents** — `packages/server/src/domains/documents/http/routes/content-types.ts`
   `GET /api/documents/content-types` (`contentTypesDtoSchema` array);
   `packages/server/src/domains/documents/http/routes/layout.ts` `GET /api/documents/layout/:id/versions`
   without `?at` (`layoutRouteTable.versions.response.versions` array; service.listVersions);
   `packages/server/src/domains/documents/http/routes/refs.ts` `GET /api/documents/ref-backrefs`
   (`inboundRefHitsDtoSchema` array; `findInboundRefs` has no limit).
5. **Auth** — `packages/server/src/domains/auth/http/routes/team.ts` `GET /api/auth/:orgId/users`
   (`identity.listTeamUsers` returns the full roster; no page); `packages/server/src/domains/auth/http/routes/scope.ts`
   `GET /api/auth/:orgId/scope/{collections,teams,bindings,agent-bindings}` and the scope list GETs
   `/:orgId/scope/team/users/:userId/access`, `/:orgId/scope/team/:team/members`,
   `/:orgId/scope/document/:documentId/editors`, `/:orgId/scope/document/:documentId/publishers`
   (all call authorization list methods and return arrays; no limit/cursor).
6. **Integrations Nango connections** — `packages/server/src/domains/integrations/http/routes/nango.ts`
   `GET /api/integrations/:orgId/nango/connections` (service.getOAuthConnections → `{connections: [...]}`).
7. **Tenant extension installs** — `packages/server/src/domains/tenant/http/routes/extension-installs.ts`
   `GET /api/catalog/extensions` (registered via bootstrap `extensionRoutes`) returns `{ installs: await installs.list(orgId) }`
   with no list bound.
8. **Preview comments** — `packages/server/src/domains/preview/http/routes.ts` `GET /api/preview/comments`
   (`comments.list` returns all comments for a changeset/page; no limit).
9. **Platform credential reconcile** — `packages/server/src/domains/auth/platform-access/http/api.ts`
   `GET /api/platform/credentials/reconcile` returns an object whose `liveGrants`/`recordedGrants`/diff arrays
   come from `deps.liveGrants()` and `readRecordedGrants` with no bound (specialized operator reconcile; still unbounded).

Checked and **not** flagged (explicitly bounded or non-collection): runtime definitions/instances (cursor pages),
schedules list/runs (cursor pages), workflows list/runs/tokens/backlog (pages / aggregate object), notifications
deliveries/contacts/scheduled/inbox (pages via `pageForRoute`), documents assets/snapshots/admin entries/layout/
routes (cursor pages), documents `GET /api/documents/:type` (legacy `limit` + capped ×200 via `parsePageLimit`),
reports exports (adapter `limit = 50`, capped 200), tenant directory `GET /api/platform/tenants` (adapter default
`limit ?? 500`), evidence internal top-N helpers and chain feed (documented bounded in prior lane), agent catalogue
(8-entry code constant), flags evaluation batch, platform audit/records/audit/links (owned/lane converted).

## Residual (this lane)

- Policy-form UI join is first-100/page-local as noted above; API and switches have cursors, but the policy
  table does not expose registry paging. Agent-approval-queue cards fetch only the first page (limit 100) per
  task; the full history is reachable in `TaskDetail`'s pager. Editor agent picker uses first 100 registry rows.
- No client consumer existed for evidence links (server contract/store/route only).
- i18n: policy `previousLabel`/`nextLabel` added with English defaults; other locales inherit if labels are seeded.
- No migration journal edit; DDL above is for the coordinator.
- Final 4-package typecheck is currently red only from concurrent other-lane documents/content changes; rerun
  after that lane settles. Owned files had no type error in that output; earlier scoped server/client/catalog
  typecheck passed.
- No browser/full-suite/build/DB/commit/push from this lane — coordinator gate only.

## Resume

Start from `main @ 5f089f84` plus this shared worktree (preserve other lanes' documents/content changes and the
earlier agents/evidence lane). Next: coordinator adds the DDL to the forward migration, reruns 4-package
typecheck once the concurrent documents lane settles, and sends the repository-audit items above to their
owners. No owned endpoint remains unbounded; residual client limitations are listed above.
