# Deployment hardening — default-deny network, autoscaling, disruption budgets, backups

> **Status:** **Accepted** (lane L18 / E4)
> **Date:** 2026-12-05 (America/New_York)
> **Owner:** `deploy/` (lane L18). Operator runbook: [`deploy/README.md`](../../deploy/README.md).
> **Backlog:** `RFC-BACKLOG-VERIFIED` row **E4** (`PARTIAL` → implemented)
> **RFC:** [`RFC-DEPLOYMENT-TOPOLOGY`](../2026-10-24/RFC-DEPLOYMENT-TOPOLOGY.md) §2, §4, §5 (preconditions 4–6), §5b
> **Related:** [`SESSION-REPLAY-PLAYBACK-FINDINGS`](./SESSION-REPLAY-PLAYBACK-FINDINGS.md) (P0.1 R1 — the `s3` PVC)

---

## 1. Problem, in the words of the artefact

`deploy/` described *what runs* (Deployments, Services, PVCs) and said almost nothing about *what is reachable from
where*, *what happens under load*, *what happens when a node drains*, or *how the data comes back*. A reviewer could
not answer the RFC §10 question — "what runs in production, with what limits, reachable from where, scaled by what?" —
without reading the code and guessing.

Measured on the base branch before this change: **0 NetworkPolicies, 0 HPAs, 0 PDBs, 0 backup CronJobs**, and five
containers with no requests/limits at all (`migrate`, `clickhouse-migrate`, `s3-init`, `keto-migrate`,
`retention-check`). Two manifests existed but were not applied by any kustomization (`app/serviceaccount.yaml`,
`jobs/retention-check.yaml`), and the `s3` Deployment had no volume — so every restart deleted every recorded replay
chunk while ClickHouse kept the session rows (the P0.1 split brain).

The mechanism behind the last one: s3rver writes to a **hard-coded `/tmp/s3rver`** (read from the running pod's
`server.js`, not assumed) and the manifest mounted nothing there, so the container's writable layer *was* the object
store. It existed because compose has no volumes for `s3` either, and the cluster port copied the compose shape.

## 2. Decisions

Each decision lists the alternatives that were real, and the OSS precedent that made one of them the default.

### D1 — Deny first, then name every flow (one policy per workload per direction)

| Option | Why not |
|---|---|
| Allow-list on top of an open namespace | NetworkPolicy is additive: there are no deny rules, so this records only the flows someone remembered to close, and every new workload inherits reachability nobody chose. |
| One big policy per tier (app, data, identity) | Reads well, reviews badly: "the data tier accepts the app tier" is not a statement about Postgres; it silently grants a new data service to a new app service. |
| **One policy per pod set per direction, target owns ingress, source owns egress** | **Chosen.** A connection needs both sides, so a missing rule fails closed; removing either side of an edge is caught by the validator; and the question "what may this pod reach?" is answered by one file. |

**Precedent.** Kubernetes' own "default-deny-all" example, Calico's default-deny profile, Cilium's
`policy-enforcement: default`, Istio's `REGISTRY_ONLY` — the industry shape for policy is deny-by-default and explicit
allows. The *ownership* half follows the same reasoning as Kubernetes' own split between a Service's selector and its
endpoints: state each fact where it is authoritative, not twice.

### D2 — The browser's egress is "the internet minus every private range"

| Option | Why not |
|---|---|
| Deny the browser all egress | Breaks the product: eval tier 2 renders arbitrary tenant pages. |
| An FQDN allowlist | Tenant origins are arbitrary and dynamic; FQDN policy is a Cilium feature, not a NetworkPolicy one, and would make the manifests depend on one CNI. |
| `0.0.0.0/0`, open | The browser executes untrusted content; that is the whole reason a cluster exists (RFC §2). |
| **`0.0.0.0/0` except 10/8, 172.16/12, 192.168/16, 127/8, 169.254/16, 100.64/10, on 80/443** | **Chosen.** A page aimed at Postgres, Redis, Vault, the API or the cloud metadata endpoint is dropped even if the app-level SSRF guard (`S1.no_internal_egress`) is bypassed — defence in depth with a different mechanism. |

