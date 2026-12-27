# Remote dev infrastructure on Debian k3s — 2026-12-17

**Status:** active. Applied to this lab's Debian k3s host; the demo seed has run against it.
**Owner instruction (2026-12-17):** infrastructure lives on the other machine's Debian k3s cluster. The API,
edge worker and client stay on the developer laptop for now. Local Rancher Desktop is a fallback only.

ssh -i $env:USERPROFILE\.ssh\noname_infra_ed25519 tom@192.168.2.16

For the requirement-by-requirement “done / left / problems” snapshot, start with
[REMOTE-INFRA-GOAL-AND-STATUS.md](REMOTE-INFRA-GOAL-AND-STATUS.md).

This document is the runbook for that rule. The short version for an agent is in
[`AGENTS.md`](../../AGENTS.md#infrastructure--remote-first-owner-instruction-2026-12-17).

## What moved where

| Runs on | Things |
|---|---|
| Debian k3s host `k8s` (`192.168.2.16`) | k3s, Postgres, Redis / cache Redis, ClickHouse, Zitadel, Keto, Vault, S3, Nango, Jaeger, the OTLP collector |
| Developer laptop | API (`PORT=3300`), edge worker (`:8787`), client (`:5173`), the developer's coding work |
| Local Rancher Desktop | **fallback only**; its scripts are kept, but no agent starts it by default |

The API and client are still developed from the local tree. Only the infrastructure was moved; changing app
code still only needs the normal host dev loop.

## Host and storage

- Host: Debian 12.15, hostname `k8s`, LAN IP `192.168.2.16` (static on `wlo1` since 2026-12-19), SSH user `tom`.
- k3s `v1.37.3+k3s1`, single-node server, API on `:6443` (LAN reachable, no tunnel).
- Local kubeconfig: `~/.kube/noname-infra.yaml`, copied from `/etc/rancher/k3s/k3s.yaml` and with
  `server:` rewritten to `https://192.168.2.16:6443`.
- SSH key on this laptop: `~/.ssh/noname_infra_ed25519`; `sudo` for `tom` is passwordless (dev host only).
- Disks (the machine has two):
  - `sda` 931 GB: `sda1` NTFS **DATA** (owner data — never touch), `sda2` EFI `/boot/efi`, `sda3` ext4 `/`
    (~487 GB), `sda4` swap (disabled).
  - `nvme0n1` 238 GB: Windows SSD — **never touch**.
- **Never disable VMD on the Debian host.** Windows is installed against the VMD controller; turning VMD
  off produces `INACCESSIBLE_BOOT_DEVICE`. Linux sees the SATA HDD with VMD left as it is.

### Boot and sleep

- GRUB is installed at `/boot/grub/grub.cfg` and recognises both Debian and Windows.
- The firmware's EFI variable store is full (`efivarfs` 128K, 127K used). `efibootmgr` cannot write a new
  `BootOrder`; `BootOrder` remains `Windows Boot Manager` first, Debian second. At present the ASUS
  **Esc/F8** boot menu is the way to choose `debian`. Changing the default order in the firmware UI is still
  an open item.
- Automatic sleep is disabled: the sleep targets are masked and logind ignores the lid switch and idle
  action. The host must remain plugged in. If it is offline, wake it; do not move infra back to the laptop.
- Wi-Fi watchdog: `noname-wifi-watchdog.timer` runs every 30 seconds and reactivates `BELL803` if `wlo1` is
  down. Wi-Fi power save is disabled and autoconnect retries are unlimited. See the 2026-12-21 verification.

## Services on the LAN

| Service | Endpoint | Notes |
|---|---|---|
| PostgreSQL | `192.168.2.16:30432` | DB `app`, user `noname`; credentials are in the local overlay Secret |
| Redis (queues) | `192.168.2.16:30379` | |
| Redis (cache) | `192.168.2.16:30380` | |
| ClickHouse | `192.168.2.16:30123` | HTTP; native `:30901` |
| Zitadel | `http://192.168.2.16:30080` | issuer is this exact URL; NodePort added for the LAN |
| Keto | `192.168.2.16:30466` / `:30467` | read / write |
| Vault | `http://192.168.2.16:30200` | dev server |
| S3 | `http://192.168.2.16:30900` | replay/asset storage |
| Nango | `http://192.168.2.16:30003` | UI on `:30009` |
| Jaeger | `http://192.168.2.16:30686` | OTLP `:30431` |
| k3s API / SSH | `192.168.2.16:6443` / `:22` | no tunnel needed |

The host has no firewall; direct LAN exposure was explicitly accepted by the owner. This is a development
cluster, not a production boundary.

## Local configuration

The root `.env` is the source of truth for the laptop:

- infra URLs use `192.168.2.16` and the ports above;
- `ZITADEL_ISSUER=http://192.168.2.16:30080`;
- `ZITADEL_DEMO_ADMIN_EMAIL=admin@zitadel.localhost`;
- `PORT=3300`.

`bun run dev:stack` is the existing Rancher-compatible launcher and stays unchanged. The worker reads its Zitadel
settings from the gitignored `packages/workers/.dev.vars`; `bun run infra sync-edge` copies the issuer/client/project
values from `.env` into it. This keeps the old Rancher scripts and tracked worker config intact while the remote
cluster is selected.

The Zitadel first-instance admin follows the issuer's domain, so its generated username here is an IP-shaped email.
The API's login validation rejects that as an email. After a fresh `bun run init:zitadel`, run the new remote helper
`bun scripts/init/remote-admin.ts`; it creates the stable `admin@zitadel.localhost` account (password from
`ZITADEL_DEMO_ADMIN_PASSWORD`, default in `deploy/overlays/local/secrets.yaml`) and grants its project roles. Then
`bun run seed:demo:full` adds the store/Keto scope and the rest of the demo. The other seeded team users keep their
documented `@zitadel.localhost` logins.

## Day-to-day commands

```powershell
bun run infra status            # endpoints, k3s node, any noname pod not Ready
bun run infra status --brief    # failure-only mode
bun run infra wait              # after a reboot: wait for infra, then start/reuse the local stack
bun run dev:stack               # local API + edge + client against the configured infra
bun run seed:demo:full          # demo users, layouts, products, checkout workflows
```

To open a shell on the Debian host from the laptop: `ssh k8s`. The laptop's `~/.ssh/config` alias expands to
`tom@192.168.2.16` with identity file `~/.ssh/noname_infra_ed25519`.

### After a host reboot

Run `bun run infra wait`. It prints a "Waiting for connection to come back..." line and polls every 5 seconds
(default timeout 900 seconds) until the k3s node is Ready, all 12 service probes answer, and every noname pod is
Ready. It then prints the full status. If the local stack is not running, it invokes the existing `bun run dev:stack`
and leaves an already-running stack alone. If only some local app ports are open (a partial stack), it reports
that and does not start another stack; run `bun run dev:stack` to repair it. Use `--timeout=<seconds>` to change the
wait limit or `--no-stack` to check only. It does not auto-repair; if it times out, inspect the printed DOWN
pods/services and use `bun run infra up` after the host is reachable. It never starts Rancher.

`bun run infra env <host>` rewrites the infra URLs in `.env` for another Debian k3s host. It does not rotate
Zitadel client IDs or keys.

`bun run infra up` is the remote equivalent of `bun run rancher up`:

- applies the new `deploy/remote` overlay with `~/.kube/noname-infra.yaml` (it extends the untouched local
  overlay and adds remote-only Nango settings);
- parks/removes the app Deployments and HPAs because the API/client/edge run on this laptop;
- removes the host-image Jobs (`migrate`, `clickhouse-migrate`) and the `retention-check` CronJob;
- patches Zitadel to NodePort `30080` and sets its external domain/port to the LAN host;
- waits for Postgres and ClickHouse, then runs the Postgres and ClickHouse migrations.

It does **not** initialize Zitadel identity or seed demo data; those are deliberate steps (below).

The new remote overlay sets `RECORDS_DATABASE_STATEMENT_TIMEOUT_MS=0` on Nango. Nango's records migration
exceeded the image default on this host and left the pod unready; disabling that timeout lets the migration
complete. It can take several minutes on the first start and is not waited on by `bun run infra up`; watch it with
`bun run infra status`. Staging/production keep their own statement timeout.

### Nango

The remote overlay also replaces Nango's Rancher-port-forward URLs with the LAN URLs:
`NANGO_SERVER_URL=http://192.168.2.16:30003`, `NANGO_PUBLIC_SERVER_URL=http://192.168.2.16:30003`, and
`NANGO_PUBLIC_CONNECT_URL=http://192.168.2.16:30009`. `NANGO_SERVER_URL` is what Nango uses to build its OAuth
callback and webhook-receive URLs, so leaving the base `http://nango:3003` would break browser-based integration
authorization.

The existing `bun run init:nango` script is not changed. A new `bun run infra nango-init` command runs it against the
remote cluster: it finds the laptop's LAN address in the same `/24` (override with `REMOTE_INFRA_LAPTOP_IP`), sets
`NANGO_WEBHOOK_BASE_URL=http://<laptop-ip>:3300`, and passes a remote-kubeconfig `NANGO_PSQL_EXEC`. It creates or
reuses the Nango admin, verifies the dev email directly in the remote Nango DB, adopts the Nango environment secret
into the local `.env`, registers the signed provider callback, and ensures the Stripe provider integration. The
laptop API listens on all interfaces (`:3300`) and the Debian host could reach its `/health` at
`http://192.168.2.15:3300` during verification.

After `bun run infra nango-init`, restart `bun run dev:stack` so the API picks up the new `NANGO_*` values. If
`CREDENTIAL_API_KEY` is set, run `bun run init:nango:connect` too; that stores the provider key only in the remote
Nango vault and registers `yogastore-stripe-test` in tenant settings. Rerun `nango-init` if the laptop's LAN IP
changes; if the k3s host changes, update the three URLs in `deploy/remote/kustomization.yaml`.

## Rebuilding this from an empty Debian/k3s host

These are the repeatable steps. They intentionally do not automate the OS install or the Windows disk.

1. Install Debian 12 minimal on the spare host. Keep Windows on its own disk. Leave `VMD` enabled.
2. Install k3s and the packages it needs:

   ```bash
   sudo apt update
   sudo apt install -y curl ca-certificates iptables conntrack socat
   curl -sfL https://get.k3s.io |
     sudo env INSTALL_K3S_EXEC="server --tls-san 192.168.2.16 --node-ip 192.168.2.16" sh -
   ```

   On a different host use that host's IP in both flags.
3. Copy `/etc/rancher/k3s/k3s.yaml` from the host to `~/.kube/noname-infra.yaml` on the laptop and replace
   its `server:` with `https://<host>:6443`.
4. Point the laptop at the host and converge the infra:

   ```powershell
   bun run infra env 192.168.2.16
   bun run infra up
   ```

5. Initialize Zitadel once. Wait for `deploy/zitadel` to be Ready, then read the machine key from the
   `zitadel-keys` PVC with a helper pod (the Zitadel image is distroless, so it has no shell to copy from):

   ```bash
   kubectl -n noname apply -f - <<'YAML'
   apiVersion: v1
   kind: Pod
   metadata:
     name: zitadel-key-reader
     namespace: noname
   spec:
     restartPolicy: Never
     containers:
       - name: reader
         image: alpine:3.20
         command: ["sh", "-c", "sleep 900"]
         volumeMounts:
           - name: keys
             mountPath: /keys
     volumes:
       - name: keys
         persistentVolumeClaim:
           claimName: zitadel-keys
   YAML
   kubectl -n noname wait --for=condition=Ready pod/zitadel-key-reader
   kubectl -n noname exec zitadel-key-reader -- cat /keys/noname-backend-sa.json \
     > zitadel_keys/noname-remote-infra-sa.json
   kubectl -n noname delete pod zitadel-key-reader
   ```

   Then run, from the repo root:

   ```powershell
   $env:ZITADEL_ISSUER = "http://192.168.2.16:30080"
   $env:ZITADEL_MACHINE_KEY_PATH = "C:/Workspace/noname/zitadel_keys/noname-remote-infra-sa.json"
   bun run init:zitadel
   ```

   `init:zitadel` writes the new client/project IDs to `.env` and refreshes `login-client.pat`. Then refresh the
   edge's dev-only settings: `bun run infra sync-edge`.
6. Optional platform-only identities:

   ```powershell
   bun run init:platform-accounts
   ```

   This creates the `noname-platform` organisation, its project, service accounts and the human
   `operator@noname.localhost`. It may keep its Node process open after printing; if the remote identities
   exist and the process sits idle, Ctrl+C and rerun the init only if something failed. The script uses the
   PAT in `.env`; after a fresh `init:zitadel`, update `ZITADEL_ADMIN_PAT` from `zitadel_keys/login-client.pat`
   first so it does not use a token from a previous instance.
7. Create the remote demo admin account (new helper; the IP-shaped first-instance admin cannot pass the API's email
   validation):

   ```powershell
   bun scripts/init/remote-admin.ts
   ```

8. Seed the demo:

   ```powershell
   bun run dev:stack       # in another terminal; API must be up
   bun run seed:demo:full
   ```

   Nango bootstrap for a rebuilt cluster is separate: `bun run infra nango-init`, then
   `bun run init:nango:connect` if `CREDENTIAL_API_KEY` is set, then restart `bun run dev:stack`.

The Postgres schema is applied by `bun run infra up`; ClickHouse's two migrations are applied there too.
The demo seed requires the local API at `http://127.0.0.1:3300`.

## Fallback (explicit only)

The Rancher Desktop scripts and the local overlay remain in the repository. They are the local fallback, not
the default.

- **When the Debian host is unreachable, agents wake the Debian host and retry.** They do not start Rancher
  Desktop, `rdctl`, or `bun run rancher up`.
- The local Rancher path is used only when the owner explicitly chooses the fallback. Then follow
  [the Rancher environment note](../2026-11-11/LOCAL-RANCHER-ENV.md) and
  [the restart checklist](../2026-11-11/RESTART-CHECKLIST.md); `bun run rancher status` / `bun run rancher up` and
  `bun run rancher forwards` still work for that fallback.
- Switching the laptop to the fallback means rewriting `.env` with `bun run rancher env` and re-running
  `bun run init:zitadel` against the local instance; `bun run infra env` switches it back to the Debian host.

## Known gaps

- Firmware default boot order remains Windows first; use the ASUS boot menu for Debian. EFI NVRAM is full.
- `192.168.2.16` is static on Wi-Fi (`wlo1`) since 2026-12-19; the laptop callback `.15` is still DHCP.
  Reserve `.16` for MAC `20:1e:88:02:5c:d8` on the router too, so the DHCP server cannot later hand it to
  another device if it is inside the DHCP pool. If the host IP ever changes, update `.env`, the Zitadel
  issuer/client and the Nango URLs, then rerun `bun run init:zitadel` and `bun run infra nango-init` as applicable.
- The infra API is plain HTTP on the LAN. The owner accepted this for the dev cluster.
- `init:platform-accounts` can leave its Node process open after it has created identities.

## Verification on 2026-12-17

- `sudo k3s kubectl get nodes` → `k8s Ready control-plane v1.37.3+k3s1`.
- Postgres migrations applied: 17 migrations, 79 tables in `public`.
- ClickHouse: `0001_analytics_events`, `0002_safe_upgrades`, head `0002_safe_upgrades`.
- `bun run seed:demo:full` completed both platform and commerce seeds.
- `bun run infra status` → exit 0, all noname pods Ready (including Nango after its records migration).
- Nango `/health` → `200 {"result":"ok"}`; `nango_records` has 19 migrations, 520 tables and the migration lock is
  free. Nango admin `admin@noname.localhost` is verified; the Stripe integration exists and connection
  `yogastore-stripe-test` is registered in tenant settings.
- `bun run dev:stack` → API `:3300` health 200, edge `:8787` health 200, client `:5173`.
- `POST /api/auth/yogastore/login` through the edge as `admin@zitadel.localhost` → 200 with an access token.
- Platform identities for `noname-platform` were created against the remote Zitadel.

## Verification — static IP on 2026-12-19

- NetworkManager `BELL803` changed from DHCP to manual: `192.168.2.16/24`, gateway `192.168.2.1`, DNS
  `192.168.2.1 207.164.234.193`, `connection.autoconnect yes`.
- `nmcli connection up BELL803` completed at 19:25:21; the temporary DHCP rollback timer was cancelled after
  verification.
- `ip -br addr show wlo1` → `192.168.2.16/24`; `ip route` default via `192.168.2.1` with `proto static`.
- From the laptop, TCP 22, 6443, 30432, 30080, 30900, 30379 and 30380 were reachable; DNS resolves on the host;
  k3s is active and node `k8s` is Ready.
- After key rotation on 2026-12-19, `/home/tom/.ssh/authorized_keys` contains only the current
  `noname-infra-laptop` key (`SHA256:2h59oVLiXr1nPi91tAukpNYsvH8km1jpoVh2ef97wVs`); both earlier keys were
  revoked. A fresh SSH login with the current laptop key at `~/.ssh/noname_infra_ed25519` was verified, and the
  old key is rejected. `/root/.ssh` has no `authorized_keys`.
- No app/config updates were needed because the address, k3s `--node-ip`/`--tls-san`, `.env`, Zitadel issuer
  and Nango URLs remain `192.168.2.16`.
- Router-side DHCP reservation for the host MAC remains recommended.

## Verification — Wi-Fi disconnect fix on 2026-12-21

- The host was reachable again at 08:18 with uptime `2d23h`; it had not rebooted. NetworkManager logs show
  the Wi-Fi 4-way handshake failed at 2026-12-20 21:21:58, then reported `no agents were available` for a new
  secret and left `BELL803` failed. The laptop lid had been closed since Dec 19 19:36; sleep targets were masked.
- `802-11-wireless.powersave=2`; `iw dev wlo1 get power_save` → `off`. `connection.autoconnect-retries=0`
  (forever).
- Enabled `noname-wifi-watchdog.timer` (30-second interval). Live test: `nmcli connection down BELL803` at
  08:26:09; the watchdog logged `BELL803 activated` and the connection returned at 08:26:10. The temporary
  fallback reconnect timer was cancelled.
- `wlo1` remains static at `192.168.2.16/24`; SSH with `ssh k8s` and k3s node checks are unaffected.

## Related

- [Scripts README](../../scripts/README.md)
- [Local Rancher fallback environment](../2026-11-11/LOCAL-RANCHER-ENV.md)
- [AI coding contract](../../AGENTS.md)
