# Scripts

Operational helpers. Root `package.json` scripts are the normal entry points; a file that is not wired there, in a
deploy manifest, or in a current doc is a one-off and belongs in git history, not this folder.

> **Remote k3s is primary since 2026-12-17.** The `rancher.mjs` and local-overlay entries below are the local
> Rancher fallback only. Current dev infrastructure is on the Debian k3s host; use `node scripts/remote-infra.mjs`
> (also `bun run infra`) and the [remote runbook](../docs/2026-12-17/REMOTE-K3S-INFRA.md).

## Dev loop

| Script                    | Command                                                         | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dev.mjs`                 | `bun run dev:stack` / `bun run env <command>`                   | Stack process control: foreground stack, detached `start`/`ensure`/`restart`, `status` (JSON), `stop`, explicit `reset --yes`, the 3-slot worktree reservation pool, and the shared live-walk queue (`env walk request/list/...`, generated `docs/progress/LIVE-WALKS.md`). The lead service owns host ownership and all shared mutations; `env status` is the read-only host view.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `lead.mjs`                | `bun run lead <command>`                                        | Lead service protocol v1 (`docs/2026-12-30/RFC-GENERIC-DSH-LEAD-PLUGIN.md`): `status`/`request`/`wait`/`cancel` for sessions, `serve`/`start`/`ensure`/`stop`/`pause`/`resume`/`drain`/`doctor` for the singleton service that owns both leases; stack `ensure`/`refresh`/`reset` run only from a verified clean `origin/main`; `merge` is a batched merge train on a dedicated gate checkout (merge profile, conflict bounce, binary split on gate failure, atomic push); `wave_gate` runs the full wave profile once; gate evidence is cached by tree SHA + profile + config; `walk_request` queues a walk, `walk_claim`/`walk_complete` open/close the single requester-bound walk window, and gate/stack requests wait while a walk window is active. `status --write-doc` regenerates `docs/progress/COORDINATION-STATUS.md`. Config: `.lead/service.json`. |
| `gate-affected-tests.mjs` | `bun scripts/gate-affected-tests.mjs --base <sha> --head <sha>` | Merge-profile step: selects tests affected by the candidate diff (`gate-affected.mjs`) — server domain directory, owning package, or scripts; shared/core/contracts/lockfile changes fall back to the full package test run; docs-only diffs run none.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `gate-verify.mjs`         | `bun run verify` / `bun scripts/gate-verify.mjs`                | Canonical verify chain (contracts → lint → format → typecheck → test, fail-fast) shared by humans and the wave gate. Streams child output; when the lead service sets `LEAD_GATE_RESULT_FILE`, writes a protocol-1 JSON summary naming the failed step with compact diagnostics; test step writes JUnit at `LEAD_JUNIT_FILE`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `run-gate-tests.mjs`      | `bun scripts/run-gate-tests.mjs --no-env-file test ...`         | JUnit test wrapper used by `package.json test` and the merge-profile migration step; `gate-test-runner.mjs` shares reporter-arg insertion and the valid empty report before `gate-affected-tests.mjs`; `junit-report.mjs` is the service-side focused parser (totals, failed file/suite/name, skipped, malformed/missing handling).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `rancher.mjs`             | `bun run rancher up \| status \| env \| forwards \| autoscale`  | Rancher Desktop infra: apply the local overlay (deleting one-shot Jobs first, so immutable Job templates cannot abort the apply), park autoscalers, scale in-cluster apps to 0, wait for Postgres, migrate; probe NodePorts + the ZITADEL forward                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

`bun run env ...` and `bun run dev:stack` mutating commands require the lead service's explicit `--owner`/`--run` (or
`NONAME_OWNER`/`NONAME_RUN_ID`); the host lease registry and stack state always live under the primary checkout, so
a lane worktree sees the same host fences. `status` is read-only and safe from any checkout.

Wrangler's dev registry and log file are kept under `.dsh/run/wrangler/{registry,logs}` rather than its default
user-profile config directory (`%APPDATA%\xdg.config\.wrangler` on Windows), where this host intermittently returned
`EPERM` on stack start/restart. Set `WRANGLER_REGISTRY_PATH` / `WRANGLER_LOG_PATH` only when deliberately overriding
those paths.

The lead service (`bun run lead serve`, or `bun run lead start` detached) owns both leases once started: `serve`
holds the `lead-service/host` identity from `.lead/service.json`, processes one queued request at a time and releases
the leases on exit. It is the only mutation path: sessions call
`lead request --kind merge|stack_ensure|stack_refresh|stack_reset|walk_request|walk_claim|walk_complete` and
`lead wait <id>`; they never acquire leases, start/stop/reset the stack, claim walks directly or push `main`.
`stack_reset` requires `--payload '{"confirm":true}'`. Walk claim opens one active window (requester-bound, expiry
`walkWindowMinutes`, default 30) and `walk_complete` closes it with the evidence; expiry releases claimed walks back
to `requested`. The service generates `docs/progress/COORDINATION-STATUS.md` (queue, stack, leases, active lanes,
walk window) on state changes; `serve --once` processes at most one queued request and exits (used by tests).

The local overlay deletes all NetworkPolicies: Rancher Desktop's k3s v1.37.2 enforces them, and its rules have no
peer for the Windows host, so host→NodePort traffic is reset while they exist. Staging/prod keep the base policies.

## Gates and ratchets

| Script                               | Command                                                             |
| ------------------------------------ | ------------------------------------------------------------------- |
| `check-contracts.mts`                | `bun run check:contracts`                                           |
| `check-deploy.mjs` (and `.test.mjs`) | `bun run check:deploy`, `bun run test:deploy`                       |
| `check-import-surface.mjs`           | `bun run check:surface`                                             |
| `check-docs-site.mjs`                | `bun run docs:check`                                                |
| `route-contracts.mts`                | report the ratchet counts (`--write` to record a deliberate change) |

## Setup, seeding and operations

| Script                                              | Entry point / trigger                                           |
| --------------------------------------------------- | --------------------------------------------------------------- |
| `init/zitadel-oidc.ts`, `init/platform-accounts.ts` | `bun run init:zitadel`, `bun run init:platform-accounts`        |
| `init/nango.ts`, `init/nango-connect.ts`            | `bun run init:nango`, `bun run init:nango:connect`              |
| `init/patch-secret.mjs`                             | Run inside `deploy/base/jobs/identity.yaml`; not a host command |
| `compose/*`                                         | Docker Compose hooks (the contributor path)                     |
| `deploy/client-r2.ts`                               | `bun run deploy:client-r2`                                      |
| `layouts.ts`                                        | `bun run layouts:reset`, `bun run layouts:reconcile`            |
| `classify-migrations.ts`                            | `bun run migrations:classify`                                   |
| `generate-workflow-sdk.mts`                         | `bun run generate:workflow-sdk`                                 |
| `ensure-sdk.mjs`                                    | `packages/client` dev/build                                     |
| `check-retention-triggers.mts`                      | Run by `deploy/base/jobs/retention-check.yaml` CronJob          |

Every script in this folder has a live caller: `package.json`, `docker-compose.yml`,
`deploy/base/jobs/identity.yaml`, `packages/client/package.json`'s dev script, a gate, or a test. A live caller is
the floor, not the verdict; see the review below.

## Periodic value review

Once per wave, and at minimum quarterly, the coordinator reviews every script and gate against these questions:

1. **What does it catch?** Name the last real failure it prevented, or the concrete failure class it is the only
   guard for. If neither can be named, it is a deletion candidate.
2. **Can it fail?** A gate needs a negative case (or a self-test) that proves its rule fires on the broken shape.
3. **Is there a cheaper correct tool now?** Prefer types, schemas, linters, dependency tools, and rendered-manifest
   validation over a repo-owned reimplementation of the same semantics.
4. **Does it block work where it matters?** `verify`, CI, or a scheduled job is enforcement; a command nobody runs is
   a report.
5. **Does a ratchet have an exit?** Every baseline needs an owner and the condition that removes it. Lowering a
   baseline is progress; a baseline that never moves is permanent debt.

Outcomes are **keep**, **keep as report**, **replace**, or **delete** (including moving a one-off to git history).
Record the date, the outcome and the next action here. A script is not kept merely because deleting it feels risky.

### Review — 2026-12-22

| Script                                      | Kind                  | Wired or triggered by                                | Outcome                                                                                                                                                          |
| ------------------------------------------- | --------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check-contracts.mts`                       | gate                  | `verify`                                             | Keep. Thin CLI over the shared helper; wire-interface baseline is 0.                                                                                             |
| `check-deploy.mjs`, `check-deploy.test.mjs` | gate + negative tests | `verify`                                             | Keep the invariant set. Replace the bespoke YAML/Kubernetes model with rendered manifests plus schema/policy tooling; keep the negative cases as policy tests.   |
| `check-import-surface.mjs`                  | gate + ratchet        | CI (`bun run check:surface`, client cycle step)      | Keep the rules. The 11/19/2/3 budgets are debt with exit conditions, not permanent allowances; reassess when paid down or a boundary tool covers the same rules. |
| `check-docs-site.mjs`                       | report                | `bun run docs:check` (not CI)                        | Keep as a report. Missing paths and dead links are objective; do not hard-gate `last_verified` age.                                                              |
| `generate-workflow-sdk.mts`                 | code generation       | `bun run generate:workflow-sdk`; drift test in suite | Keep. The drift test is the only enforcement; the command only writes.                                                                                           |
| `ensure-sdk.mjs`                            | dev cache             | client `dev`/`build`/`typecheck`                     | Keep for now. Retire when the build graph orders the SDK build itself; mtime is a heuristic.                                                                     |
| `layouts.ts`                                | ops CLI               | `bun run layouts:reconcile`, `bun run layouts:reset` | Keep reconcile. Reset is destructive and explicitly pre-launch; retire or guard it after launch.                                                                 |

## Local commands

```powershell
$env:NONAME_OWNER="lead-service"; $env:NONAME_RUN_ID="host"
bun run lead status --write-doc  # service, leases, stack, queue, lanes; writes COORDINATION-STATUS.md
bun run env status               # read-only host state (leases, stack generation/SHA, readiness)
bun run rancher status           # infra reachability; exit 0 only when every port answers
bun run rancher up               # converge infra, then run Postgres migrations
bun run lead request --kind stack_ensure --json  # ask the service to start the stack
bun run seed:demo                # demo store/users/layouts (needs API + ZITADEL; service-held DB)
```

The API port is `PORT` in the root `.env` (default `3100`). On Windows check
`netsh int ipv4 show excludedportrange protocol=tcp` when a bind fails; set `PORT` outside the reserved blocks and
`bun run dev:stack` passes the same origin to the edge.
