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
    disruption.yaml         PDB for api, client, browser
    backup/                 Postgres dump + object-store mirror CronJobs, the restore runbook,
                            and the two recorded decisions (ClickHouse, object store)
  overlays/local/           this laptop: local-path storage, NodePorts, Traefik ingress, dev credentials
  overlays/prod/            the production contract: R2 endpoint pin, no loopback sidecars, fsGroup, the warm pool
                            (warm-pool.yaml — the KEDA ScaledObject, and the HPA it replaces in the render)
  app/ client/ browser/     Containerfiles (one image per service); client/nginx.conf is static-file only
```

| Object | Purpose | Where |
|---|---|---|
| `NetworkPolicy/allow-dns-egress` | DNS for every pod — the one namespace-wide *selector*, opening one port to kube-dns | `network/10-dns-egress.yaml` |
| `NetworkPolicy/default-deny-all` | Drops every packet in both directions; every allow below is a named exception | `network/00-default-deny.yaml` |
| `NetworkPolicy/netpol-*` | One per workload/pod set, per direction: who may reach it, what it may reach | `network/20…90` |
| `HorizontalPodAutoscaler/{api,client,browser}` | CPU-based replica count (see §3). `browser` is the no-KEDA fallback | `autoscaling.yaml` |
| `ScaledObject/browser` | The warm pool: KEDA on eval-queue depth, floor 1, ceiling 6 (see §3) | `overlays/prod/warm-pool.yaml` |
| `PodDisruptionBudget/{api,client,browser}` | How many pods a *voluntary* disruption may take; the browser's is the warm pool's second half | `disruption.yaml` |
| `CronJob/postgres-backup` | Nightly `pg_dump` of every database + the roles, into object storage, 14-day retention | `backup/postgres-backup.yaml` |
| `CronJob/s3-mirror` | Nightly copy of the asset/replay buckets into the backup bucket, same 14-day window | `backup/s3-mirror.yaml` |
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
| KEDA operator (`keda` namespace) | dragonfly | 6379 | the warm pool's scaler polls the eval queue's waiting list — the one foreign principal allowed to reach a data service, and only that port (see §3) |
| nango | dragonfly, internet:443 | 6379, 443 | queue state; third-party OAuth providers (private ranges excluded) |
| each Job | only its dependency | — | migrate→postgres, clickhouse-migrate→clickhouse, keto-migrate→postgres, s3-init→s3, retention-check→postgres, seed→api+zitadel, identity→zitadel, postgres-backup→postgres+s3 |
| api, worker | **internet on 443/80, minus** 10/8, 172.16/12, 192.168/16, 127/8, 169.254/16, 100.64/10 | 443, 80 | R2 assets, email (Brevo/Postmark/Resend), customer webhooks, AI providers, the edge's slug cache |
| browser | same exclusion list | 80, 443 | tenant pages and CDNs only — the network-layer form of `S1.no_internal_egress` |
| nango, `postgres-backup`, `s3-mirror` | same exclusion list | 443 | OAuth providers; the backup/mirror destination (R2 in production) |

**The API is an intentional egress point**, and the internet rules say so: without them the platform is a static file
server with a login page — R2 uploads, transactional email, webhooks and AI calls all leave the cluster. What keeps
that from being a hole is the `except` list, identical on every one of those rules: pod and service CIDRs are inside
`10/8`, VPC ranges inside `10/8`/`172.16/12`, the metadata endpoint is `169.254/16` — so an internet rule cannot be
used to reach anything inside the cluster or the cloud account. A compromised API can reach the open internet and no
more; Postgres, Vault and the credential endpoint stay behind the explicit `podSelector` rules. The validator requires
all six exclusions on every `0.0.0.0/0` rule and treats a *private* `ipBlock` on the browser as a forbidden edge,
because `ipBlock: 10.43.0.0/16` would re-open everything without naming a Service.

Explicitly **not** granted, and asserted as such: browser → postgres/api/s3/vault/keto/zitadel/clickhouse/redis,
client → api, the ingress controller → postgres/s3/vault, and the KEDA operator → anything other than
`dragonfly:6379` (the API first — a scaler that can reach the app is a reachability path for a controller with
cluster-wide RBAC). Removing one of those assertions is how a "temporary debugging rule" becomes permanent
reachability.

Jobs are selected by the controller-assigned `batch.kubernetes.io/job-name` label (k8s ≥ 1.27), because a Job's pod
template is immutable after creation; CronJob pods have no stable job name, so their templates declare an `app` label
instead.

## 3. Scaling and disruption

| Workload | Scaler | Why |
|---|---|---|
| api | HPA 2–6, CPU 70% | stateless, and this Deployment does not consume queue jobs (`RUN_WORKERS=false`) |
| client | HPA 2–4, CPU 70% | static nginx; replicas are independent connections |
| browser | **KEDA `ScaledObject` 1–6 on the eval queue** (production); HPA 1–6, CPU 70% (no-KEDA fallback) | one Chromium pool per replica; floor 1 is the warm CDP endpoint the RFC asks for. The pool's signal is the eval backlog, not CPU: a warm idle Chromium is ~0 % CPU and queued eval runs are invisible until a render saturates a core. The 1–6 range bounds **warm-ahead capacity**, not concurrency: busy browsers = `worker` replicas × `EVAL_WORKER_CONCURRENCY` (1 × 1 today, both from `noname-env`), so six warm pods at a full backlog is a bet on the consumer growing. Production therefore scales a `ScaledObject` on `bull:{eval-runs}:wait`; a cluster without KEDA keeps the CPU HPA. The two never run together — see below. |

The warm pool (E3/V4) is `Deployment/browser` + `ScaledObject/browser` + `PodDisruptionBudget/browser`, decided and
documented in [`docs/2026-12-08/DECISION-WARM-POOL.md`](../docs/2026-12-08/DECISION-WARM-POOL.md):

- **Warm floor 1, ceiling 6.** `minReplicaCount: 1` is the latency decision: a cold Chromium pod takes ~30 s to be
  useful (the Deployment's own startup probe allows up to 60 s), so the first eval after a bundle pointer move must find
  a warm endpoint. **Scale-to-zero is deliberately not configured** (`minReplicaCount: 0`/`idleReplicaCount` would buy
  the cold start V4 exists to remove); the idle pool is the floor.
- **Idle behaviour** is the HPA scale-down window KEDA applies (`stabilizationWindowSeconds: 600`, one pod per 120 s) —
  not `cooldownPeriod`, which only governs the last-active→0 transition this pool never takes. The fallback HPA uses the
  same window.
- **Trigger:** the queue instance (`dragonfly:6379`, `REDIS_URL`), not the evictable cache, reading
  `bull:{eval-runs}:wait` (`BULLMQ_QUEUES.EVAL`). If the queue is renamed in code the validator fails, so the scaler
  cannot silently watch a list nothing writes.
- **One autoscaler per Deployment, per rendered environment.** Base carries the CPU HPA; `overlays/prod` adds the
  `ScaledObject` *and* deletes `HPA/browser` with `$patch: delete`. The validator rejects the pair
  (`autoscaler-double-owner`), and `kubectl apply -k` does **not** prune a live HPA — see §6 step 3b.
- **PDB:** `maxUnavailable: 1`, not `minAvailable: 1`. With a floor of 2 it keeps one pod serving; on a single-replica
  laptop cluster `minAvailable: 1` allows *zero* disruptions, which is the "my node will not drain" incident. What a PDB
  cannot do is promise a serving pod at a floor of 1 — so the browser's budget stops a drain from taking the whole pool
  at once and nothing more (its floor is 1 by design, the warm CDP endpoint). api, client and browser have budgets;
  `worker` and the single-writer data services do not, because a budget there would be prose.
- **Prerequisites:** KEDA for the production path (§6 step 0b), `metrics-server` for the HPA fallback. Without KEDA the
  prod overlay fails loudly at the API server (`no matches for kind ScaledObject`); the local overlay does not reference
  the object at all, so a laptop needs neither.
- **Consumer prerequisite:** the worker reaches the pool through `EVAL_CDP_ENDPOINT` (from `secretRef: noname-env`;
  `packages/server/src/domains/eval/job.ts:101`), and `docs/2026-10-31/K8S-MIGRATION-STATUS.md` step 15 still lists that
  wiring as **pending**. Unset means no browser observer and the tier-2 checks report `skip`/unverified
  (`packages/eval/src/checks/browser.ts`), so the pool would be sized but unused — visible in the result, not silently
  green. Supplying the value is an environment/Secret action, not a manifest one.
- **Capacity vs concurrency:** busy browsers = `worker` replicas × `EVAL_WORKER_CONCURRENCY`. Today that is 1 × 1
  (`deploy/base/app/api.yaml` worker `replicas: 1`; `domains/eval/worker.ts:38` defaults concurrency to 1; both numbers
  come from `noname-env`, not from this tree), so a full backlog pins six warm Chromium pods (2 GiB + 2 GiB `/dev/shm`
  each) while at most one can drive a page. The 1–6 range is warm-ahead capacity bought against the consumer growing;
  when it grows, scale the **worker** on the same list and keep this pool at floor + 1 (that second target needs its own
  PDB — the validator requires one for any `ScaledObject`).

Not scaled by an HPA, on purpose: postgres/clickhouse/dragonfly (single writer on a ReadWriteOnce volume — that is a
replication project, not autoscaling) and worker (its signal is queue depth; a CPU HPA on a polling consumer is the
classic "scales on busy, not on behind"). The worker's target is a KEDA `ScaledObject`, and **whoever adds it must
delete the corresponding HPA first** — two controllers writing one Deployment's `spec.replicas` fight. The browser pool
is the worked example: the ScaledObject and the delete patch are the same overlay.

Replica counts live in the autoscaler for every workload one owns. A Deployment **whose replicas an autoscaler owns**
must not also declare `spec.replicas` — two owners for one field means the value flickers on every apply, and the
validator rejects it (`hpa-replicas-owned` / `scaledobject-replicas-owned`). `worker` declares `replicas: 1`
legitimately: it has no autoscaler.

Prerequisite for the fallback: `metrics-server`. Without it every HPA reports `<unknown>` and nothing scales — a cluster
fact, not a manifest bug. KEDA installs its own metrics adapter, so the ScaledObject path does not need
`metrics-server` to scale.

## 4. Backups

`CronJob/postgres-backup` (02:15 UTC, `concurrencyPolicy: Forbid`) writes one timestamp prefix per run:

```
s3://<BACKUP_BUCKET>/<BACKUP_PREFIX>/<YYYYMMDDTHHMMSSZ>/{globals.sql, <db>.dump, DATABASES}
```

The timestamp prefix is the identifier; there is no separate marker object.

`globals.sql` is `pg_dumpall --globals-only --no-role-passwords` (roles without credentials — a dump travels further
than a secret should); each `<db>.dump` is `pg_dump -Fc`, enumerated from `pg_database` so a new database is covered
the day it exists. Retention is enforced by the Job (`RETENTION_DAYS`, 14) rather than a bucket lifecycle rule: a
lifecycle policy is an owner action (EXT-02), and retention in a console setting is retention nobody can review.

Restore: [`base/backup/RESTORE.md`](base/backup/RESTORE.md). **A backup nobody has restored is a hypothesis** — the
first restore into a scratch database is part of accepting this Job.

`CronJob/s3-mirror` (02:45 UTC) copies the asset and replay buckets into
`s3://<BACKUP_BUCKET>/objects/<stamp>/<bucket>/`, same window. Assets and replay chunks are the one class of data that
cannot be re-derived from any row, so this is the difference between "a row points at a missing object" and a
recoverable incident — **and it is bounded**: source and mirror live on the same object store, so it protects against a
deleted bucket or prefix, not a lost volume. Production durability is R2 versioning plus replication, an owner action
(EXT-02) named in [`base/backup/DECISION-OBJECT-STORE.md`](base/backup/DECISION-OBJECT-STORE.md).