IPv6 needs no rule: an `ipBlock` only ever *allows*, so with default-deny in place every destination without a
matching rule — all of IPv6 here — is already dropped.

### D3 — HPAs only where replication is honest; PDBs shaped to degrade

HPAs: `api` 2–6, `client` 2–4, `browser` 1–6, CPU at 70 % utilization. Not autoscaled: postgres/clickhouse/dragonfly
(single writer on a ReadWriteOnce volume — a replication project, not an HPA) and `worker` (the RFC's target is
queue-depth scaling; a CPU HPA on a polling consumer scales on *busy*, not on *behind*). The replica count is owned by
the HPA alone — a Deployment that also declares `spec.replicas` is a second owner and is rejected by the validator.

PDBs: **`maxUnavailable: 1`**, not `minAvailable: 1`. With the production floor of 2 it keeps one pod serving; on a
single-replica laptop cluster `minAvailable: 1` allows *zero* disruptions, which is the "my node will not drain"
incident. Upstream treats both forms as valid; this one degrades with the replica count.

**Precedent.** Kubernetes HPA guidance (utilization targets require `requests`), the well-documented anti-pattern of
CPU-scaling queue consumers (KEDA exists for exactly this), and the PDB guidance that a budget must be satisfiable by
the replica floor.

### D4 — Backups: `pg_dump` per database + global roles, retention in the Job

| Option | Why not |
|---|---|
| Volume snapshot | Depends on the provisioner; base deliberately pins no storage class, and snapshot support is not universal. Crash-consistent, not logical — and not portable across Postgres majors. |
| `pgBackRest` / WAL archiving | The right eventual answer (point-in-time recovery), and a much bigger surface: an archive command, a repository, a spool directory and a restore rehearsal. Recorded as the next step, not smuggled in half-built. |
| Velero (cluster-wide DR) | Backs up *Kubernetes objects and volumes*, not database consistency. Velero's own documentation recommends logical database dumps for databases; this is that dump. |
| **Two-container Job: `pg_dump`/`pg_dumpall` into an emptyDir (initContainer), upload + prune (container)** | **Chosen.** Init containers complete before containers start, so there is no shared-volume race and no "did the dump finish before the copy?" question; the retention rule lives in git instead of a console setting (a lifecycle policy is an owner action, EXT-02). |

`globals.sql` uses `--no-role-passwords`: roles and ownership are needed for a restore, role *credentials* are not —
a dump travels further than a secret should. Databases are enumerated from `pg_database`, so a new domain database is
covered the day it exists.

### D5 — ClickHouse: no scheduled backup, recorded with a trigger

Analytics is a derived sink (its own manifest says "never gates boot"), the schema is reproducible from versioned SQL
via the `clickhouse-migrate` Job, and no tenant-visible or billing decision depends on a ClickHouse row. The
alternatives (`clickhouse-backup`, native `BACKUP TO Disk`, PVC snapshots) all need a **rehearsed restore** to be worth
anything, and this lane has no cluster to rehearse in. An unrun backup is a false safety claim; the recorded decision
with a trigger is the honest artefact ([`deploy/base/backup/DECISION-CLICKHOUSE.md`](../../deploy/base/backup/DECISION-CLICKHOUSE.md)).
The validator fails if neither the backup nor the decision exists.

### D6 — Persist what the replay investigation found ephemeral

`Deployment/s3` now mounts `PVC/s3-data` at the image's own `/tmp/s3rver` and uses `strategy: Recreate` (two s3rver
processes on one ReadWriteOnce directory corrupt it). The image runs as uid 1000, and a fresh volume is `root:root`, so
an init container chowns it once: `fsGroup` is not applied on local-path (hostPath bind mounts), so the chown is the
portable form. Root for that one init container is the price of a durable store on every provisioner.

