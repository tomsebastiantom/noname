# Lead — local dev stack repair and scripts cleanup (2026-12-14)

**Status:** fixed and verified live; changes are uncommitted in the working tree.

## Root causes

1. **Rancher Desktop k3s v1.37.2 enforces NetworkPolicy.** The local overlay applies the base
   policies, and those rules have no peer for the Windows host (it is neither a pod nor a namespace).
   Every host→NodePort connection was reset once the policies existed; the ZITADEL `rdctl` forward
   (API-server path) was unaffected. This also made `drizzle-kit migrate` spin forever on
   `127.0.0.1:30432`, which is why `pnpm rancher up` appeared to hang at migration.
2. **API port 3100 is in a Windows excluded range** (`3081–3180` on this boot), so binding it gives
   `EACCES`. The port is now configuration: `PORT` in root `.env` (set to `3300` here).
3. **`svc/s3` had lost its NodePort** (`ClusterIP 9000` vs overlay `NodePort 30900`).
4. **Stale addresses:** root `.env` had ClickHouse `30124` (actual `30123`); `packages/server/.env`
   still pointed at the old WSL k3s address `172.29.7.40`.
5. **Overlay re-apply failed on immutable Jobs** (`keto-migrate`), and the overlay apply started
   in-cluster app pods/HPA on a 4 GiB VM, leaving Postgres `Pending` with `Insufficient memory`.

## Changes

- `scripts/rancher.mjs`: delete one-shot Jobs before applying the overlay; scale in-cluster app
  deployments to 0 before and after apply; wait for `deploy/postgres`; drop the redundant
  `migrate`/`clickhouse-migrate` Jobs after apply (the host runs both migrations); probe
  `CACHE_REDIS_URL` too; invoke `pnpm` via `cmd.exe` on Windows so it can spawn; include
  `result.error` in failures.
- `scripts/dev.mjs`: API port from root `.env`'s `PORT` (default 3100); pass the same origin to
  wrangler with `--var API_ORIGIN:http://127.0.0.1:<port>` (no literal `--` argument).
- `scripts/verify-ui.mjs`, `packages/seeding/src/identity.ts` (+ test): follow `PORT`.
- `deploy/overlays/local/kustomization.yaml`: delete all NetworkPolicy objects locally; delete
  `network.yaml` (its rules cannot work for the host and were documented as unenforced).
- `deploy/base/network/*`, `deploy/README.md`, `apps/docs/.../local-stack.md`,
  `docs/2026-11-11/LOCAL-RANCHER-ENV.md`, `scripts/README.md`: corrected the enforcement note and
  removed references to deleted scripts/files.
- Deleted dead/one-off files: `scripts/k8s.mjs`, `cluster-env.mjs`, `init-dbs.*`, `init-s3.sh`,
  `apply-owner-decisions.mts`, `build-audit-reconciliation.mjs`, `build-closeout-sections.mjs`,
  `build-work-queue.mts`, `lib/row-state.mjs`, `rewrite-keto-ids.mjs`, `probe-admin-content.mjs`,
  `pay-checkout.mjs`, `drive-paid-leg.mjs`, `verify-commerce-provider.mjs`, `set-provider-key.mjs`,
  `move-module.mjs`, `workflow-smoke*.ts`, `open-app-browser.mjs`, `attach-app-cdp.mjs`;
  `deploy/overlays/local/network.yaml`; and the dead `deploy/overlays/local/nodeports.yaml`.
- Second cleanup pass: deleted the stale/rotted `scripts/comms-load.ts` (`comms:load` removed from
  `package.json`) and the completed one-off `scripts/backfill-audit-chain.ts` (updated the evidence
  schema comment). The folder went from 46 top-level scripts to 24 scripts (+ README), each wired in
  `package.json`, a deploy manifest, a gate, or a current reference; see `scripts/README.md`.
