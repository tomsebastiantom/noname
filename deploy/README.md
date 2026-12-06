# `deploy/` — the production contract

The manifests are the source of truth for production; `docker-compose.yml` is the developer and OSS path
([RFC-DEPLOYMENT-TOPOLOGY](../docs/2026-10-24/RFC-DEPLOYMENT-TOPOLOGY.md) §2). Read this file to answer: *what runs,
with what limits, reachable from where, scaled by what, and how is the data recovered?*

Nothing here is applied to production by an agent: the procedure in §6 is the operator's, and the parts that need an
owner (a real bucket, its policy, a credential) are named as such.

## 1. Layout

```
deploy/
  base/                     environment-neutral shape; every object declares namespace: noname
    namespace.yaml
    infra/                  postgres, dragonfly (+cache), clickhouse, s3 (+ its PVC), vault/jaeger/nango, zitadel/keto
    app/                    api, worker, client, the eval ServiceAccount
    browser/                the Chromium pool
    jobs/                   migrate/clickhouse-migrate/s3-init/keto-migrate (in base);
                            identity + seed are deliberate acts, applied by hand (see the kustomization comment)
    network/                the policy tree — deny first, then one policy per workload per direction
    autoscaling.yaml        HPA for api, client, browser
    disruption.yaml         PDB for api, browser
    backup/                 the Postgres dump CronJob, its restore runbook, the ClickHouse decision
  overlays/local/           this laptop: local-path storage, NodePorts, Traefik ingress, dev credentials
  app/ client/ browser/     Containerfiles (one image per service)
```

| Object | Purpose | Where |
|---|---|---|
| `NetworkPolicy/allow-dns-egress` | DNS for every pod — the one namespace-wide *selector*, opening one port to kube-dns | `network/10-dns-egress.yaml` |
| `NetworkPolicy/default-deny-all` | Drops every packet in both directions; every allow below is a named exception | `network/00-default-deny.yaml` |
| `NetworkPolicy/netpol-*` | One per workload/pod set, per direction: who may reach it, what it may reach | `network/20…90` |
| `HorizontalPodAutoscaler/{api,client,browser}` | CPU-based replica count (see §3) | `autoscaling.yaml` |
| `PodDisruptionBudget/{api,browser}` | How many pods a *voluntary* disruption may take | `disruption.yaml` |
| `CronJob/postgres-backup` | Nightly `pg_dump` of every database + the roles, into object storage, 14-day retention | `backup/postgres-backup.yaml` |
| `CronJob/retention-check` | Weekly measurement that fails when a table crosses the retention trigger | `jobs/retention-check.yaml` |
| `PersistentVolumeClaim/s3-data` | Where s3rver actually stores objects (`/tmp/s3rver`), so a restart stops deleting replays | `infra/s3.yaml` |

## 2. Network model

Kubernetes NetworkPolicy is additive: there are no deny rules, so "nothing else is reachable" can only be expressed by
denying everything first and then naming each flow. That is the shape here, and it is why a new dependency is a
manifest change and not a surprise.

Ownership rule: **one policy per pod set per direction.** The *target* states who may call it (ingress), the
*source* states where it may go (egress), and a connection needs both — so removing either side of an edge fails
closed, and `scripts/check-deploy.mjs` asserts both sides for every required edge.

| From | To | Port | Why |
|---|---|---|---|
| ingress controller (`ingress-nginx` ns) | client | 80 | the SPA is public |
| ingress controller | api | 3000 | the edge Worker is outside the cluster; its origin is the same ingress (`edge → api` in RFC terms) |
| ingress controller | zitadel | 8080 | login UI + OIDC redirects are browser traffic |
| ingress controller | nango / jaeger | 3003,3009 / 16686 | connect UI; tracing UI where an environment exposes it |
| api, worker | postgres, dragonfly, dragonfly-cache, clickhouse, s3 | 5432, 6379, 6379, 9000/8123, 9000 | the data plane |
| api, worker | zitadel, keto | 8080, 4466/4467 | identity and permission checks |
| api, worker | vault, nango, jaeger | 8200, 3003, 4318 | client secrets, integrations, traces |
| api, worker | browser | 3000 | CDP: the API drives the pool |
| zitadel, keto, nango | postgres | 5432 | their own databases |
| nango | dragonfly, internet:443 | 6379, 443 | queue state; third-party OAuth providers (private ranges excluded) |
| each Job | only its dependency | — | migrate→postgres, clickhouse-migrate→clickhouse, keto-migrate→postgres, s3-init→s3, retention-check→postgres, seed→api+zitadel, identity→zitadel, postgres-backup→postgres+s3 |
| browser | internet 80/443 **minus** 10/8, 172.16/12, 192.168/16, 127/8, 169.254/16, 100.64/10 | 80,443 | tenant pages and CDNs only — the network-layer form of `S1.no_internal_egress` |

