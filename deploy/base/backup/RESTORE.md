# Restoring Postgres from a backup

Written for the person doing it at 03:00, not for the person who wrote the Job. Every command is copy-pasteable;
none contains a credential (the cluster already holds them, and a credential in a runbook is a credential in git).

## What exists, and where

`CronJob/postgres-backup` (daily, 02:15 UTC) writes one *timestamp prefix* per run:

```
s3://<BACKUP_BUCKET>/<BACKUP_PREFIX>/<YYYYMMDDTHHMMSSZ>/
  globals.sql     roles and role attributes (pg_dumpall --globals-only --no-role-passwords)
  <db>.dump       one per non-template database, custom format (-Fc, compressed)
  DATABASES       the database names enumerated at dump time
```

The timestamp prefix **is** the identifier: there is no separate marker object to read. Take it from the listing (step
0) or from the Job log's last line (step 1).

Base declares `BACKUP_BUCKET=noname-backups`, `BACKUP_PREFIX=postgres`, `S3_ENDPOINT=http://s3:9000`,
`RETENTION_DAYS=14`. Overlays repoint the endpoint and bucket for a real object store. Retention is enforced by
the Job (old timestamp prefixes are deleted), **not** by a bucket lifecycle policy.

A backup you have never restored is a hypothesis. The first restore into a scratch database (step 3) is the
acceptance test for this whole file; run it once per environment, and again after any change to the Job.

## 0. List what is available

Every helper pod below carries a label on purpose. `default-deny-all` means a pod with no matching NetworkPolicy can
reach **nothing**: an unlabelled `kubectl run` times out on the S3 endpoint and on Postgres, which reads like the
cluster is broken. The labels borrow the policies that already grant exactly what each tool needs —
`app=postgres-backup` (Postgres + object store + internet) for the database tooling, `app=s3-mirror` (object store)
for the dump retrieval.

```bash
# In-cluster S3 endpoint. The label is what lets the pod reach `s3:9000` under default-deny.
kubectl -n noname run s3-ls --rm -it --restart=Never --labels app=postgres-backup \
  --image=docker.io/amazon/aws-cli:2.15.0 -- \
  aws --endpoint-url http://s3:9000 s3 ls s3://noname-backups/postgres/
```

Each line ending in `/` is one run. Take the newest one that is earlier than the incident.

From the host, the same listing works through the local NodePort (`http://localhost:30900`) with a local aws-cli and
the dev credentials — but a **pod-level** listing is the portable form: it needs no NodePort, no firewall rule and no
credentials on the workstation. Prefer it.

## 1. Take a backup *now* (before touching anything)

```bash
kubectl -n noname create job --from=cronjob/postgres-backup postgres-backup-manual
kubectl -n noname wait --for=condition=complete job/postgres-backup-manual --timeout=30m
kubectl -n noname logs job/postgres-backup-manual -c upload
```

The last line of the upload log is `backup complete: s3://…/<stamp>`. Note that stamp: it is the rollback point
for the restore itself.

## 2. Download the chosen run

```bash
STAMP=20261205T021500Z          # from step 0
mkdir -p restore && cd restore
for f in globals.sql DATABASES; do
  kubectl -n noname run "s3-get-$f" --rm -i --restart=Never --labels app=postgres-backup \
    --image=docker.io/amazon/aws-cli:2.15.0 -- \
    aws --endpoint-url http://s3:9000 s3 cp "s3://noname-backups/postgres/$STAMP/$f" - > "$f"
done
```

Repeat the same shape for each `<db>.dump` you need (the names are in `DATABASES`). Working from a pod inside the
cluster means the dump never waits on a NodePort, a port-forward or a host firewall.

## 3. Restore into a scratch database first (non-destructive, always do this)

This proves the archive is readable without touching production data.

```bash
# Host-side psql/pg_restore at the Postgres major version of the server (16).
# A port-forward, not the local NodePort: the NodePort is an overlay convenience on one aggregate, while
# `port-forward svc/postgres` works on any cluster and for anyone allowed to read the Service.
kubectl -n noname port-forward svc/postgres 5432:5432 &
export PGHOST=127.0.0.1 PGPORT=5432 PGUSER=noname PGDATABASE=postgres
psql -c 'CREATE DATABASE app_restore'
pg_restore --dbname=app_restore --no-owner --no-privileges -j 4 app.dump
psql -d app_restore -c 'select count(*) from information_schema.tables where table_schema = $$public$$'
```

Expect the table count to match the source schema and `pg_restore` to exit 0.

