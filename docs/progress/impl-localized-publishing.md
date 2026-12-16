# impl-localized-publishing — L3 LOCALE (localized draft/published content)

**State:** implemented in working tree; not committed/pushed; coordinator gates and live walk pending
**Branch / SHA:** main @ `068c36ca` (baseline); workflow-runs `75d78c45` / `610e2088` landed alongside
**Wave:** 2 (critical path L3)
**Owns:** documents content publication model/API/public reads, contracts/client content wire, progress/impl-localized-publishing.md
**Updated:** 2026-12-16T13:05:00-05:00

## Done

- Forward migration `packages/server/drizzle/0007_localized_publishing.sql` (+ snapshot, journal entry):
  `documents.revision` (draft optimistic revision) and `document_publications` (unique `(document_id, scope, locale)`,
  FK cascade). Clean cutover step demotes legacy published tenant content rows to draft — no backfill.
  (Workflow lane took `0006` first; `0007` SQL was trimmed to content-only statements.)
- Drizzle schema: `documents.revision`, `documentPublications`; `DocumentDTO.revision` optional for legacy fixtures,
  content wire DTO requires it.
- Ports: new `ContentPublicationStore` (`listContentPublications`, `publishContentLocales`), `PublishedContentRecord`,
  `PublishedContentFilters.fields`, `ContentPublishOptions/Result`, `resolve` `source: "published" | "draft"`,
  `listPublished` service method, lifecycle op payload `locales/sharedPublished`.
- Pure rules in `shared/content-publication.ts`: canonical locale handling, draft-vs-published diff, per-locale
  state (`never_published|published|draft_changes|disabled|invalid`), required-field checks, publish slice builder,
  published-only composition (`composePublishedContent`/`composePublishedBlobs`).
- `content.service.ts`: create/update remain draft-only and attach publication summaries; `publish` rewritten for
  localized content (explicit `locales` or `all`, `expectedRevision`, per-locale required + value validation,
  shared-changes rule, atomic adapter call, stale → ConflictError). Platform (redirect) publish preserves old
  whole-row behaviour and returns `{entry, publishedLocales: [], sharedPublished: false}`.
- `content-write.ts`: enabled-locale write guard before validation; stored draft values in locales disabled later
  no longer make unrelated saves fail (new writes to disabled locale still rejected).
- Postgres adapter: revision increment on `updateDocument`; `listPublishedContent` composes only published joins
  (shared + requested locale + default-locale fallback), SQL search over those slices, excludes entries with no
  requested/default slice; publication list + atomic revision-checked publish/upsert.
- Routes: `PUT /api/documents/:type/:id/publish` validates `contentPublishRequestSchema` and passes
  `{locales|all, expectedRevision}`; admin editor resolve passes `source: "draft"`; storefront route consumes
  composed records and still narrows to public fields; redirects route unwraps `published.entry`.
- Edge `listStateForRepeat` uses `content.listPublished` (no draft product reads in public HTML).
- Contracts: publication locale/shared/entry schemas, publish request/result schemas, content entry requires
  revision, publish response is the result. `packages/contracts/src/index.ts` exports added.
- Client wire: `ContentEntryRow.revision/publication`, `getContentEntry`, `saveContentEntry` returns the saved
  entry, `publishContentEntry(type,id,{locales?|all?,expectedRevision})` sends the body and returns the result.
  Admin/editor hooks save then publish with the fresh revision (`all: true` for now); admin onSave uses the
  server status instead of hard-coding "draft". `core/actions/content.ts` forwards publish params.
- Seeds: `upsertPublished` gained `publishBody` + `alwaysPublish`; product/page/notification_email/auth_provider
  seeds publish en-US with the row revision.
- New service tests `services/content-publication.test.ts` (8 tests): draft saves don't change live reads;
  selected-locale publish leaves other locale values; shared change applies to all published locales; all-locale
  expansion/atomic invalid rejection/unknown locale; published-default-only fallback; stale revision conflict;
  disabled/invalid states + save after disable; pure summary/composition parity.
- Decision/implementation record: `docs/2026-12-16/IMPLEMENTATION-LOCALIZED-PUBLISHING.md`.

