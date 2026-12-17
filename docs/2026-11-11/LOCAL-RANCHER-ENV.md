# Local environment — Rancher Desktop + host app (2026-11-11)

> **Fallback only since 2026-12-17.** Dev infrastructure now lives on the Debian k3s host; the current runbook is
> [REMOTE-K3S-INFRA.md](../2026-12-17/REMOTE-K3S-INFRA.md). Do not start Rancher Desktop by default.

> **Status:** **fallback local setup (2026-12-17).** Replaces the WSL-k3s cluster described in
> [`../2026-10-31/LOCAL-K3S-CLUSTER.md`](../2026-10-31/LOCAL-K3S-CLUSTER.md) and
> [`../2026-10-31/K8S-RUNBOOK.md`](../2026-10-31/K8S-RUNBOOK.md) for this machine.
> **Shape:** infra in Kubernetes (Rancher Desktop), app on the host (`pnpm dev`).

---

## 1. Why Rancher replaced WSL k3s

k3s in the Ubuntu WSL distro died whenever the distro stopped: `172.29.7.40:6443` refused, every NodePort
refused, pods went `Error`. Keeping it alive needed a scheduled task whose only job was `sleep infinity`.

Rancher Desktop owns its own WSL distro (`rancher-desktop`), starts with Windows, and bundles k3s. It needed no
supervision after that.

**Caveat that decided the architecture:** this machine is **Windows 10 21H2 (build 19044)**. WSL
`networkingMode=mirrored` — the setting that would share localhost between Windows and WSL — requires
**Windows 11 22H2+**, so it is unavailable. Rancher forwards **NodePort** services to the host through its guest
agent (verified: `30200`, `30432` survive an engine restart), which is why the NodePort Service patches in
`deploy/overlays/local/kustomization.yaml` are the durable way to reach infra. `svc/zitadel` stays ClusterIP — its
`EXTERNALPORT` is in every token — so it is re-created with `pnpm rancher forwards`.

## 2. What runs where

| Layer | Where |
|---|---|
| postgres, redis (dragonfly), clickhouse, vault, keto, s3, zitadel, jaeger, nango | Rancher cluster, namespace `noname` |
| api, worker, client, browser | **host** — `pnpm --filter @noname/{server,workers,client} dev` |
| the same four as Deployments | scaled to **0** in the cluster (parity manifests only) |

```powershell
kubectl -n noname delete hpa api client browser --ignore-not-found   # 1. park the autoscalers
kubectl -n noname scale deploy api worker client browser --replicas=0 # 2. then scale
```

**Order matters.** `spec.replicas` belongs to the HPA (deploy/base/autoscaling.yaml), so a bare `kubectl scale`
is undone on the next reconcile — the api comes back, and on this VM so does a browser pod with a 2 GiB tmpfs
Chromium. Deleting the HPA objects is the documented way to park a workload (deploy/README.md §3).
`pnpm rancher up` does both automatically; `pnpm rancher autoscale` re-applies the autoscalers when you want the
in-cluster shape back (api/client return to their local floor of 1, browser to 1).

## 3. Ports — owned by the cluster, not by a script

The infra overlay (`deploy/overlays/local`) makes seven services **NodePorts**; the Rancher guest agent forwards those to the
host and re-creates them on every restart. ZITADEL is the one exception: `svc/zitadel` is ClusterIP, so `pnpm rancher forwards`
creates an `rdctl` port-forward for it.

```powershell
pnpm rancher up        # apply infra overlay, park autoscalers, scale app deployments to 0, migrate
pnpm rancher env       # rewrite .env to the fixed local ports
pnpm rancher status    # cluster + reachability; exits 1 if a NodePort is unreachable
```

| Service | Port name | Local port | Cluster |
|---|---|---|---|
| postgres | `postgres` | **30432** | svc/postgres:5432 (NodePort) |
| dragonfly | `redis` | **30379** | svc/dragonfly:6379 (NodePort) |
| clickhouse | `http` | **30123** | svc/clickhouse:8123 (NodePort) |
| vault | `http` | **30200** | svc/vault:8200 (NodePort) |
| keto | `read` | **30466** | svc/keto:4466 (NodePort) |
| keto | `write` | **30467** | svc/keto:4467 (NodePort) |
| s3 | `http` | **30900** | svc/s3:9000 (NodePort) |
| zitadel | `http` | **8080** | svc/zitadel:8080 (`rdctl` forward) |

> **s3 is 30900 and only 30900** (2026-12-05): the earlier `19000` row here was the removed compose-era port. It was the
> configured `R2_ENDPOINT` while the probe and the NodePort said 30900, so every replay chunk read failed while the ClickHouse
> session list still rendered. `R2_ENDPOINT` in `packages/server/.env` must be `http://127.0.0.1:30900`, and
> `pnpm rancher status` reports s3 reachability (plus that hint) on one line.