ClickHouse is deliberately **not** backed up, with the decision, the alternatives and the trigger that reopens it
recorded in [`base/backup/DECISION-CLICKHOUSE.md`](base/backup/DECISION-CLICKHOUSE.md). The validator fails if neither
the decision nor a backup exists, and it rejects a `clickhouse-backup` CronJob that does not invoke a real tool and
name a destination — the object's name is not evidence.

Not covered by the dump (recorded in RESTORE.md "What this does not restore"): the `zitadel-keys` PVC (the machine key
identity needs), the object store (mirror-assisted, see above; the volume itself is not), and point-in-time state (the
recovery point is the last dump). **Backup failures are unmonitored**: there is no Prometheus rule or alerting in this
tree, so a failed Job is visible only to someone who runs `kubectl get jobs` (`failedJobsHistoryLimit: 5` keeps the
evidence). Wiring an alert is part of the observability work, not of this contract.

## 5. Checks

```bash
node scripts/check-deploy.mjs               # exit 1 on any violation, prints rule: file: message
node scripts/check-deploy.mjs --report      # print the derived edges + counts
node --test scripts/check-deploy.test.mjs   # 75 cases; the main rules are each shown failing
```

The validator is **offline**: it parses the manifests and never contacts a cluster. That is deliberate for the warm
pool — a `ScaledObject` is checked for its floor, trigger, PDB, reach and ownership without requiring the KEDA CRD to
exist in any cluster, so the gate runs on a laptop with no KEDA and in CI with no API server.