## In flight

- Nothing being edited now. Serving/dev DB has not been migrated/reset/seeded (lane did not start stack).

## Next

1. Coordinator: apply migration `0007`, reset/reseed dev (legacy content rows are demoted, no backfill), check
   seeds still publish via the new body.
2. Run HTTP route test / live admin walk after merge: save draft on a published entry → storefront still old;
   publish one locale → only it changes; shared field change → warning/all-locale effect; stale publish → 409.
3. L11 UI: add locale tabs, per-locale badges from `publication`, publish scope dialog and shared-field notice;
   replace the temporary `all: true` publish.
4. L10 SEARCH/ENTRIES-API: build the new admin list DTO on top of `publication` (this list still attaches summaries
   per page).

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-16 | Store draft on `documents.data`; live as `document_publications` slices (one shared + per-locale) | (A) row status + all-locale publish; (B) per-locale published slices; (C) entry per locale; (D) full published snapshots per publish; (E) public read filters mutable draft | B | One entry identity/shared fields once; independent locale activation; public reads never touch draft. Contentful/Sanity precedent: draft vs published separation is server-owned. | Drop `document_publications`/`revision` in a later forward migration; no compatibility path. |
| 2026-12-16 | Shared-field rule | (a) shared publish applies to all published locales; (b) require all locales when shared changes; (c) reject shared changes in locale publish | a | Shared fields are entry-wide; selecting French must not leave English stale by accident. UI must disclose this (L11 dialog). | Change service/adapter to rule b (require selection = all enabled when shared differs). |
| 2026-12-16 | Publish request contract | (A) new POST endpoint; (B) same PUT path with required JSON body; (C) query params | B | Keeps permission/guard/route table, makes scope + reviewed revision explicit. Body `{locales}` or `{all:true}` + `expectedRevision`; response `{entry,publishedLocales,sharedPublished}`. | Contract table/client helper change only; endpoint already explicit. |
| 2026-12-16 | Revision source | (a) `documents.version`; (b) new `documents.revision`; (c) `updatedAt` | b | `version` is used by layouts as content version and is not bumped on update; timestamps collide within a millisecond. `revision` increments on every draft update; publish does not bump it (it doesn't change the draft). | New column, forward migration only. |
| 2026-12-16 | Legacy published content rows | (a) backfill slices from `data`; (b) leave status published with empty slices; (c) demote registered content rows to draft | c | No backfill/shim per approved evaluation; prevents `status=published` rows with nothing servable. Reset/reseed is the supported dev path. | Re-run `UPDATE` none; reseed publishes through new API. |
| 2026-12-16 | Disabled locale handling | (a) reject any save if a stored draft locale is disabled; (b) ignore disabled draft values on save/publish and keep them | b | Locale disable must not brick editing enabled locales; disabled cannot publish/read public. New writes to a disabled locale are rejected. | Revert `content-write.ts` guard/union if product wants strict. |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| L3 service tests | `pnpm exec vitest run packages/server/src/domains/documents/services/content-publication.test.ts` | 0 | 8/8 passed |
| Content service + paging | `pnpm exec vitest run packages/server/src/domains/documents/services/content.service.test.ts packages/server/src/domains/documents/services/content-paging.test.ts` | 0 | 10/10 passed |
| Storefront route | `pnpm exec vitest run packages/server/src/domains/documents/http/routes/storefront-content.test.ts` | 0 | 4/4 passed |
| Storage partition ledger | `pnpm exec vitest run packages/server/src/domains/documents/adapters/postgres.partition.test.ts` | 0 | 5/5 passed |
| Redirect routes | `pnpm exec vitest run packages/server/src/domains/documents/http/routes/redirects.test.ts` | 0 | 10/10 passed |
| Route API (content update contract) | `pnpm exec vitest run packages/server/src/domains/documents/http/routes/routes.test.ts` | 0 | 3/3 passed (fixture now carries `revision`) |
| Documents API permissions | `pnpm exec vitest run packages/server/src/domains/documents/http/api-permissions.test.ts` | 0 | 8/8 passed |
| Edge service | `pnpm exec vitest run packages/server/src/domains/edge/service.test.ts` | 0 | 18/18 passed |
| Migration journal | `pnpm exec vitest run packages/server/src/migration-journal.test.ts` | 0 | 4/4 passed |
| Client content API | `pnpm exec vitest run packages/client/src/documents/content-entries.test.ts` | 0 | 3/3 passed |
| Contracts documents | `pnpm exec vitest run packages/contracts/src/documents.test.ts` | 0 | 15/15 passed |
| Seeding upsert | `pnpm exec vitest run packages/seeding/src/upsert-published.test.ts` | 0 | 9/9 passed |
| Migration classification | `pnpm exec tsx scripts/classify-migrations.ts packages/server/drizzle/0007_localized_publishing.sql` | 0 | 6 statements, 0 destructive, 3 unsafe (add-column-with-default/index-not-concurrent pattern), PROMOTABLE |
| Biome (owned files) | `pnpm exec biome check <36 owned files>` | 0 | clean |
| Server typecheck | `pnpm --filter @noname/server typecheck` | 0 at 12:47 ET (after L3 server edits) | — |
| Contracts typecheck | `pnpm --filter @noname/contracts typecheck` | 0 | — |
| Client typecheck | `pnpm --filter @noname/client typecheck` | 0 at 12:47 ET (after L3 client edits) | — |
| Seeding typecheck | `pnpm --filter @noname/seeding typecheck` | 0 | — |
| Server typecheck (re-run 13:06 ET) | `pnpm --filter @noname/server typecheck` | 1 | still blocked by other lanes' uncommitted edits (`forms/adapters/postgres.ts MAX_LIMIT`, `notifications/inbox-projection.ts cursorCreatedAt`); zero errors in L3 files. Earlier run at 12:47 ET was exit 0 before those lanes' later edits. |
| Client typecheck (re-run 13:02 ET) | `pnpm --filter @noname/client typecheck` | 1 | blocked by other lanes' uncommitted notifications/forms contract edits; no errors in L3 files |

**Not run (deliberately, per lead instruction):** full suite/build, stack start, browser/live walk, DB reset/migrate/seed.

## Evidence

- `content-publication.test.ts` proves draft-vs-live with a stateful in-memory publication store that implements the
  same `ContentPublicationStore` contract as Postgres and composes via the shared pure helper.
- Migration file: `packages/server/drizzle/0007_localized_publishing.sql`; journal has idx 7
  `0007_localized_publishing`; `meta/0007_snapshot.json` generated by drizzle-kit (then SQL trimmed to remove the
  workflow index re-create statements that the concurrent 0006 had already covered).
- `git status` shows no workflow files edited by this lane; workflow-runs commits `75d78c45`, docs `610e2088` landed
  during the lane. Other lanes' uncommitted `contracts/src/index.ts` notification exports are present alongside L3's
  export additions; do not revert them when cherry-picking.
- Decision record: `docs/2026-12-16/IMPLEMENTATION-LOCALIZED-PUBLISHING.md`.

## Blockers

- No external blocker. Coordinator action needed: apply migration 0007 + reset/reseed dev + live verification.
- Transient: other lanes' uncommitted forms/notifications edits currently make the whole server/client typecheck
  non-zero; L3's own typecheck was green earlier and the remaining errors name only their files.

## Resume here

> Branch from `75d78c45`/`610e2088` (or the integrator's merged SHA). Read
> `docs/2026-12-16/IMPLEMENTATION-LOCALIZED-PUBLISHING.md` and this file. The model/API is implemented in the working
> tree; no further backend edit is pending. Next: coordinator applies `packages/server/drizzle/0007_localized_publishing.sql`,
> resets/reseeds dev (`pnpm seed:demo:full` after the stack is up), runs `pnpm exec vitest run packages/server/src/domains/documents/services/content-publication.test.ts`
> and `packages/contracts/src/documents.test.ts`, then a live browser locale walk. If any typecheck error remains in
> forms/notifications/bootstrap, it belongs to the other lane and must be resolved there before merging.
