# Scripts

Operational helpers. Root `package.json` scripts are the normal entry points; a file that is not wired there, in a
deploy manifest, or in a current doc is a one-off and belongs in git history, not this folder.

> **Remote k3s is primary since 2026-12-17.** The `rancher.mjs` and local-overlay entries below are the local
> Rancher fallback only. Current dev infrastructure is on the Debian k3s host; use `node scripts/remote-infra.mjs`
> (also `pnpm infra`) and the [remote runbook](../docs/2026-12-17/REMOTE-K3S-INFRA.md).

## Dev loop

| Script | Command | What it does |
|---|---|---|
| `dev.mjs` | `pnpm dev:stack` | Free the app ports, start API (`PORT` from `.env`) → edge (`API_ORIGIN` follows) → client (`:5173`), wait for real readiness |
| `rancher.mjs` | `pnpm rancher up \| status \| env \| forwards \| autoscale` | Rancher Desktop infra: apply the local overlay (deleting one-shot Jobs first, so immutable Job templates cannot abort the apply), park autoscalers, scale in-cluster apps to 0, wait for Postgres, migrate; probe NodePorts + the ZITADEL forward |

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

## Local commands

```powershell
pnpm rancher status        # infra reachability; exit 0 only when every port answers
pnpm rancher up            # converge infra, then run Postgres migrations
pnpm dev:stack             # API + edge + client, ready lines printed
pnpm seed:demo             # demo store/users/layouts (needs API + ZITADEL)
```

The API port is `PORT` in the root `.env` (default `3100`). On Windows check
`netsh int ipv4 show excludedportrange protocol=tcp` when a bind fails; set `PORT` outside the reserved blocks and
`pnpm dev:stack` passes the same origin to the edge.
