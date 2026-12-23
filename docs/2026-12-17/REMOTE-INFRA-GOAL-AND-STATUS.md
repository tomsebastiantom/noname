# Remote infrastructure — goal, status, and handoff (2026-12-17)

This is the comprehensive “done / left / problems” record for today's infrastructure change. The operational
instructions are in [REMOTE-K3S-INFRA.md](REMOTE-K3S-INFRA.md); the timestamped engineering log is in
[docs/progress/remote-infra.md](../progress/remote-infra.md).

## 1. Goal

The owner's goal is to move **Noname infrastructure** off the Windows laptop and onto the spare Debian laptop's
k3s cluster, while keeping the laptop as the active development machine for the API, edge worker and client.

The rules the owner gave during the work:

1. Infrastructure — Postgres, Redis/cache Redis, ClickHouse, Zitadel, Keto, Vault, S3, Nango, Jaeger — runs on the
   Debian k3s host.
2. API, edge worker and client remain on the laptop for now. Moving them later is a separate future step.
3. Direct LAN exposure is intentional; no tunnel is wanted.
4. The existing Rancher Desktop automation stays as a fallback, but is **not the default**. Agents must never
   start Rancher or `pnpm rancher up` automatically when the remote host is down. Wake the Debian host first.
5. Do not rewrite the old Rancher scripts/docs. Create new remote files, and mark the old docs as fallback/remote
   pointers. The old scripts and code stay intact.
6. Make Nango actually work, not merely show a Ready pod.
7. Leave a clear, comprehensive document saying what is done, what is left, and what problems remain.

## 2. Goal → status

| Requirement | Status | Evidence / where |
|---|---|---|
| Move all infrastructure to Debian k3s | **Done** | `pnpm infra status` exit 0; k3s node Ready; all noname pods Ready |
| Keep API/edge/client on the laptop | **Done** | Local `:3300` API, `:8787` edge, `:5173` client; admin login through the edge returns 200 |
| Direct LAN access, no tunnel | **Done** | Host NodePorts exposed on `192.168.2.16`; Zitadel on `:30080`; Nango on `:30003` |
| Keep old Rancher automation as fallback | **Done** | `scripts/dev.mjs`, `dev.cmd`, seeding code, `scripts/rancher.mjs` and `deploy/overlays/local` were restored/left untouched; Rancher is fallback only |
| Never auto-start Rancher when remote is down | **Policy recorded** | `AGENTS.md`, both `noname-dev` skills, `scripts/README.md` banner, old Rancher docs banner, runbook fallback section |
| Do not rewrite old docs; mark them | **Done** | Fallback banners/pointers added to old docs and agent instructions; new files hold the new workflow |
| New remote automation (not modifications to old scripts) | **Done** | [scripts/remote-infra.mjs](../../scripts/remote-infra.mjs), [deploy/remote/kustomization.yaml](../../deploy/remote/kustomization.yaml), [scripts/init/remote-admin.ts](../../scripts/init/remote-admin.ts) |
| Make Nango working | **Done** | records migration complete, health 200, Nango admin + secret + signed callback + Stripe integration + `yogastore-stripe-test` connection |
| Document everything | **This document** | plus [runbook](REMOTE-K3S-INFRA.md) and [progress log](../progress/remote-infra.md) |

## 3. Live state (verified 2026-12-17)

### Remote host

- Hostname `k8s`; Debian **12.15** (bookworm); kernel `6.1.0-59-amd64`.
- Address **192.168.2.16**, currently **DHCP** (`wlo1`, dynamic).
- k3s **v1.37.3+k3s1**, single-node control-plane, node Ready. Kubeconfig on the laptop:
  `~/.kube/noname-infra.yaml`, server `https://192.168.2.16:6443`.
- Sleep targets (`sleep`, `suspend`, `hibernate`, `hybrid-sleep`, `suspend-then-hibernate`) are masked; the host is
  meant to stay plugged in.
