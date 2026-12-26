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
     in cursor order. Each batch's leading rows are merged into the global `limit + 1` rows, so a
     per-request materialization or a whole-catalog cache does not exist.
   - The summary reads phases in ranked order (teams, folders, documents), starts at the phase named
     by the cursor rank, and stops reading later phases as soon as the page has its `limit + 1`
     rows. A page that fills on teams never reads folders or documents.
2. **`ContentTeamScopePort` is cursor-aware; the full-list reads are deleted.**
   - `listTeamsPage` orders by `slug COLLATE "C"` and uses an exclusive `slug` bound.
   - `listCollectionsPage` orders by `(slug COLLATE "C", id)`, uses the same tuple bound (the access
     summary's collection cursor carries only the unique slug, so `afterId` is optional), and moves
     the search into SQL (`strpos(lower(slug|label), q) > 0`). The `q` fingerprint and the wire cursor
     are unchanged.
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
5. **Wire shape and fingerprints do not change.** Ranks remain team `0`, collection `1`, document `2`;
   team/collection positions remain two-part and document positions three-part. The route guards and
   `assertActingOrg` are untouched. No contract or client change is needed.
6. **SQL/C order parity includes astral characters.** Request-side SQL uses `COLLATE "C"` (UTF-8 byte
   order). Batch merges in the auth scope use the same UTF-8 byte comparison instead of the shared
   UTF-16 code-unit comparator, so the merged order (and therefore the emitted cursor) agrees with
   the SQL keyset for every Unicode string. The shared in-memory comparator remains for purely
   in-memory lists.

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
- **Cached whole catalog / per-request materialization.** Cache invalidation on every create/delete
  and stale-label windows are new consistency problems; the catalog is already indexed and the
  keyset read is bounded per page.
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
- New schema index `documents_live_key_id_idx`, migration `0031_documents_live_key_id_index` with a
  concurrent phase. No stored format, contract or wire cursor change.
- `AuthPageWindow`/cursor kinds/fingerprints are unchanged.

## Rollback

Revert the code commit (the SQL index can be dropped without a data change:
`DROP INDEX CONCURRENTLY IF EXISTS "documents_live_key_id_idx"`), then revert the journal/snapshot
migration entry. Keto, stored documents, contracts and the client need no unwind. Old and new
cursors are interchangeable because the wire shape and sort descriptors are unchanged; a session
that rolls back while a keyset page is in flight simply continues from its last decoded position.
