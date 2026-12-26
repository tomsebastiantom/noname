# L108 — access-summary bounded catalog reads

**Date:** 2026-12-26
**Finding:** L101 residual — the access summary and the scope catalog/binding pages read whole-tenant
teams/collections and the uncapped direct-document batch, then keyset in memory.
**Implementation:** `lane/L108-access-keyset` (commits, scoped-gate evidence and parent-red proof in
`docs/progress/L108.md`).

## Decision

1. **Keto remains the grant authority; the catalog and document rows are resolved through app-defined
   SQL keysets over the candidate set.**
   - The subject queries keep producing the user's grant graph: `Team` memberships by `subject_id`,
     one reverse `Collection` expansion per held team slot, and direct `Document` grants by
     `subject_id`. The Keto call count is bounded by the user's own teams/slots, not by tenant folders
     or documents.
   - The Keto result becomes a candidate slug/id set. Each candidate set is split into fixed batches
     of 500 and passed to a SQL keyset reader that returns at most `limit + 1` rows after the cursor
     in cursor order. Each batch's leading rows are merged into the global `limit + 1` rows, so
     there is no whole-catalog materialization or cache. Keto still returns the user's candidate
     grant set per request; that set is bounded by the user's own graph, not by tenant folders or
     documents.
   - The summary reads phases in ranked order (teams, folders, documents), starts at the phase named
     by the cursor rank, and stops reading later phases as soon as the page has its `limit + 1`
     rows. A page that fills on teams never reads folders or documents.
