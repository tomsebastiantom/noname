# Durable uniqueness for live notification-email template keys (L109)

**Date:** 2026-12-26
**Lane:** L109
**Scope:** `documents` table invariant, provisioning ensurer conflict handling, tenant content write errors, migration `0033`.

## Problem

The one-live-row-per-`template_key` rule for tenant `notification_email` content was enforced only by
the provisioning ensurer's per-org advisory lock (`provisioning/notification-templates.ts`). Tenant
content create/update/publish and preview promotion write the same `documents` rows without taking
that lock, and no database constraint existed: the row `key` is a per-row UUID, so the generic
`documents_tenant_type_key` index cannot express the template key that lives in `data`.

Two concurrent writers could therefore produce two live non-archived rows for the same template key.
The loader picks the first published match, so the tenant would silently get non-deterministic mail.
The ensurer's existing "more than one row" conflict report was diagnostic only and did not prevent
the duplicate.

## Decision

Add a partial unique index on `documents`:

```sql
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "documents_notification_email_live_key_unique"
ON "documents" USING btree (
  "org_id",
  lower(btrim("data"->>'template_key', U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'))
)
WHERE "type" = 'notification_email'
  AND "environment" = 'live'
  AND "status" <> 'archived'
  AND btrim("data"->>'template_key', U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> '';
```

The `U&'…'` character set is the full ECMAScript `String.prototype.trim()` whitespace set (space,
tabs/newlines, NBSP, BOM and the Unicode space separators). Trim parity between the database key and
the JS `normalizeNotificationTemplateKey` helper is exact for that charset. Case-folding parity is
exact only for the ASCII/kebab-case template keys the notification loader accepts
(`TEMPLATE_KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/`): JS `toLowerCase()` and SQL `lower()` agree
on ASCII; they can differ for non-ASCII input (e.g. Turkish `İ`, Greek sigma) and SQL `lower()`
depends on the database collation. Non-ASCII or non-kebab keys fail the loader pattern and are
rejected as notification templates, so they are outside the product's template-key contract; the
index still applies SQL `lower()` to them, but no reader accepts them as a template. For accepted
keys, `"welcome"`, `" Welcome "`, `"WELCOME"`, and legacy `"\twelcome"`/`"\u00a0welcome"` are the same
key in the index, the backfill, the ensurer, the loader and the demo seeder. The previous mismatch
(SQL `btrim` trims only ASCII space while JS `.trim()` trims all whitespace) could have let a legacy
`"\twelcome"` row miss the ensurer and produce a second live welcome while the loader treated both
as `welcome`.

The index is the durable invariant. The advisory lock remains for the ensurer's read-modify-write
and for serializing provisioning/repair runs, but it is no longer the only protection.

Behavior of the write paths:

- **Provisioning ensurer.** A `23505` naming this index (typed `ConflictError` from the adapter, or a
  raw driver error) is caught. The failed insert/publish ran in a nested savepoint, so the
  lock-holding transaction remains usable: the ensurer re-lists once and returns `present` (the
  winner is published), `published` (it publishes the concurrent tenant-authored draft as-is), or
  an explicit `conflict` report (multiple active rows, archived-only, or missing on re-list). It
  never duplicates the row and never leaks a raw 500.
- **Tenant content create/update/publish and preview promotion.** The documents adapter maps this
  index's `23505` to the existing typed `ConflictError` (`code: CONFLICT`, HTTP 409,
  `details.reason = "notification_template_key_live"`, plus org/document/snapshot identifiers and the
  operation). Other unique constraints keep their existing behavior.
- **Archived semantics.** Archived rows are outside the index, so archiving a duplicate frees the
  key; an archived row can coexist with a live row, and publishing/updating it into the live
  non-archived set can conflict explicitly. The ensurer excludes archived rows from its duplicate
  count when an active row exists (so the migration's archived losers do not make a repaired tenant
  look conflicted and the repair report is `present`/`published`), while a lone/multiple archived
  row with no active welcome still reports the historical `template is archived` conflict. This is
  covered by unit ensurer/repair tests.
- **Legacy whitespace keys.** Callers all use the shared `normalizeNotificationTemplateKey`
  (`.trim().toLowerCase()`) from `@noname/notification-defaults`; the SQL index/backfill expression
  uses the equivalent JS-trim character set. A legacy `"\twelcome"` row is found by the ensurer and
  loader and grouped by the backfill; a whitespace-only key is excluded from the index.

## Options considered

