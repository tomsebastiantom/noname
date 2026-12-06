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
  STAMP           the timestamp, for the uploader
```

Base declares `BACKUP_BUCKET=noname-backups`, `BACKUP_PREFIX=postgres`, `S3_ENDPOINT=http://s3:9000`,
`RETENTION_DAYS=14`. Overlays repoint the endpoint and bucket for a real object store. Retention is enforced by
the Job (old timestamp prefixes are deleted), **not** by a bucket lifecycle policy.

A backup you have never restored is a hypothesis. The first restore into a scratch database (step 3) is the
acceptance test for this whole file; run it once per environment, and again after any change to the Job.

## 0. List what is available

```bash
# In-cluster S3 endpoint, via a throwaway pod (no cluster-side credentials leave the cluster):
kubectl -n noname run s3-ls --rm -it --restart=Never \
  --image=docker.io/amazon/aws-cli:2.15.0 -- \
  aws --endpoint-url http://s3:9000 s3 ls s3://noname-backups/postgres/
```

Each line ending in `/` is one run. Take the newest one that is earlier than the incident.

On the local cluster the S3 endpoint is also on a NodePort (`http://localhost:30900`, `deploy/overlays/local`), so
the same listing can be done from the host with a local aws-cli and the dev credentials.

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
  kubectl -n noname run s3-get-$f --rm -i --restart=Never \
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
export PGHOST=localhost PGPORT=30432 PGUSER=noname PGDATABASE=postgres   # local overlay NodePort
psql -c 'CREATE DATABASE app_restore'
pg_restore --dbname=app_restore --no-owner --no-privileges -j 4 app.dump
psql -d app_restore -c 'select count(*) from information_schema.tables where table_schema = $$public$$'
```

Expect the table count to match the source schema and `pg_restore` to exit 0. Warnings about missing roles are
what `--no-owner` suppresses; a *data* error is not a warning and must be read.

## 4. Restore for real

A restore is a write to the source of truth, so the application must not be writing while it happens.

```bash
# 1. Stop the writers. Order does not matter; the queue is drained by the worker, so stop it too.
kubectl -n noname scale deploy/api deploy/worker --replicas=0
kubectl -n noname wait --for=delete pod -l app=api --timeout=120s
kubectl -n noname wait --for=delete pod -l app=worker --timeout=120s

# 2. Roles first (harmless if they already exist: errors are "role already exists").
psql -d postgres -f globals.sql || true

# 3. Drop and recreate the database, then restore into it. `DROP DATABASE` needs no live connections, which is
#    why step 1 came first.
psql -d postgres -c 'DROP DATABASE IF EXISTS app'
psql -d postgres -c 'CREATE DATABASE app'
pg_restore --dbname=app --no-owner --no-privileges -j 4 app.dump
# Repeat for zitadel / keto / nango only if they are in scope. Restoring `zitadel` without its master key is
# useless — see "Known limits".

# 4. Bring the writers back and confirm readiness, not just Running.
kubectl -n noname scale deploy/api deploy/worker --replicas=1
kubectl -n noname rollout status deploy/api --timeout=10m
curl -fsS http://localhost:3000/ready
```

If the API's env Secret still points at the same database, nothing else changes; the restore is the recovery. If the
target database name differs, patch `DATABASE_URL` in `noname-env` and roll the Deployments (that Secret is created
out of band — see `deploy/base/app/api.yaml`).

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
