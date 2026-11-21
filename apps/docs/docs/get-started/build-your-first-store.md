---
title: Build your first Noname store
sidebar_position: 1
status: current
owner: platform
last_verified: 2026-11-14
audience: [new-developer]
source_paths:
  - packages/seeding/src/profiles/platform/demo-users.ts
  - packages/seeding/src/cli.ts
---

# Build your first Noname store

> **Tutorial** · 10 minutes

You will start Noname, seed a demo tenant, and open a storefront with Commerce enabled.

## 1. Start the local stack

Follow [Run the local stack](../operations/local-stack) first: infrastructure up, `.env` written, identity bootstrapped.

Then start the three application processes, each in its own terminal:

```bash
pnpm dev                              # API on :3000
pnpm --filter @noname/client dev      # client on :5173
pnpm --filter @noname/workers dev     # edge on :8787
```

`pnpm dev` alone starts only the API. The storefront will not answer until the client and edge are running.

## 2. Seed the demo environment

In another terminal:

```bash
pnpm seed:demo:full
```

The full profile runs platform and Commerce seed steps in dependency order.

## 3. Open the storefront

Open:

```text
http://yogastore.localhost:5173/
```

You should see the seeded storefront and Commerce product content.

## 4. Open the admin

Open:

```text
http://yogastore.localhost:5173/admin
```

Sign in through `/login` with the seeded administrator, `admin@zitadel.localhost` (override with
`ZITADEL_DEMO_ADMIN_EMAIL` before seeding). The password is set by the identity bootstrap, not by the seed.

## What happened

The platform profile created the tenant, layouts, pages, users, and authorization. The Commerce profile added product and checkout demonstration data.

## Next steps

- [Seed a Commerce environment](../operations/seed-a-commerce-demo)
- [Understand the system](../concepts/system-overview)
- [Verify checkout](../operations/verify-a-checkout)

