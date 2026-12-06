# Decision — ClickHouse is not backed up (yet), and here is what would change that

```
decision: no-scheduled-clickhouse-backup
status: accepted
date: 2026-12-05
owner: deploy-topology (E4)
backup-tool: clickhouse-backup (Altinity, MPL-2.0) — named for the day this decision reopens; not installed
verified-restore: none — no restore has ever been executed, which is the main reason there is no Job yet
review-trigger: analytics-used-for-billing-compliance-or-audit, or a ClickHouse table becomes a source of truth
```

`scripts/check-deploy.mjs` requires this file — with those fields — whenever no `CronJob` backs ClickHouse up, so the
absence is a recorded decision rather than an omission. It also rejects a `clickhouse-backup` CronJob that does not
name a real tool and a destination, because an object's *name* is not evidence that it backs anything up. Deleting this
file fails the deploy gate.

## What the data actually is

ClickHouse holds the analytics sink: events, counters and derived aggregates written by the API's analytics
adapter. `deploy/base/infra/clickhouse.yaml` states the platform's position in its first line — *"never gates boot
(S6): the API retries in the background"* — and the schema itself is reproducible: it is applied by the
`clickhouse-migrate` Job from versioned SQL, so **the shape** of the store is recoverable in seconds.

What is not recoverable is the **history**: events that were written once and evicted from the queue. Losing it
loses analytics continuity, not product correctness: no tenant-visible state, no permission decision, no billing
line, no document, no identity depends on a ClickHouse row.

## Options considered

| Option | What it is | Cost | Why it lost (for now) |
|---|---|---|---|
| **Do nothing without a decision** | — | 0 | That is what existed before this file. An undocumented gap is indistinguishable from an oversight, which is why this file exists instead. |
| **`clickhouse-backup`** (Altinity, MPL-2.0) | Sidecar/CLI that snapshots parts to S3 with a manifest and uploads incrementally | One more image to pin, an S3 credential, a `ClickHouseBackup` CRD or CronJob, and a restore path that must be rehearsed | The right answer **when** the data matters. It needs a staging cluster to prove a restore (see below), and a backup nobody has restored is a claim, not protection — the same reason we do not ship an untested restore script. |
| **Native `BACKUP`/`RESTORE` to a `Disk('backups', …)`** | ClickHouse's own incremental backup to a configured S3 disk | Requires editing the container's filesystem config (a ConfigMap) for the disk, plus credentials | Cheapest of the real options, but it still cannot be verified without a cluster, and it puts S3 credentials in a ClickHouse config file — a worse credential boundary than a dedicated backup pod. |
| **Volume snapshot of the PVC** | Storage-level | Depends on the provisioner | Rejected for the same reason as the Postgres one: base must not pin a provisioner, and snapshot support is not universal. Also crash-consistent, not logical. |

## Why "no scheduled backup" is the honest choice today

1. **An unrun backup is a false safety claim.** A manifest that says "ClickHouse is backed up" while no restore has
   ever completed is worse than a manifest that says "not backed up", because it stops anyone from asking. This lane
   has no cluster to rehearse a restore in (no apply, no partial runs — see the ledger's known limits), so the
   verified-backup item is genuinely blocked on an environment, not on effort.
2. **The loss is bounded and stated.** A lost ClickHouse volume costs analytics history since the last dump; the
   tenant-visible product is unaffected. That is a business decision about a derived dataset, and it belongs in
   writing with a trigger, which is what this file is.
3. **The alternative is a credential and a component nobody verifies.** Adding `clickhouse-backup` means a fourth
   S3 consumer, a pinned image, and a restore procedure that would be reviewed but never executed. The repo's rule is
   that a claim absent from the evidence is not claimed — so we either implement and rehearse it in staging, or we
   record the gap.

## What would reopen this

The two triggers below are both things a person can observe without new instrumentation:

- Analytics becomes billable, audited, or contractual (the trigger above), **or**
- A ClickHouse table becomes a source of truth for a tenant-visible surface rather than a derived read model.

(An earlier draft also listed "the store crosses a size where a rebuild is expensive". That trigger was removed: the
only size probe in the tree measures Postgres (`retention-check`), so nothing observes a ClickHouse size — a trigger
no observer can see is prose, not a control.)

When either happens, the implementation is: `clickhouse-backup` as a CronJob with its own restricted S3 credentials for
the `clickhouse/` prefix, a `RETENTION_DAYS` prune mirroring the Postgres and object-store Jobs, a `RESTORE.md`
section, and a staging restore rehearsal recorded as evidence. The manifest change is small; the rehearsal is the work.

## What is covered in the meantime

- **The schema** — every table and column is created by the versioned SQL in
  `packages/server/clickhouse/migrations` and applied by `clickhouse-migrate`; a rebuilt empty ClickHouse is
  structurally identical within seconds.
- **The decision itself** — this file, checked by the deploy validator.