**Why `--no-owner --no-privileges`.** The restore runs as the cluster's `noname` role, while the dump records the
owner of every object as it was at dump time. Without these flags `pg_restore` tries to `ALTER ... OWNER TO` a role
that may not exist yet on a cold cluster, and fails object by object (a long list of errors that looks like a corrupt
archive). Ownership is then applied deliberately: `globals.sql` recreates the roles, and step 4.5 verifies that
`noname` owns the tables. The trade-off is that ownership is *restored*, not *asserted* — which is why 4.5 is a check
and not a comment. A *data* error is never a warning and must be read.

## 4. Restore for real

A restore is a write to the source of truth, so the application must not be writing while it happens.

**Two cases, and the steps differ.** Read this table before pasting commands:

| Case | When | What step 4 must also do |
|---|---|---|
| **Same instance** (the usual one: bad migration, dropped table, bad data) | Postgres still has the roles and the other databases; only `app` is being replaced | Nothing beyond the steps below. Passwords are unchanged, so the API reconnects with the Secret it already has. |
| **Cold cluster** (the volume was lost, or this is a rebuild) | The database was created empty; `globals.sql` is the only source of roles | **Reset the role password** (step 4.4) and re-check ownership/grants (step 4.5). `globals.sql` deliberately contains no passwords (`--no-role-passwords`) because a dump travels further than a secret should. |

```bash
# 4.0 Park the autoscaler FIRST. `spec.replicas` belongs to the HPA (deploy/base/autoscaling.yaml), so a
#     `kubectl scale` is reverted within seconds and the writers come back mid-restore — which is how a restore
#     turns into a second incident. Deleting the HPA is the documented way to park a workload; re-apply
#     `kubectl apply -f deploy/base/autoscaling.yaml` (after the restore) to get it back.
kubectl -n noname delete hpa api --ignore-not-found
# (worker has no HPA — it is not autoscaled — but scale it too: it holds the queue consumers.)
kubectl -n noname scale deploy/api deploy/worker --replicas=0
kubectl -n noname wait --for=delete pod -l app=api --timeout=120s
kubectl -n noname wait --for=delete pod -l app=worker --timeout=120s

# 4.1 Roles first (harmless if they already exist: the errors are "role already exists").
psql -d postgres -f globals.sql || true

# 4.2 Drop and recreate the database, then restore into it. `DROP DATABASE` needs no live connections, which is
#     why 4.0 came first.
psql -d postgres -c 'DROP DATABASE IF EXISTS app'
psql -d postgres -c 'CREATE DATABASE app'
pg_restore --dbname=app --no-owner --no-privileges -j 4 app.dump
# Repeat for zitadel / keto / nango only if they are in scope. Restoring `zitadel` without its master key is
# useless — see "What this does not restore".

# 4.3 Bring the writers back.
kubectl -n noname scale deploy/api deploy/worker --replicas=1
```

**4.4 Cold-cluster only — reset the role password from the Secret.** The dump has roles, not credentials, so a
restored cluster has a role that the API cannot authenticate as. Read the value from the Secret, never from chat or
shell history, and do not echo it.

**`psql -c` cannot do this.** `-c` sends its argument to the server verbatim: ``:'pw'`` and every other psql variable
is a *client-side* feature, so `psql -c "ALTER ROLE … PASSWORD :'pw'"` reaches Postgres as the literal text `:'pw'`
and fails with a syntax error — precisely in the one step that only runs when everything is already broken. The
value also must not go in argv (`psql -v pw="$PW"` is visible in the process list), so it is passed in the
environment and interpolated by psql while reading **stdin**:

```bash
# The Secret's value into the environment (not argv), then interpolate it client-side from stdin.
# `\getenv` needs psql >= 15 — the runbook assumes 16, matching the server major (`SELECT version()`).
export PG_PW="$(kubectl -n noname get secret noname-infra-secrets -o jsonpath='{.data.POSTGRES_PASSWORD}' | base64 -d)"
psql -d postgres -v ON_ERROR_STOP=1 <<'SQL'
\getenv pw PG_PW
ALTER ROLE noname WITH PASSWORD :'pw';
SQL
unset PG_PW
```

`:'pw'` is quoted by psql itself, so a password containing a quote or a backslash is still valid SQL. If your client
is older than 15 (no `\getenv`), write the statement to a file with `printf` and single-quote-escape it, then
`psql -f` that file — never `-c`.

**4.5 Cold-cluster only — ownership and grants.** The dump was taken with `--no-owner` on restore, so every object is
owned by the restoring role. That is correct when that role is `noname`; it is wrong if you restored as `postgres`,
and the symptom is subtle (the app can read but not `UPDATE`, or a sequence cannot be advanced):

