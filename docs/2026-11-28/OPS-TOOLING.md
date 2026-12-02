# Operational tools

Scripts added during the audit remediation that are **run by a human**, not by CI. Each entry says what it does, how to run it, what it needs, and how to
undo it. Anything destructive states its rollback here as well as in the row that introduced it.

## `scripts/keto-snapshot.mts` — capture every Keto relation tuple

```
npx tsx scripts/keto-snapshot.mts            # writes backups/keto-tuples-<timestamp>.json
npx tsx scripts/keto-snapshot.mts --check    # reachability + count only
```

Pages through Keto's own `page_token` cursor (an offset is rejected with `400 decode token`) and writes the count, the per-namespace breakdown and the read
URL to a gitignored snapshot. **Run this before any tuple rewrite** — it is the restore point for `SRV-ID-02`.

Rollback: re-`PUT` each tuple from the snapshot file to the write API.

## `packages/server/tools/keto-prefix-tuples.mts` — scope tuple object ids to their org

```
cd packages/server
npx tsx tools/keto-prefix-tuples.mts --dry-run   # report the plan
npx tsx tools/keto-prefix-tuples.mts             # write, verify, then delete the old tuples
```

Implements `SRV-ID-02` option (a): reads the newest snapshot, resolves each Collection/Team slug to its org via `content_collections` / `content_teams`,
writes the `${orgId}:${slug}` tuples **first**, verifies each is readable through Keto, and only then deletes the unprefixed originals. Document ids are
untouched — they are UUIDs and two orgs cannot collide on one.

Run **with** the code change that reads scoped ids, in the same deployment: prefixing without the code hides every existing grant.

Rollback: `DELETE` the prefixed tuples and re-`PUT` the snapshot. The 90 Collection/Team tuples rewritten on 2026-12-02 came from
`backups/keto-tuples-2026-12-02T01-30-38-180Z.json`.

## `packages/server/tools/apply-evidence-immutability.mts` — append-only evidence tables

```
cd packages/server
npx tsx tools/apply-evidence-immutability.mts --dry-run
npx tsx tools/apply-evidence-immutability.mts
```

`SRV-DO-04`. Creates `noname_migrator` and `noname_app`, moves the five evidence tables to the migrator, grants the app `SELECT, INSERT` and then
**denies `UPDATE`/`DELETE`**, and verifies the denial by running `UPDATE`/`DELETE` as the app role. The role the stack connects as keeps `SELECT, INSERT`
so the running app is unaffected — it has no update or delete path against those tables.

Still operational: pointing `DATABASE_URL` at `noname_app` is the cutover, and it is a secret change, not a code change.

Rollback: `GRANT UPDATE, DELETE … TO noname_app` and `ALTER TABLE … OWNER TO` the previous owner recorded in `backups/db-roles-*.json`.

## `packages/server/tools/apply-doc-schema-version.mts` — `documents.schema_version`

```
cd packages/server
npx tsx tools/apply-doc-schema-version.mts
```

`DOC-01`. Applies `drizzle/0039_documents_schema_version.sql` (`schema_version integer NOT NULL DEFAULT 1`, additive with a default, so no backfill) and
reports how many rows are at version 1. Classifier says `PROMOTABLE`; the app already runs the same DDL on deploy through the migration job.

Rollback: `ALTER TABLE documents DROP COLUMN schema_version;`

## Order that matters

1. `keto-snapshot` **before** `keto-prefix-tuples`, and the prefix tool ships with the code that reads scoped ids.
2. `apply-evidence-immutability` is additive and can run any time; the cutover is the secret.
3. `apply-doc-schema-version` only if the deploy's migration job has not run — normally it has.

## Not tools, but adjacent

- `scripts/classify-migrations.ts --block-unsafe` — the forward-looking gate for new migrations (`ADD COLUMN … NOT NULL` without a default, or a
  non-`CONCURRENTLY` index). Passes on the historical set by design; meant for changed files in a review.
- `scripts/build-work-queue.mts`, `scripts/build-closeout-sections.mjs`, `scripts/build-audit-reconciliation.mjs` — regenerate the register's reports.
  Never edit those documents by hand.
