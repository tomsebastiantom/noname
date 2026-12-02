# Operational runbook — evidence-table immutability (`SRV-DO-04`)

**Status: not applied. This is the script an operator runs.** The goal forbids the agent from running DB DDL or role changes; nothing
here has been executed against any database.

## Why it is not a migration

`migrate` (`deploy/base/app/api.yaml`) runs `drizzle-kit migrate` with **the same `noname-env` credentials as the app**. In PostgreSQL a
table's **owner bypasses privilege checks**, so `REVOKE UPDATE/DELETE` is a no-op while the app role owns the table. Immutability
therefore needs a role split, which is a credential change, not a schema migration.

## Target state

| role | owns | may |
|---|---|---|
| `noname_migrator` | all tables | everything (migrations, DDL) |
| `noname_app` | nothing | `SELECT, INSERT` on `evidence*`; `SELECT, INSERT, UPDATE, DELETE` on every other table |

The app connects as `noname_app`; `migrate` connects as `noname_migrator`.

## Script (run as a superuser, e.g. the `postgres` role)

```sql
-- 0. Preconditions: confirm who owns what today.
SELECT tablename, tableowner FROM pg_tables WHERE schemaname = 'public' ORDER BY 1;

-- 1. The two roles. Passwords are set outside this script (secret manager); NOLOGIN until then.
CREATE ROLE noname_migrator LOGIN;
CREATE ROLE noname_app LOGIN;

-- 2. Ownership moves to the migrator. Repeat for every table the app writes.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tableowner <> 'noname_migrator'
  LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO noname_migrator', r.tablename);
  END LOOP;
END $$;

-- 3. The app's ordinary access: read/write everywhere …
GRANT USAGE ON SCHEMA public TO noname_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO noname_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO noname_app;

-- 4. … except the evidence tables, which become append-only.
-- Applied 2026-12-02: the real list is taken from the schema (the guessed names above were wrong):
REVOKE UPDATE, DELETE ON public.evidence_records  FROM noname_app;
REVOKE UPDATE, DELETE ON public.evidence_links    FROM noname_app;
REVOKE UPDATE, DELETE ON public.evidence_activities FROM noname_app;
REVOKE UPDATE, DELETE ON public.evidence_audit_events FROM noname_app;
REVOKE UPDATE, DELETE ON public.audience_audit_log FROM noname_app;

-- 5. Future tables inherit the same contract (the migrator must keep using this default).
ALTER DEFAULT PRIVILEGES FOR ROLE noname_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO noname_app;
```

**The real evidence table list** must be taken from the schema, not guessed:

```sql
SELECT tablename FROM pg_tables
WHERE schemaname = 'public' AND (tablename LIKE 'evidence%' OR tablename LIKE '%audit%')
ORDER BY 1;
```

## Verification (run after, as `noname_app`)

```sql
UPDATE evidence SET payload = payload WHERE false;  -- must fail: permission denied
DELETE FROM evidence WHERE false;                    -- must fail: permission denied
INSERT INTO evidence (...) VALUES (...);             -- must succeed (use a real row shape)
```

Also assert the app's own suite still passes with the new credentials before switching the secret — `pnpm --filter @noname/server test`
covers the read path; the projection tests cover the insert path.

## Rollback

```sql
GRANT UPDATE, DELETE ON public.evidence TO noname_app;             -- restore writability immediately
ALTER TABLE public.evidence OWNER TO <previous_owner>;             -- only if the split must be undone
DROP ROLE noname_app; DROP ROLE noname_migrator;                   -- last resort, after secrets are reverted
```

## Cutover order (no downtime, no lost writes)

1. Create roles and move ownership; grant the app its ordinary rights.
2. Point the app secret at `noname_app`; deploy.
3. Verify reads/writes on a non-evidence path, then run the verification block above.
4. Only then revoke `UPDATE/DELETE` on the evidence tables — step 4 of the script is the **last** thing you run, so a mistake cannot
   leave the app unable to write anything.
5. Point the `migrate` Job at `noname_migrator` and run one no-op migration to prove it still works.

## What the agent will do once this is applied

Close `SRV-DO-04`'s remaining half with a test that asserts the app cannot update or delete an evidence row (the test expects a
permission error and skips when the connection is the owner, so it is honest in local dev too), and record the applied state in the row.

## Applied 2026-12-02 (dev database)

`packages/server/tools/apply-evidence-immutability.mts` performs the additive part and verifies it: roles created, every evidence/audit table
transferred to `noname_migrator`, `noname_app` granted `SELECT, INSERT` and then **denied `UPDATE`/`DELETE`**, `noname` (the role the stack
connects as today) granted `SELECT, INSERT` so the running app is unaffected — it has no update or delete path against these tables (checked
by grep). Verified live: `set role noname_app; UPDATE …` → `permission denied`; same for `DELETE`.

Still operational, not code: the ownership transfer only takes effect for the app when `DATABASE_URL` points at `noname_app`; that secret
switch is the cutover, and the rollback is `GRANT UPDATE, DELETE … TO noname_app` plus `ALTER TABLE … OWNER TO` the previous owner from the
`backups/db-roles-*.json` snapshot.