- Usage audit (requested by owner): checked every remaining script for a real caller instead of
  trusting doc references. `init/*`, `compose/*`, `layouts.ts`, `seed-demo-evidence.mts`,
  `classify-migrations.ts`, `comms-backfill.ts`, `deploy/client-r2.ts`,
  `generate-workflow-sdk.mts`, and `ensure-sdk.mjs` all have a live call site (`package.json`,
  `docker-compose.yml`, `deploy/base/jobs/identity.yaml`, or `packages/client/package.json`);
  `patch-secret.mjs` is run by the identity Job. Removed two doc-referenced-only one-offs:
  `preview-staging-checks.mjs` (preview RFC verification already closed) and
  `agent-cost-report.mjs` (DSH cost analysis, not a product operation; the current docs index now
  says the script is in git history). Kept three manual operator tools with no automated caller
  because their operations cannot be replaced by code: `edge-assertion-keys.ts`,
  `pg-guardrails.mjs`, `keto-snapshot.mts`. Owner then asked for those manual tools to be removed
  too: deleted all three and updated the two code comments that pointed at them. Folder is now
  19 scripts + README, each with a live caller. Historical dated docs still mention the removed
  tools.
- Reference cleanup: removed the last removed-script names from the current doc indexes
  (`docs/README-2026-10.md`, `docs/README-2026-12.md`); `apps/`, `deploy/`, `scripts/`, and
  `packages/` have no live reference to any removed script. Dated docs and progress ledgers keep
  their historical wording by convention.
- Demo evidence removal (owner): deleted `scripts/seed-demo-evidence.mts` and its
  `packages/verticals/src/commerce/demo-order-evidence.ts` helper + export; `seed:demo:commerce`
  and `seed:demo:full` are now just the seeder CLI. The API-only guard test keeps its import
  check and drops the script-existence assertion.
- One-off server tools removed (owner): `packages/server/tools/keto-prefix-tuples.mts` (finished
  SRV-ID-02 tuple rewrite), `apply-doc-schema-version.mts`, and `apply-evidence-immutability.mts`
  (both applied one-off data operations). No live code/config references them; remaining tools
  are the test/gate helpers plus the retention Job script.
- Fixed the tools-folder pattern fully (owner): moved the retention CronJob script out of
  `packages/server/tools` to `scripts/check-retention-triggers.mts`, fixed its corrupted
  UTF-16/replacement-character encoding to plain UTF-8, and repointed the CronJob + network comment.
  Added `packages/server/tools/README.md` listing the five test/gate helpers and why they live
  there. Removed the legacy comms backfill entirely (script, `comms:backfill` entry, the
  `notifications/backfill.ts` implementation and its integration test) per owner decision.
- Helpers moved beside their tests (owner decision): deleted the `packages/server/tools` folder;
  `route-contracts.test-helper.ts`, `contract-type-homes.test-helper.ts`,
  `vocabulary-homes.test-helper.ts`, `pure-helpers.test-helper.ts`, and
  `home-layout-key.test-helper.ts` now live in `packages/server/src/` beside the guard tests,
  with the snapshot/allow-list JSON beside them. Updated the six test imports, both
  `scripts/check-contracts.mts` / `route-contracts.mts` imports, path strings inside the helpers,
  `biome.json`, and `tsconfig.build.json` (`exclude` now includes `src/**/*.test-helper.ts`).
  Helpers typecheck via the normal server tsconfig and are excluded from the build.
- Client guard ownership fixed and path-literals migration completed (owner):
  - moved the three client ratchet helpers/tests out of `packages/client/tools` and
    `packages/server/src` into `packages/client/src/` as tests next to their helpers
    (`boundary-casts`, `no-hardcoded-copy`, `path-literals`), with `path-literals.snapshot.json`
    beside them; deleted `packages/client/tools` and updated scripts/tests.
  - replaced the 7 `/api/...` literals with shared contract helpers: `capabilityPath`
    (`@noname/contracts`), `edgeSchemaPath` / `EDGE_EXPERIENCE_RENDERED_PATH`
    (`@noname/contracts/edge`, also re-exported), `notificationStreamPath`, and
    `previewRoutes.exit`.
  - deleted `path-literals.snapshot.json` and `scripts/path-literals.mts`; removed path-literals
    reporting from `scripts/check-contracts.mts`; the test is now zero-tolerance
    (`countPathLiterals()` must be `{}`).
  - checks: client guard tests 13/13 + path-literals zero; `@noname/contracts` and
    `@noname/client` typecheck; `pnpm check:contracts`; `pnpm check` exit 0.
