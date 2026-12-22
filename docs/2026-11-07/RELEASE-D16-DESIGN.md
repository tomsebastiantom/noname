# Release block D16 — migration policy (expand / contract)

> **Status:** **implemented and verified 2026-11-07**; contract-release acknowledgement added **2026-12-22** (L83) · **Date:** 2026-11-07
> **Decision:** D16 option **A** — expand/contract is mandatory. Destructive schema changes are forbidden in a
> release that still needs to be rolled back.
> **Scope guard:** this block is a **policy + classifier**, not a migration engine. It does not write migrations,
> apply them, or switch blue/green. It makes a release’s migration set **classifiable and blockable**.

---

## 1. Why this exists

D15 will run two server versions against **one database** during a blue/green window:

```
old API r_16 ──┐
               ├──►  one schema
new API r_17 ──┘
```

If `r_17` renames or drops a column in the same release, `r_16` breaks the moment the migration runs, and
rollback is impossible — the old code expects a column that no longer exists. The only recovery is restore.

The release record (D14) already carries a `migration_set` artifact. D16 defines what may be inside it and adds a
checker so a destructive set cannot silently ship.

## 2. The rule

A schema change that removes or renames something ships in **three releases**, never one:

| Release | Migration | Code | Why |
|---|---|---|---|
| **expand** | add the new column/table (nullable), add indexes/types | write both old and new; read old | old and new servers both work |
| **backfill / switch** | backfill data; no destructive DDL | read new; still write both | both versions still work |
| **contract** | drop/rename the old thing | old path removed | only after no running version needs it |

Consequences:

1. A `DROP`, `RENAME`, `ALTER TYPE`, `TRUNCATE`, or `DELETE` is a **contract** step and must not share a release
   with the code that stops using the old shape.
2. A backfill is data movement, not DDL; it may run in the expand or switch release.
3. The contract release is allowed to be destructive **only** when the previous release no longer writes or
   reads the old shape.

## 3. What gets classified

Every statement in a generated migration file gets one class:

| Class | Examples | Gate effect |
|---|---|---|
| `expand` | `CREATE TABLE`, `CREATE TYPE`, `CREATE INDEX`, `ADD COLUMN`, `ADD CONSTRAINT` | promotable |
| `backfill` | `INSERT INTO … SELECT`, `UPDATE … SET` | promotable |
| `destructive` | `DROP TABLE`, `DROP COLUMN`, `RENAME COLUMN`, `ALTER COLUMN … TYPE`, `DROP TYPE`, `TRUNCATE`, `DELETE FROM` | **blocked at promotion** unless it is an explicit contract release |
| `unknown` | anything the classifier cannot name | reported; not treated as a pass |

The pure classifier still reports `promotable = destructive === 0`. The release gate adds the explicit
promotion-time acknowledgement: `assertMigrationsPromotable` permits a destructive migration set only when the release
record is marked `contractRelease: true`. That flag is additive schema state
(`releases.contract_release boolean NOT NULL DEFAULT false`, migration
`0022_add_release_contract_release.sql`), defaults to false, and is set only by passing `contractRelease: true` on
`POST /api/releases`. Every release read returns it, so the release being promoted names the record that acknowledged its
destructive set; an unmarked destructive release is still refused with `409 ConflictError`.

**Scope of the acknowledgement.** The flag gates release-control promotion, not the migration runner. `db:migrate`
applies the journal in order; on a fresh database `0021` (destructive) executes before `0022` (which adds this column)
and before any release record exists, so the flag cannot pre-authorize the DDL itself. The contract record acknowledges
the release that carries the destructive migration and is required when that release is promoted
(`assertMigrationsPromotable`). A marker that exists in the pre-0022 schema was not added by L83; doing so would require
an earlier schema object/journal change and is recorded as a limitation rather than a silent special case.

## 4. Tooling

**Pure classifier** — `packages/server/src/domains/release/migrations/classify.ts`

- splits Drizzle output on `--> statement-breakpoint`;
- strips SQL comments;
- classifies each statement;
- returns `{ statements, destructive, promotable }`.

**CLI** — `scripts/classify-migrations.ts`

```
pnpm migrations:classify packages/server/drizzle/0001_*.sql
pnpm migrations:classify packages/server/drizzle/*.sql --block-destructive
pnpm migrations:classify ... --json
```

- default: print a table and exit `0` (report only);
- `--block-destructive`: exit `1` when any statement is destructive (the gate uses this form later);
- `--json`: machine-readable output for the gate.

**Where it plugs in later**

| Consumer | Use |
|---|---|
| release gate (promotion-time) | `migration_set` artifact is promotable without destructive statements; a destructive set is accepted only when the release record carries the explicit `contractRelease` marker |
| release API | `releaseCreateRequestSchema` accepts the marker (default false), `releaseDtoSchema` returns it, and `releaseRouteTable.create.request` describes the body |
| CI | run over the generated migration set before build |
| `db:check` | classify, not just syntax-check |

## 5. Example

**Blocked:**

```sql
ALTER TABLE "flags" DROP COLUMN "description";
```

```
0003_drop_description.sql: destructive (DROP COLUMN) — BLOCKED
```

**Allowed as three releases:**

```sql
-- r_20 expand
ALTER TABLE "flags" ADD COLUMN "summary" text;

-- r_21 backfill
UPDATE "flags" SET "summary" = "description" WHERE "summary" IS NULL;

-- r_22 contract (explicit)
ALTER TABLE "flags" DROP COLUMN "description";
```

## 6. Acceptance

