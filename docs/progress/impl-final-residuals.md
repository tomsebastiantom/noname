# final-residuals — close final known residuals

**State:** COMPLETE slice (uncommitted) on `C:\Workspace\noname` main @ `d8fabc45`. Items 1–3 (folder pickers,
audience layout picker, credential reconcile) are implemented with focused tests. No commit/push/stack/browser/
full suite/build/DB was run (lead instructions).

**Owner:** final-residuals (delegated by lead). **Baseline:** `d8fabc4576004ee14024b4ba742dfef7791818aa`.

## 1. Folder pickers — `fetchAllScopeCollections` removed

**Mechanism:** `fetchAllScopeCollections()` in `packages/client/src/auth/document-scope.ts` walked every
`GET /api/auth/:orgId/scope/collections` cursor page (`limit=200`) for option lists. Collections are user-created
and unbounded, so this was a client-side all-page loop; the list endpoint also had no search filter. Consumers:
`ContentEntryAdmin` (toolbar filter + folder column labels) and `DocumentFolderField` (document editor folder select).

**Fix (end-to-end):**
- **Contracts/server search:** `GET /api/auth/:orgId/scope/collections` now accepts optional `q` (trimmed, max 200;
  >200 → 400 BAD_REQUEST before a page is read). `q` filters case-insensitively on `slug` or `label`. Existing
  deterministic total order stays `slug ASC, id ASC` (`pageSortedRows`). `authScopeCatalogFingerprint("collections", q)`
  binds the trimmed q into the cursor fingerprint (blank q = absent, so existing unfiltered cursors still decode);
  a cursor for another q fails with `INVALID_CURSOR`/`wrong_query`. Other unknown query keys are still refused.
  `AuthorizationPort.listCollectionsPage` takes `AuthCollectionPageWindow = AuthPageWindow & { q?: string | null }`.
- **Client page API:** `fetchScopeCollections(options)` accepts `q`, builds one page URL (`q` trimmed, omitted when
  blank) through `buildPageUrl`, and preserves the server `nextCursor`. `fetchAllScopeCollections` is deleted. No
  `fetchAllScopeCollections` references remain in `packages/client/src`.
- **Shared UI:** new `packages/client/src/admin/components/shared/ScopeCollectionPicker.tsx` built on
  `useCursorPager` + `fetchScopeCollections` (limit 25): server search input + Submit button (Enter works), a select,
  explicit Previous/Next from the factual cursor history, loading/error/no-match states. The current value always
  remains an option even when it is not on the visible page (`valueLabel` when known, else the id), so opening the
  editor never clears or hides a saved folder. `onPageItems` reports visited page rows for label caches.
- **Consumers:** `DocumentFolderField` now renders `ScopeCollectionPicker` (no local effect/fetch, no all-page loop;
  removed flatten tree dependency). `ContentEntryAdmin` no longer loads folders in its meta effect; it keeps a
  label map filled only from visited picker pages (`rememberFolders`) and a `hasFolders` flag. The toolbar's folder
  filter is `ScopeCollectionPicker` (`allFoldersFilterLabel` as empty option, filter value preserved, id
  `content-folder-filter`); the folder column resolves labels from that map and falls back to the collection id
  (existing `FolderCell` fallback) when its folder was never on a visited page. The folder column still appears only
  after at least one folder row has been seen.
- **Labels:** added to `documentFolderLabelsSchema` + `layout-defaults` `documentFolderLabels`:
  `folderSearchLabel`, `folderSearchPlaceholder`, `folderSearchActionLabel`, `folderPreviousLabel`,
  `folderNextLabel`, `folderLoadingLabel`, `folderLoadErrorLabel`, `folderNoMatchesLabel`.

## 2. Audience bindings layout picker — first-200 ceiling removed

- `packages/client/src/core/actions/audiences.ts` `loadAudienceBindings` now loads only the audience's
  experience bindings; it no longer calls `listLayoutSummariesPage({status:"published", limit:200})`. Removed the
  now-unused `ADMIN_STATE.audiences.layouts` key (`packages/client/src/core/admin-state.ts`).
