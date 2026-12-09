---
title: Run the local stack
sidebar_position: 1
status: current
owner: platform
last_verified: 2026-11-14
audience: [contributor, operator]
source_paths:
  - scripts/rancher.mjs
  - scripts/k8s.mjs
  - docker-compose.yml
  - package.json
---

# Run the local stack

There are two supported local shapes. Pick one and do not mix them:

| Shape | Infrastructure | Application processes | Use when |
|---|---|---|---|
| Rancher Desktop (default on the maintainer aggregate) | Kubernetes (Rancher Desktop) | host `pnpm` dev servers | day-to-day work, parity with staging |
| Podman Compose (contributor path) | `docker-compose.yml` | host `pnpm` dev servers | no Kubernetes installed |

The application never runs inside the cluster locally. Infra runs there; the API, worker, client and edge run on the
host so you can debug them.

## Prerequisites

- Node.js 20 or newer
- pnpm (`pnpm@11`)
- Podman (compose path) **or** Rancher Desktop with Kubernetes enabled (cluster path)

## Rancher Desktop path

```bash
pnpm install
pnpm rancher up        # apply the infra overlay, scale app deployments to 0, migrate
pnpm rancher env       # rewrite .env to the fixed local ports
pnpm init:zitadel      # identity bootstrap; re-run after a cluster reset
```

Check the environment before starting anything:

```bash
pnpm rancher status    # cluster + reachability; exits 1 if a forward is missing
pnpm rancher forwards  # re-create the ZITADEL forward after a reboot
```

## Compose path

```bash
pnpm install
podman compose up -d
pnpm init:zitadel
```

## Start the application

Run these in separate terminals:

```bash
pnpm dev                              # API on :3000 (this is @noname/server only)
pnpm --filter @noname/client dev      # storefront + admin + editor on :5173
pnpm --filter @noname/workers dev     # edge on :8787 (wrangler dev)
```

`pnpm dev` starts the API and nothing else. The storefront is served by the client process, which talks to the edge,
which signs requests to the API:

```text
browser :5173  →  edge :8787  →  api :3000  →  infra
```

## Seed

```bash
pnpm seed:demo:full
```

## Verify

```bash
pnpm exec biome check .
pnpm test
pnpm build
pnpm docs:build
```

Then open `http://yogastore.localhost:5173/` (storefront) and `/admin` on the same host.

## Known traps

- The API must be restarted after `pnpm init:zitadel`; it caches the identity configuration at boot.
- A missing port-forward presents as a login failure (`Instance.NotFound`), not as a network error.
- Run one stack at a time. A cluster stack and a compose stack sharing ports produce failures that look like bugs.
- See [LOCAL-RANCHER-ENV.md](https://github.com/tomsebastiantom/noname/blob/main/docs/2026-11-11/LOCAL-RANCHER-ENV.md)
  for the full failure catalogue.

## Related

- [Local development](../get-started/local-development)
- [Seed Commerce demo](./seed-a-commerce-demo)
- [Troubleshooting](./troubleshooting)