The validator parses the manifests with a strict YAML-subset reader (it refuses constructs it does not implement
rather than guessing), derives the topology, and fails on: a missing/empty `podSelector`; a namespace-wide allow
(empty peer, `namespaceSelector` without `podSelector`, `0.0.0.0/0` with an incomplete `except`, rules on an empty
`podSelector`); a rule with no ports; a missing or double-owned policy; a missing/forbidden edge **including an
`ipBlock` that admits a private address and an internet rule missing any of the six exclusions**; a missing HPA/PDB or
one that would block every drain; a container without requests/limits; a missing or dishonest probe; a
missing/undocumented backup; a prune that scrapes `aws s3 ls` or has no self-check; an nginx `proxy_pass` to a Service
that does not exist; a Postgres connection budget that does not add up; `s3` without its PVC, its digest or its
security context; a production overlay that lost the R2 pin; a restore runbook whose role-password step uses
`psql -c` with a psql variable (it cannot interpolate — the step that only runs when everything is already broken);
**the warm pool** — no `ScaledObject`, a warm floor of 0 or an `idleReplicaCount`, no idle scale-down window, a trigger
on the wrong list/queue instance, an eval-queue source whose literal cannot be read (`scaledobject-queue-source`), a
renamed eval queue, a literal Redis credential, a target without requests/limits or a `spec.replicas`, a missing PDB, a
`ScaledObject` and an HPA on the same Deployment (or a deletion patch naming the wrong apiVersion), no operator→queue
ingress peer, any *other* `keda` peer written in either selector form (`matchLabels` or `matchExpressions`; the API
first), or a queue door that outlives the scaler; a UTF-8 BOM on any `deploy/` manifest
or on a script this lane owns (`scripts/*.mjs`, which the scan includes because the rule exists for `node --check`
rejecting a BOM before `#!`, and because a YAML comment after a BOM stops being a comment); and a manifest that no
kustomization applies.