1. **Extend the advisory lock to every content writer.** Rejected: correctness would depend on every
   present and future writer (including generated/agent workflows and raw maintenance) taking a
   lock it has no reason to know about. Not a database guarantee; the race in the finding was
   exactly a writer that did not take it.
2. **Unique index on the row `key` column.** Rejected: `key` is the per-row UUID for content entries,
   not the template key. A unique constraint on `data->>'template_key'` raw would treat
   `welcome`, ` Welcome ` and `WELCOME` as different keys.
3. **Unique index on SQL default `btrim` only (ASCII space) with JS ASCII-space trim.** Rejected
   after standards review: a legacy `"\twelcome"` row would be allowed alongside `welcome` by the
   index while the loader/seed used full JS `trim`, leaving an ambiguity and a missed ensurer row.
   The chosen expression uses the complete JS-trim set on both sides.
4. **Application pre-check (list before every create/update) only.** Rejected: read-then-write
   without a constraint is the same race; two writers both pass the check.
5. **Non-concurrent unique index inside the journaled migration.** Would close the dedupe/build
   window atomically, but `documents` is a hot table and a plain `CREATE UNIQUE INDEX` holds a write
   lock for the whole build. Rejected in favour of the repository's established concurrent-index
   pattern (`0017`, `0023`, `0028`, `0030`), with the window explicitly accepted below.
6. **Delete duplicate rows.** Rejected: destroys tenant-authored content and history. Archiving
   preserves the row, data and revisions and is reversible.
7. **Chosen: partial concurrent unique index + deterministic journaled backfill.** PostgreSQL
   enforces the predicate for every writer; the backfill archives existing losers deterministically
   before the index is built.

## Precedent

- Django `UniqueConstraint(..., condition=Q(...))` implements the same conditional database
  constraint; Rails partial unique indexes use `add_index ..., where: "..."` with the same
  archive-frees-the-key pattern. Both put the invariant in the database, not in callers.
- In-repo precedent: `documents_store_slug_unique` and `documents_route_path_unique` (partial unique
  indexes over `data` expressions), and `documents_admin_route_*_path_unique` (partial unique
  indexes whose service also returns a clear 409 before hitting the index).
- Concurrent index build pattern: `0017_platform_admin_registry_indexes`, `0023`, `0028`, `0030`
  (journaled empty/backfill migration + `drizzle/concurrent/` `CREATE ... INDEX CONCURRENTLY IF NOT
  EXISTS`, verified by the runner).

## Migration `0033`

The branch is rebased onto `origin/main` including L108's `0031` and `0032`. The journal is ordered
`0031` (`documents_live_key_id_index`), `0032` (`content_scope_keyset_indexes`), `0033`
(`notification_template_live_key_unique`) with `idx` 0..33. `0033_snapshot.json` chains to L108's
`0032` snapshot and includes L108's `documents_live_key_id_idx`,
`content_collections_org_slug_c_id_idx`, `content_teams_org_slug_c_idx` plus this index;
`drizzle-kit check` passes and `drizzle-kit generate` reports no schema changes.

Journaled backfill (`packages/server/drizzle/0033_notification_template_live_key_unique.sql`):

1. Archive every loser of a duplicate live non-archived `notification_email` group, keeping the
   winner ordered by: `published` before non-published, `revision DESC`, `updated_at DESC`,
   `created_at DESC`, `id DESC`. Grouping and the empty-key predicate use the same JS-trim charset as
   the index. Only `status` and `updated_at` change; `data`, `revision` and the immutable version
   history are untouched.
2. Keep the `content_admin_entries` read model in step for archived `notification_email` rows.

The backfill is idempotent and safe to run again after the concurrent index exists: with the index
valid there is at most one non-archived row per `(org_id, lower(btrim(template_key, <charset>)))`, so
the ranking selects no loser and the projection update matches only already-archived rows.

Concurrent index
(`packages/server/drizzle/concurrent/0033_notification_template_live_key_unique.sql`):
`CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS ...` with the same expression and predicate. The
existing runner drops/rebuilds an interrupted INVALID index and verifies validity after the build.

### Accepted dedupe/build window and recovery

