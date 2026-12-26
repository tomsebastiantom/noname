# L101 — access summary as a subject→object reverse read

**Date:** 2026-12-25
**Finding:** D-022 (narrowed residual: direct document grants missing, always-on untruthful hint, unbounded
team×binding scan)
**Implementation:** `lane/L101-access-summary` (commit and scoped-gate evidence in `docs/progress/L101.md`)

## Decision

1. **The summary is a reverse read of the authoritative Keto tuples, not a tenant scan and not a projection.**
   `AuthorizationPort.listRelationTuples` gained an optional `subjectId` filter that the Keto adapter maps to
   `GET /relation-tuples?subject_id=…`. The summary then executes:
   - one `Team` query with `subject_id=User:<userId>` for the user's team memberships, keeping which slot
     (`editors`/`publishers`) each membership holds;
   - for each held membership slot, one `Collection` query whose full subject set matches that slot:
     `Collection#editors` with `Team:<orgId>:<team>#editors`, and `Collection#publishers` with
     `Team:<orgId>:<team>#publishers` (OPL reverse expansion — a publisher-only member never picks up an
     editors-bound folder);
   - one `Document` query with `subject_id=User:<userId>` for every direct document grant.
   The catalog is read once per list call to resolve slugs to labels, and non-live / missing / foreign-tenant
   rows are dropped. There is **no** per-collection, per-member or per-document fan-out. The query count is
   `1 Team + 1 Document + 1 per (member team, held slot)`, independent of the number of folders or documents in
   the tenant. The catalog reads and the document batch are still uncapped tenant/access-set reads (recorded
   residual below).
2. **All filters stay tenant-scoped in code as well as at the route.** Every object id returned by the subject
   queries is accepted only when it starts with `<acting orgId>:`. The acting-org assert
   (`assertActingOrg`), `resolveRouteOrgId` and the `scope:manage`/`auth:manage` guard
   (`requireScopeOrAuthManage`, unchanged) still run first. The target user id is never used as an authority
   check; the summary remains an affordance for scope managers/admins.
3. **Direct document grants are entries in the same stream.** `teamUserAccessEntrySchema.kind` gains
   `"document"`; one entry per document dedupes `editors` and `publishers` grants. The entry carries the document
   `id`, `slug = key`, and `label = the plain-string data.title when present, else the document key`. A
   localized title is not guessed because the scope port has no tenant locale and the documents locale rule
   forbids choosing an unrelated locale. Only live rows in the acting org are included; the documents are
   resolved with one `findDocumentsByIds(orgId, ids)` batch.
4. **Pagination order stays total and stable.** Ranked kinds are `0` team, `1` collection, `2` document.
   Team/collection positions remain `[rank, slug]`; a document position is `[rank, slug, documentId]` so two
   documents with the same key still page deterministically. The route accepts two-part positions for ranks
   0/1 and three-part positions for rank 2 (it rejects three-part rank 0/1 and two-part rank 2). The sort
   descriptor is now `kind-rank:asc,slug:asc,id:asc`, which changes `authUserAccessFingerprint`: old
   access-summary cursors are invalidated and refused as `wrong_query` rather than replayed at a wrong
   position. The fingerprint still binds only `userId`, matching the other auth cursors; tenant isolation is
   enforced before decoding
   (`assertActingOrg`) and by the org-prefixed object-id filter, so a replayed cross-org cursor can at most
   skip rows, never disclose them.
5. **The copy is truthful and the drawer renders documents.** The access section label becomes
   "Teams, folders & documents"; the always-on hint now says teams are managed in Access → Teams, folder
   access in Access → Folder access, and direct document access on the document; the empty label is
   "No team, folder or direct document grant." (it does not claim exhaustive access); a Documents group
   renders `document` entries.
6. **No database schema migration and no Keto namespace change.** Keto remains the single authority for
   grants; no subject→objects projection is maintained. Stored panel copy is migrated by the seed (item 7).