The test cases that are *not* shown failing are the ones whose failure mode is a cluster behaviour (whether a CNI
enforces, whether a drain proceeds); those are in §7 instead of pretending to be unit-tested.

## 6. Operator procedure

Everything here is safe to paste; none of it contains a credential. Steps marked **owner** need a human with
infrastructure authority.

```bash
# 0. Prerequisites (not in this repo)
#    owner: an enforcing CNI (Calico/Cilium) — otherwise NetworkPolicy objects are decorative (see §7)
#    owner: metrics-server, or the HPAs stay at <unknown>
#    owner: a private bucket named in BACKUP_BUCKET (base: noname-backups), no public read, no lifecycle rule needed

# 0b. Production only — the warm pool's scaler. `ScaledObject/browser` is a custom resource: without KEDA the prod
#     overlay fails at the API server with "no matches for kind ScaledObject" (loud, on purpose). Installing the
#     operator is an owner action; this lane did not install it and did not touch a cluster.
#     Alternative without KEDA: keep the base CPU HPA — i.e. do NOT apply deploy/overlays/prod. The laptop overlay is
#     already that path and needs nothing.
#     owner:
helm repo add kedacore https://kedacore.github.io/charts
helm repo update
helm install keda kedacore/keda --namespace keda --create-namespace --version 2.17.2
#      2.17.2 is the release whose ScaledObject fields these manifests were written against (minReplicaCount,
#      advanced.horizontalPodAutoscalerConfig.behavior, the redis list scaler) — bump it deliberately, the way an
#      image digest is bumped. The chart creates the CRDs (scaledobjects.keda.sh, triggerauthentications.keda.sh),
#      the operator Deployment and metrics adapter in `keda`, and the operator's ClusterRole/ClusterRoleBindings.
#      Nothing in this repo grants KEDA RBAC: the chart's operator is the only principal. `netpol-dragonfly` selects
#      the namespace `keda` and the pod label app.kubernetes.io/name=keda-operator — install it elsewhere and you
#      must update that peer and the validator together.

# 1. Validate without touching a cluster
node scripts/check-deploy.mjs
node --test scripts/check-deploy.test.mjs
kubectl kustomize deploy/overlays/local > /dev/null          # renders (no KEDA needed)
kubectl kustomize deploy/overlays/prod > /dev/null           # renders the ScaledObject without a cluster or CRD
kubectl apply --dry-run=client --validate=false -k deploy/base   # parses as API objects

# 2. One-time on an existing cluster: Job pod templates changed (resources were added), and a Job template is
#    immutable. These Jobs are idempotent by construction (migrate: drizzle-kit migrate; s3-init: checks before
#    creating), so deleting them is safe and they are recreated by the apply below.
kubectl -n noname delete job keto-migrate s3-init --ignore-not-found

# 2b. One-time on a cluster where `s3` already exists: the first rollout of the PVC *discards* the pod's writable
#     layer, which is where every object lives today (uploads, catalogue bundles, replay chunks). Export it first.
#     Skipping this is a deliberate loss of those objects — see deploy/base/infra/s3.yaml's header.
POD=$(kubectl -n noname get pod -l app=s3 -o jsonpath='{.items[0].metadata.name}')
mkdir -p ./s3-export-before-pvc
kubectl -n noname exec "$POD" -- tar -cf - -C /tmp/s3rver . | tar -xf - -C ./s3-export-before-pvc/
ls -R ./s3-export-before-pvc | head

# 3. Apply. Autoscalers first: `kubectl apply` sorts unknown kinds (HPAs) *after* Deployments, so a single apply
#    creates the Deployments at the default replica count and lets the HPA pull them up afterwards. Applying the
#    autoscalers first removes that transient on a fresh cluster (an HPA may exist before its target).
#    For another environment use its overlay; never apply base/ directly to this cluster — its PVCs deliberately
#    omit storageClassName, which a bound PVC cannot have removed.
kubectl apply -f deploy/base/autoscaling.yaml
kubectl apply -k deploy/overlays/local

# 3b. An environment that runs the production overlay (KEDA installed at step 0b): the render deletes HPA/browser
#     because the ScaledObject replaces it — but `kubectl apply -k` does not prune an object that left the render,
#     so a cluster that ever applied base/ or the local overlay still has it. Two controllers on one Deployment's
#     replica count fight; delete the HPA once, then apply. (Replace R2_ACCOUNT_ID in the overlay first.)
kubectl -n noname delete hpa browser --ignore-not-found
kubectl apply -k deploy/overlays/prod

# 4. Confirm the objects exist and the autoscalers can measure
kubectl -n noname get netpol,hpa,pdb,cronjob
kubectl -n noname get scaledobject                    # KEDA environments: READY must be True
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
| KEDA scaling decisions | The ScaledObject needs the operator, a cluster and a real eval backlog. Nothing on a laptop reproduces the queue-depth decision, so the manifests are validated offline (`kubectl kustomize`, the validator) and the scaling itself is a production-class observation. |
| IAM / pod identity | Vault's Kubernetes role binding, IRSA and instance profiles have no local equivalent. |
| Volume snapshots, multi-AZ failover, TLS termination at the ingress | Cluster/storage-class properties. |
| The nightly backup running *on schedule* | The CronJob only proves the schedule object exists; step 6 proves the dump works. |

## 8. Known limits of this deployment contract

- The Postgres backup is **logical and nightly**: the recovery point is the last successful dump, not a WAL position.
  `pgBackRest`/WAL archiving closes that gap and is the next step, not a hidden assumption.
- `zitadel-keys` (the machine key) is outside the dump; the object store has a mirror but not a second location.
  RESTORE.md and `DECISION-OBJECT-STORE.md` say what each costs.
- **The client image is static files only.** It used to proxy `/api` to `http://edge:8787`, a Service that does not
  exist (the edge is a Cloudflare Worker), so nginx exited at config load and the container crash-looped — the probes
  and the HPA were moot. `/api` is routed by the edge and then the ingress; the nginx rule in the validator keeps a
  hard-coded upstream from coming back.
