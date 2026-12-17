# Scripts

Operational helpers. Root `package.json` scripts are the normal entry points; a file that is not wired there, in a
deploy manifest, or in a current doc is a one-off and belongs in git history, not this folder.

**Infra runs on the Debian k3s host**; the API, edge worker and client run on the developer laptop. Local Rancher
Desktop is the fallback, not the default — an agent must not start it when the remote host is unreachable. The
runbook is [docs/2026-12-17/REMOTE-K3S-INFRA.md](../docs/2026-12-17/REMOTE-K3S-INFRA.md).

## Remote infra (preferred)

| Command | What it does |
|---|---|
| `pnpm infra status [--brief]` | Probe the services configured in `.env`; with the kubeconfig present, print the k3s node and any noname pod that is not Ready |
| `pnpm infra env <host>` | Point the root `.env` at the LAN k3s host (Postgres/Redis/ClickHouse/Zitadel/... URLs) |
| `pnpm infra up` | Apply `deploy/overlays/local` through the remote kubeconfig, keep app workloads at 0, remove host-image Jobs, expose Zitadel as NodePort 30080 at `<host>`, wait for Postgres/ClickHouse and run both schema migrations |
| `pnpm infra migrate` | Run the Postgres and ClickHouse schema migrations against the configured infra |

`remote-infra.mjs` uses `REMOTE_INFRA_KUBECONFIG` or `~/.kube/noname-infra.yaml`. The local `.env` is the only
source of the service URLs; `dev.mjs` forwards `ZITADEL_ISSUER`, `ZITADEL_CLIENT_ID`, `ZITADEL_PROJECT_ID` and
`ZITADEL_PLATFORM_PROJECT_ID` from that file to the worker so switching clusters does not require editing
`packages/workers/wrangler.toml`.

If the Debian host cannot be reached, wake it and retry — do **not** start local Rancher Desktop by default. The
owner controls the fallback decision; see [the runbook](../docs/2026-12-17/REMOTE-K3S-INFRA.md#fallback-explicit-only).

## Dev loop

| Script | Command | What it does |
|---|---|---|
| `dev.mjs` | `pnpm dev:stack` | Free the app ports, start API (`PORT` from `.env`) → edge (`API_ORIGIN` follows) → client (`:5173`), wait for real readiness |
| `remote-infra.mjs` | `pnpm infra status \| env \| up \| migrate` | Debian k3s infra: the preferred path |
| `rancher.mjs` | `pnpm rancher up \| status \| env \| forwards \| autoscale` | Local Rancher Desktop fallback only: apply the local overlay, park autoscalers, scale in-cluster apps to 0, wait for Postgres, migrate; probe NodePorts + the ZITADEL forward |

The local overlay deletes all NetworkPolicies: Rancher Desktop's k3s v1.37.2 enforces them, and its rules have no
peer for the Windows host, so host→NodePort traffic is reset while they exist. Staging/prod keep the base policies.

## Gates and ratchets

| Script | Command |
|---|---|
| `check-contracts.mts` | `pnpm check:contracts` |
| `check-deploy.mjs` (and `.test.mjs`) | `pnpm check:deploy`, `pnpm test:deploy` |
| `check-import-surface.mjs` | `pnpm check:surface` |
| `check-docs-site.mjs` | `pnpm docs:check` |
| `route-contracts.mts` | report the ratchet counts (`--write` to record a deliberate change) |

## Setup, seeding and operations

| Script | Entry point / trigger |
|---|---|
| `init/zitadel-oidc.ts`, `init/platform-accounts.ts` | `pnpm init:zitadel`, `pnpm init:platform-accounts` |
| `init/nango.ts`, `init/nango-connect.ts` | `pnpm init:nango`, `pnpm init:nango:connect` |
| `init/patch-secret.mjs` | Run inside `deploy/base/jobs/identity.yaml`; not a host command |
| `compose/*` | Docker Compose hooks (the contributor path) |
| `deploy/client-r2.ts` | `pnpm deploy:client-r2` |
| `layouts.ts` | `pnpm layouts:reset`, `pnpm layouts:reconcile` |
| `classify-migrations.ts` | `pnpm migrations:classify` |
| `generate-workflow-sdk.mts` | `pnpm generate:workflow-sdk` |
| `ensure-sdk.mjs` | `packages/client` dev/build |
| `check-retention-triggers.mts` | Run by `deploy/base/jobs/retention-check.yaml` CronJob |

Every script in this folder has a live caller: `package.json`, `docker-compose.yml`,
`deploy/base/jobs/identity.yaml`, `packages/client/package.json`'s dev script, a gate, or a test.

## Commands

```powershell
pnpm infra status          # check the configured remote (or fallback local) infra
pnpm infra up              # converge the remote k3s infra, then run both migrations
pnpm dev:stack             # API + edge + client, ready lines printed
pnpm seed:demo:full        # demo store/users/layouts/commerce (needs API + ZITADEL)
```

### Local Rancher fallback (only when explicitly chosen)

```powershell
pnpm rancher status
pnpm rancher up
```

The API port is `PORT` in the root `.env` (default `3100`; currently configured as `3300` on this laptop). On Windows check
`netsh int ipv4 show excludedportrange protocol=tcp` when a bind fails; set `PORT` outside the reserved blocks and
`pnpm dev:stack` passes both the API origin and the ZITADEL settings to the edge.