- `AudiencesAdmin.tsx`: new local `AudienceBindingForm` owns the binding form (page key, locale, layout, goal event,
  attribution window). The layout select is a `useCursorPager<LayoutSummary, {q?: string}>` over
  `listLayoutSummariesPage({status:"published", ...(q), limit:25, cursor})`: server search (same `q` filter as the
  route editor picker), explicit Previous/Next from the cursor, loading/error/no-match/no-variants states.
  Visited layout rows are cached in a map so the selected variant stays an option and remains submittable after
  paging/searching away (the variant `id@segment` is the choice; the other pickers were unchanged). Default
  selection is the first published variant on the unfiltered first page; goal-event default stays the first
  approved registered activity. Errors from binding creation now show in the form (`role="alert"`).
- Added 7 audience label keys to the catalog `AudiencesAdmin` schema and `layout-defaults.audiencesAdminLabels`:
  `layoutSearchPlaceholder`, `layoutSearchLabel`, `layoutSearchActionLabel`, `layoutSelectPlaceholder`,
  `layoutOptionsLoadingLabel`, `layoutOptionsErrorLabel`, `layoutNoMatchesLabel` (Previous/Next/loading-prev labels
  reuse existing `previousLabel`/`nextLabel`).
- Existing `PageEntryAdmin` `LayoutPicker` was already a full `useCursorPager` from the prior polish lane; untouched.

## 3. Credential reconcile — no unbounded wire arrays; recorded audit no longer clipped at 1000

- **Contract:** new `packages/contracts/src/platform-credentials.ts` (exported from `index.ts`):
  `credentialGrantSchema`, `credentialReconcileEntrySchema` (`{kind:"unrecorded"|"stale", grant}`),
  `credentialReconcilePageSchema` = strict standard `cursorPageSchema(entry)` **extended with top-level extras**
  `subjectType`, `live`, `recorded`, `clean`, and strict `credentialReconcileQuerySchema` (`limit` default 50 max
  200 + `cursor`; `offset`/`page` fail).
- **Wire shape:** `GET /api/platform/credentials/reconcile` now returns
  `{ items: [{kind, grant}], nextCursor, subjectType, live, recorded, clean }`. No `unrecorded`/`stale`/`liveGrants`
  arrays remain in the response object; matched grants are omitted; `items` contains drift only, ordered
  `kind rank (unrecorded=0, stale=1), accountId ASC, role ASC`. Counts and `clean` describe the complete comparison
  (`clean = no drift either way`), not the visible page.
- **Cursor binding:** new `platform-access/pagination.ts`: kind `platform.credentials.reconcile`, fingerprint
  `kind:asc,accountId:asc,role:asc`, position `[kindRank, accountId, role]` validated at the boundary (named
  `INVALID_CURSOR`). Route parses permission → strict query → shared `parsePageRequest`, rejecting legacy query
  keys, invalid limit and malformed/tampered cursors before reading IdP/audit. Codec is injectable for tests;
  default is the deployment env codec (`credentialReconcileCursorCodec`).
- **Service:** `reconcileGrantsPage()` applies the deterministic sort, exclusive keyset position and `pageFromRows`
  (limit+1 → factual nextCursor) over the pure diff; `reconcileGrants()` pure function kept for tests. Domain
  `reconcile(page)` and the route pass `cursorCodec` through (`createPlatformAccessDomain({evidence, cursorCodec?})`).
- **Recorded side hidden cap removed:** `readRecordedGrants()` no longer calls
  `evidence.listAuditAcross({limit:1000})`; it walks every `evidence.listAuditAcrossPage` page (limit 100, newest
  first), decodes each `nextCursor` with the evidence cursor binding (kind `platform.audit`, fingerprint
  `platformAuditFingerprint({orgId, subjectType})`) to the next position, guards repeated cursors, then reverses to
  replay grants/revokes chronologically. No fixed window can forget older grants.
- **No client consumer:** searched `packages/client/src` and `packages/contracts/src` — nothing calls this
  platform-only route, so no client change was needed. Platform-guard permissions unchanged
  (`PLATFORM_AUDIT_READ` required before any read).

## Tests / checks actually run (each focused file in its own run)