- Boot: `BootCurrent=0001` (debian). `BootOrder=0000,0001,0002` — Windows Boot Manager is still first, and
  `0002` is stale. The EFI variable store is full; `efibootmgr` cannot rewrite BootOrder. Use the ASUS Esc/F8
  menu to pick debian until the firmware boot order is changed.

### Disks and guardrails

- `sda` 931.5 GB: `sda1` NTFS **DATA** (owner data — never touch), `sda2` `/boot/efi`, `sda3` ext4 `/` (~487 GB),
  `sda4` swap (disabled).
- `nvme0n1` 238.5 GB: Windows SSD — **never touch**.
- **Never disable VMD** on the Debian host; Windows will fail to boot (`INACCESSIBLE_BOOT_DEVICE`).

### Local laptop

- Root `.env` points all infra URLs at `192.168.2.16`.
- API `:3300`, edge `:8787`, client `:5173`; `pnpm dev:stack` is running and admin login via the edge is HTTP 200.
- Worker Zitadel settings live in the gitignored `packages/workers/.dev.vars`, kept in sync with `.env` by
  `pnpm infra sync-edge`. `scripts/dev.mjs` is unchanged.
- Nango callback uses the laptop's LAN address `192.168.2.15` (Wi-Fi). The Debian host could reach
  `http://192.168.2.15:3300/health` (200) during verification.

### Services

| Service | Endpoint |
|---|---|
| PostgreSQL | `192.168.2.16:30432` |
| Redis / cache Redis | `:30379` / `:30380` |
| ClickHouse | `:30123` (HTTP) / `:30901` |
| Zitadel | `http://192.168.2.16:30080` |
| Keto | `:30466` / `:30467` |
| Vault | `http://192.168.2.16:30200` |
| S3 | `http://192.168.2.16:30900` |
| Nango | `http://192.168.2.16:30003` (Connect UI `:30009`) |
| Jaeger | `http://192.168.2.16:30686`; OTLP `:30431` |
| k3s API / SSH | `:6443` / `:22` |

### Data and identity bootstrap

- Postgres: 17 Drizzle migrations, 79 tables in `public`.
- ClickHouse: `0001_analytics_events` and `0002_safe_upgrades`; head `0002_safe_upgrades`.
- Zitadel initialized against `http://192.168.2.16:30080`; the noname OIDC client and keys are in `.env` and
  `zitadel_keys/`. The first-instance admin follows the issuer's IP domain; the new remote admin helper created
  the usable `admin@zitadel.localhost` account and the existing seed granted the demo roles/team scope.
- Platform identities were created for `noname-platform` (organisation, project, service accounts and the human
  `operator@noname.localhost`). `pnpm init:platform-accounts` may leave its Node process open after printing;
  this is a known script lifecycle issue.
- `pnpm seed:demo:full` completed the platform and commerce demo seed: `yogastore`, layouts, products, users and
  checkout workflows.

## 4. Nango — the problem, the fix, and final proof

### Symptom

Nango stayed `0/1 Running`. Its main migrations completed, but the records-store migration failed with:

```text
alter table "records" add constraint
  "records_connection_id_model_external_id_unique" unique (...)
canceling statement due to statement timeout
```

Restarting the pod, dropping/recreating the `nango` database and clearing `nango_records.migrations_lock` did
not fix it. The migration was being cancelled before it finished.

### How it was fixed

1. The remote-only overlay sets `RECORDS_DATABASE_STATEMENT_TIMEOUT_MS=0` on the Nango Deployment. Nango's
   default statement timeout was too short for the records migration on this host. The old local overlay is
   untouched.
2. The remote-only overlay sets Nango's public URLs to the LAN host:
   - `NANGO_SERVER_URL=http://192.168.2.16:30003`
   - `NANGO_PUBLIC_SERVER_URL=http://192.168.2.16:30003`
   - `NANGO_PUBLIC_CONNECT_URL=http://192.168.2.16:30009`

   `NANGO_SERVER_URL` matters because Nango builds its OAuth callback and webhook-receive URLs from it. The
   base values (`http://nango:3003`, `http://localhost:*`) are correct for the old local Rancher port-forwards,
   not for a laptop browser talking to the Debian host.
