# Issue closure — seven open issues (2026-12-23)

Scope: **E-02, E-04, R-02, R-03, R-06, OP-01, OP-03** from `docs/progress/ISSUES.md`.
No schema or migration change. Branch `lane/L86` on top of `0974e10f`.

## Why the readiness fixes share one decision (OP-01 / OP-03)

`/health` must stay liveness-only: a replica whose IdP is down is still running, and a liveness probe that restarts it
would make the outage worse. The misleading signal was **readiness**. `/ready` gated only on Postgres and draining while
it called itself ready for sign-in, and `scripts/dev.mjs` treated API/edge `/health` as "the stack is ready".

The identity provider is now a readiness dependency:

- `createZitadelReadinessProbe` (`kernel/auth/zitadel/issuer-readiness.ts`) reads the ZITADEL OIDC discovery document with
  the shared 5 s JWKS budget, caches the answer for 5 s and single-flights concurrent probes. A failure is `false`, never
  an exception.
- `/ready` reports `checks.identityReady` and returns 503 when it is false. The deployment readiness probe has a 10 s
  timeout (the default 1 s is shorter than the bounded IdP fetch).
- The edge has its own `/ready` that calls the origin `/ready`. `scripts/dev.mjs` now waits for API and edge `/ready`
  instead of `/health`, so "stack ready" means the origin's hard dependencies were reachable and both layers answered.

Risk accepted and bounded: if ZITADEL is down, the API's readiness fails and an orchestrator removes API replicas from
service — including public storefront traffic. That is the intended meaning of readiness ("sign-in works") here; the
liveness probe is unchanged. The cached probe limits IdP traffic to one discovery request per 5 s per process.

## E-02 — ClickHouse readiness probe

Root cause: the exec probe (`clickhouse-client --query "SELECT 1"`) inherited Kubernetes' 1 s per-attempt timeout; spawning
the client and connecting can exceed that under node contention, so readiness flapped and removed ClickHouse from the
Service. `deploy/base/infra/clickhouse.yaml` now sets `timeoutSeconds: 10`; cadence and failure threshold are unchanged.

## E-04 — flaky agent-jwt tamper test

Root cause was the test, not the verifier: replacing the last two base64url characters with `xx` is a no-op when the
signature ends in `xw`. The final character's low bits are padding; `xw` and `xx` decode to the same 256 bytes, so the
token still verifies. A fresh RSA key per run gives a 1/256 chance of `xw`. The test now flips a bit in the **decoded**
signature and re-encodes it, so the bytes always differ.

## R-02 — replay deletion count

Root cause: `ALTER TABLE … DELETE` is a mutation; its command response `summary.written_rows` is not a reliable
deleted-row count on every ClickHouse version (some report 0 after a real delete). The old fallback returned
`batch.length` — the number of ids requested — so the retention audit could overstate removals.

The adapter (`analytics/adapters/clickhouse.ts`) now counts rows matching the exact predicate before the mutation, runs the
`mutations_sync = "2"` delete, counts again, and returns `before - after`. A zero pre-count skips the mutation. The
function's contract changed from "trust the summary, else the request" to "measured difference"; its one caller
(the retention sweep) already treats the number as what was actually removed.

## R-03 — replay availability

Root cause: the list probed only `storageKeys[0]`. Every recorded chunk opens with `Meta + FullSnapshot`
(`browser-sdk/src/modules/replay.ts`) and the player merges surviving chunks, so later chunks are independently
playable; hiding the session when only the first blob is gone discarded playable recordings. The list now probes the
first, middle and last chunk (all chunks when there are at most three) and keeps the session if any sample is
`present`. If no sample is present and a probe was `unavailable` or threw, it still returns the existing 503 rather
than treating an outage as data loss.

## R-06 — eval verdict on unverified checks

Root cause: `EvalResult.passed` was derived only from error-level failures, while an error-level `skip` increment
`counts.unverified`; a browser-fleet outage therefore produced zero failures and `passed: true`. The release-verdict
layer already downgraded `unverified` counts, but direct consumers (CLI exit code, gate evidence) saw a pass.

`evaluateChecks` now requires `counts.unverified === 0` as well as no error-level failure. The server gate decision is
three-valued: error failure → `blocked`, required unverified checks → `unverified`, otherwise the run result's verdict.
Release-verdict lookup already understands `decision: "unverified"`. Cache eligibility already refused unverified runs;
skipped checks are still skips, not failures. Existing tests that asserted `passed: true` alongside required skips were
updated to assert the unverified verdict.

## OP-03 follow-through

In addition to switching `dev.mjs` to `/ready`, the dev health poll timeout is 10 s so it can outwait the edge's own
10 s origin-readiness call. `noname-dev` skill notes updated: wait for `/ready 200` for API and edge; local Rancher
symptom is now `/health 200` with `/ready 503`.

## Verification

- `pnpm -r typecheck` — exit 0.
- `pnpm check` — 2773 files, no findings.
- `pnpm check:contracts` — 0 wire-named declarations outside contracts.
- `pnpm check:deploy` — deploy OK (25 NetworkPolicies, 3 HPAs, 1 ScaledObject, 3 PDBs, 3 CronJobs, 36 manifests).
- `pnpm test:deploy` — 93 pass.
- Scoped unit suites: 13 files / 96 tests pass (health, ZITADEL readiness, observability, ClickHouse adapter,
  replay sessions, eval gate, agent-jwt, bootstrap size, duplicate seams, workers readiness/health/route manifest).
- All `packages/eval` tests: 31 files / 182 passed, 1 skipped.
- Full `pnpm test` on the rebased lane: **1044 files / 7202 tests passed**, 30 files / 131 tests skipped
  (1074 files / 7333 total), exit 0.
- Live on the merged `main` (`6a55585d`) against the owner-managed stack: API `/health` 200, API `/ready` 200 with
  `checks.identityReady: true`, edge `/ready` 200.

## Live walk — owed, to do together

Preconditions: the owner's API `:3300`, edge `:8787`, client `:5173` are listening and a store admin is signed in.

1. **AG-01** — `/admin/settings/agents`: Owner shows display name + email; raw id is tooltip/copy; a viewer without
   `scope:manage`/`auth:manage` sees the name without email; unresolved owner shows "Unknown user" + copyable id.
2. **AIG-01** — an agent's `generateContentDraft` for `product` and `auth_provider` is accepted on the first attempt
   with the required fields present (no missing-field refusal).
3. **AIG-02** — a refused content proposal reports `attempts` + `tokens`, the run total includes those tokens, and a
   run crossing the ceiling reports `token_ceiling`/`budget_exhausted`.

No live walk was run in this session; the owner asked to do it together.