| Command | Result |
|---|---|
| `pnpm exec vitest run packages/server/src/domains/auth/http/routes/scope-pagination.test.ts --config vitest.config.ts` | 25/25 passed (was 23; + q forwarding/fingerprint and overlong q cases) |
| `pnpm exec vitest run packages/server/src/domains/auth/authorization-service.test.ts --config vitest.config.ts` | 16/16 passed (was 15; + case-insensitive slug/label q + q-bound cursor case) |
| `pnpm exec vitest run packages/server/src/domains/auth/platform-access/service.test.ts --config vitest.config.ts` | 10/10 passed (updated audit mock; + multi-page audit walk; + reconcileGrantsPage ordering/paging/counts) |
| `pnpm exec vitest run packages/server/src/domains/auth/platform-access/http/api.test.ts --config vitest.config.ts` | 7/7 passed first run failed one new assertion because the test Hono lacked the DomainError mapper (status 500 vs 400); added the mapper, then 7/7 (was 4; + standard page shape/nextCursor, legacy offset + malformed cursor 400, permission-before-read) |
| `pnpm exec vitest run packages/client/src/auth/document-scope.test.ts --config vitest.config.ts` | 2/2 passed (new: one request, q/cursor/limit forwarded, `nextCursor` preserved, blank q omitted, no cursor chase) |
| `pnpm exec vitest run packages/client/src/admin/components/content/content-entry-editor.test.tsx --config vitest.config.ts` | 4/4 passed (mock updated: removed `fetchAllScopeCollections`, fetch now returns a page) |
| `pnpm exec vitest run packages/client/src/admin/components/agents/AgentsAdminForm.test.tsx --config vitest.config.ts` | 3/3 passed (mock returns a standard page) |
| `pnpm exec vitest run packages/client/src/admin/components/audiences/AudiencesAdmin.test.tsx --config vitest.config.ts` | 2/2 passed |
| `pnpm exec vitest run packages/layout-defaults/src/validate-spec.test.ts --config vitest.config.ts` | 6/6 passed (seeded layouts validate with the new label keys) |
| `pnpm --filter @noname/client typecheck` | exit 0 (rerun after biome formatting) |
| `pnpm --filter @noname/server typecheck` | exit 0 (rerun after biome formatting) |
| `pnpm --filter @noname/contracts typecheck` | exit 0 (rerun after biome formatting) |
| `pnpm --filter @noname/catalog typecheck` | exit 0 |
| `pnpm --filter @noname/layout-defaults typecheck` | exit 0 |
| `pnpm exec biome check --write <30 lane files>` | fixed formatting/imports; final scoped check still reports 4 errors + 2 warnings on **unchanged lines** of touched files (`ContentEntryAdmin` effect-deps `metaNonce`, `content-entry-list` skeleton index key, toolbar `role="search"` and chip `aria-label`, `layout-defaults/labels.ts` template-string lint) |
| `pnpm check` (repo-wide) | **exit 1**: 269 errors, 8 warnings in 2539 files — repo-wide pre-existing/other-lane state, not a green gate; not claimed as pass |

## Decisions

| Date | Decision | Alternatives | Chosen | Why |
|---|---|---|---|---|
| 2026-12-16 | Folder option search/paging | (a) keep client all-page loop; (b) client-side filter over one page; (c) add SQL keyset port + `q` | Server `q` + stable `slug,id` keyset page over the existing auth collection port; shared `useCursorPager` picker | (a) unbounded, (b) silently truncates, (c) much larger port/adapter change for a picker. Reuses established auth cursor codec/fingerprint pattern; q is bound so a search cursor cannot be replayed. |
| 2026-12-16 | Folder labels in content table | (a) all-page label walk; (b) new targeted id lookup endpoint; (c) labels from visited picker pages, id fallback | (c) | Removes the unbounded loop without new route surface; the existing cell already fell back to the id. A targeted ids filter remains a possible UX improvement, recorded below. |
| 2026-12-16 | Audience layout selection | (a) store first page in ADMIN_STATE action; (b) extract shared picker for PageEntryAdmin + audiences; (c) local `useCursorPager` form component | (c) | Removes first-200 ceiling with the same pager/search semantics as the Route editor without a risky shared-UI refactor. Visited-row cache keeps the selected variant valid across pages. |
| 2026-12-16 | Reconcile wire shape | (a) summary + separate `/reconcile/unrecorded` and `/reconcile/stale`; (b) keep object with truncated flags; (c) standard page of drift entries with summary extras | (c) | One route, strict standard `{items,nextCursor}` plus factual counts (`cursorPageSchema.extend` precedent), no hidden arrays, no silent clip. (a) adds routes/contracts for no client benefit; (b) loses grants. |
| 2026-12-16 | Recorded grants read | Keep `listAuditAcross({limit:1000})`; walk all audit pages | Walk `listAuditAcrossPage` to exhaustion | A fixed 1000-row window silently misclassifies recorded/stale grants once the platform audit grows. Cursor decode + repeat guard avoids stalls. |