Do **not** forward `keto metrics`, `clickhouse native`, `nango`, `jaeger`, `api`, `client` or `browser`:
Jaeger and Nango are served by Traefik, ClickHouse is used over HTTP, and the three app deployments run on the
host at 0 replicas.

> **Why the ports are not script-owned.** `kubectl port-forward` started from a shell dies with that shell — from an agent or a
> closed terminal the stack then looks broken at random. A scheduled task fixed it but created a second
> mechanism for the same job. The cluster owns the cluster, so the overlay (NodePorts) and `pnpm rancher forwards` (the one
> ClusterIP that cannot move) own the host ports.

Browser UIs do **not** need a forward — they go through Traefik on host port 80
(`deploy/overlays/local/ingress.yaml`):

```
http://jaeger.localhost
http://nango.localhost
```

## 4. Gotchas — each one actually cost time

> 1. **`packages/server/.env` is the R2/S3 config and it is gitignored.**
>    It holds `R2_ENDPOINT`, `R2_PUBLIC_URL`, `R2_BUCKET`, keys. If the cluster changes (new VM, new forward
>    port, rebuilt cluster), that file still points at the **old** address and every asset upload fails with a
>    bare `500` — which surfaces as `Upload google.svg → 500` midway through `pnpm seed:demo:full`.
>    Repoint it whenever `pnpm rancher env` changes ports.
>
> 2. **`ZITADEL_ISSUER` must be `http://localhost:8080`, not `127.0.0.1`.**
>    Zitadel's `ZITADEL_EXTERNALDOMAIN` is `localhost`. Requesting through `127.0.0.1` returns
>    `Errors.Instance.NotFound` and `/.well-known/openid-configuration` 404s.
>
> 3. **A stale `zitadel_keys/login-client.pat` breaks seed login after re-initialising Zitadel.**
>    `init:zitadel` skips PAT creation when the file exists, so the seed logs in with a PAT from the previous
>    instance and gets `Errors.Token.Invalid (AUTH-7fs1e)`. Delete the file and re-run `pnpm init:zitadel`.
>
> 4. **The API must be restarted after `pnpm init:zitadel`.**
>    `ZITADEL_CLIENT_ID`, `ZITADEL_PROJECT_ID` and `ZITADEL_DEMO_ORG_ID` are read at boot; a running server
>    keeps the old ones and returns 401 for fresh tokens.
>
> 5. **Only one infra stack at a time.** Podman compose and the Rancher cluster both bind 5432/6379/8123/8200.
>    Today Podman is fully stopped (no machine, no containers, no processes) and the compose machine was
>    removed to free disk. Do not start compose “just for a test” while running against the cluster — you would
>    get two databases and confusing login/data failures.
>
> 6. **The visual editor is a lazy chunk.** `?edit=true` shows `Loading editor…` for ~5–10 s on a cold load. A
>    short smoke test reports an empty page; wait for blocks before judging.
>
> 7. **Login inputs have no `name` attribute.** Use `input[type="email"]` / `input[type="password"]`; selectors
>    like `input[name="email"]` never match.
>
> 8. **`/admin/agents` is not a route.** The page is `/admin/settings/agents`
>    (`packages/client/src/platform-routes.ts`); unknown `/admin/*` falls back to `AdminHome`.
>
> 9. **Port 3000 can become unbindable after a reboot.** Windows reserves dynamic port ranges for WinNAT/Hyper-V, and
>    they move: `netsh int ipv4 show excludedportrange protocol=tcp` listed `2964–3063` on 2026-11-16, which covers 3000
>    and makes the API fail with `listen EACCES: permission denied 0.0.0.0:3000`. Do not fight it — run the API on a
>    port outside the ranges (`$env:PORT='3100'; pnpm --filter @noname/server dev`) and keep
>    `packages/workers/wrangler.toml → API_ORIGIN` pointed at the same port (`http://127.0.0.1:3100`).
>    The client is unaffected: it proxies `/api` to the edge, which proxies to `API_ORIGIN`.
>
> 10. **Creating a tenant from the console needs `ZITADEL_ADMIN_PAT`.** Provisioning builds the ZITADEL org with an
>    instance-level admin token, and without it `POST /api/platform/tenants` answers `500`
>    (`ZITADEL_ADMIN_PAT is required for tenant provisioning`). Mint one for the backend service account
>    (`POST /management/v1/users/<noname-backend-sa userId>/pats`, using the machine-key token with
>    scope `urn:zitadel:iam:org:project:id:zitadel:aud`) and add `ZITADEL_ADMIN_PAT=<token>` to the repository `.env`,
>    then restart the API. Rotate/delete the PAT when it is no longer needed.

