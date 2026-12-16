# impl-review-core-fixes — fix independent review P0/P1 core findings

**State:** complete in working tree (uncommitted per owner instruction; no commit/push/stack/browser/full suite/build/DB run)
**Branch / SHA:** main @ 5f089f84 + working-tree fixes. The other lane's uncommitted agent/evidence/webhooks files were not touched.
**Wave:** 2026-12-16 review-fix round
**Owns:** documents namespace/content list/routes/publish, associated contracts/clients/seeds/catalog/layout-defaults; this progress file and `docs/2026-12-16/DECISION-REVIEW-CORE-FIXES.md`.
**Updated:** 2026-12-16T17:25-05:00

## Done

1. **P0 reserved content types** — `document-type-rules.ts` now separates `RESERVED_CONTENT_TYPE_NAMES` (explicit non-schema platform kinds: content, content_type, route, retired page_tree, tenant_settings, asset, layout, backend-logic, form, form_version, redirect) from `PLATFORM_DOCUMENT_TYPES` (also lists `auth_provider` and `notification_email`). `documentTypeRuleFor` still only applies the redirect whole-row rule; auth_provider/notification_email keep their schema validation and specialised runtime. Registration, namespace guard and admin entries projection all use the reserved list again, so a fresh registration succeeds and those platform-seeded types appear in Entries. Added `content-types.service.test.ts` (fresh registration of both names + namespace refusal) and projection/where tests for both names.
2. **P1 legacy `GET /api/documents/:type` offset list** — converted to the shared cursor contract: strict `limit` + opaque `cursor` → `{items, nextCursor}` (default 50/max 200), no old fields or `x-content-*` headers, `offset` now 400. Added `ContentEntryListStore.listContentEntryRows` (live rows, `created_at DESC, id ASC`, exact-microsecond self-contained cursor, existing `documents_org_type_created_id_idx`), `ContentDocumentService.listEntriesPage`, `contentEntriesQuerySchema`/`contentEntriesPageDtoSchema` and new cursor kind. Internal `findByType` remains an array reader for notifications/redirects/auth runtime/agents, with `limit` only (offset removed from its signature). Clients: `listEntriesPage` replaces `listEntries`; auth settings and editor prefs (and seeding's Keto collector) follow cursors; `upsertPublished` follows cursors for `listPage: true` and seeding passes it for product/page/notification_email/auth_provider. Reference and rich-text pickers now call the admin Entries API with server search + Previous/Next; deleted `listEntries`, `loadContentAdmin`, `listContentEntries`, `loadContentReferenceOptions`, `loadContentPickerOptions`, the `referenceOptions`/`richTextPicker` states and catalog actions. Added HTTP route tests for default/explicit limit, no headers, offset 400, invalid limit 400, and service cursor/type-binding tests.
3. **P1 route references + canonical path** — `createRoute`/`updateRoute` now validate `layoutRef` (build-owned catalogue layout or a live published layout row for the default segment) and `contentRef` (`<type>:<id>` in the org, matching type, live + published) and fail with typed `ValidationError` field details. Retirement is not cascaded; `resolveByUrl` keeps returning the stored binding and a later update requires repair (documented in `routes.service.ts`, tested). `normalizeRoutePath` now also collapses duplicate slashes; `canonicalRoutePath` delegates to it; `/a//b` resolves `/a/b` (tested).
4. **P1 route editor/option selectors** — `PageEntryAdmin` content selector is a searchable server-paginated picker (`limit 25`, server `q`, Previous/Next replay cursors, current selection preserved). `listAllLayouts`/`listLayoutOptions` client full-cursor loop removed; replaced by bounded single-page `listLayoutSummaries` (max 200) used by route list/editor and audience bindings. No client loop over all cursors remains for these selectors.
5. **P2 legacy PageTreeAdmin** — deleted `PageTreeAdmin.tsx`, registry import/export/map entry, catalog component + props schema, auth capability entry, `pageTreeAdminLabels`, `adminPagesTreeSpec` and the dead `listRoutingPages` action/state. `/admin/pages/tree` remains as an alias layout whose spec is the same `adminPagesSpec` (Routes workspace), so the URL renders Routes without the URL-tree component.
6. **P2 shared-only publish** — publish contract accepts exactly one of `locales`, `all: true`, or new `shared: true` plus `expectedRevision`. Server validates shared required fields/schema values, writes only the shared slice (`publishedLocales: []`). Client dialog has explicit "Shared fields only" scope, defaults to it when only shared fields changed, and removed `sharedCarrier`/`localeRowPublishWithSharedLabel` (unchanged locales are no longer selectable carriers).
7. **P2 rows-per-page / Name sort** — admin list page size 25/50/100 is part of URL (`limit`, omitted at 50) and pager query identity (changing it resets to page one). Added `label_asc` ("Name A–Z") sort to URL/client, contract `sort: "label"` (defaults ASC), server keyset predicate/order/cursor validation, and forward migration `0014_content_admin_label_sort_indexes.sql` (schema + journal + 3 btree indexes). Added adapter SQL/cursor tests and index assertions.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-16 | Separate allowed content types from reserved platform kinds | Keep alias and remove two seed registrations; reserve all platform kinds; explicit reserved subset | Explicit reserved subset; platform vocabulary keeps auth_provider/notification_email | Preserves schema-driven specialised content types and closes reset/reseed + Entries disappearance; avoids reintroducing route/content collisions | Revert document-type-rules + tests |
| 2026-12-16 | Legacy per-type list | Retire endpoint with dedicated full-row APIs vs migrate to shared cursor | Migrate to shared cursor; migrate pickers to admin list | One contract, no offset; existing auth/editor/seeding full-row needs still served; pickers get server search/paging instead of client loops | Revert contract/service/client/seed changes |
| 2026-12-16 | Route target integrity | Accept strings; cascade delete; validate at write, tolerate retired at read | Validate write; no cascade; read keeps stored binding; later save requires repair | Avoids broken routes without deleting URL history or hiding misconfiguration | Revert routes.service + tests |
| 2026-12-16 | Shared-only publish | `locales: []`; synthetic flag; overloaded `all`; explicit `shared: true` | `shared: true` | Unambiguous explicit scope; no locale carrier, per-locale drafts stay untouched; matches explicit publish-scope precedent (Contentful/Strapi-style shared lifecycle) | Revert contract/service/dialog/state |
| 2026-12-16 | Name sort index | Browser sort of current page; fixed sort; indexed SQL keyset | `label` SQL sort + 0014 btree indexes | Keeps cursor contract correct for all pages; browser sorting would lie; index matches order + tie-breaker | Drop 0014 in forward migration; revert sort code |
| 2026-12-16 | `/admin/pages/tree` | Keep legacy component; delete URL; alias to Routes workspace | Alias layout spec to `adminPagesSpec`, delete component/catalog/labels | No URL-tree UI; old bookmarks land in Routes; no duplicate spec | Restore layout comp; add redirect if desired |

Full API decision/alternatives record: [`docs/2026-12-16/DECISION-REVIEW-CORE-FIXES.md`](../2026-12-16/DECISION-REVIEW-CORE-FIXES.md).

## Gates

All focused tests were run without the shared stack/DB/browser/full suite/build. Typecheck commands were sequential per package.

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Core server + client + seeding focused batch (final) | `pnpm exec vitest run` the 15 files: content-paging, content-publication, routes.service, routes.test, admin-content, content-admin, content-admin-projection, postgres.partition, content-types.service, content-admin-url, content-entry-list-pager, content-entry-editor-state, platform-routes, auth-settings, upsert-published | 0 | **15 files / 132 tests passed** |
| Layout/catalog/copy guards | `pnpm exec vitest run layout-defaults validate-spec admin-nav catalog action-props capabilities.completeness parse-props schema-derived-types client no-hardcoded-copy` | 0 | **7 files / 26 tests passed** |
| Publish dialog/editor/auth/seeding | `pnpm exec vitest run content-publish-dialog content-entry-editor auth capabilities upsert-published` | 0 after test expectation update | 4 files / 32 tests passed (the one old carrier expectation was updated to shared-only) |
| Final quick regression (after last contract/seed/nested-form edits) | `pnpm exec vitest run contracts documents.test, server content-admin/admin-content, client content-admin-url/publish-dialog, seeding upsert-published` | 0 | **6 files / 52 tests passed** |
| Contracts/server/client/catalog/layout-defaults/seeding/auth typecheck | `pnpm --filter <pkg> typecheck` sequential | 0 | each package tsc clean |
| Route-contracts/type-homes/module-state guards | `pnpm exec vitest run route-contracts.test.ts contract-type-homes.test.ts module-state.test.ts` | 1 (unrelated other-lane) | 7/8 passed; failure is `unlistedContractedDomains: ["packages/server/src/domains/evidence"]` from the other lane's uncommitted evidence changes, not this round |
| Biome on only our changed source files | `pnpm exec biome check --write @owned-files` then check | 0 new diagnostics; 12 pre-existing errors remain in 5 files | see Evidence/residual |

## Evidence

- Focused server/client test command output: `Test Files 15 passed (15)`, `Tests 132 passed (132)` (includes routes UTC boilerplate printed by existing deliberate invalid-locale tests, exit 0).
- Layout/catalog/copy guard output: `Test Files 7 passed (7)`, `Tests 26 passed (26)`.
- Publish/editor/auth/seeding focused run: `Test files 4 passed`, `Tests 32 passed` after updating the old shared-carrier dialog test to the new shared-only scope.
- Typechecks: `@noname/contracts`, `@noname/server`, `@noname/client`, `@noname/catalog`, `@noname/layout-defaults`, `@noname/seeding`, `@noname/auth` all exit 0 after final edits (run sequentially after the last source edits; client typecheck rerun again after the nested-form fix).
- `biome check` on our changed files: 12 diagnostics remain in `content-entry-editor.tsx` (7 exhaustive-deps, all pre-existing in HEAD dependency array `[targetKey, loadNonce]`), `content-entry-list.tsx` (1 `noArrayIndexKey` in skeleton), `content-entry-toolbar.tsx` (2: existing aria/index-key), `content-publish-dialog.tsx` (1 existing label-without-control), `labels.ts` (2 warnings existing template-string lint). These are not introduced by this round; no new lint diagnostics from changed code. `content-modal.tsx` and `content-publish-dialog.test.tsx` formatting errors were reported when checking whole directories but are not touched by this round.
- Route-contracts guard failure is the other lane's evidence-domain uncommitted changes; this round did not touch `domains/evidence` or `docs/2026-12-16/EVALUATION-UI-LIBRARY.md`.

## Residual / exact limits (not hidden)

- Route workspace **layout** pickers use one bounded server page (`listLayoutSummaries`, limit 200) without a search box; the client full cursor loop is gone. The content picker is searchable/paginated. If >200 layouts exist, older templates are not shown by the selector; a server-search layout autocomplete can be added later.
- `editor_prefs` has no server-side userId filter, so the client follows full-row cursor pages until it finds the user's row (bounded by page count; no offset). Auth provider settings likewise collect their bounded provider set by cursor. A dedicated "my prefs"/provider lookup would be the next clean API if these sets grow materially.
- `auth_provider` and `notification_email` now project into Entries; specialised runtime/auth-provider validation is unchanged and separately tested by existing tests.
- No live browser/stack/DB/full-suite/build verification was run per owner instruction; coordinator must run those gates from the merged revision.

## Blockers

- none in this lane. Other lane's uncommitted evidence changes make the unrelated route-contracts guard fail locally until that lane lands; not touched.

## Resume here

> Branch from `5f089f84` + this working tree. Review the diff, commit only this round's files (do not stage the other lane's agent/evidence/webhooks/Evaluation-UI files), then coordinator runs full gates/live walk. Commands that were already green: `pnpm --filter @noname/contracts typecheck`, `pnpm --filter @noname/server typecheck`, `pnpm --filter @noname/client typecheck`, `pnpm --filter @noname/catalog typecheck`, `pnpm --filter @noname/layout-defaults typecheck`, `pnpm --filter @noname/seeding typecheck`, `pnpm --filter @noname/auth typecheck`; focused vitest batches listed above. Next action for this lane: hand off result to lead; no further code pending.