7. **Stored admin_access People panels are migrated by a seed label migration.** `admin_access` element
   `people` gets `AdminLabelMigration` entries from the three old defaults (`objectAccessLabel` "Teams &
   folders", the old `objectAccessHint`, `accessEmptyLabel` "No team or folder access.") to the new copy;
   the existing missing-string merge adds `accessDocumentsLabel` in the same pass. Exact-old-default
   matching preserves operator-customized copy. The coordinator must run `pnpm seed:admin-registry` on the
   platform org after merge so stored panels pick this up; seed tests cover the re-seed path and the
   missing-prop merge.
8. **The entry contract is discriminated by `kind`.** Team entries have no id; collection and document
   entries require `id`; only collection carries `parentId`. Document cursor positions use the required id
   (no `id ?? slug` fallback).

## Precedent

- **Ory Keto list API** — `GET /relation-tuples` filter by `subject_id`; only `namespace` is required
  (`namespace` + `subject_id` is the documented "objects a user has access to" query):
  [Query relationships](https://www.ory.com/docs/reference/openapi/get-relationships),
  [List API: display all objects a user has access to](https://www.ory.sh/docs/keto/guides/list-api-display-objects).
- **OpenFGA `ListObjects` / Zanzibar reverse index** — answer "what does this subject relate to?" by expanding
  from the subject through edges, rather than checking every object:
  [OpenFGA relationship queries](https://openfga.dev/docs/interacting/relationship-queries).
- **Existing repository precedent** — `kernel/documents/refs/resolve.ts` already batches `findDocumentsByIds`
  to avoid the N+1 reference lookup, and the scope/kernel object ids are org-scoped (`scopedId`) per L95.

## Alternatives rejected

- **Maintained subject→objects projection (table fed by grant/revoke events).** Adds a second authority beside
  Keto, needs event fan-out for every grant/revoke path (including deletes and tenant purge), a backfill
  migration and drift repair. Keto already supports the subject query, so the projection adds surface and
  failure modes without fixing the root cause.
- **Per-document `listDirectUserEditors` / `findDocumentById` fan-out.** N+1 for exactly the data the summary
  was missing; rejected explicitly by the brief and by the batch precedent above.
- **Keep scanning every team, every team's members and every collection binding and add documents on top.**
  That is the unbounded read being fixed.
- **One query for all `Collection` tuples with only `subject_set.namespace=Team` and filter in memory.** It
  scales the read with every folder binding in the tenant and relies on partial subject-set filter semantics;
  complete subject-set triples per member team use the documented shape.
- **Separate document endpoint or second array field.** The existing cursor stream can carry another ranked
  kind; a second stream duplicates the cursor/fingerprint machinery and changes the drawer contract more.

## Shape changes to note for callers

- `@noname/contracts`: `teamUserAccessEntrySchema` is a `kind`-discriminated union; document entries include
  `id` and `slug = document key`, collection entries require `id` and optionally `parentId`, team entries
  carry no id.
- `AuthorizationPort.listRelationTuples` accepts `subjectId?: string` (`User:<id>` / `Agent:<id>`);
  `RelationTupleFilter` documents it. No other caller is required to pass it.
- `TeamUserAccessEntry` cursor positions for documents are three-part (`["2", key, id]`); team/collection
  positions are two-part. The sort descriptor/fingerprint changed, so pre-change access-summary cursors are
  refused as `wrong_query` (old-cursor invalidation accepted).
- `usersAdminLabels` gains `accessDocumentsLabel`; the catalog `UsersAdminForm` props schema requires it, so
  the layout label bundle and the catalog schema move together.
- The stored `admin_access` People panel needs a re-seed (`pnpm seed:admin-registry`) to receive the label
  migrations; tenants with customized copy keep it unless it still equals an old default.

## Recorded residual

The Keto call count is bounded (`1 Team + 1 Document + 1 per held team slot`), but each summary page still
reads the whole tenant catalog (`listTeams(orgId)` + `listCollections(orgId)`), calls
`findDocumentsByIds(orgId, ids)` with the user's full direct-grant id set uncapped, and keysets in memory.
This is the existing `ContentTeamScopePort` (no by-slug label lookup) and document-batch shape rather than an
N+1; narrowing it needs a catalog-by-slug/keyset port and a capped/batched document read. Recorded in
`docs/progress/L101.md` for a follow-up decision, not silently treated as bounded.

## Rollback

Revert the code commit and the ledger commit; there is no database schema migration, Keto, IDP or env state
to unwind. The seed label migration is data-only and idempotent: reverting the seed data leaves the stored
panel on its current published copy until a re-seed; re-running the old seed does not restore the old copy.
The
client and server should roll back together: an old client schema rejects a `"document"` entry it receives
from a new server (the access summary would show "unavailable"), while a new client talking to an old server
renders teams/folders and simply has no document entries. A new document cursor replayed against an old
server is refused as `INVALID_CURSOR` rather than silently reusing the position.
