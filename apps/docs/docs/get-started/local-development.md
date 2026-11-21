---
title: Local development
sidebar_position: 2
status: current
owner: platform
last_verified: 2026-11-14
audience: [contributor]
source_paths:
  - package.json
  - scripts/rancher.mjs
---

# Local development

> **How-to guide** · Start here when working on the repository.

## Prerequisites

- Node.js 20 or newer
- pnpm
- Podman **or** Rancher Desktop with Kubernetes
- A checkout of the repository

## Install dependencies

```bash
pnpm install
```

## Start infrastructure

Use one of the two shapes in [Run the local stack](../operations/local-stack): `pnpm rancher up` (cluster) or
`podman compose up -d` (compose). Do not run both at once.

## Run the application

Three processes, three terminals:

```bash
pnpm dev                              # API on :3000
pnpm --filter @noname/client dev      # client on :5173
pnpm --filter @noname/workers dev     # edge on :8787
```

`pnpm dev` is the API only. Anything you want to prove through the browser needs the client and edge too.

## Run checks

```bash
pnpm exec biome check .
pnpm test
pnpm build
pnpm docs:build
pnpm docs:check
```

## Useful seed commands

```bash
pnpm seed:demo
pnpm seed:demo:commerce
pnpm seed:demo:full
```

## Understand the repository

- `packages/server` — generic API domains and persistence ports
- `packages/verticals` — business capabilities and vertical semantics
- `packages/extensions` — extension-owned UI and actions
- `packages/client` — generic admin/editor shell
- `packages/catalog` — node-safe catalog: component schemas, props contracts, validation
- `packages/documents` — content types, rich text, references, layout documents
- `packages/eval` — verification checks, run envelopes, gate decisions
- `packages/seeding` — deterministic environment profiles
- `packages/fixtures` — pure shared fixture data
- `packages/shared` — dependency-light primitives shared by client, server and workers
- `packages/browser-sdk` — analytics/replay browser client
- `apps/docs` — this documentation site