3. The existing `scripts/init/nango.ts` was not changed. Its earlier fixes (`2478fe89`, `eb9ce211`) already allow
   targeting the cluster Postgres with `NANGO_PSQL_EXEC` and configuring the laptop callback on the API's port.
4. The new `pnpm infra nango-init` command runs that existing script against the remote cluster. It:
   - finds the laptop's LAN address in the remote `/24` (`REMOTE_INFRA_LAPTOP_IP` overrides it);
   - sets `NANGO_WEBHOOK_BASE_URL=http://<laptop-ip>:3300`;
   - sets `NANGO_PSQL_EXEC` to use the remote kubeconfig;
   - runs `pnpm init:nango`.
5. `pnpm init:nango` created/verified the Nango admin (`admin@noname.localhost`), verified its email via the
   remote DB, adopted the Nango environment secret into local `.env`, configured the signed provider callback
   at `http://192.168.2.15:3300/api/integrations/nango/incoming`, and ensured the Stripe integration.
6. `pnpm init:nango:connect` stored the existing `CREDENTIAL_API_KEY` in the remote Nango vault and registered
   connection `yogastore-stripe-test` in tenant settings.
7. The local stack was restarted after initialisation so the API loaded the new `NANGO_*` values.

### Final proof

- Nango pod `1/1 Running`, zero restarts; `/health` → `200 {"result":"ok"}`.
- `nango_records`: **19 migrations**, **520 tables**, `migrations_lock.is_locked = 0`.
- Verified Nango admin count: 1 (`admin@noname.localhost`).
- Nango API `/integrations` → one config, `unique_key=stripe`, provider `stripe-api-key`.
- Nango API `/connections` → one connection: `yogastore-stripe-test`, provider `stripe`.
- Tenant settings contain `{"nango":{"stripe":{"connectionId":"yogastore-stripe-test"}}}`.
- The per-app callback is reachable from the Debian host (local API `/health` 200 over the laptop LAN IP).

**Known limits of this fix:** the exact reason the records migration needed more than the default statement
timeout was not root-caused; disabling the timeout is a remote-dev workaround. Nango cron logs showed a few
`set_key_already_exists` lock-skip lines during the pod handover; the final single pod is healthy, and no
functional failure was observed after the handover. A full provider payment/webhook round-trip was not
exercised today.

### Rerun / repair Nango

```powershell
pnpm infra nango-init          # after pnpm infra up, and after a laptop LAN-IP change
pnpm init:nango:connect       # if CREDENTIAL_API_KEY is set
pnpm dev:stack                # restart the local stack after nango-init
pnpm infra status             # final Nango check
```

If the **k3s host** IP changes, update the three Nango URLs in `deploy/remote/kustomization.yaml` too.

## 5. What changed — and what deliberately did not

### New remote-only files

- [scripts/remote-infra.mjs](../../scripts/remote-infra.mjs) — `pnpm infra status|env|up|migrate|sync-edge|nango-init|wait`.
- [deploy/remote/kustomization.yaml](../../deploy/remote/kustomization.yaml) — extends the untouched local overlay
  with remote-only Nango timeout and LAN URL settings.
- [scripts/init/remote-admin.ts](../../scripts/init/remote-admin.ts) — creates the stable
  `admin@zitadel.localhost` account when Zitadel's first-instance admin is an IP-shaped email the API rejects.
- [docs/2026-12-17/REMOTE-K3S-INFRA.md](REMOTE-K3S-INFRA.md) — operational runbook and rebuild steps.
- [docs/2026-12-17/REMOTE-INFRA-GOAL-AND-STATUS.md](REMOTE-INFRA-GOAL-AND-STATUS.md) — this document.
- [docs/progress/remote-infra.md](../progress/remote-infra.md) — dated engineering log.

### Old Rancher/local files left alone

- `scripts/dev.mjs`, `dev.cmd`, `scripts/rancher.mjs`, `packages/seeding/src/profiles/platform/index.ts`,
  `deploy/overlays/local/kustomization.yaml`, Nango init scripts. No behavior was rewritten.
