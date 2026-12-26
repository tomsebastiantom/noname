# L101 — access summary as a subject→object reverse read

**Date:** 2026-12-25
**Finding:** D-022 (narrowed residual: direct document grants missing, always-on untruthful hint, unbounded
team×binding scan)
**Implementation:** `lane/L101-access-summary` (commit and scoped-gate evidence in `docs/progress/L101.md`)

## Decision

1. **The summary is a reverse read of the authoritative Keto tuples, not a tenant scan and not a projection.**
   `AuthorizationPort.listRelationTuples` gained an optional `subjectId` filter that the Keto adapter maps to
   `GET /relation-tuples?subject_id=…`. The summary then executes:
   - one `Team` query with `subject_id=User:<userId>` for the user's team memberships;
   - for each member team, two `Collection` queries whose full subject set is
     `Team:<orgId>:<team>#editors` / `#publishers` (reverse expansion of the membership edge);
   - one `Document` query with `subject_id=User:<userId>` for every direct document grant.
   The catalog is read once per list call to resolve slugs to labels, and non-live / missing / foreign-tenant
   rows are dropped. There is **no** per-collection, per-member or per-document fan-out. The query count is
   `2 + 2 × (teams the user belongs to)`, independent of the number of folders or documents in the tenant.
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
   documents with the same key still page deterministically. The route accepts the legacy two-part
   positions for ranks 0/1, and the cursor keeps the existing `userId` fingerprint. The fingerprint does not
   include the org, matching the other auth cursors; tenant isolation is enforced before decoding
   (`assertActingOrg`) and by the org-prefixed object-id filter, so a replayed cross-org cursor can at most
   skip rows, never disclose them.
5. **The copy is truthful and the drawer renders documents.** The access section label becomes
   "Teams, folders & documents"; the always-on hint now says teams are managed in Access → Teams, folder
   access in Access → Folder access, and direct document access on the document; the empty label mentions
   documents; a Documents group renders `document` entries.
6. **No stored format, migration, seed or Keto namespace change.** Keto remains the single authority for
   grants; no subject→objects projection is maintained.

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

- `@noname/contracts`: `teamUserAccessEntrySchema.kind` accepts `"document"`; direct document entries include
  `id` and `slug = document key`.
- `AuthorizationPort.listRelationTuples` accepts `subjectId?: string` (`User:<id>` / `Agent:<id>`);
  `RelationTupleFilter` documents it. No other caller is required to pass it.
- `TeamUserAccessEntry` cursor positions for documents are three-part (`["2", key, id]`). Existing
  two-part positions remain accepted.
- `usersAdminLabels` gains `accessDocumentsLabel`; the catalog `UsersAdminForm` props schema requires it, so
  the layout label bundle and the catalog schema move together.

## Rollback

Revert the code commit and the ledger commit; no database, Keto, IDP or env state exists to unwind. The
client and server should roll back together: an old client schema rejects a `"document"` entry it receives
from a new server (the access summary would show "unavailable"), while a new client talking to an old server
renders teams/folders and simply has no document entries. A new document cursor replayed against an old
server is refused as `INVALID_CURSOR` rather than silently reusing the position.
