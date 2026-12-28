---
name: noname-dev
description: >-
  Restart and verify the Noname dev stack against the Debian k3s infrastructure: API, edge
  and client run locally; Rancher Desktop is fallback only. Check infra, start the stack at
  the configured .env PORT (currently 3300), seed demo, then verify in a real browser.
whenToUse: >-
  For Noname verification: check the Debian k3s infra first, restart the local API/edge/client
  stack, seed demo if needed, then open yogastore.localhost:5173 and smoke-test it. Do not start
  local Rancher Desktop unless the user explicitly asks for the fallback.
---

## Remote k3s infra is the default (2026-12-17)

Infrastructure lives on the **Debian k3s host** (`192.168.2.16`, SSH user `tom`, `sudo` passwordless).
Only the API, edge worker and client run on this laptop. The root `.env` points at the remote host. The
`scripts/dev.mjs` controller reads worker Zitadel settings from the gitignored `packages/workers/.dev.vars`;
`bun run infra sync-edge` keeps those values in step with `.env`.

- Check first: `bun run infra status` (or `bun run infra status --brief`).
- If it is down: wake the Debian host and retry. **Do not start Rancher Desktop or run
  `bun run rancher up` by default.** Local Rancher is the fallback and only the user can choose it.
- Runbook, ports, host layout, re-bootstrap and fallback rules:
  [docs/2026-12-17/REMOTE-K3S-INFRA.md](../../../docs/2026-12-17/REMOTE-K3S-INFRA.md).
- After a fresh `bun run init:zitadel`, run `bun scripts/init/remote-admin.ts` before
  `bun run seed:demo:full`; it creates the stable `admin@zitadel.localhost` account when the issuer-domain
  first-instance admin is an IP-shaped email the API rejects. All seeded accounts keep their documented logins.

## Seeded test accounts (permission matrix)

Source of truth: `packages/seeding/src/profiles/platform/demo-users.ts` (`ZITADEL_DEMO_*_PASSWORD` env can override).
All are on the **yogastore** tenant and log in at `http://yogastore.localhost:5173/login` (verified 2026-12-09).