- The old local/Rancher docs were not rewritten. They carry fallback/remote pointers only.
- `dev.cmd` still has its old Rancher-port warning text. It does **not** start Rancher, but the warning is stale;
  use `pnpm dev:stack` and ignore that old warning. This is a known cosmetic inconsistency we chose not to
  rewrite because old scripts are to stay untouched.

### Small additions to existing tracked files

- `package.json`: new `"infra": "node scripts/remote-infra.mjs"` alias.
- `packages/workers/wrangler.toml`: one invalid UTF-8 byte in a comment fixed (0x97 → em dash). It holds no remote
  IDs; the previous Wrangler config reload failure was resolved by this encoding fix.
- `AGENTS.md`, both `noname-dev` skills, `scripts/README.md`, the docs index and the two 2026-11-11 Rancher docs
  gained remote/fallback pointer text.

## 6. Verification record

| Check | Result |
|---|---|
| `pnpm infra status` | exit 0; all 12 service probes reachable; k3s node Ready; all noname pods Ready |
| `pnpm infra up` | exit 0; remote overlay applied, Jobs cleaned, migrations run, Zitadel exposed, local-image app scaled to 0 |
| `pnpm infra sync-edge` | exit 0; worker `.dev.vars` has the four remote Zitadel values |
| Admin login through the local edge (`admin@zitadel.localhost`) | HTTP 200 with access token |
| `pnpm exec tsx scripts/init/remote-admin.ts` | exit 0; admin created or reused; roles granted |
| `pnpm seed:demo:full --force` (unchanged seeder) | exit 0 |
| `pnpm --filter @noname/seeding typecheck` | exit 0 |
| `pnpm vitest run packages/seeding` | 14 files, 69 tests passed |
| `pnpm check:deploy` | exit 0: 25 NetworkPolicies, 36 manifests |
| `pnpm test:deploy` | 93 tests passed |
| Targeted Biome on new scripts | exit 0 |
| `pnpm check` (whole repo) | **exit 1**: 231 errors + 7 warnings in pre-existing files (e.g. unrelated client formatting); not introduced by this work, not fixed today |

## 7. What is left

### Owner actions (cannot be completed from this session)

1. **Reserve the network addresses.** Currently:
   - k3s host `192.168.2.16` is static on Wi-Fi (`wlo1`) since 2026-12-19;
   - laptop callback IP `192.168.2.15` is still DHCP on Wi-Fi.

   Host MAC is `20:1e:88:02:5c:d8`. Reserve `.16` (and `.15` if desired) on the router too, so DHCP cannot
   later hand them to another device. If the host IP changes, update the `.env` infra URLs, Zitadel issuer/client
   config (rerun `pnpm init:zitadel` if the issuer changes), and the three Nango URLs in
   `deploy/remote/kustomization.yaml`. If the laptop IP changes, rerun `pnpm infra nango-init`.
2. **Make Debian the default boot target.** The firmware boot order still starts Windows first; EFI variable
   storage is full. Use ASUS Esc/F8 to choose debian today. Set the boot order in the firmware UI when possible.
   Do not disable VMD.
3. If a complete payment/integration walk is wanted, exercise a real Stripe checkout/webhook. The Nango
   connection and callback are configured, but no live provider payment round-trip was run today.

### Explicitly not started (future phase)

- Moving the API, edge worker or client to the k3s host. Today they stay local by the owner's instruction.
  That later move needs its own design, ports, ingress and rollback plan.

## 8. Known problems / risks

- **IP fragility:** the k3s host is now static at `192.168.2.16`, so its `.env`/Zitadel/Nango URLs no longer
  depend on DHCP renewal; the Nango callback `.15` is still DHCP. A router reservation for `.16` is still
  recommended to prevent a DHCP-pool collision.
- **Nango timeout is a workaround:** the specific slow migration was not root-caused. The workaround is remote
  dev only; local Rancher and staging/production settings are untouched.
- **Nango cron lock noise:** a few `set_key_already_exists` messages during the pod rollout; final service is
  healthy. Monitor if it recurs.