1. An `ADD COLUMN` migration classifies as `expand` and is promotable.
2. A `DROP COLUMN`, `RENAME COLUMN`, `ALTER TYPE`, `TRUNCATE`, or `DELETE` classifies as `destructive`.
3. A mixed migration file reports each statement and is blocked if any is destructive.
4. `--block-destructive` exits `1` on destructive input, `0` otherwise.
5. The real `0001` and `0002` migrations classify as expand/backfill and are promotable.
6. The classified result is available as JSON for the release gate.
7. A default release with a destructive migration set is blocked; a release explicitly created with
   `contractRelease: true` is allowed; an additive set is unaffected.
8. The release API accepts the marker only as a boolean, defaults an omitted marker to false, and the stored release record
   returns it.
9. Migration `0021_drop_legacy_agent_approvals.sql` is the contract step after `0020_agent_approval_requests.sql`: 0020
   copies the legacy rows, 0021 drops the legacy table and enum, and 0021 is promotable only inside a release marked as a
   contract release.
10. Migration `0022_add_release_contract_release.sql` is additive and defaults existing releases to false; the embedded
    Postgres proof covers an existing row plus an explicit contract release round-trip.

## 7. Out of scope

| Not here | Where |
|---|---|
| Applying or rolling back migrations | `drizzle-kit` / deployment |
| Blue/green selector and preview | D15 |
| Contract-release approval flow | D9 / gate |
| Data retention and backups | `DATABASE-MIGRATIONS.md` |

## 8. Risks

| Risk | Mitigation |
|---|---|
| Classifier misses a destructive form and gives false confidence | conservative patterns + `unknown` is not a pass; tests enumerate the common forms |
| A real backfill is blocked as destructive | `UPDATE`/`INSERT` are backfill; only `DELETE` is destructive, and it can be split |
| People bypass the CLI | it is a gate input later; policy states the rule |
| Contract releases become permanent | each contract names the expand release it retires; review can check it |

## 9. Implementation evidence (2026-11-07)

**Code**

| Path | Role |
|---|---|
| `packages/server/src/domains/release/migrations/classify.ts` | pure classifier: split, strip comments, classify, report |
| `packages/server/src/domains/release/migrations/classify.test.ts` | 15 tests (expand, backfill, destructive forms, mixed, unknown) |
| `scripts/classify-migrations.ts` | CLI: report, `--block-destructive`, `--json` |
| `package.json` | `migrations:classify` script |

**Verification**

| Check | Command | Observed |
|---|---|---|
| Types | `pnpm --filter @noname/server typecheck` | clean |
| Unit | `pnpm vitest run packages/server/src/domains/release` | **22/22** (15 classifier + 7 service) |
| Real migrations | `pnpm migrations:classify` | **137 statements, 0 destructive → PROMOTABLE** (exit 0) |
| Destructive fixture | `--block-destructive` on `ALTER TABLE … DROP COLUMN` | **BLOCKED**, exit **1** |
| JSON | `--json` on `0001` | `{"promotable":true,"destructive":0}` |
| Backfill | real `0002` | `INSERT … SELECT` classified `backfill` |
| Unknown | `COMMENT ON …` | `unknown`, not treated as pass |

The runnable record is in [`RELEASE-VERIFICATION-LOG.md`](./RELEASE-VERIFICATION-LOG.md).

**Limits recorded.**

- The classifier reads SQL text; a dynamic `EXECUTE` inside a function is `unknown`, not destructive — review
  still owns those.
- `--block-destructive` is a report/exit code today; wiring it into the release gate happens with D15.
- At D16 launch a contract release was not specially allowed: the rule was “destructive is blocked by default”. Since
  2026-12-22 the release record carries the explicit `contractRelease` marker described in §3/§4; the marker permits a
  destructive set **at promotion**, it does not require one, and it does not replace review of the expand/backfill
  predecessors.

## 10. Contract-release acknowledgement implementation (2026-12-22, L83)

**Code**

| Path | Role |
|---|---|
| `packages/contracts/src/release.ts` | `releaseCreateRequestSchema` (`contractRelease` default false), `releaseDtoSchema` field, create route request descriptor |
| `packages/server/src/domains/release/schema.ts` + `drizzle/0022_add_release_contract_release.sql` | `releases.contract_release boolean NOT NULL DEFAULT false` |
| `packages/server/src/domains/release/migration-policy.ts` | `assertMigrationsPromotable` permits a destructive report only when `release.contractRelease === true` |
| `packages/server/src/domains/release/http/api.ts` | create-release body parsed with the contract schema, default false, non-boolean rejected |

**Verification**

| Check | Observed |
|---|---|
| Default release with destructive set | blocked (`packages/server/src/domains/release/migration-policy.test.ts`) |
| Explicit `contractRelease: true` release | allowed, including real migration 0021 |
| Additive set | still promotable with and without the marker |
| Release API/contracts | omitted marker defaults false, explicit true round-trips, non-boolean is 400; `releaseRouteTable.create.request` is the schema |
| Migration 0022 | generated journal + snapshot; journal test 4/4; classifier reports `expand` / safe; embedded Postgres creates a pre-0022 row, applies 0022 and reads false, then round-trips an explicit contract release |

**Recorded migration sequence.** `0020_agent_approval_requests.sql` is the expand/copy step for the
legacy approval rows; `0021_drop_legacy_agent_approvals.sql` is the **contract** step (drop table +
enum); the release carrying it is expected to be explicitly marked with `contractRelease: true`; `0022` is additive
and defaults every existing release to non-contract. As recorded in §3, the marker is evaluated by
`assertMigrationsPromotable` at promotion; `db:migrate` still applies the journal in order, so on a
fresh database `0021` runs before `0022` and before any release row. This lane does not claim the
flag authorized the DDL at apply time; it acknowledges the destructive set on the promoted release.