The backfill commits before the concurrent index builds, so a duplicate can theoretically be written
into that window. **This is explicitly accepted** (owner/coordinator rationale requested by the
standards review): closing it with a non-concurrent unique index would take a write-blocking lock on
the hot `documents` table for the whole build, a worse availability risk than a narrow deploy-time
window; application locks cannot cover every writer. The window is limited because the backfill is
the last journaled migration before the concurrent phase, the index build is fail-closed (the runner
never reports an invalid/missing index as success), and normal writes to other document types are
unaffected. If a duplicate does race in, the build fails loudly and the documented recovery is:

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f packages/server/drizzle/0033_notification_template_live_key_unique.sql
pnpm --filter @noname/server db:migrate
```

The backfill SQL is the same file already recorded in the journal and is idempotent, so re-applying
it archives the raced losers; `db:migrate` then skips the recorded journal entry and the concurrent
runner drops the INVALID index and rebuilds it valid. No partial/invalid index is left reported as
success. This recovery command is also recorded in the lane ledger.

## Error mapping contract

`kernel/documents/notification-template-key.ts` (shared kernel; not a deep import into another
domain) owns the index name, conflict reason, and typed/raw conflict detection. It re-exports
`normalizeNotificationTemplateKey`, whose implementation lives in
`@noname/notification-defaults` so the server, the seeding package and this kernel share one canonical
key definition. `docs/progress/L109.md` records the boundary move.

- `normalizeNotificationTemplateKey(value)` = JS `trim()` + lower-case, matching the index's
  JS-trim charset and used by the notification loader, the provisioning ensurer, the demo seeder and
  the kernel helper.
- `isNotificationTemplateKeyConflict(error)` accepts both the adapter's typed conflict (details
  reason) and a raw `23505` whose constraint is the index; other conflicts do not match.
- `throwIfNotificationTemplateKeyConflict(error, orgId, context)` translates only this index's
  `23505` at the adapter boundary and rethrows everything else unchanged.

The ensurer's re-list happens inside the same advisory-lock transaction. This is safe because the
documents adapter's write transaction is a nested savepoint when the storage is bound to the
lock transaction (Auth `createOrgLock`/pool=1 deadlock precedent); the failed insert is rolled back
without aborting the outer transaction.

## Rollback

- Drop the index concurrently: `DROP INDEX CONCURRENTLY IF EXISTS "documents_notification_email_live_key_unique"`.
- The archived duplicate rows remain valid documents with their content and history; restoring a
  row to its previous status is a normal content update (or a data rollback if desired). No content
  was deleted.
- Code rollback is independent: without the index, the ensurer's conflict re-list still works when
  another writer returns a typed conflict, and the typed mapping simply does not trigger. Reverting
  the lane commit(s) leaves any already-written documents untouched.

## Verification

- `packages/server/src/domains/documents/adapters/notification-template-key.integration.test.ts`
  (real Postgres, scratch DB): duplicate draft/draft and published/published normalised keys,
  including legacy tab/Unicode whitespace variants, → raw 23505 naming the index;
  archived/preview/other type/other org/empty (including tab/NBSP-only) keys allowed; tenant content
  create, publish, **updateDocument** and **promoteSnapshot** duplicate paths → typed 409 with
  operation/document/snapshot context and rollback; ensurer losing its insert to a tenant draft
  outside the lock re-lists once and publishes the concurrent draft with one row; `0033` backfill on
  temp tables picks deterministic winners, archives losers (including a legacy `"\twelcome"` row),
  leaves whitespace-only keys untouched, preserves content/revisions, syncs projections and is
  idempotent on rerun.
- `packages/server/src/domains/tenant-registry/provisioning/notification-templates.test.ts`:
  raw 23505 and typed conflict re-list once; published winner → `present`; draft winner → `published`;
  archived-only winner → `conflict`; archived duplicate losers ignored when an active winner exists;
  legacy tab/Unicode-whitespace welcome found instead of duplicating; publish-time template conflict
  → `conflict` report; repair with archived losers reports ensured/done, not conflicted; unrelated
  conflict is rethrown.
- `packages/server/src/kernel/documents/notification-template-key.test.ts`: index declaration,
  JS-trim/Unicode normalization parity, typed/raw conflict detection for only this index, translation
  preserves other errors.
- `packages/server/src/domains/notifications/email-template.test.ts`: legacy whitespace-wrapped keys
  parse and resolve through the live fallback.
- `packages/notification-defaults/src/notification-defaults.test.ts`: shared normalizer contract.
- `packages/server/src/migration-index-safety.test.ts`: journaled `0033` is UPDATE-only backfill with
  the JS-trim charset; concurrent `0033` is a single `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS`
  with the exact name/expression/predicate; expected concurrent file list includes 0031/0032/0033.