Explicitly **not** granted, and asserted as such: browser → postgres/api/s3/vault/keto/zitadel/clickhouse/redis,
client → api, and the ingress controller → postgres/s3/vault. Removing one of those assertions is how a
"temporary debugging rule" becomes permanent reachability.

Jobs are selected by the controller-assigned `batch.kubernetes.io/job-name` label (k8s ≥ 1.27), because a Job's pod
template is immutable after creation; CronJob pods have no stable job name, so their templates declare an `app` label
instead.

## 3. Scaling and disruption

| Workload | HPA | Why |
|---|---|---|
| api | 2–6, CPU 70% | stateless, and this Deployment does not consume queue jobs (`RUN_WORKERS=false`) |
| client | 2–4, CPU 70% | static nginx; replicas are independent connections |
| browser | 1–6, CPU 70% | one Chromium pool per replica; floor 1 is the warm CDP endpoint the RFC asks for |

Not scaled by an HPA, on purpose: postgres/clickhouse/dragonfly (single writer on a ReadWriteOnce volume — that is a
replication project, not autoscaling) and worker (its signal is queue depth; a CPU HPA on a polling consumer is the
classic "scales on busy, not on behind"). The worker's target is a KEDA `ScaledObject`, and **whoever adds it must
delete the corresponding HPA first** — two controllers writing one Deployment's `spec.replicas` fight.

PDBs use `maxUnavailable: 1`, not `minAvailable: 1`: with the HPA floor of 2 it keeps one pod serving, and it does not
make `kubectl drain` hang on a single-replica laptop cluster (`minAvailable: 1` there allows zero disruptions).

Replica counts live in the HPA only. A Deployment that also declares `spec.replicas` is rejected by the validator:
two owners for one field means the value flickers on every apply.

Prerequisite: `metrics-server`. Without it every HPA reports `<unknown>` and nothing scales — a cluster fact, not a
manifest bug.

## 4. Backups

`CronJob/postgres-backup` (02:15 UTC, `concurrencyPolicy: Forbid`) writes one timestamp prefix per run:

```
s3://<BACKUP_BUCKET>/<BACKUP_PREFIX>/<YYYYMMDDTHHMMSSZ>/{globals.sql, <db>.dump, DATABASES, STAMP}
```

`globals.sql` is `pg_dumpall --globals-only --no-role-passwords` (roles without credentials — a dump travels further
than a secret should); each `<db>.dump` is `pg_dump -Fc`, enumerated from `pg_database` so a new database is covered
the day it exists. Retention is enforced by the Job (`RETENTION_DAYS`, 14) rather than a bucket lifecycle rule: a
lifecycle policy is an owner action (EXT-02), and retention in a console setting is retention nobody can review.

Restore: [`base/backup/RESTORE.md`](base/backup/RESTORE.md). **A backup nobody has restored is a hypothesis** — the
first restore into a scratch database is part of accepting this Job.

ClickHouse is deliberately **not** backed up, with the decision, the alternatives and the trigger that reopens it
recorded in [`base/backup/DECISION-CLICKHOUSE.md`](base/backup/DECISION-CLICKHOUSE.md). The validator fails if neither
the decision nor a backup exists.

Not covered by the dump (recorded in RESTORE.md "What this does not restore"): the `zitadel-keys` PVC (the machine key
identity needs), the object store (in-cluster: the `s3-data` PVC; production: the real bucket), and point-in-time state
(the recovery point is the last dump).

## 5. Checks

```bash
node scripts/check-deploy.mjs               # exit 1 on any violation, prints rule: file: message
node scripts/check-deploy.mjs --report      # print the derived edges + counts
node --test scripts/check-deploy.test.mjs   # 30 cases: every rule is shown failing
```

The validator parses the manifests with a strict YAML-subset reader (it refuses constructs it does not implement
rather than guessing), derives the topology, and fails on: a missing/empty `podSelector`; a namespace-wide allow
(empty peer, `namespaceSelector` without `podSelector`, `0.0.0.0/0` with no `except`, rules on an empty
`podSelector`); a rule with no ports; a missing or double-owned policy; a missing/forbidden edge; a missing HPA/PDB or
one that would block every drain; a container without requests/limits; a missing probe; a missing backup or
ClickHouse decision; `s3` without its PVC; and a manifest that no kustomization applies.

## 6. Operator procedure

Everything here is safe to paste; none of it contains a credential. Steps marked **owner** need a human with
infrastructure authority.