> 11. **A forward that listens is not a service that works.** On 2026-11-26 the Zitadel deployment sat `0/1` for **ten
>    days** while every other pod was healthy. The readiness probe was `exec: /app/zitadel ready` with **no
>    `timeoutSeconds`**, so Kubernetes defaulted to **1 s**; the command does a DB round-trip and missed it under the
>    200m CPU request. The process kept serving (logs show `POST /oauth/v2/token 200`), but the pod never became Ready,
>    the Service had **zero endpoints**, and every consumer saw failure: the API's `/api/auth/<slug>/login` answered
>    `502`, browser login spun at "Signing in…", and Rancher's port-forward on 8080 still **listened**, so a TCP check
>    called it "reachable" while requests hung. Diagnose with
>    `kubectl -n noname get pods` → `kubectl -n noname describe pod -l app=zitadel` (readiness probe messages) and
>    `kubectl -n noname logs deploy/zitadel`. Fix: `readinessProbe.timeoutSeconds: 5` in
>    `deploy/base/infra/zitadel-keto.yaml` (patched live 2026-11-26; pod became Ready in ~45 s and 8080 answered 200).
>    `node scripts/rancher.mjs status` now probes HTTP services for a response instead of trusting the socket, so this
>    failure mode reports `DOWN (listening, no response …)` instead of a false "reachable".
>    **Root cause unrelated to application code** — no repository change caused it; the deployment had never been Ready
>    since it was created.
## 4a. After a restart — see [RESTART-CHECKLIST.md](./RESTART-CHECKLIST.md)

One command: pnpm rancher forwards (Zitadel only; the other seven services are NodePorts and come back on their own).
Nothing needs to keep running: the forward belongs to the Rancher Desktop process, not to a terminal.

## 5. First-run bring-up

```powershell
# 1. cluster + infra (+ migrations, .env)
#    one-time: add the 8 Port Forwarding rows in Rancher Desktop (§3)
pnpm rancher up

# 2. identity — only when the cluster is new or Zitadel was reset
#    (machine key lives on the zitadel-keys PVC; copy it out first)
$env:ZITADEL_ISSUER='http://localhost:8080'
$env:ZITADEL_MACHINE_KEY_PATH='zitadel_keys/noname-backend-sa.json'
pnpm init:zitadel

# 3. app
pnpm --filter @noname/server dev
pnpm --filter @noname/client dev

# 4. demo data
pnpm seed:demo:full
```

Checks that must pass:

```powershell
curl.exe http://localhost:3000/health                          # 200
curl.exe http://localhost:8080/.well-known/openid-configuration # 200
curl.exe -H "Host: jaeger.localhost" http://127.0.0.1/          # 200 (Traefik)
```

## 6. Testing — reuse, do not rebuild

Prefer the existing entry points over ad-hoc scripts:

| Need | Command |
|---|---|
| Unit / integration | `pnpm test` (vitest, whole repo) |
| One package | `pnpm vitest run packages/server/src/domains/<x>` |
| Typecheck | `pnpm --filter @noname/<pkg> typecheck` |
| Browser + API smoke | the `noname-test` skill |
| Cluster health | `pnpm rancher status` (exits 1 if a Port Forwarding row is missing) |

The `.tools/*.mjs` browser scripts used while verifying this setup (`inspect-pages`, `verify-login`,
`probe-editor`, `verify-pages`) are **gitignored diagnostics**, not a test suite. They duplicate what the
`noname-test` skill already does; do not grow them into a second harness.

## 7. Verified state (2026-11-11)

| Check | Result |
|---|---|
| Cluster | Rancher, k3s v1.37.2, node `Ready` |
| Infra pods | postgres, redis, clickhouse, vault, keto, s3, zitadel, jaeger, nango — all `Running` |
| App deployments | `api/client/worker/browser` `0/0` |
| Migrations | 8/8 on the cluster Postgres |
| Infra reachability | **NodePorts** (`30432`, `30379`, `30123`, `30200`, `30466/30467`, `30900`) — Rancher re-creates them from the Service objects, verified across an engine restart. Zitadel is the one exception: `rdctl` forward, re-created by `pnpm rancher forwards` (API-created forwards are **not** restored on restart — tested) |
| Identity | org `398655937176469540`, project `399159787020877870` |
| Seed | `pnpm seed:demo:full` → `completed full/commerce` |
| Browser | storefront, login, admin, orders, agents, editor, product — all render, no console errors |
| Podman | stopped (no machine, no containers, no processes) |

Details and screenshots: [`BROWSER-VERIFICATION.md`](./BROWSER-VERIFICATION.md).
