---
name: noname-dev
description: >-
  Restart and verify the Noname dev stack against the Debian k3s infrastructure: API, edge
  and client run locally; Rancher Desktop is fallback only. Check infra, start the stack,
  seed demo, then verify in a real browser.
whenToUse: >-
  Before any noname change: check the Debian k3s infra, restart the local API/edge/client stack,
  seed demo if needed, then open yogastore.localhost:5173 and smoke-test it. Do not start local
  Rancher Desktop unless the user explicitly asks for the fallback.
---

# Noname Dev Skill — Restart + Verify

## Remote k3s infra is the default (2026-12-17)

Infrastructure lives on the **Debian k3s host** (`192.168.2.16`, SSH user `tom`, `sudo` passwordless).
Only the API, edge worker and client run on this laptop. The root `.env` points at the remote host. The unchanged
`pnpm dev:stack` launcher reads worker Zitadel settings from the gitignored `packages/workers/.dev.vars`;
`pnpm infra sync-edge` keeps those values in step with `.env`.

- Check first: `pnpm infra status` (or `pnpm infra status --brief`).
- If it is down: wake the Debian host and retry. **Do not start Rancher Desktop or run
  `pnpm rancher up` by default.** Local Rancher is the fallback and only the user can choose it.
- Runbook, ports, host layout, re-bootstrap and fallback rules:
  [docs/2026-12-17/REMOTE-K3S-INFRA.md](../../docs/2026-12-17/REMOTE-K3S-INFRA.md).
- After a fresh `pnpm init:zitadel`, run `pnpm exec tsx scripts/init/remote-admin.ts` before
  `pnpm seed:demo:full`; it creates the stable `admin@zitadel.localhost` account when the issuer-domain
  first-instance admin is an IP-shaped email the API rejects. All seeded accounts keep their documented logins.

## Step 0 — local Rancher fallback (explicit request only)

Infra here is **Rancher Desktop (moby)**, not a podman aggregate: ports are forwarded by `wslrelay` (Zitadel
`:8080`, Postgres `:30432`, Redis `:6379` / `:30379`), and **neither `podman` nor `docker` is on PATH**
(`wsl -e docker` fails). The `podman compose` commands below do not apply on this host.

- **Never wipe volumes by default.** `compose down -v` destroys the dev database; that is a user-requested
  reset, never part of a smoke test.
- Check infra first (health ports above). If it answers, **skip the infra reset and init** and go straight to
  "Third step" — start the app processes.
- If infra is genuinely down, ask the user to start Rancher Desktop. Do not claim a restart you did not do.
- `pnpm --filter @noname/server db:migrate` is the schema path (needs only Postgres). `db:push` is **not** equivalent: the submissions search column is generated from a SQL function, which push cannot create, and push on a migrated DB drops it.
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
pnpm init:zitadel              # creates .env ZITADEL_* values + zitadel_keys
pnpm --filter @noname/server db:migrate   # schema from migrations (see the note above on db:push)
pnpm clickhouse:migrate        # ClickHouse schema: analytics + session replay need it
```

`clickhouse:migrate` is a deploy/local-init step, never boot code (ClickHouse has no transactional DDL, so the cluster runs the `clickhouse-migrate` Job from `deploy/base/kustomization.yaml`, and `scripts/dev.mjs` runs the same module before the API starts). `--status` reports the version without writing and exits 1 when behind. Skip it and the API still boots — analytics and replay just stay silently empty.

## Third step: start all three app processes

In separate terminals (or background jobs):

```powershell
# Terminal 1 — API, on 3100. NOT 3000.
$env:PORT = "3100"; pnpm --filter @noname/server dev    # tsx watch
# Terminal 2 — Edge worker (wrangler), proxies /api to API_ORIGIN
pnpm --filter @noname/workers dev                        # :8787
# Terminal 3 — Client
pnpm --filter @noname/client dev                         # :5173 (rspack)
```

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
pnpm seed:demo
```

This creates `yogastore` store slug, demo layouts, users (`admin@zitadel.localhost` / `<redacted 2026-11-29 — rotate this credential>`).

## Fifth step: verify in a browser

Prefer the registered MCP tools when they exist (`mcp__browser__navigate|snapshot|click|fill`). If they are **not**
listed, drive Playwright directly — this recipe is known to work on this aggregate:

```js
// node script; resolve playwright-core from the MCP package, and point at the cached Chromium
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
curl -sf http://localhost:3000/health || exit 1
curl -sf http://localhost:8080/.well-known/openid-configuration || exit 1
curl -sf http://localhost:4466/health/ready || exit 1

# 2. Client loads (proxy /api → edge)
# Open browser MCP and navigate to yogastore.localhost:5173
# Confirm storefront loads, login page at /login works,
# admin at /admin renders.
# Confirm visual editor `/?edit=true` loads.

# 3. API routes (after seed:demo)
curl -sf -H "x-org-id: 387316114289393674" \
  http://localhost:3000/api/tenants/resolve/yogastore || exit 1
```

## Skill reference files

- `skills/noname-dev/verify.sh` — smoke test script
- `skills/noname-dev/reference.md` — detailed verification checklist
- `docs/MANUAL-VERIFICATION-CHECKLIST.md` — repo-level regression checklist
