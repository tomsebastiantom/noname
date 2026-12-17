# remote-infra-2026-12-17 — Debian k3s infrastructure shift

**State:** done
**Branch / SHA:** main @ 8a6be92d (remote-only helper commit; old Rancher files restored)
**Owns:** new remote-only helper scripts, remote overlay and runbook; marker notices on old docs
**Updated:** 2026-12-17

## Done

- Infrastructure is running on Debian 12.15 (`k8s`, `192.168.2.16`) with k3s `v1.37.3+k3s1`. API, edge and client
  remain local (API `:3300`, edge `:8787`, client `:5173`).
- Postgres + ClickHouse migrations, Zitadel init, platform identities and `pnpm seed:demo:full` completed against
  the remote cluster.
- Added `pnpm infra status|env|up|migrate|sync-edge` (`scripts/remote-infra.mjs`). The old `scripts/dev.mjs`,
  `dev.cmd`, seeding code and `deploy/overlays/local` were restored to their pre-change state; Rancher remains the
  untouched fallback.
- Remote edge identity now syncs from `.env` into the gitignored `packages/workers/.dev.vars` (`pnpm infra sync-edge`).
  The unchanged `pnpm dev:stack` then starts the stack with the remote Zitadel settings; admin login through the edge
  returns 200 with an access token.
- New `deploy/remote` extends the untouched local overlay with the remote-only Nango statement-timeout
  setting. `pnpm infra up` uses it; exit 0 on the final run (22s) and all pods probe Ready afterward.
- New `scripts/init/remote-admin.ts` creates/ensures `admin@zitadel.localhost` when the issuer-domain first-instance
  admin is an IP-shaped email the API rejects. The unchanged seed was then rerun successfully against it.
- `packages/workers/wrangler.toml` retains only the one-byte invalid UTF-8 comment fix (0x97 → em dash); it holds no
  remote IDs.
- Added the runbook at `docs/2026-12-17/REMOTE-K3S-INFRA.md`; added fallback/remote pointers in AGENTS, both
  noname-dev skills, the scripts README, docs index and the two 2026-11-11 Rancher docs.

## Gates and evidence

| Gate | Result |
|---|---|
| `pnpm infra status` | exit 0; all 13 service probes reachable; k3s node Ready; all noname pods Ready |
| `pnpm infra up` | exit 0 (final run, 22s); remote overlay, Jobs cleanup, migrations, Zitadel NodePort and status probe |
| `pnpm infra sync-edge` | exit 0; worker `.dev.vars` contains the four remote Zitadel values; `pnpm dev:stack` edge login succeeds |
| `pnpm exec tsx scripts/init/remote-admin.ts` | exit 0 (idempotent; user exists and roles granted) |
| `pnpm seed:demo:full --force` with restored seeding code | exit 0; admin JWT obtained for `admin@zitadel.localhost` |
| `POST /api/auth/yogastore/login` via edge, `admin@zitadel.localhost` | HTTP 200, `accessToken` present, displayName `ZITADEL Admin` |
| `pnpm --filter @noname/seeding typecheck` | exit 0 |
| `pnpm vitest run packages/seeding` | 14 files, 69 tests passed |
| `pnpm check:deploy` | exit 0 (25 NetworkPolicies, 36 manifests) |
| `pnpm test:deploy` | 93 tests passed |
| `pnpm exec biome check scripts/remote-infra.mjs scripts/init/remote-admin.ts` | exit 0 |
| `pnpm check` | exit 1: 231 diagnostics, unrelated existing files (e.g. `packages/client/src/admin/components/shared/PagerButtons.tsx`); changed code files pass targeted Biome |

## Decisions

| Date | Decision | Chosen | Why | Rollback |
|---|---|---|---|---|
| 2026-12-17 | Infra location | Debian k3s primary; Rancher local fallback only | Owner instruction; stop laptop/Rancher bloat | Explicit owner request, `pnpm rancher env` + `up` |
| 2026-12-17 | Remote Zitadel exposure | Direct LAN NodePort 30080, HTTP | Owner accepted direct LAN; no tunnel | Patch service back / remove remote override |
| 2026-12-17 | Owner correction | Keep old Rancher/local scripts and code unchanged; add parallel remote files; mark old docs | Owner explicitly asked not to rewrite old tooling | Revert the new remote files; old automation is already intact |
| 2026-12-17 | Nango records migration timeout | New remote overlay sets `RECORDS_DATABASE_STATEMENT_TIMEOUT_MS=0` | Migration exceeded default and left pod unready; do not alter local Rancher overlay | Remove the new remote overlay patch |
| 2026-12-17 | Demo admin email at an IP issuer | New `scripts/init/remote-admin.ts` creates `admin@zitadel.localhost`; seed stays unchanged | API `z.email()` rejects `admin@zitadel.192.168.2.16` | Remove the new script; no seed-code rollback needed |

## Blockers

- Owner actions outside the host: reserve `192.168.2.16` on the router (or set static) and set Debian first in the
  ASUS firmware boot order. EFI NVRAM is full, so `efibootmgr` cannot change `BootOrder`; use the boot menu until then.

## Resume here

> Start from main @ 8a6be92d or later. Read `docs/2026-12-17/REMOTE-K3S-INFRA.md`. Run `pnpm infra status`. If the Debian host
> is unreachable, wake it; do not start Rancher Desktop by default.