### D7 — Drift fixed in the same change (they were found by the new validator)

- `app/serviceaccount.yaml` was never applied by any kustomization while `api`/`worker` require `noname-eval`: a fresh
  cluster would have applied the Deployments and been unable to create a single pod (the error lives in ReplicaSet
  events, not in `kubectl apply`). Now listed.
- `jobs/retention-check.yaml` was never applied either — a recurring check that nobody applies is not a guard. It is
  convergent state (a CronJob), unlike `identity`/`seed` (deliberate acts, still applied by hand).

## 3. What changed

`deploy/base/network/` (24 policies: deny-all, DNS, then per workload/job — 11 new files) · `deploy/base/autoscaling.yaml`
(3 HPAs) · `deploy/base/disruption.yaml` (2 PDBs) · `deploy/base/backup/` (CronJob + `RESTORE.md` + ClickHouse
decision) · `deploy/base/infra/s3.yaml` (PVC, volume, init container, Recreate, backups bucket in the init list) ·
`deploy/base/infra/dragonfly.yaml` (cache memory request) · `deploy/base/app/{api,client}.yaml` (replicas ownership,
client probes, Job resources) · `deploy/base/browser/deployment.yaml` (startup probe, replicas ownership) ·
`deploy/base/jobs/*` (resources, CronJob label) · `deploy/base/kustomization.yaml` (wiring) ·
`deploy/overlays/local/{kustomization,network}.yaml` (Traefik edges, HPA floors, k3s API egress) ·
`deploy/README.md` (the operator document) · `scripts/check-deploy.mjs` + `.test.mjs` (the validator and its 30 cases).

## 4. Rollback

Every object is additive and namespaced, so rollback is per-concern and ordered:

1. **Network** — `kubectl -n noname delete networkpolicy --all` restores the previous open namespace immediately. On an
   enforcing CNI this is also the emergency "something legitimate is blocked" action: delete the specific policy, not
   the tree, and record it.
2. **Autoscaling** — `kubectl -n noname delete hpa api client browser`, then restore an explicit `replicas:` in the
   Deployment if the old shape is wanted (the HPA was the only reason it was removed).
3. **PDBs** — deleting a PDB cannot break traffic; it only permits evictions.
4. **Backups** — deleting the CronJob stops future dumps; existing prefixes remain until the retention window passes.
   Nothing else reads them.
5. **s3 PVC** — removing the volume returns to the old ephemeral behaviour and *loses* whatever is on the PVC; export
   the bucket contents first if they matter. This is the one rollback with a data cost.

## 5. What this change does not prove

- **No cluster was applied to.** The lane validated statically (`kubectl kustomize`, client dry-run), and against the
  local API server with `--dry-run=server` (no persistence). Two objects blocked that dry-run for *immutability*
  reasons that are pre-existing and expected: the `keto-migrate` and `s3-init` Job pod templates changed (resources
  added), and a Job template is immutable — the operator deletes those two Jobs before the next apply
  (`deploy/README.md` §6 step 2). The four existing PVCs also cannot be re-applied from `base/` (they were bound with
  `storageClassName: local-path` and a bound PVC cannot have the field removed) — which is why the overlay, not base,
  is the supported local apply.
- **Policy enforcement is not proven**, and cannot be on this laptop: flannel accepts the objects and enforces
  nothing. The verification commands in `deploy/README.md` §6 step 5 are the acceptance test on an enforcing CNI.
- **No restore was executed.** RESTORE.md is the procedure; the first real restore into a scratch database is the
  acceptance test. Stated as a limit, not as a done item.
- HPA behaviour under real load, PDB behaviour under a real drain, and multi-node scheduling all need a production-class
  cluster (RFC §8 steps 7–10).