```bash
# 0. Prerequisites (not in this repo)
#    owner: an enforcing CNI (Calico/Cilium) — otherwise NetworkPolicy objects are decorative (see §7)
#    owner: metrics-server, or the HPAs stay at <unknown>
#    owner: a private bucket named in BACKUP_BUCKET (base: noname-backups), no public read, no lifecycle rule needed

# 1. Validate without touching a cluster
node scripts/check-deploy.mjs
node --test scripts/check-deploy.test.mjs
kubectl kustomize deploy/overlays/local > /dev/null          # renders
kubectl apply --dry-run=client --validate=false -k deploy/base   # parses as API objects

# 2. One-time: Job pod templates changed (resources were added), and a Job template is immutable.
#    These Jobs are idempotent by construction (migrate: drizzle-kit migrate; s3-init: checks before creating),
#    so deleting them is safe and they are recreated by the apply below.
kubectl -n noname delete job keto-migrate s3-init --ignore-not-found

# 3. Apply (local). For another environment use its overlay; never apply base/ directly to this cluster —
#    its PVCs deliberately omit storageClassName, which a bound PVC cannot have removed.
kubectl apply -k deploy/overlays/local

# 4. Confirm the objects exist and the autoscalers can measure
kubectl -n noname get netpol,hpa,pdb,cronjob
kubectl -n noname get pvc s3-data                    # Bound
kubectl -n noname get hpa                            # TARGETS must not be <unknown>

# 5. Prove the isolation (only means something on an enforcing CNI)
kubectl -n noname exec deploy/browser -- bash -c 'timeout 3 bash -c "</dev/tcp/postgres/5432" && echo REACHABLE || echo BLOCKED'
#   expect BLOCKED
kubectl -n noname exec deploy/api -- bash -c 'timeout 3 bash -c "</dev/tcp/postgres/5432" && echo REACHABLE || echo BLOCKED'
#   expect REACHABLE

# 6. Prove the backup once, by hand
kubectl -n noname create job --from=cronjob/postgres-backup postgres-backup-now
kubectl -n noname wait --for=condition=complete job/postgres-backup-now --timeout=30m
kubectl -n noname logs job/postgres-backup-now -c upload | tail -1     # "backup complete: s3://…/<stamp>"
```

`deploy/base/jobs/identity.yaml` and `jobs/seed.yaml` stay out of the kustomization on purpose: they are deliberate
acts (they mint identity / write demo data), applied explicitly —
`node scripts/k8s.mjs identity --yes` and `node scripts/k8s.mjs seed`.

Parking a workload on a laptop: the HPA owns `spec.replicas`, so `kubectl scale` is reverted within seconds. Delete
the HPA first (`kubectl -n noname delete hpa api`), scale to 0, and re-apply when you want it back.

## 7. What a laptop cannot prove

| Property | Why not |
|---|---|
| **Policy enforcement** | Rancher Desktop's k3s runs flannel, which accepts NetworkPolicy and enforces nothing. `kubectl get netpol` showing the objects means the API accepted them, not that any packet was dropped. Calico/Cilium (or a staging cluster of the production class) is the only place §6 step 5 means something. |
| PDB behaviour | A PDB has no effect on a one-node cluster: there is nowhere to evict to. |
| HPA scaling | A single node cannot grow, so the HPA can only move pods, not capacity; and without metrics-server it cannot even measure. |
| IAM / pod identity | Vault's Kubernetes role binding, IRSA and instance profiles have no local equivalent. |
| Volume snapshots, multi-AZ failover, TLS termination at the ingress | Cluster/storage-class properties. |
| The nightly backup running *on schedule* | The CronJob only proves the schedule object exists; step 6 proves the dump works. |

## 8. Known limits of this deployment contract

- The Postgres backup is **logical and nightly**: the recovery point is the last successful dump, not a WAL position.
  `pgBackRest`/WAL archiving closes that gap and is the next step, not a hidden assumption.
- `zitadel-keys` (the machine key) and the object store are outside the dump; RESTORE.md says what that costs.
- The client image proxies `/api` to `http://edge:8787`, and there is no `edge` Service in the cluster (the edge is a
  Cloudflare Worker). The in-cluster client therefore serves static assets only; API traffic in production goes
  browser → edge → ingress → api. Recorded as an out-of-scope finding for the edge/client owner, not fixed here.
- Blue/green (RFC §5b) is not expressed in these manifests; it needs two stacks and a selector Service.
- No `ResourceQuota`/`LimitRange`: a quota is a capacity number per environment, and a fake one in base would block the
  first environment that needs more. Per-container requests/limits are enforced by the validator instead.