- The `localhost-proxy` socat sidecar in api/worker is a laptop workaround for `ZITADEL_ISSUER=http://localhost:8080`;
  `overlays/prod` deletes it. Base keeps it because identity is re-issued per environment, and the sidecar is also why
  the worker can reach Zitadel (its `init:zitadel`-adjacent paths).
- Blue/green (RFC §5b) is not expressed in these manifests; it needs two stacks and a selector Service.
- No `ResourceQuota`/`LimitRange`: a quota is a capacity number per environment, and a fake one in base would block the
  first environment that needs more. Per-container requests/limits are enforced by the validator instead.
- **The warm pool's scaler is a production-only object, and it does not scale to zero.** Base keeps the CPU HPA (the
  no-KEDA fallback), so a laptop exercises the fallback path, not the `ScaledObject`; and `minReplicaCount: 1` means the
  pool never reaches 0 — that is the V4 decision (a cold Chromium start is the latency being removed), not an
  oversight. Revisiting scale-to-zero needs a measured warm-up budget, not a config change.
- **KEDA is a cluster prerequisite this repo does not ship.** The CRDs, operator and its RBAC are installed by the
  operator (§6 step 0b); the manifests bound the operator's *network reach*, not its cluster-wide RBAC. A future
  staging/prod split must carry the same prerequisite in its own runbook.
- **The warm pool's ceiling is capacity, not concurrency, and its consumer is not wired yet** (§3): six warm browsers
  against one busy browser today, and `EVAL_CDP_ENDPOINT` (a `noname-env` value, tracker step 15 pending) is what makes
  the worker use the pool at all. Neither is a manifest gap — one is a sizing bet on the consumer, the other an
  environment value — but neither may be read as "the pool is fully exercised".
