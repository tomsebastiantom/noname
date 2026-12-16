# impl-gate-fixes — Fix 7 coordinator full-suite gate failures

**State:** complete (uncommitted per owner instruction)
**Branch / SHA:** main @ 7bbe5266 + working-tree fixes
**Wave:** gate-fix round (2026-12-16)
**Owns:** fixes for the 7 failing gate files; this progress file
**Updated:** 2026-12-16T16:14-05:00

## Done

All seven failing files from coordinator's full `pnpm test` are fixed; each focused test rerun after fix passes.
No commit, push, stack, browser, build, DB or full suite was run (per brief). Tree was clean at start at 7bbe5266.

1. `packages/client/src/no-hardcoded-copy.test.ts` — the new Previous/Next buttons in
   `AgentDraftsAdmin.tsx` (4 JSX sites) and `AgentsAdminForm.tsx` (2) now render `labels.previousLabel` /
   `labels.nextLabel`. Added the two flat props to `AgentDraftsAdminLabels`, `AgentsAdminLabels`, both
   catalog schemas in `packages/catalog/src/admin-components.ts`, and both label objects in
   `packages/layout-defaults/src/labels.ts` (layout specs already spread those label objects). Ratchet untouched.
2. `packages/server/src/contract-type-homes.test.ts` — deleted the structural redeclarations
   `AnalyticsEventsQuery` (`client/src/data/analytics.ts`), `RouteListQuery`
   (`client/src/data/routing-entries.ts`) and `LayoutListQuery` (`client/src/documents/layout-entries.ts`).
   They now import and re-export the `@noname/contracts` types; client call input is a derived
   `Partial<...>` alias (`*QueryInput`), and callers (PageEntryAdmin, LayoutEntryAdmin, actions/routing.ts)
   were updated to omit a null cursor instead of passing `cursor: null` (no casts).
3. `packages/server/src/module-state.test.ts` — all 12 module-scope `let`s were memoized cursor-codec
   singletons. Removed every cache:
   - `kernel/http/pagination.ts` gains `lazyCursorCodecFromEnv()`: a per-consumer lazy codec closed over one
     consumer instance (no module state); first encode/decode resolves `cursorCodecFromEnv()`.
   - Direct codec helpers (`runtimeCursorCodec`, `notificationCursorCodec`, `workflowTokenListCursorCodec`,
     `workflowRunCursorCodec`, `webhookCursorCodec`, `agentCursorCodec`, `evidenceCursorCodec`,
     `formListCursorCodec`, `formSubmissionCursorCodec`, `documentsCursorCodec`, `analyticsCursorCodec`,
     `schedulesCursorCodec`) now return a fresh env-configured codec per call.
   - `lazyDocumentsCursorCodec`, `lazyAnalyticsCursorCodec`, `lazySchedulesCursorCodec` are now factory
     functions returning `lazyCursorCodecFromEnv()`; the service factories and per-request route handlers
     call them (service instances keep their own closure-scoped codec, requests resolve lazily per request).
4. `packages/server/src/route-contracts.test.ts` — confirmed both drops are deliberate:
   `routes/content.ts` lost the legacy `GET /:type/search` in 7bbe5266 (also removed from contracts route
   table), and `routes/pages.ts` was deleted in 068c36ca when route documents replaced page-tree routing
   (route table likewise gone; not resurrected). Regenerated the canonical census with
   `pnpm exec tsx scripts/route-contracts.mts --write`: snapshot now 355 routes, 243 parsed, 89 without a
   payload contract (was 336/220). Post-write report exits 0.
5. `packages/server/src/platform/error-taxonomy.test.ts` — all 13 new raw `throw new Error` were cursor
   codec/config failures in `kernel/http/pagination.ts`. Added `CursorConfigurationError extends DomainError`
   (code `CURSOR_CONFIG_INVALID`, HTTP 500 — our deployment fault, not client 400) and replaced them.
   Remaining raw throw is the pre-existing allowed one in `tenant-registry/provisioning/service.ts:411`.
6. `packages/server/src/platform/silent-catch.test.ts` — four new documents catches:
   - `routes.service.ts` `routePathFromUrl`: `noteSwallowed("documents.route-path-from-url", cause)` before
     the intentional path fallback.
   - `routes.service.ts` `canonicalRouteLocale`: `noteSwallowed("documents.route-locale", cause)`; the
     `ValidationError` still propagates.
   - `routes.service.ts` `resolveByUrl`: removed the catch by using shared `canonicalLocale` (which reports
     invalid locale) and falling back to the tenant default.
   - `content-publication.ts` `canonicalLocale`: `noteSwallowed("documents.content-publication.locale", cause)`
     before returning null (same convention as preview/edge/storefront locale parsing).
