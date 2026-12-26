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
ON "documents" USING btree ("org_id", lower(btrim("data"->>'template_key')))
WHERE "type" = 'notification_email'
  AND "environment" = 'live'
  AND "status" <> 'archived'
  AND btrim("data"->>'template_key') <> '';
```

The index is the durable invariant. The advisory lock remains for the ensurer's read-modify-write
and for serializing provisioning/repair runs, but it is no longer the only protection.

Behavior of the write paths:

- **Provisioning ensurer.** A `23505` naming this index (typed `ConflictError` from the adapter, or a
  raw driver error) is caught. The failed insert/publish ran in a nested savepoint, so the
  lock-holding transaction remains usable: the ensurer re-lists once and returns `present` (the
  winner is published), `published` (it publishes the concurrent tenant-authored draft as-is), or
  an explicit `conflict` report (archived/multiple/missing on re-list). It never duplicates the row
  and never leaks a raw 500.
- **Tenant content create/update/publish (and preview promotion).** The documents adapter maps
  this index's `23505` to the existing typed `ConflictError` (`code: CONFLICT`, HTTP 409,
  `details.reason = "notification_template_key_live"`, plus org/document identifiers). Other unique
  constraints keep their existing behavior.
- **Archived semantics.** Archived rows are outside the index, so archiving a duplicate frees the
  key; an archived row can coexist with a live row, and publishing/updating it into the live
  non-archived set can now conflict explicitly. The existing ensurer report for an archived welcome
  row is preserved.

## Options considered

1. **Extend the advisory lock to every content writer.** Rejected: correctness would depend on every
   present and future writer (including generated/agent workflows and raw maintenance) taking a
   lock it has no reason to know about. Not a database guarantee; the race in the finding was
   exactly a writer that did not take it.
2. **Unique index on the row `key` column.** Rejected: `key` is the per-row UUID for content entries,
   not the template key. A unique constraint on `data->>'template_key'` raw would treat
   `welcome`, ` Welcome ` and `WELCOME` as different keys, so the loader could still see two rows.
3. **Application pre-check (list before every create/update) only.** Rejected: read-then-write
   without a constraint is the same race; two writers both pass the check.
4. **Non-concurrent unique index inside the journaled migration.** Would close the dedupe/build
   window atomically, but `documents` is a hot table and a plain `CREATE UNIQUE INDEX` holds a write
   lock for the whole build. Rejected in favour of the repository's established concurrent-index
   pattern (`0017`, `0023`, `0028`, `0030`).
5. **Delete duplicate rows.** Rejected: destroys tenant-authored content and history. Archiving
   preserves the row, data and revisions and is reversible.
6. **Chosen: partial concurrent unique index + deterministic journaled backfill.** PostgreSQL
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

Numbering: L108 (parallel, not yet merged at the time of writing) owns `0031` and `0032`.
This lane uses **`0033_notification_template_live_key_unique`** for both the journaled backfill and
the concurrent index, so the files do not collide. In this lane's journal the entry has `idx: 31`
because the base ends at `0030`; once L108 is merged the journal must be ordered `0031`, `0032`,
`0033` (idx 0..33) with the `0033` snapshot chained after L108's `0032` snapshot. Merge L108 first if
possible: if `0033` (its `when` is newer) is applied to an existing database before L108's `0031`/`0032`,
Drizzle's `created_at < folderMillis` rule would skip L108's two empty journal entries on that
database (their concurrent files still run because the concurrent runner applies every file
unconditionally; no schema effect, but the journal would be incomplete).

Journaled backfill (`packages/server/drizzle/0033_notification_template_live_key_unique.sql`):

1. Archive every loser of a duplicate live non-archived `notification_email` group, keeping the
   winner ordered by: `published` before non-published, `revision DESC`, `updated_at DESC`,
   `created_at DESC`, `id DESC`. Only `status` and `updated_at` change; `data`, `revision` and the
   immutable version history are untouched.
2. Keep the `content_admin_entries` read model in step for archived `notification_email` rows.

The backfill is idempotent and safe to run again after the concurrent index exists: with the index
valid there is at most one non-archived row per `(org_id, lower(btrim(template_key)))`, so the
ranking selects no loser and the projection update matches only already-archived rows. If a
duplicate sneaks into the window between the backfill commit and the concurrent build, the build
fails loudly (the runner verifies `indisvalid`); re-apply the journaled backfill SQL and retry
`db:migrate` (the index build then proceeds). No partial/invalid index is reported complete.

Concurrent index
(`packages/server/drizzle/concurrent/0033_notification_template_live_key_unique.sql`):
`CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS ...` with the same expression and predicate. The
existing runner drops/rebuilds an interrupted INVALID index and verifies validity after the build.

## Error mapping contract

`domains/documents/shared/notification-template-key.ts` owns the index name, canonical key
normalization and conflict detection:

- `normalizeNotificationTemplateKey(value)` matches `lower(btrim(...))` with ASCII-space trimming
  (Postgres `btrim`'s default whitespace set) and lower-casing.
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
  (real Postgres, scratch DB): duplicate draft/draft and published/published → raw 23505 naming the
  index; archived/preview/other type/other org/empty keys allowed; tenant create/publish → typed
  409; ensurer losing its insert to a tenant editor outside the lock re-lists once and publishes the
  concurrent draft with one row; migration backfill picks deterministic winners, archives losers,
  preserves content/revision, updates projections and is idempotent on rerun.
- `notification-templates.test.ts` (unit interleavings): re-list on raw 23505 and typed conflict,
  published winner → present, draft winner → published, archived winner → conflict, publish-time
  conflict → conflict report, other conflicts rethrown.
- `notification-template-key.test.ts`: index declaration, normalization parity with the SQL
  expression, conflict detection and translation preserving other errors.
- `migration-index-safety.test.ts`: journaled `0033` is UPDATE-only (backfill); concurrent `0033`
  is a single UNIQUE CONCURRENTLY statement with the exact index name/expression/predicate.