2. **`ContentTeamScopePort` is cursor-aware; the full-list reads are deleted.**
   - `listTeamsPage` orders by `slug COLLATE "C"` and uses an exclusive `slug` bound.
   - `listCollectionsPage` orders by `(slug COLLATE "C", id)`, uses the same tuple bound (the access
     summary's collection cursor carries only the unique slug, so `afterId` is optional), and moves
     the search into SQL (`strpos(lower(slug|label COLLATE "und-x-icu"), q) > 0`). The explicit ICU
     collation is load-bearing: under the ASCII-only `C` collation `lower('Éclair')` stays `Éclair`,
     so a `q=é` search would miss; with `und-x-icu` it folds to `éclair` independently of the
     database default. The normalized `q` value and the cursor position shape are unchanged; the
     sort descriptor (and therefore the fingerprint) changes with item 5.
   - Both readers return at most `limit + 1` rows and their candidate list is caller-batched.
   - The old `listTeams`/`listCollections` port methods and the non-page `AuthorizationService`
     methods are removed, so there is no remaining full-list path to regress. `findDocumentsByIds`
     stays for the reference resolver and platform-admin where a bounded id batch is the correct
     operation; the summary no longer calls it.
3. **Bindings pages walk collections through the same SQL keyset.**
   - A page starting at `(collection, team|agent)` looks up the cursor collection by slug and
     processes it first (after the cursor member), then reads later collections with
     `LIMIT pageLimit + 1` rounds until enough bindings exist or the catalog ends.
   - Keto is read only for the collections each page touches. Team subjects are resolved through
     batched keyset candidate reads (existing catalog teams only, preserving the old drop of missing
     or foreign teams). Agent bindings stay Keto-derived; no second binding projection was added.
4. **Direct documents get a capped, candidated keyset reader.**
   - `DocumentRowStore.findDocumentsPage(orgId, idBatch, {afterKey, afterId, limit})` filters
     `org_id`, `environment = 'live'`, `id IN (batch)`, and the exclusive `(key, id)` position, orders by
     `(key COLLATE "C", id)` and limits to `limit + 1`. It selects only `id`, `key` and the JSON-string
     `data.title`; localized title maps and non-string titles stay `null` and the label falls back to
     the key, matching the previous locale rule.
   - Migration `0031_documents_live_key_id_index` declares the index in the Drizzle schema and builds
     `documents_live_key_id_idx` on `(org_id, environment, key COLLATE "C", id)` with
     `CREATE INDEX CONCURRENTLY` in `drizzle/concurrent/0031_*`; the journaled file is comment-only.
     The C collation is part of the index so the ORDER BY and keyset predicate can use it.
5. **Wire shape does not change; affected sort descriptors/fingerprints are bumped to record the
   C order.** Ranks remain team `0`, collection `1`, document `2`; team/collection positions remain
   two-part and document positions three-part. The route guards and `assertActingOrg` are untouched.
   The scope-list descriptors now carry a `C` marker: teams `slug:C:asc`; collections
   `slug:C:asc,id:asc`; collection→team bindings `collection:C:asc,team:C:asc`; collection→agent
   bindings `collection:C:asc,agent:C:asc`; access summary `kind-rank:asc,slug:C:asc,id:asc`.
   Their fingerprints therefore change, and a cursor minted by the previous code is refused as
   `wrong_query` — it is never replayed at an order boundary that differs for astral/high-BMP
   slugs. Team-member (`userId`) and document-member (`id`) cursors are unchanged because those
   keys are ASCII. No contract or client schema change is needed.
6. **SQL/C order parity includes astral characters.** Request-side SQL uses `COLLATE "C"` (UTF-8 byte
   order). Batch merges in the auth scope use the same UTF-8 byte comparison instead of the shared
   UTF-16 code-unit comparator, so the merged order (and therefore the emitted cursor) agrees with
   the SQL keyset for every Unicode string. The shared in-memory comparator remains for purely
   in-memory lists.
7. **The C-ordered catalog keysets have matching concurrent indexes.** The old unique indexes
   (`content_teams_org_slug`, `content_collections_org_slug`) are default-collated and cannot serve
   `ORDER BY slug COLLATE "C"` / `(slug COLLATE "C", id)`. Migration `0032` declares and concurrently
   builds `content_teams_org_slug_c_idx` on `(org_id, slug COLLATE "C")` and
   `content_collections_org_slug_c_id_idx` on `(org_id, slug COLLATE "C", id)`; the journaled file is
   comment-only, the snapshot/journal stay in sync, and the schema-index + concurrent-runner tests
   guard both names and their `CONCURRENTLY` form.

## Precedent

- **Ory Keto list API / subject query** — list relation tuples by `subject_id` to expand "objects a
  user has access to" from the subject rather than by scanning every object; L101 already introduced
  this reverse read.
- **OpenFGA `ListObjects` / Zanzibar reverse expansion** — answer relation queries by expanding from
  the subject's own edges; the SQL keyset here only resolves labels/existence for that answer.
- **Existing repository keyset precedent** — the forms adapter documents `COLLATE "C"` to match the
  JS byte-order sort, and route/layout/asset admin lists already use SQL keyset predicates with a
  `limit + 1` existence row. This lane applies the same pattern to the scope catalog and candidate
  reads.

## Alternatives rejected

- **Per-slug / per-id N+1 label lookups.** The candidate set can be thousands of grants; one query
  per candidate is exactly the cost this lane removes, and it still depends on the Keto edge count.
- **Keto offset/token paging over bindings.** Keto only exposes offset page tokens; paging a join
  over Keto tuples would be offset paging with moving-row skew and would still need the catalog
  labels. SQL keyset over the catalog is app-defined and stable.
- **Cached whole catalog or whole-catalog per-request list reads.** Cache invalidation on every
  create/delete and stale-label windows are new consistency problems; the catalog is already
  indexed and the keyset read is bounded per page. (The Keto candidate set is still materialized
  per request; it is bounded by the user's own graph, not by the tenant catalog.)
- **Maintained subject→objects or binding projection.** Adds a second authority beside Keto, needs
  event fan-out and backfill/drift repair; the explicit follow-up in the plan, not this fix.
- **Keep the full-list port methods beside the new page readers.** That leaves a second unbounded
  path that the next summary regression would reuse; the old methods were deleted and every caller
  moved to the page readers.
- **Default database collation for the new index/order.** It orders non-ASCII slugs differently from
  the cursor comparator and would skip/repeat rows at a page boundary; the index carries `COLLATE "C"`
  to match the query.

## Shape changes to note for callers

- `ContentTeamScopePort` now exposes `listTeamsPage`/`listCollectionsPage` and no longer exposes
  `listTeams`/`listCollections`.
- `AuthorizationService` no longer exposes the non-page `listTeams`, `listCollections`,
  `listCollectionTeamBindings` or `listCollectionAgentBindings`; routes already used only the page
  methods.
- `DocumentRowStore` gains `findDocumentsPage` (and `DocumentPageRow`/`DocumentPageQuery` types);
  `DocumentStorage` inherits it.
- New schema indexes `documents_live_key_id_idx` (migration `0031`),
  `content_teams_org_slug_c_idx` and `content_collections_org_slug_c_id_idx` (migration `0032`),
  all with concurrent phases. No stored format or contract change.
- Cursor position shapes and kinds are unchanged. Team, collection (with or without `q`),
  collection-team-binding, collection-agent-binding and access-summary sort descriptors and
  fingerprints changed to record the `C` order; pre-change cursors are refused as `wrong_query` and
  a held pager/drawer restarts on reopen. Team-member and document-member cursors are unchanged.

## Recorded residuals (P3)

- **Binding pages still read one collection's whole Keto tuple set.** `listRelationTuples` by
  `objectId` has no limit (the adapter pages through Keto's `page_size=100` cursor internally) before
  the page takes its prefix. A collection with very many team/agent tuples costs that many tuples
  per page. A bounded tuple/subject read or a binding projection is a follow-up; it is recorded here
  rather than treated as bounded.
- **Keto candidate set materialization.** The subject queries return the user's whole candidate
  slug/id set (and the reverse-expansion result); its size is bounded by the user's own
  memberships/direct grants, not by tenant teams/folders/documents. The SQL readers bound rows per
  page, not the Keto result.
- **ICU deployment prerequisite.** The search predicate names `und-x-icu`; a PostgreSQL build
  without ICU fails the query loudly rather than silently falling back to ASCII-only folding. The
  deployed Postgres 16.16 has `und-x-icu`; `content-scope.integration.test.ts` asserts the collation
  exists, that `lower('Éclair' COLLATE "und-x-icu")` is `éclair` while `COLLATE "C"` leaves `Éclair`,
  that `q=é` matches `Éclair` labels and slugs plus a Greek label, and that astral/high-BMP
  team slugs page in C byte order.

## Rollback

Revert the code commit; the SQL indexes can be dropped without a data change
(`DROP INDEX CONCURRENTLY IF EXISTS "documents_live_key_id_idx"`,
`"content_teams_org_slug_c_idx"`, `"content_collections_org_slug_c_id_idx"`), then revert the
journal/snapshot migration entries. Keto, stored documents, contracts and the client need no
unwind. Old and new
cursors are **not** interchangeable: rollback restores the previous sort descriptors/fingerprints,
so a cursor minted by this change is refused as `wrong_query` (and cursors minted before it were
already refused on deploy). There is no silent replay in either direction. Because the wire shape
is unchanged, client and server can roll back independently, but any held pager/drawer from the
other version restarts on reopen.