| Account | Password | What it can do |
|---|---|---|
| `admin@zitadel.localhost` | `NonameAdmin1!` | store **admin** — everything in the tenant |
| `editor@zitadel.localhost` | `NonameEditor1!` | store-wide **editor** (Keto `Store#editors`) |
| `marketing@zitadel.localhost` | `NonameMarketing1!` | editor **scoped to the "marketing" folder** only |
| `publisher@zitadel.localhost` | `NonamePublisher1!` | **publisher** of marketing-folder docs (Team#publishers + folder bind) |
| `access@zitadel.localhost` | `NonameAccess1!` | **access_manager** — folders, teams, bindings, invite (all staff except admin) |
| `analyst@zitadel.localhost` | `NonameAnalyst1!` | **analyst** — analytics only (org-wide, no doc scope) |
| `replay@zitadel.localhost` | `NonameReplay1!` | **replay_viewer** — session replay only |
| `flags@zitadel.localhost` | `NonameFlags1!` | **flags_manager** — feature flags only |
| `trace@zitadel.localhost` | `NonameTrace1!` | **trace_viewer** — distributed traces only |

**No human "platform user" exists.** The platform surface (`/admin/platform`, schedules, release operator) requires the
`platform_operator` role, which is held by a **ZITADEL service account using private-key JWT** (created by
`scripts/init/zitadel-oidc.ts`; key path in `RELEASE_OPERATOR_KEY_PATH`, default `zitadel_keys/release-operator-sa.json`).
A tenant admin is refused there **by design** — test the platform surface with the service-account token, not a password.

In the **local Rancher fallback only**, login needs **ZITADEL :8080** forwarded to `svc/zitadel`; if every login 500s/503s while `/health` is 200 and `/ready` is 503, the forward died:

```powershell
kubectl -n noname port-forward svc/zitadel 8080:8080
kubectl -n noname port-forward svc/postgres 30432:5432
kubectl -n noname port-forward svc/clickhouse 30123:8123
kubectl -n noname port-forward svc/s3 30900:9000
```

# Noname Dev Skill — Restart + Verify

> **Coordinated multi-agent runs:** the **environment lease holder** alone starts, restarts or stops the API/edge/client stack, runs migrations/reset/seed, starts browser sessions, or runs full tests. Others check `bun run env status --json`; if another owner holds the environment lease, stay off the stack and state. Lanes must not start their own stack. The API port is `.env PORT` (currently **3300**, not the legacy 3100 in older notes); API routes, workers and scheduler share one Node process with `RUN_WORKERS=true`. Follow the master plan's §3.1 heavy-work budget.

## Step 0 — local Rancher fallback (explicit request only)

Infra here is **Rancher Desktop (moby)**, not a podman machine: ports are forwarded by `wslrelay` (Zitadel
`:8080`, Postgres `:30432`, Redis `:6379` / `:30379`), and **neither `podman` nor `docker` is on PATH**
(`wsl -e docker` fails). The `podman compose` commands below do not apply on this host.

- **Never wipe volumes by default.** `compose down -v` destroys the dev database; that is a user-requested
  reset, never part of a smoke test.
- Check infra first (health ports above). If it answers, **skip the infra reset and init** and go straight to
  "Third step" — start the app processes.
- If infra is genuinely down, ask the user to start Rancher Desktop. Do not claim a restart you did not do.
- `bun --filter @noname/server db:push` still applies schema changes and needs only Postgres.
- **Never rewrite files with PowerShell `Set-Content -Encoding utf8` here.** Windows PowerShell writes a UTF-8 **BOM**
  and reads UTF-8 as ANSI, so one round-trip both adds a BOM and turns `—` into `â€”`. rspack then refuses to parse
  `packages/client/package.json` ("JSON parse error: expected value at line 1 column 1") and the storefront renders
  blank. Use the editor tools; if a rewrite is unavoidable, use
  `[IO.File]::WriteAllText(path, [IO.File]::ReadAllText(path, [Text.Encoding]::UTF8), (New-Object Text.UTF8Encoding($false)))`.

## First step: reset infra (destructive but clean — only on explicit request)

```bash
podman compose down -v          # delete filesystem (postgres, clickhouse, zitadel_keys, etc.)
podman compose up -d           # restart everything
```

Wait until all healthy (`podman compose ps`). ZITADEL takes ~30s.

## Second step: init auth + DB

```bash
bun run init:zitadel              # creates .env ZITADEL_* values + zitadel_keys
bun --filter @noname/server db:migrate   # Postgres schema (db:push only for schema iteration)
bun run clickhouse:migrate        # ClickHouse schema: analytics + session replay need it
```

`clickhouse:migrate` is the **deploy/local-init** step, never boot code: ClickHouse has no transactional
DDL, so the cluster runs it as the `clickhouse-migrate` Job (in `deploy/base/kustomization.yaml`, Argo
`PreSync`) and a local stack runs it from `scripts/dev.mjs` before the API starts. `--status` reports
version without writing (exit 1 when behind). Without it the API boots fine and analytics/replay stay
silently empty.

## Third step: start all three app processes

One command — it frees the ports **by port** (so a stale listener cannot fake "needs another restart"), starts the
API first, then edge and client, and prints exactly one ready line:

```powershell
# set once per session (or pass --owner/--run on every mutating command):
$env:NONAME_OWNER="<agent-id>"; $env:NONAME_RUN_ID="<run-id>"
bun run env start                  # detached; returns when ready, stack keeps running
bun run env ensure                 # start only if not already healthy
bun run env status [--json]        # lease, generation, SHA, pids, readiness
bun run env restart                # stop + start (environment lease required)
bun run env stop                   # stop the launcher tree (environment lease required)
bun run env start --only api       # one service
bun run env start --only client    # compile check only: with no edge running the first /api call kills the dev server
bun run env start --no-kill        # refuse to touch an existing listener instead of replacing it
bun run dev:stack                  # foreground launcher with attached logs (same readiness logic)
```

The controller checks `.dsh/control/leases.json`; acquire the host with
`bun run env lease acquire both --owner <agent-id> --run <run-id>` and release it at closure. Stack logs are in
`.dsh/run/dev-stack.log`; state is `.dsh/run/stack.json`.

Measured on this machine (4 cores / 16 GB, 2026-11-27): **API ~24–30 s**, **client ~16 s**, **edge ~29 s**;
staggered total **44 s**, parallel **64 s**. The API goes first because it is the long pole and CPU contention
costs it more than the overlap saves.

**Readiness per service, not per port.** The client binds `:5173` several seconds before its first bundle exists —
a TCP check would call it ready ~9 s early and the page would race the build. `dev:stack` waits for the
`compiled successfully` line for the client and `GET /ready 200` for the API and edge. Wait for those signals if
you start anything by hand.

**Restart only what the change needs.**

| Change | Restart |
|---|---|
| `packages/server/src/**` | none — `bun --watch` reloads |
| `.env*` | **API only** (environment is read at boot) |
| `packages/client/src/**` | none — rspack HMR |
| `packages/client/rspack.config.mjs`, proxy/ports | **client** |
| `packages/workers/src/**` | none — `wrangler dev` reloads |
| `packages/workers/.dev.vars`, `wrangler.toml` | **edge** |
| DSH plugin install/update | **restart DSH Desktop** (client bundles load at page boot) |
| DB schema | `bun --filter @noname/server db:migrate`, then the watch reload is enough |

**Two boot-time lines that look like failures and are not.** `[edge-assertion] JWKS unreachable at boot` is a
fire-and-forget warm-up (`void warmEdgeAssertionKeys()`), and only means the edge worker was not up yet.
The ~2-minute API boot is bootstrap (env, tracing, 25 domains, BullMQ, Redis fan-out, schedules), not a hang — if
the page shows the literal text `Error: HTTP 400`, check `/health` and reload rather than restarting.

**Client build speed already applied:** `devtool` is `eval-cheap-module-source-map` in dev (~30 % faster compile
than full `source-map`), and `packages/client`'s `dev` runs `scripts/ensure-sdk.mjs`, which skips the 3.2 s
`@noname/browser-sdk` build when its `dist` is current. Do **not** add rspack's persistent cache back: measured
+4.5 s restore against −1.9 s compile on this repo.

**Do not try to make 3000 work.** Windows reserves ports **2964–3063** (WinNAT/Hyper-V), so binding 3000 fails with
`EACCES` — this is not a code bug and not something to "fix". The chain is fixed by config, not convention:

```
browser :5173  ->  rspack proxy /api/*  ->  worker :8787  ->  API http://127.0.0.1:3100
```

`packages/workers/wrangler.toml` pins `API_ORIGIN = "http://127.0.0.1:3100"`, and the client proxies **only `/api/*`**
(routes outside `/api` are not proxied in dev — put API routes under `/api`).

Add `yogastore.localhost` to `C:\Windows\System32\drivers\etc\hosts` (Chrome maps `*.localhost` itself, so this is only
needed for curl/other tools):

```
127.0.0.1  yogastore.localhost
```

Health through the real chain (should return the tenant's org id):

```powershell
curl.exe -s --resolve yogastore.localhost:5173:127.0.0.1 `
  http://yogastore.localhost:5173/api/tenants/resolve/yogastore
```

## Fourth step: seed demo

```bash
bun run seed:demo
```

This creates `yogastore` store slug, demo layouts, users (`admin@zitadel.localhost` / `NonameAdmin1!`).

**Fresh reset+seed is explicit, not part of every walk.** Use it for schema/seed/from-scratch claims, wave closure,
or an owner request:

```bash
bun run env reset --dry-run                                  # read-only; no lease needed
bun run env reset --yes --owner <agent-id> --run <run-id>
```

It stops the stack, drops only `public`+`drizzle` in one transaction, migrates, runs platform accounts, starts the
stack for the API-backed full demo seed, then runs admin registry + admin language, and leaves the stack running.
It never resets ClickHouse or infrastructure volumes. A normal per-merge walk on a current stack records
`freshReset: false`.

## Fifth step: verify in a browser

Prefer the registered MCP tools when they exist (`mcp__browser__navigate|snapshot|click|fill`). If they are **not**
listed, drive Playwright directly — this recipe is known to work on this machine:

```js
// Bun script; resolve playwright-core from the MCP package, and point at the cached Chromium
const mcpEntry = require.resolve("@playwright/mcp");
const core = require.resolve("playwright-core", { paths: [require("path").dirname(mcpEntry)] });
const { chromium } = require(core);
const browser = await chromium.launch({
  headless: true,
  executablePath:
    "C:/Users/TomSebastian/AppData/Local/ms-playwright/chromium-1234/chrome-win64/chrome.exe",
});
```

- Write screenshots to `.playwright-mcp/` (`preview-bar-on.png`, `preview-bar-off.png`, …).
- Collect `page.on("console")` errors and `page.on("pageerror")`; a blank `#root` with no `/api` requests means the
  client bundle did not build (check `client-dev.log` for `JSON parse error` — that is the BOM trap above).
- The app renders "Loading…" until `/api/tenants/resolve/<slug>` and `/api/edge/schema/<slug>` succeed; assert on visible
  text, not on HTML presence.

**Preview flow (the one this skill was extended for):**

1. Mint a session on the API and open its enter URL **on the host you will browse**:
   `http://yogastore.localhost:5173/api/preview/enter?token=…` (proxied to the API). It answers `302` and sets
   `nn_preview` (HttpOnly).
2. Load `/` — the bar text **"unpublished changes"** must be visible.
3. Click **Exit preview** — the bar must disappear and the page return to live.
4. Negative check: open `/` without the cookie and assert the bar is absent.

Smoke-test script (`skills/noname-dev/verify.sh`):

```bash
#!/bin/bash
# Verify the full stack after a clean restart

# 1. Health endpoints
curl -sf http://127.0.0.1:3100/health || exit 1
curl -sf http://localhost:8080/.well-known/openid-configuration || exit 1
curl -sf http://localhost:4466/health/ready || exit 1

# 2. Client loads (proxy /api → edge)
# Open browser MCP and navigate to yogastore.localhost:5173
# Confirm storefront loads, login page at /login works,
# admin at /admin renders.
# Confirm visual editor `/?edit=true` loads.

# 3. API routes (after seed:demo)
curl -sf -H "x-org-id: 387316114289393674" \
  http://127.0.0.1:3100/api/tenants/resolve/yogastore || exit 1
```

## Skill reference files

- `skills/noname-dev/verify.sh` — smoke test script
- `skills/noname-dev/reference.md` — detailed verification checklist
- `docs/MANUAL-VERIFICATION-CHECKLIST.md` — repo-level regression checklist