7. `packages/server/src/domains/documents/adapters/postgres.partition.test.ts` — root cause: the shared
   Postgres adapter intentionally also serves two domain-owned narrow list stores via
   `DocumentStorageWithListQueries = DocumentStorage & { listFormRows; listWorkflowTokenRows }`; those
   methods belong to `FormListStore` (forms ports) and `WorkflowTokenDocumentStore` (workflow token store),
   not to `DocumentStorage` (whose contract says nothing may be added there). The partition guard only
   knew the DocumentStorage ledger. Added an explicit closed `EXTENSION_LEDGER` naming each method's owning
   domain port; the adapter surface must still equal DocumentStorage partition + the two extension methods
   exactly, duplicates are still rejected, and type-level assertions check extension names are exactly the
   domain port keys and disjoint from `keyof DocumentStorage`. No method was smuggled into DocumentStorage;
   no assertion was weakened.

### Incidental flake found and fixed while running related tests

`packages/server/src/domains/workflows/token-service.test.ts` ("pages the document-backed list without
letting an unreadable row hide a readable one") failed 1/18 on the first focused run. Root cause: the
service uses a fixed clock (`now: () => NOW`), so both minted tokens share `createdAt`; the store orders
ties by random UUID key, but the test assumed mint #1 was always the older/readable row while corrupting
the sorted-first row. Depending on UUID order it either corrupted mint #1 and expected mint #1, or passed.
Fixed the fixture assertion to expect the actual non-corrupted row (`readable.key`) after corrupting the
row the store really orders first. Not one of the 7 briefed files; no production behaviour changed.
Focused rerun: 18/18 passed.

## In flight

- none.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-16 | Agent pagination button copy | Inline JSX copy; hardcoded constant in component; flat labels prop following existing agent panels | Flat `previousLabel`/`nextLabel` props supplied by layout spec, added to types + catalog schemas + layout-defaults | Props-contract: all operator copy is layout-owned; matches sibling paginated panels | Revert edits |
| 2026-12-16 | Client query type shapes | Keep local `interface`; duplicate contract type; import contract type and derive client input | Re-export contract types; derive `Partial<ContractQuery>` client input; omit null cursor in callers | One contract home; no casts; contract output type has server-applied `limit` default so a client request input is its Partial | Revert edits |
| 2026-12-16 | Cursor codec caching | Keep module singleton; raise ratchet; cache inside module-level object; per-consumer/per-request lazy factory | Per-consumer `lazyCursorCodecFromEnv()` / fresh `cursorCodecFromEnv()` calls; lazy domain codec factories | Module-global cache is the exact state the ratchet bans; per-consumer closure matches service factories already used by routes/content-admin services (instance-scoped state, injectable); first/final pages still need no key | Revert edits |
| 2026-12-16 | Route census snapshot | Resurrect removed routes; adjust assertion; regenerate canonical snapshot with script | Run `scripts/route-contracts.mts --write` after confirming deliberate removals | Removal of legacy search and page-tree routes is approved product direction and already reflected in contracts; the script is the canonical way to record a deliberate census change (no fake retention) | Revert snapshot file |
| 2026-12-16 | Cursor config errors | Keep raw Error; ValidationError 400; named DomainError 500 | `CursorConfigurationError extends DomainError` code `CURSOR_CONFIG_INVALID` HTTP 500 | Missing/invalid signing keys are server configuration faults, not client mistakes; inside taxonomy and keeps env missing message; preserves test message expectations | Revert edits |
| 2026-12-16 | Silent catches | Swallow; logRaw only; noteSwallowed; throw | `noteSwallowed` at deliberate locale/path fallbacks; remove catch in `resolveByUrl` via shared `canonicalLocale`; keep ValidationError propagation for writes | Convention already used by preview/edge/storefront locale canonicalisation; malformed request locale remains a deliberate fallback; no hidden unexpected failure | Revert edits |
| 2026-12-16 | Form/token list store ownership | Add methods to `DocumentStorage`; import domains into kernel; split adapter; explicit extension ledger | Keep domain-owned `FormListStore` / `WorkflowTokenDocumentStore`; record the adapter's intentional intersection extensions in the partition test ledger with type-level ownership/disjointness checks | `storage.ts` says nothing may be added to the composite; domain ports own their aggregate reads (recorded 2026-12-16 in impl-sweep-remaining). Exact set equality now covers both the composite and the explicit extension list | Revert edits |
| 2026-12-16 | Token list test tie-break | Assume mint #2 newer; advance clock; expect actual readable row | Expect the row that remains readable after corrupting the store's actual first row | Fixed clock makes createdAt tie; key is random, so the assumption was a 50% flake. Test intent preserved without production change | Revert test edit |

## Gates

All focused runs used `pnpm exec vitest run <file> --reporter=dot` and ran one file at a time.

| Gate | Command | Exit | Counts |
|---|---|---|---|
| 7 focused failing files, final sequential rerun | each file: `pnpm exec vitest run <file> --reporter=dot` | 0 each | no-hardcoded-copy 2/2; contract-type-homes 1/1; module-state 1/1; route-contracts 6/6; error-taxonomy 4/4; silent-catch 2/2; postgres.partition 6/6 |
| Related kernel pagination | `pnpm exec vitest run packages/server/src/kernel/http/pagination.test.ts --reporter=dot` | 0 | 21/21 |
| Related routes service | `pnpm exec vitest run packages/server/src/domains/documents/services/routes.service.test.ts --reporter=dot` | 0 | 13/13 |
| Related forms list pagination | `pnpm exec vitest run packages/server/src/domains/forms/list-pagination.test.ts --reporter=dot` | 0 | 4/4 |
| Related workflows token service (after flake fixture fix) | `pnpm exec vitest run packages/server/src/domains/workflows/token-service.test.ts --reporter=dot` | 0 | 18/18 |
| Server typecheck | `pnpm --filter @noname/server typecheck` | 0 | tsc clean |
| Client typecheck | `pnpm --filter @noname/client typecheck` | 0 | tsc clean (after fixing two null-cursor call sites) |
| Catalog typecheck | `pnpm --filter @noname/catalog typecheck` | 0 | tsc clean |
| Layout-defaults typecheck | `pnpm --filter @noname/layout-defaults typecheck` | 0 | tsc clean |
| Server test typecheck (diagnostic) | `pnpm --filter @noname/server typecheck:test` | 1 | Pre-existing red unrelated to these edits (e.g. silent-catch.test.ts `string|undefined`, site-id fixtures, schema-lists, workers rootDir). In our files only pre-existing `postgres.partition.test.ts:94` `ContentDocumentStore` ledger mentions removed `findDocumentsBySearchText`; our added extension type checks did not error. Not fixed: pre-existing test typecheck debt. |

## Evidence

- Initial baseline failures reproduced: hardcoded-copy `jsx 4` in AgentDraftsAdmin.tsx + `jsx 2` in
  AgentsAdminForm.tsx; contract-type-homes 3 redeclarations; module-state `12` vs `0`; route-contracts
  `content.ts 7 → 6`, `pages.ts 6 → 0`; error-taxonomy `14` vs ceiling `1`; silent-catch `4` in documents;
  postgres.partition missing `listFormRows` + `listWorkflowTokenRows`.
- Pre-fix module-state offenders (all 12): schedules/pagination, runtime/pagination, notifications/pagination,
  workflows/token-service, workflows/service, webhooks/pagination, documents/pagination,
  analytics/pagination, agent/pagination, forms/submissions.service, forms/service, evidence/pagination.
- `pnpm exec tsx scripts/route-contracts.mts` after `--write`: `now 355 routes, 243 parsed, 89 without a
  payload contract (snapshot: 355/243)`, exit 0.
- Working tree had no changes at start; changes are uncommitted per brief. `git status --short` shows the
  source edits, regenerated snapshot, fixed token-service test, and this untracked progress file only.

## Blockers

- none. Residual pre-existing issue: `pnpm --filter @noname/server typecheck:test` is red with unrelated
  pre-existing test type errors, including the stale `findDocumentsBySearchText` ledger entry in the partition
  test's `ContentDocumentStore` list (not introduced by this round). Coordinator should not treat that
  diagnostic as a pass.

## Resume here

> Branch from `7bbe5266` on main with these working-tree changes. Everything in the brief is fixed and the
> seven focused tests plus server/client/catalog/layout-defaults typechecks exit 0. Next: coordinator reviews
> the diff, decides whether to commit (lane did not commit/push per brief), and runs its own full gates.
> Do not rerun full suite from this lane. If `token-service.test.ts` is touched again, keep the
> actual-sorted-row expectation (fixed clock ties).