```bash
psql -d app -c 'select count(*) from pg_tables where tableowner <> $$noname$$'   # expect 0
# If not zero: reassign, then fix sequences (they do not follow a table owner change).
psql -d app -c 'REASSIGN OWNED BY postgres TO noname'      # only if you restored as postgres
psql -d app -c "select setval(quote_ident(sequencename), coalesce(last_value, 1), true)
                 from pg_sequences where schemaname = 'public'" >/dev/null
```

```bash
# 4.6 Confirm readiness, not just Running.
kubectl -n noname rollout status deploy/api --timeout=10m
curl -fsS http://localhost:3000/ready
# Restore the autoscaler last, so the HPA does not scale a half-restored API.
kubectl apply -f deploy/base/autoscaling.yaml
```

If the API's env Secret still points at the same database, nothing else changes; the restore is the recovery. If the
target database name differs, patch `DATABASE_URL` in `noname-env` and roll the Deployments (that Secret is created
out of band — see `deploy/base/app/api.yaml`).

## 4b. Restoring the object store (uploads, catalogue bundles, replay chunks)

Postgres rows point at objects. A restored database with a fresh `s3-data` volume is the split brain the replay
investigation recorded, so restore the two together — the mirror exists for exactly this
(`CronJob/s3-mirror`, `DECISION-OBJECT-STORE.md`).

```bash
# List the mirror runs (same stamp family as the dumps, one hour later). Label = the s3-mirror policy.
kubectl -n noname run s3-mirror-ls --rm -it --restart=Never --labels app=s3-mirror \
  --image=docker.io/amazon/aws-cli:2.15.0 -- \
  aws --endpoint-url http://s3:9000 s3 ls s3://noname-backups/objects/

# Copy a chosen run back over the live bucket. `--delete` is deliberately absent: this adds/overwrites, it does
# not remove anything that arrived after the snapshot.
STAMP=20261205T024500Z
kubectl -n noname run s3-restore --rm -it --restart=Never --labels app=s3-mirror \
  --image=docker.io/amazon/aws-cli:2.15.0 -- \
  aws --endpoint-url http://s3:9000 s3 sync \
    "s3://noname-backups/objects/$STAMP/noname-assets" s3://noname-assets
```

Limits, stated rather than implied: the mirror lives on the **same** object store as the original (one `s3-data`
PVC), so it recovers a deleted bucket or prefix, not a lost volume. In production the store is R2 and the durability
control is bucket versioning/replication — an owner action, listed in `DECISION-OBJECT-STORE.md`.


## 5. Verify the restore did what the incident needed

```bash
psql -d app -c '\dt'                      # schema present
psql -d app -c 'select count(*) from users'
psql -d app -c 'select max(created_at) from documents'   # data is as fresh as the dump, not fresher
curl -fsS http://localhost:3000/health
```

Record, in the incident note: the stamp restored, the dump sizes, and the time between the incident and the last
good dump. That difference is the recovery point objective the next backup change must beat.

## What this does not restore

- **`zitadel-keys` PVC** — the machine key `start-from-init` wrote. Without it the backend cannot authenticate to
  Zitadel, and identity must be re-provisioned from scratch (new org/project/client, new tokens). The PVC is not in
  the dump because it is a file on a volume; the mitigation is a volume snapshot per environment, which is a
  storage-class decision (`docs/2026-12-05/DEPLOY-HARDENING.md` §"Known limits").
- **The asset bucket** (uploads, tenant catalog bundles, session replays). Object storage is the durable copy for
  those; backing it up means a bucket replication policy, which is an owner action (EXT-02). In the local cluster
  that store is the `s3-data` PVC behind `Deployment/s3` (s3rver, mounted at its hard-coded `/tmp/s3rver`), and it is
  **not** covered by this dump: restoring Postgres without it restores rows that point at objects which no longer
  exist — the split brain the replay investigation recorded
  (`docs/2026-12-05/SESSION-REPLAY-PLAYBACK-FINDINGS.md`, P0.1). Restore the two together, or say in the incident note
  which of them is stale.
- **ClickHouse analytics** — deliberately not backed up; the recorded decision and its review trigger are in
  `deploy/base/backup/DECISION-CLICKHOUSE.md`.
- **Point-in-time state.** This is a nightly logical dump: the recovery point is the last successful run, and the
  window of loss is up to 24 h. WAL archiving / `pgBackRest` closes that gap and is recorded as the next step in
  `DECISION-CLICKHOUSE.md`'s sibling entry in the dated doc, not silently assumed here.