- Boundary-casts migration completed (owner): replaced the 10 cast sites in
  `auth/config.ts` (parsed OIDC schema), `core/forms-api.ts` (envelope schema, no generic),
  `data/login-branding.ts` (`apiFetchDataParsed` + recorded type guards), and `lib/api.ts`
  (raw generic transports replaced by internal `unknown` fetchers; `parseApiData` for parsed
  envelope reads; new `apiFetchOptionalParsed` for non-envelope boot JSON; `apiFetchData` /
  `apiFetchDataOptional` / `apiFetch` / `apiFetchOptional` removed). Deleted
  `boundary-casts.allow.json` and `scripts/boundary-casts.mts`; `check-contracts` no longer
  reports cast counts; `boundary-casts.test.ts` is now zero-tolerance (`countCasts()` = `{}`).
  Evidence: client guard tests 22/22; client & contracts typecheck; `pnpm check:contracts`;
  `pnpm check` exit 0.
- Contract-type-homes exception removed (owner): renamed the browser SDK's internal
  `AnalyticsEvent` to `BrowserAnalyticsEvent` (not publicly exported), updated its two uses,
  deleted `contract-type-homes.allow.json`, and simplified the guard/test to zero-tolerance
  (no allowlist). Verified: browser-sdk typecheck; contract-type-homes test 1/1;
  `pnpm check:contracts`; `pnpm check` exit 0.
- Local untracked env fixes (not committed): root `.env` `PORT=3300`,
  `NANGO_WEBHOOK_BASE_URL=http://localhost:3300`, `CLICKHOUSE_URL=http://127.0.0.1:30123`;
  `packages/server/.env` stale addresses updated to `127.0.0.1`.

## Evidence

| Check | Result |
|---|---|
| `pnpm rancher status` | all 9 ports reachable (HTTP probes on ClickHouse/Vault/Keto/S3/ZITADEL) |
| `kubectl -n noname get netpol` | none (local cluster) |
| `pnpm dev:stack` | `stack ready in 52.1s`; API 3300, edge 8787, client 5173 |
| `curl --resolve yogastore.localhost:5173:127.0.0.1 .../api/tenants/resolve/yogastore` | 200 `{slug:"yogastore"}` |
| `pnpm verify:ui` | **5/6**; storefront copy check fails on `"Get started"` (rendered page shows the current demo layout copy), other five pass |
| `pnpm check:deploy` | deploy ok — 25 NetworkPolicies, 55 required edges |
| `pnpm test:deploy` | fail 0 |
| `pnpm check` | exit 0 (7 pre-existing warnings) |
| `pnpm check:contracts` | exit 0 |
| `pnpm exec vitest run packages/seeding/src/identity.test.ts` | 4/4 |
| `pnpm --filter @noname/seeding typecheck` | exit 0 |
| `pnpm docs:check` | 14 pre-existing `cited-path` errors in unrelated architecture/concept docs |
| biome on changed code files | clean |

## Resume

The cluster is healthy and the dev stack is running from the current source (API `:3300`, edge
`:8787`, client `:5173`) in managed background job `pwsh-bdcaf90bef15451e`. If it is gone:

```powershell
pnpm rancher forwards   # ZITADEL :8080 (Rancher owns the other NodePorts)
pnpm rancher status     # expect all reachable
pnpm dev:stack          # API from .env PORT (3300), edge follows, client 5173
```

Follow-up: the storefront copy assertion was fixed to accept either seeded CTA (`Explore` for the
full/commerce demo, `Get started` for the platform-only demo), and the docs citations were updated
so `pnpm docs:check` reports 0 errors. Before that re-run completed, the owner asked for both
browser scripts to be removed: `scripts/verify-ui.mjs` and `scripts/smoke-browser.mjs` are deleted,
`pnpm verify:ui`/`smoke:browser` are removed from `package.json`, and the contract records that the
UI gate is currently a gap pending a proper e2e-test suite.