## Residual (explicit; not fixed in this lane)

1. **Auth collection page is still computed in memory server-side.** `listCollectionsPage` reads the tenant's
   full collection set through `deps.teams.listCollections(orgId)` and then filters/sorts/slices in memory
   (the existing auth/Keto-style port has no SQL keyset API). The HTTP wire and the client are now bounded with no
   all-page loop; making that read SQL-side (`q` + `(slug,id)` keyset/index) is a separate adapter/port optimization.
2. **ContentEntryAdmin folder-column label fallback.** A row whose `collectionId` was never on a visited picker page
   shows the collection id in the folder column (existing fallback); no targeted lookup by id exists. The filter /
   editor pickers can always reach the folder via search + Next/Previous.
3. **Reconcile still enumerates all live ZITADEL grants server-side per request.** `listProjectAuthorizations`
   paginates the provider by offset (1000/page, duplicate-page guard) and filters project/org in memory; there is no
   provider-side sort/filter. The response is now a bounded cursor page and counts, never clipped; a persisted
   snapshot/keyset index for the live side would be a larger change. `reconcileGrants` (pure in-memory diff) and
   `reconcileGrantsPage` are both deterministic over the complete sets.
4. **Repo-wide `pnpm check` is red** (269 pre-existing/other-lane errors); the four errors remaining in touched files
   are on lines not changed by this lane (see evidence). Not re-formatted to avoid unrelated churn.
5. **Unrelated dirty files in the shared tree (not this lane):** `packages/seeding/src/profiles/commerce/index.ts`,
   `packages/seeding/src/profiles/platform/index.ts`, `packages/seeding/src/profiles/platform/keto-tuples.ts`,
   `packages/workers/wrangler.toml` — appeared during this session; exclude from any lane commit unless lead confirms.
6. No benchmark, browser walk, full suite, build, DB/migration, commit/push performed per lead instruction.

## Files changed by this lane

- New: `packages/client/src/admin/components/shared/ScopeCollectionPicker.tsx`,
  `packages/client/src/auth/document-scope.test.ts`, `packages/contracts/src/platform-credentials.ts`,
  `packages/server/src/domains/auth/platform-access/pagination.ts`, this ledger.
- Modified: `packages/client/src/admin/components/content/{ContentEntryAdmin.tsx,content-entry-list.tsx,content-entry-toolbar.tsx,content-entry-editor.test.tsx}`,
  `packages/client/src/admin/components/shared/DocumentFolderField.tsx`,
  `packages/client/src/admin/components/audiences/AudiencesAdmin.tsx`,
  `packages/client/src/admin/components/agents/AgentsAdminForm.test.tsx`,
  `packages/client/src/auth/document-scope.ts`, `packages/client/src/core/actions/audiences.ts`,
  `packages/client/src/core/admin-state.ts`, `packages/contracts/src/index.ts`,
  `packages/catalog/src/{admin-components.ts,shared.ts}`, `packages/layout-defaults/src/labels.ts`,
  `packages/server/src/domains/auth/{pagination.ts,ports.ts,authorization-service.test.ts}`,
  `packages/server/src/domains/auth/http/{page-query.ts,routes/scope.ts,routes/scope-pagination.test.ts}`,
  `packages/server/src/domains/auth/scope/collections.ts`,
  `packages/server/src/domains/auth/platform-access/{service.ts,service.test.ts,index.ts}`,
  `packages/server/src/domains/auth/platform-access/http/{api.ts,api.test.ts}`.

## Resume

1. Start at `C:\Workspace\noname` (main @ `d8fabc45` + this uncommitted slice).
2. Lead: review the diff above; exclude the unrelated seeding/wrangler files; run the coordinator's full gates and
   live walk as usual.
3. If extending: (a) move collection `q` + keyset into the content-scope SQL port and add a targeted ids lookup for
   content-table folder labels; (b) consider a persisted snapshot for the live ZITADEL side of reconcile if its
   per-request enumeration cost matters. No client consumer of reconcile exists to page.