- **Stale `dev.cmd` Rancher warning:** old script left unchanged as requested; it does not start Rancher.
- **Platform bootstrap script:** `pnpm init:platform-accounts` may leave its Node process open after printing;
  identities were created. This is a script lifecycle issue, not an infrastructure outage.
- **Full repository lint baseline:** `pnpm check` still exits 1 with 231 existing diagnostics unrelated to
  today's files. Targeted checks for changed files pass.
- **Transient `pnpm infra up` status:** the final status line may show old pods Terminating or new pods
  ContainerCreating right after apply. They settle to Ready; wait a few seconds and rerun `pnpm infra status`.
- **Rancher fallback is not revalidated today:** its scripts are untouched, but switching back requires the
  explicit fallback procedure documented in the old Rancher docs/runbook.

## 9. Quick start / day-to-day

```powershell
pnpm infra wait                   # after reboot: wait for infra, start the local stack if needed
pnpm infra status                 # remote services + Kubernetes node/pods
pnpm dev:stack                    # API + edge + client locally
pnpm seed:demo:full               # only when a fresh demo seed is needed
```

```powershell
# First-time or repaired remote path
pnpm infra env 192.168.2.16
pnpm infra up                     # remote overlay + DB/ClickHouse migrations
pnpm infra sync-edge              # Zitadel settings into packages/workers/.dev.vars
pnpm exec tsx scripts/init/remote-admin.ts
pnpm infra nango-init
pnpm init:nango:connect           # when CREDENTIAL_API_KEY is set
pnpm dev:stack
pnpm seed:demo:full
```

When the remote host is down: **wake the Debian host and rerun `pnpm infra status`. Do not start Rancher Desktop
or `pnpm rancher up`.** Rancher is a fallback only when the owner explicitly chooses it.

## 10. Related records

- [Operational runbook](REMOTE-K3S-INFRA.md)
- [Engineering progress log](../progress/remote-infra.md)
- [Scripts README](../../scripts/README.md)
- [Agent operating instructions](../../AGENTS.md)
- [Rancher fallback environment](../2026-11-11/LOCAL-RANCHER-ENV.md)
- [Rancher restart checklist](../2026-11-11/RESTART-CHECKLIST.md)

## 11. Post-reboot check — 2026-12-18

The owner rebooted the Debian k3s host. Checks after it came back:

- SSH works, host up ~4 minutes, IP still `192.168.2.16`, k3s service active, node Ready.
- Some pods were still `Unknown`/restarting immediately after boot; after a few minutes every noname pod was Ready.
- `pnpm infra status` exit 0; all 12 service probes reachable; k3s node Ready; all noname pods Ready.
- Nango `/health` 200; records DB still has 19 migrations, 520 tables, lock 0; one connection remains.
- Local API/edge/client ports still listening; local API `/health` 200.
- Admin login through the edge returns 200 with an access token; Nango API reports 1 integration and 1 connection
  (`yogastore-stripe-test`).
- No Rancher process was started.
- A post-reboot helper is available: `pnpm infra wait` waits for the node, all service probes and all pods, prints
  full status, then starts the existing `pnpm dev:stack` only if the local stack is not already running. Use
  `--timeout=<seconds>` or `--no-stack` as needed.

## 12. Wi-Fi disconnect fix — 2026-12-21

- The host was reachable again at 08:18 with uptime `2d23h`, so it had not rebooted. NetworkManager logs show
  the Wi-Fi 4-way handshake failed at 2026-12-20 21:21:58; it then asked for a new secret, found no available
  agent, failed `BELL803`, and did not retry. The lid had been closed since Dec 19 19:36 (sleep was masked).
- Fixed on the host: `802-11-wireless.powersave=2`, `connection.autoconnect-retries=0`, and
  `noname-wifi-watchdog.timer` every 30 seconds.
- Live test passed: Wi-Fi down at 08:26:09, watchdog activation and connection at 08:26:10. Static IP
  `192.168.2.16` and k3s availability were unchanged.
- Laptop convenience alias added: `ssh k8s` uses `tom@192.168.2.16` and `~/.ssh/noname_infra_ed25519`.
