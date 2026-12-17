# remote-infra-2026-12-17 — Debian k3s infrastructure shift

**State:** done
**Branch / SHA:** main @ 25b14167 (infrastructure commit; parent `41340b8a`)
**Owns:** `scripts/remote-infra.mjs`, `scripts/dev.mjs`, `dev.cmd`, local overlay Nango timeout, seeding demo-admin fallback, infrastructure docs/skills
**Updated:** 2026-12-17

## Done

- Infrastructure is running on Debian 12.15 (`k8s`, `192.168.2.16`) with k3s `v1.37.3+k3s1`. API, edge and client
  remain local (API `:3300`, edge `:8787`, client `:5173`).
- Postgres + ClickHouse migrations, Zitadel init, platform identities and `pnpm seed:demo:full` completed against
  the remote cluster.
- Added `pnpm infra status|env|up|migrate` (`scripts/remote-infra.mjs`); `up` was run twice against the cluster,
  exit 0 on the second run (24s).
- Root `.env` is remote-configured. `dev.mjs` forwards Zitadel issuer/client/project IDs to the worker, so
  `wrangler.toml` holds no remote-specific values. Fixed the file's invalid UTF-8 byte so the worker config reloads.
- Nango's records migration completed with the local overlay's `RECORDS_DATABASE_STATEMENT_TIMEOUT_MS=0`.
- Seed now creates `admin@zitadel.localhost` when the Zitadel first-instance admin has an unusable IP-shaped email.
  Verified login through the local edge returns 200 and an access token.
- Added the runbook at `docs/2026-12-17/REMOTE-K3S-INFRA.md`; updated AGENTS, both noname-dev skills, scripts README,
  docs index and the two 2026-11-11 Rancher docs with explicit fallback banners.

## Gates and evidence

| Gate | Result |
|---|---|
| `pnpm infra status` | exit 0; all 13 service probes reachable; k3s node Ready; all noname pods Ready |
| `pnpm infra up` | exit 0 (second run, 24s); overlay, Jobs cleanup, migrations, Zitadel NodePort and status probe |
| `POST /api/auth/yogastore/login` via edge, `admin@zitadel.localhost` | HTTP 200, `accessToken` present, displayName `ZITADEL Admin` |
| `pnpm --filter @noname/seeding typecheck` | exit 0 |
| `pnpm vitest run packages/seeding` | 14 files, 69 tests passed |
| `pnpm check:deploy` | exit 0 (25 NetworkPolicies, 35 manifests) |
| `pnpm test:deploy` | 93 tests passed |
| `pnpm exec biome check scripts/remote-infra.mjs scripts/dev.mjs packages/seeding/src/profiles/platform/index.ts` | exit 0 |
| `pnpm check` | exit 1: 231 diagnostics, unrelated existing files (e.g. `packages/client/src/admin/components/shared/PagerButtons.tsx`); changed code files pass targeted Biome |

## Decisions

| Date | Decision | Chosen | Why | Rollback |
|---|---|---|---|---|
| 2026-12-17 | Infra location | Debian k3s primary; Rancher local fallback only | Owner instruction; stop laptop/Rancher bloat | Explicit owner request, `pnpm rancher env` + `up` |
| 2026-12-17 | Remote Zitadel exposure | Direct LAN NodePort 30080, HTTP | Owner accepted direct LAN; no tunnel | Patch service back / remove remote override |
| 2026-12-17 | Nango records migration timeout | Disable statement timeout in local overlay only | Migration exceeded default and left pod unready | Remove the deployment patch |
| 2026-12-17 | Demo admin email at an IP issuer | Seed ensures `admin@zitadel.localhost` | API `z.email()` rejects `admin@zitadel.192.168.2.16` | Remove the `registerHumanUser` branch in seeding |

## Blockers

- Owner actions outside the host: reserve `192.168.2.16` on the router (or set static) and set Debian first in the
  ASUS firmware boot order. EFI NVRAM is full, so `efibootmgr` cannot change `BootOrder`; use the boot menu until then.

## Resume here

> Start from main @ 25b14167 or later. Read `docs/2026-12-17/REMOTE-K3S-INFRA.md`. Run `pnpm infra status`. If the Debian host
> is unreachable, wake it; do not start Rancher Desktop by default.
