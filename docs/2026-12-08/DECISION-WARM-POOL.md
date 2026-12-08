# Warm pool for progressive delivery V4 — scaler decision

> **Status:** **Accepted** (lane L26 / E3)
> **Date:** 2026-12-08 (America/New_York)
> **Owner:** `deploy/` (lane L26). Operator runbook: [`deploy/README.md`](../../deploy/README.md) §6.
> **Backlog:** `RFC-BACKLOG-VERIFIED` row **E3** — V1/V2 shipped (pinning, channels, pointer/rollback); this is the
> runtime half: a pool that is already warm when a pointer moves.
> **RFC:** [`RFC-PROGRESSIVE-DELIVERY`](../2026-10-24/RFC-PROGRESSIVE-DELIVERY.md) §7 (V4 pointer/rollback) ·
> [`RFC-DEPLOYMENT-TOPOLOGY`](../2026-10-24/RFC-DEPLOYMENT-TOPOLOGY.md) §2, §5 (`scaledobject.yaml` — "KEDA on eval
> queue depth, warm floor 1") · [`RFC-EVAL-SERVICE`](../2026-10-24/RFC-EVAL-SERVICE.md) ("Scaling in Kubernetes")
> **Related:** [`DEPLOY-HARDENING`](../2026-12-05/DEPLOY-HARDENING.md) D3 (the HPAs this replaces in production) ·
> [`docs/progress/L26.md`](../progress/L26.md)

---

## 1. Problem — the cold start a pointer move pays

V4 makes a rollback a pointer move: repoint `tenant/<id>/<bundleVersion>/…`, done. That makes the *deploy* instant and
leaves the *runtime* cost untouched. The first eval after a repoint is the one that decides promotion, and it starts
against whatever the browser pool currently is.

Two facts, both already in the tree:

1. **A cold Chromium pod is not usable for ~30 s.** `deploy/base/browser/deployment.yaml` gives the startup probe up to
   60 s ("up to 60s to start listening; after that it is not a slow boot"), and its PDB header says a pod takes "~30s to
   become useful again (Chromium boot + warm page)". An eval run that lands on a cold pod spends its budget on boot, and
   the gate's timeout is what fires — a false failure on the one run V4's safety net depends on.
2. **The pool is scaled on the wrong signal.** `deploy/base/autoscaling.yaml` scales the browser fleet on **CPU at
   70 %**. A warm-but-idle Chromium sits near 0 % CPU; a backlog of queued eval runs does not move the metric until the
   first render saturates a core. The RFCs already named the right signal: scale on the **eval queue depth**, keep a
   **warm floor of 1** (`RFC-DEPLOYMENT-TOPOLOGY` §5, `RFC-EVAL-SERVICE` "Scaling in Kubernetes"). E4/L18 shipped the CPU
   HPA as the interim contract and said so ("the browser's real scaling signal is the eval queue depth (KEDA)").

The queue is real and named: `BULLMQ_QUEUES.EVAL = "{eval-runs}"` in
`packages/server/src/kernel/runtime/bullmq-queues.ts`, drained by `packages/server/src/domains/eval/worker.ts`, kept on
the Dragonfly *queue* instance (`REDIS_URL`), not the evictable cache (`CACHE_REDIS_URL`). BullMQ stores waiting jobs in
`bull:{eval-runs}:wait`, which is a Redis list — a signal a scaler can read without the application's help.

**What was missing:** the object the RFC inventory promised (`browser/scaledobject.yaml`, warm floor 1), the network door
the scaler needs, the one-owner rule that keeps it from fighting the HPA, and any validator coverage for the class.

## 2. Options

All three were buildable here. The differences that decided it are the *signal*, the *blast radius* and what rollback
costs at 03:00.

### Option A — KEDA `ScaledObject` on the eval queue  ✅ chosen

| | |
|---|---|
| **Shape** | `keda.sh/v1alpha1 ScaledObject` targetting `Deployment/browser`; `redis` list scaler on `bull:{eval-runs}:wait`; `minReplicaCount: 1`, `maxReplicaCount: 6`; KEDA generates and owns an HPA, and `advanced.horizontalPodAutoscalerConfig.behavior.scaleDown` carries the pool's scale-down cadence. |
| **Cost** | Cluster: the KEDA CRDs, the operator (2 pods, ~200 m / ~256 Mi) and its metrics adapter — a new cluster-scoped control plane component. Repo: one `ScaledObject` (`deploy/overlays/prod/warm-pool.yaml`), one overlay patch that deletes the HPA, the queue-ingress peer, validator rules and tests. |
| **Blast radius** | The operator runs with **cluster-wide RBAC**; that is the real risk, not this object. It is bounded two ways: the ScaledObject lives in the production overlay only, and `netpol-dragonfly` lets the operator reach `dragonfly:6379` and *nothing else* (`scaler-network-forbidden` rejects any other `keda` peer, the API in particular — a Prometheus-triggered scaler would have needed `/metrics`, which is why the queue is the signal). A wrong trigger leaves the pool at its floor (visible, degraded), it cannot corrupt data. |
| **Rollback** | `kubectl -n noname delete scaledobject browser` stops KEDA scaling and removes the generated HPA; re-apply `deploy/base/autoscaling.yaml` (or the overlay) to get the CPU HPA back. No data to lose, one command each way. The Deployment keeps its current replica count in the meantime. |

### Option B — HPA `minReplicas` warm floor (the incumbent)

| | |
|---|---|
| **Shape** | `autoscaling/v2` HPA on CPU, floor 1, ceiling 6, 70 % utilisation — exactly what base carries today. |
| **Cost** | Zero new surface; works on every cluster that has `metrics-server`; nothing to install. |
| **Blast radius** | The signal is wrong for this workload: the pool does not grow when runs are queued (they wait instead), and it *does* grow when a render is busy, i.e. after the cold start has already been paid. The failure is silent — "evals are slow" — which is why the RFCs did not choose it. A second, smaller cost: `minReplicas` is a floor, not a policy; it cannot express "stay warm while the gate is about to run". |
| **Rollback** | None needed — this is the fallback that stays for environments without KEDA. Deleting nothing is the rollback. |

### Option C — CronJob that patches replicas

| | |
|---|---|
| **Shape** | A `CronJob` runs `kubectl scale deploy/browser --replicas=N` on a schedule (business hours, "before the nightly sweep"). |
| **Cost** | A ServiceAccount with `patch` on Deployments — a standing write credential in the namespace — plus a second writer of `spec.replicas`. |
| **Blast radius** | It is blind to the backlog (the queue can be empty at 09:00 and 400 runs deep at 09:05) and it fights the real owner: an HPA/ScaledObject writes the same field, so the two controllers oscillate at the schedule boundary. The scale event also fires at a fixed time whether or not anything is running — paying for idle browsers on the one hand and having none when a sweep starts on the other. |
| **Rollback** | Delete the CronJob and the RoleBinding, restore `replicas:`; the RBAC grant is the part that outlives the attempt and has to be reverted by hand. |

**Verdict.** A is chosen for production because it is the only option whose signal *is* the event that matters (a waiting
eval run), and the warm floor is kept exactly where the RFC put it (1). B is not rejected — it is retained as the
no-KEDA fallback for the laptop and for any environment that has not installed the operator, with the same floor,
ceiling and scale-down window, so the choice is a metric, not a policy. C is rejected: it cannot react to the backlog,
it buys idle capacity on a schedule, and it introduces a second owner of `spec.replicas` — the exact defect the
validator now rejects (`autoscaler-double-owner`).

## 3. OSS precedent (evidence, not decoration)

- **KEDA `ScaledObject` → generated HPA.** KEDA's model is "monitor the event source, feed the metric to the HPA"
  ([scaling deployments](https://keda.sh/docs/2.17/concepts/scaling-deployments/)). The fields this manifest uses are
  the documented ones: `minReplicaCount` (default 0; the warm-floor knob), `maxReplicaCount`, `pollingInterval`,
  `scaleTargetRef.envSourceContainerName`, and `advanced.horizontalPodAutoscalerConfig.behavior` to pass HPA scaling
  behaviour ([ScaledObject spec](https://keda.sh/docs/2.17/reference/scaledobject-spec/)). Two documented details the
  manifest deliberately respects: `idleReplicaCount` is only supported at 0 and only applies when
  `minReplicaCount: 0`, and **when `minReplicaCount >= 1` the scaler is always active, so the activation value is
  ignored** — writing one would be a knob that looks like a control.
- **KEDA Redis list scaler.** `type: redis` with `address`, `listName` (required), `listLength` (average target,
  default 5) and optional env-based variants
  ([Redis Lists scaler](https://keda.sh/docs/2.17/scalers/redis-lists/)). BullMQ's waiting list is exactly the backlog
  the pool should follow; `listLength: "1"` means one warm pool member per waiting run.
- **Kubernetes HPA warm minimum.** `minReplicas` is the upstream floor, and `behavior.scaleDown.stabilizationWindowSeconds`
  is the anti-flap window ([HPA docs](https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/)).
  This is what the fallback uses and what the ScaledObject passes through, so "idle behaviour" is one documented
  concept in both paths.
- **KEDA cron scaler vs a scaling CronJob.** Time windows are a legitimate *supplement* (business hours, known sweeps)
  and KEDA ships a cron trigger for them; a CronJob that mutates `spec.replicas` is not that — it is two controllers on
  one field, which is why HPA guidance assigns that field to the autoscaler.
- **Cloudflare Durable Objects placement.** In the lane's option list as the "pre-place the warm object" precedent:
  a DO does not relocate after creation and a `locationHint` only affects the *first* `get()`
  ([data location](https://developers.cloudflare.com/durable-objects/reference/data-location/)). The lesson transfers
  as a principle, not as a mechanism: the first request pays the placement decision, so the decision must be made
  *before* the request — here, one warm pod before the pointer moves, rather than a cold one after.

## 4. The decision

### 4.1 What the pool is

The **browser (Chromium/CDP) fleet** — `Deployment/browser` + `Service/browser`, named as the pool by
`deploy/base/browser/deployment.yaml`, `RFC-DEPLOYMENT-TOPOLOGY` §5 ("Chromium pool") and `deploy/README.md` §3 ("one
Chromium pool per replica; floor 1 is the warm CDP endpoint the RFC asks for"). It is the only workload with a warm
endpoint whose cold start a user-visible gate waits on.

Not the warm pool, deliberately: **`worker`**. It is a queue consumer with `replicas: 1`, not a pool of warm endpoints;
its queue-depth scaling is a separate object on a separate signal (`README` §3 already says so). The validator's
`ScaledObject` rules are target-generic but **not free**: every target must carry requests/limits and a matching
PodDisruptionBudget (`scaledobject-resources`, `scaledobject-pdb`), so a worker scaler later is a manifest plus a worker
PDB plus a `$patch: delete` of the HPA it does not have — not a change to the rules, and not a free second target.

### 4.2 The object (production)

`deploy/overlays/prod/warm-pool.yaml`:

| Field | Value | Why |
|---|---|---|
| `minReplicaCount` | `1` | The warm floor. `0` would be scale-to-zero: the first eval after a pointer move pays the ~30 s cold start — the exact latency V4 removes. |
| `maxReplicaCount` | `6` | 6 × 2 GiB memory + 2 GiB `/dev/shm` per pod is what a node pool can absorb (the same ceiling the HPA documented). |
| `idleReplicaCount` | **absent** | Only supported as 0, which means scale-to-zero. Idle size is the floor. |
| `pollingInterval` | `15` | KEDA's queue read cadence; the generated HPA keeps the cluster's own sync period above the floor. |
| `advanced…behavior.scaleDown` | 600 s window, 1 pod / 120 s | The **idle behaviour that actually executes** with a warm floor: above 1 the generated HPA owns scale-down, so `cooldownPeriod` (which only governs the last-active→0 transition this pool never takes) is deliberately not set. Same cadence as the fallback HPA. |
| `triggers[0]` | `redis` list `bull:{eval-runs}:wait`, `listLength: "1"`, `address: dragonfly.noname.svc.cluster.local:6379` | The queue's waiting list is the backlog. The *queue* instance, not the evictable cache; the DNS name is namespaced because the operator lives in `keda`. |
| credentials | none in the manifest | The queue has no password in this tree; if an environment adds one, use `passwordFromEnv`/`TriggerAuthentication`. A literal is a secret in git (`scaledobject-credentials`). |

**What 1–6 bounds is warm-ahead capacity, not concurrency.** The only browser consumer is the eval worker: each job
holds at most one CDP context (one `createBrowserObserver` per job) and `packages/server/src/domains/eval/worker.ts:38`
runs `workerConcurrency("EVAL_WORKER_CONCURRENCY", 1)`, while `Deployment/worker` declares `replicas: 1`. So busy
browsers = `worker replicas × EVAL_WORKER_CONCURRENCY` = **1** today, and both numbers are owner-supplied through
`noname-env` — neither is a manifest value in this tree. A backlog of six or more therefore pins six warm Chromium pods
(2 GiB memory + 2 GiB `/dev/shm` each) while at most one can be driving a page: the same "paying for capacity nothing can
use" objection this document raises against Option C, applied to this object. It is accepted as a **bounded bet** — the
ceiling is justified by the consumer growing (worker replicas or `EVAL_WORKER_CONCURRENCY`), not by today's consumer.
When the consumer does grow, the honest shape is to scale the **worker** on the same list (`bull:{eval-runs}:wait`) and
keep this pool at floor + 1; that second target must bring its own PDB (§4.1).

Also a prerequisite of *using* the pool: the worker reaches it through `EVAL_CDP_ENDPOINT`
(`packages/server/src/domains/eval/job.ts:101`), which comes from `secretRef: noname-env` and whose wiring is still
**pending** in `docs/2026-10-31/K8S-MIGRATION-STATUS.md` step 15. Without it no browser observer is created and the
tier-2 checks report `skip`/unverified (`packages/eval/src/checks/browser.ts`) — the pool is sized but unused, not
silently green. Prerequisite or not, the sizing question above is unchanged; this note exists so "the pool exists" is
never read as "the pool is in use".

### 4.3 One autoscaler per Deployment, per render

- **base** keeps `HorizontalPodAutoscaler/browser` (Option B) — it is what the laptop overlay and any non-KEDA
  cluster runs, and `missing-hpa` still requires it.
- **production overlay** adds the `ScaledObject` *and* deletes `HPA/browser` with `$patch: delete`. A render with both
  gives `spec.replicas` two controllers (the replica count flickers on every sync), so the validator rejects the pair
  (`autoscaler-double-owner`) and the overlay's patch is the machine-checked half of that rule.
- ⚠ **Applying does not prune.** `kubectl apply -k` does not delete an object that left the render, so a cluster that
  previously applied `base/` (or the local overlay) still has `HPA/browser` after the first prod apply. The operator
  runs `kubectl -n noname delete hpa browser` **once** before switching (README §6 step 3b). This is also why the
  laptop path is unchanged: no KEDA, no deletion, the HPA keeps working.

### 4.4 PDB and the network door

- The PDB already exists (`deploy/base/disruption.yaml`: `maxUnavailable: 1`, `app: browser`) — this lane does not add a
  duplicate; it **ties** it to the scaler and makes the validator require it (`scaledobject-pdb`). The honest limit is
  unchanged and stated in the manifest: at a floor of 1, `maxUnavailable: 1` permits zero serving pods; the budget's job
  is to stop a drain taking the whole pool at once, not to promise a survivor. The rule is unconditional on **any**
  `ScaledObject` target, so a second scaler (the worker path in §4.2) arrives with its own PDB or the gate fails —
  deliberately, because a scaler without a budget is a load trigger wired to a drainable pool.
- `netpol-dragonfly` gains one ingress peer: `namespaceSelector {kubernetes.io/metadata.name: keda}` +
  `podSelector {app.kubernetes.io/name: keda-operator}`, port **6379 only**. It is inert where KEDA is absent (the
  namespace selector matches no pod), and the validator requires it while a `ScaledObject` exists (`scaler-network`) and
  rejects every other `keda` peer — including the API — plus any egress *to* the operator (`scaler-network-forbidden`).

### 4.5 CRD and RBAC prerequisite (operator action, not a manifest)

The lane does not install CRDs and does not touch the cluster. What has to exist before the production overlay applies:

| Prerequisite | Created by | Why it cannot live in this tree |
|---|---|---|
| `scaledobjects.keda.sh`, `scaledjobs.keda.sh`, `triggerauthentications.keda.sh` CRDs | the KEDA release | A vendored CRD is a stale second copy of an upstream schema; the operator upgrades it with the chart. |
| KEDA operator + metrics adapter in namespace `keda` (`app.kubernetes.io/name: keda-operator`) | the KEDA release | The network peer keys on that namespace/label; installing it elsewhere means changing the peer deliberately. |
| the operator's ClusterRole/ClusterRoleBinding | the KEDA release | **No Role/RoleBinding is added here**: the chart-created operator is the only principal, and a second grant would be an unreviewed authority. Network reach is the compensating control. |

Exact commands: `deploy/README.md` §6 step 0b. Without KEDA the apply fails loudly (`no matches for kind ScaledObject`),
which is the intended behaviour; `kubectl kustomize`, `--dry-run=client --validate=false` and
`node scripts/check-deploy.mjs` all work without it, because none of them asks an API server whether the CRD exists.

## 5. What changed

`deploy/overlays/prod/warm-pool.yaml` (new — the ScaledObject) · `deploy/overlays/prod/kustomization.yaml` (resource +
the `$patch: delete` of `HPA/browser` + the KEDA-prerequisite header) · `deploy/base/network/50-infra-data.yaml` (the
operator→queue peer on `netpol-dragonfly`) · `deploy/base/autoscaling.yaml` (the browser HPA documented as the no-KEDA
fallback) · `deploy/base/browser/deployment.yaml` and `deploy/base/disruption.yaml` (ownership and PDB/warm-pool
comments) · `deploy/README.md` (operator procedure, scaling table, checks) · `scripts/check-deploy.mjs` +
`scripts/check-deploy.test.mjs` (the new object class, 25 cases) · this document · `docs/progress/L26.md`.

## 6. Rollback

1. **Stop the scaler:** `kubectl -n noname delete scaledobject browser` — KEDA deletes the generated HPA with it; the
   Deployment keeps its current replica count.
2. **Restore the CPU HPA:** `kubectl apply -f deploy/base/autoscaling.yaml` (or re-apply the environment overlay, with
   the prod overlay's delete patch removed first).
3. **Remove the door:** the `keda` peer in `netpol-dragonfly` becomes inert the moment no operator pod runs; remove it
   when KEDA is uninstalled (`scaler-network-orphan` will fail the gate if the peer outlives the `ScaledObject`).
4. **Uninstall KEDA** (owner): `helm uninstall keda -n keda` — the CRDs are cluster-scoped and survive; delete them
   deliberately if the whole mechanism is being abandoned.

## 7. What this does not prove

- **No cluster was touched and KEDA is not installed here.** No `ScaledObject` was applied, no scaling was observed, and
  no operator is running. The static evidence is `kubectl kustomize` over both overlays (recorded in
  `docs/progress/L26.md`), the offline validator, and the 75-case suite.
- **The pool has no consumer until `EVAL_CDP_ENDPOINT` is wired.** The eval job creates a browser observer only when
  `EVAL_CDP_ENDPOINT` is set (`packages/server/src/domains/eval/job.ts:101`); the worker gets it from
  `secretRef: noname-env`, and `docs/2026-10-31/K8S-MIGRATION-STATUS.md` step 15 still lists that wiring as **pending**.
  Unset means the tier-2 checks report `skip`/unverified rather than a pass (`packages/eval/src/checks/browser.ts`), so
  the failure is visible — but until the wiring lands, "the warm pool exists" does **not** mean "the warm pool is used".
  It is an owner/environment action (a Secret value), not something these manifests can supply.
- **The ceiling is warm-ahead capacity, not concurrency** (§4.2): one busy browser today, six warm ones at a full
  backlog, and the difference is paid for by the expectation that the consumer grows.
- **`0 → 1` activation is not exercised** — and cannot be in this design: the floor is 1, so KEDA's activation path is
  never used. That is a property of the decision, not a gap.
- **Queue-depth scaling under real load is unverified.** The falsification on a KEDA-enabled cluster: with an empty
  queue `kubectl -n noname get deploy browser` shows 1 replica; enqueue N eval runs and the pool grows above 1; drain the
  queue and it returns to 1 after the 600 s window (never 0). Until that is run, this is a reviewed manifest, not a
  measured scaling policy — the same limit `deploy/README.md` §7 states for HPAs.
- **The HPA fallback and the ScaledObject are not proven equivalent** in behaviour; they share floor, ceiling and
  scale-down cadence, but only one of them reads the queue.

## 8. Falsification (what the gate catches now)

| Break | Rule |
|---|---|
| Production render keeps `HPA/browser` beside the `ScaledObject` | `autoscaler-double-owner` |
| The overlay's `$patch: delete` names the wrong apiVersion (so it deletes nothing) | `autoscaler-double-owner` |
| Pool allowed to scale to zero (`minReplicaCount: 0`), or an `idleReplicaCount` | `scaledobject-warm-floor` |
| No idle scale-down window (flaps on every quiet poll) | `scaledobject-idle-behaviour` |
| Watches the wrong list, or the eval queue is renamed in code | `scaledobject-trigger` |
| The queue source exists but its `EVAL` literal cannot be read (the check would compare a guess) | `scaledobject-queue-source` |
| Points at `dragonfly-cache` instead of the queue | `scaledobject-trigger` |
| Literal Redis password in the trigger | `scaledobject-credentials` |
| Target Deployment missing, or no requests/limits on it | `scaledobject-target`, `scaledobject-resources` |
| Target declares `spec.replicas` | `scaledobject-replicas-owned` |
| No PDB selecting the pool | `scaledobject-pdb` |
| Operator cannot reach the queue | `scaler-network` |
| Operator given any other path (API first), in `matchLabels` **or** `matchExpressions` form | `scaler-network-forbidden` |
| Queue door outlives the scaler | `scaler-network-orphan` |
| No scaler at all in the tree | `missing-scaledobject` |
| The overlay lists the ScaledObject under another spelling (`./warm-pool.yaml`) | accepted — coverage compares resolved paths |
