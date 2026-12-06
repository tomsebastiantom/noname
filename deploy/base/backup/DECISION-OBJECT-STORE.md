# Decision — how the object store survives, and what is left to the owner

```
decision: in-cluster-mirror-plus-r2-versioning
status: accepted
date: 2026-12-05
owner: deploy-topology (E4, round 2)
review-trigger: an asset or replay is lost in a real environment, or R2 versioning/replication is not enabled before the first production cutover
```

`scripts/check-deploy.mjs` requires **either** a `CronJob` that mirrors the object store **or** this file with the
fields above — mirroring the ClickHouse precedent. Deleting this file without adding a mirror fails the deploy gate.

## The data, and why it is different from Postgres

The object store holds uploaded assets, tenant catalogue bundles and session-replay chunks. The Postgres rows that
reference them are the *index*; the bytes are the record, and they exist exactly once. Nothing in the application can
re-derive a tenant's upload from a database row, which is why "the assets are in R2" is not a backup strategy — it is
a durability claim about one bucket in one account.

The replay finding (`docs/2026-12-05/SESSION-REPLAY-PLAYBACK-FINDINGS.md`, P0.1) is what the failure looks like from
the user's side: ClickHouse still lists the session, the chunk is gone, and the admin plays an empty recording.

## What is implemented here

`CronJob/s3-mirror` (02:45 UTC, `concurrencyPolicy: Forbid`) copies `noname-assets` and `noname-assets-public` into
`s3://<BACKUP_BUCKET>/objects/<stamp>/<bucket>/` with the same 14-day retention as the Postgres dump, and fails loudly
when it mirrored nothing or pruned less than it selected.

**It protects against object-level mistakes only.** Both the source and the mirror are served by the same
`Deployment/s3`, so they share `PVC/s3-data`: deleting a bucket or a prefix is recoverable for 14 days, losing the
PVC is not. That limitation is written in the CronJob's header too, because a mirror that over-claims is worse than no
mirror.

## What is deliberately left to the environment owner (EXT-02)

For a real environment the store is Cloudflare R2 (or S3), and durability there is a **bucket-level** property, not a
pod-level one:

| Control | What it buys | Command (owner) |
|---|---|---|
| **Object versioning** | Recovers an overwritten or deleted object without a copy window; the cheapest real protection | `aws s3api put-bucket-versioning --bucket <bucket> --versioning-configuration Status=Enabled` |
| **Lifecycle on noncurrent versions** | Bounds the cost of versioning (keep 14 noncurrent versions, then expire) | `aws s3api put-bucket-lifecycle-configuration --bucket <bucket> --lifecycle-configuration file://lifecycle.json` |
| **Replication to a second bucket/account** | Survives losing the bucket itself (region/account compromise) | `aws s3api put-bucket-replication --bucket <bucket> --replication-configuration file://replication.json` |

None of these may be applied by an agent: a bucket policy or replication config is a production credential/security
change. They are named here so the cutover checklist has them, and recorded as the review trigger above.

`deploy/overlays/prod/` pins the R2 endpoint the backup and mirror Jobs write to (`S3_ENDPOINT`), so the destination is
a named host rather than "whatever the env happens to say".

## Options considered

| Option | Cost | Why not (now) |
|---|---|---|
| Nothing, rely on R2 durability | 0 | Durability is not backup: an accidental delete or an overwritten key is replicated instantly at R2's own redundancy level. This is the gap that produced the replay finding. |
| `rclone sync` to another provider | a second credential and a second vendor | A real second location is the strongest option, and the right one once assets are contractual. It needs credentials this lane must not create (EXT-02) and a restore rehearsal. |
| Mirror the PVC with `VolumeSnapshot` | provisioner-dependent | Base must not pin a storage class; snapshot support is not universal; and a snapshot of the s3rver volume is crash-consistent rather than object-consistent. |
| **Nightly in-cluster mirror (implemented) + R2 versioning/replication as the owner's control** | one Job, no new credential | Chosen: it closes the accidental-deletion case everywhere, and names the control that closes the lost-bucket case instead of pretending a pod-level copy does. |

## The trigger that reopens this

- An asset or a replay is lost in a real environment (any cause), **or**
- the first production cutover happens before versioning and replication are enabled — in which case the cutover is
  blocked on the owner action above, not on this lane.
