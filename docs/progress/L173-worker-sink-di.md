# L173 - worker error-observation sink dependency injection + lead stack wiring test

**State:** code and reviewed docs merged/pushed at `b04938de` (now in `origin/main` `6241c99d`); both wave-gate attempts failed on unrelated load-timeout guards; final ledger merge pending; live walk deferred (infrastructure down)
**Branch / SHA:** `lane/L173-worker-sink-di` @ `228b3ffa436e0b4de2bc4c040afdf59e7da1176a` (merged as `b04938de3393d31a1275d7a9f4edeea09df7f9cd`; base `b64e1beb`; this ledger update follows)
**Wave:** follow-up to L168/L169 residuals (worker failure sink global; lead stack-command test only pinned the pure helper)
**Owns:** `packages/server/src/kernel/runtime/bullmq-workers*.ts`, worker/domain/route/composition wiring listed below, `scripts/lead-core.test.mjs`, `docs/2026-12-31/ADR-L173-WORKER-ERROR-SINK-DI.md`, this ledger
**Updated:** 2026-12-31T22:02:00Z

## Root cause

`kernel/runtime/bullmq-workers.ts` held the worker error-observation sink in a process-wide
`workerObservation` const holder registered by `composition/observability-errors.ts`.
`createTracedWorker` therefore silently depended on composition order and every worker shared one
mutable sink; tests mutated the same global. L169 tested `stackCommandArgs` only in isolation, so the
production `lead.mjs` -> `runCommand(base, stackCommand(mode))` path that had duplicated
`scripts/dev.mjs` was not covered.

## Done

- Removed `workerObservation`, `registerWorkerErrorObservationSink`, and the implicit default sink in
  `recordWorkerFailure`. `createTracedWorker` requires `errorSink: ErrorObservationSink | null`;
  `runTracedJob`'s final-failure callback defaults to `null`; `workerFailureHandler(sink)` is the
  single binding helper used by both the factory and tests.
- Removed the registration from `composition/observability-errors.ts`; its comment no longer claims
  the sink is registered.
- Made the sink required at every layer: every worker-owning domain/route option bag has
  `workerErrorSink: ErrorObservationSink | null`, every worker start function has a required
  `errorSink` argument/field, and every worker-owning factory is wrapped by the new
  `composition/worker-domains.ts`. That module binds `observabilityErrors.service` once and exposes
  one composition method for each of the 12 worker-owning factories: notifications
  (tx/bulk/broadcast), analytics, integrations (extension delivery + provider events), LLM refresh
  composition, webhooks, agent, tenant catalog, tenant provisioning repair, workflows, schedules,
  eval, and tenant-registry provisioning. `bootstrap.ts` creates
  `const worker = createWorkerDomains(observabilityErrors.service)` and uses it for all 12; all 14
  `createTracedWorker` call sites now take an explicit sink. Tests and worker-disabled compositions
  pass `null` explicitly; the live-eval LLM composition passes `null` (no refresh worker without an
  audit sink).
- Tests:
  - `bullmq-workers-failure.test.ts` injects handlers instead of registering a process sink; adds a
    per-worker sink-isolation case.
  - `bullmq-workers-injection.test.ts` mocks BullMQ `Worker` and exercises the real
    `createTracedWorker` binding: two workers route failures only to their own sink; a second test
    proves an explicit `null` worker records nothing while an observed worker records once. Both
    assertions fail on parent `b64e1beb` because its factory ignores the sink argument and its only
    sink is the unregistered global.
  - `scripts/lead-core.test.mjs` adds a production-path test: enqueue `stack_refresh`, run
    `lead serve --once` against a stub configured as `["bun", ".dsh/stub-stack.mjs"]`, and assert the
    stub receives exactly `["ensure", "--owner", "svc", "--run", "host-run", "--json"]` (no duplicated
    script path). This is an invariant/regression guard and passes on parent `b64e1beb`; it is
    labelled as such in the test, ADR and here.
- Fixed the bootstrap-size ratchet hit by the first implementation: extracted the production sink
  binding to `composition/worker-domains.ts`; `bootstrap.ts` is now 974 split lines (`<= MAX_LINES
  985`). `bootstrap-size.test.ts` passes (2/2).
- Reviewer findings addressed (initial reviews pinned `a4af9c41`):
  - Standards S-1 P1: explicit-null test was vacuous/parent-passing -> strengthened as above.
  - Standards S-2 P2 / Spec F2 P1: optional sink fields and defaults -> made required on all
    domain/route option bags and worker start args; all tests/disabled compositions pass explicit
    `null`; composition wrapper added.
  - Spec F1 P1: bootstrap-size guard red -> fixed by extraction; guard green.
  - Standards S-3 P3 / Spec F3 P2: guards not labelled -> labelled in test, ADR and ledger.
  - Spec F4 P3: stale observability-errors comment -> updated.
  - Spec F5 P3: ledger stale -> updated.
- Delta re-checks on `82b50ccf`: Standards/Architecture **PASS** (S-1, S-2, S-3 closed, no new
  findings); Spec **PASS** (F1-F5 closed, no new findings).
- ADR decision record: `docs/2026-12-31/ADR-L173-WORKER-ERROR-SINK-DI.md`.

## In flight

- Final ledger update (`29b4c6d1`) awaiting a docs-only merge request through the restarted lead
  service. Wave-gate attempts failed on pre-existing repo-scan guard timeouts under parallel load
  (details in Gates/Evidence); no lane defect is open. No review work remains.

## Next

1. Merge the final ledger update through the lead service.
2. Release the L173 worktree reservation and update timeline.
3. Note the wave-gate guard-timeout residual for the coordinator/environment follow-up.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-31 | Remove the process-wide worker sink holder and inject the sink explicitly | Keep const holder (like Tracing's `tracingState`); service locator; required factory parameter + composition threading | Required sink on `createTracedWorker`, domain/route option bags and worker starts; `composition/worker-domains.ts` binds the production service | Removes mutable global and hidden registration order; omission is a type error at every layer; matches explicit DI used elsewhere in composition | Revert the lane commit (restores old global path); no compatibility layer kept |
| 2026-12-31 | Respect the bootstrap line ratchet without raising it | Raise `MAX_LINES` with justification; inline per-call wrappers | Extract production worker-dep binding to `composition/worker-domains.ts`; bootstrap calls its 12 methods | Keeps `bootstrap.ts` shrinking (974 <= 985) and gives one composition binding point; no budget relaxation | Revert the lane commit |
| 2026-12-31 | Pin lead-service stack args at the production `serve --once` path | Pure helper test only; refactor `lead.mjs` for importability; spawn the CLI with a stub stack command | Production regression test spawning `lead serve --once` with a stub stack command that records `process.argv` | Exercises `stackCommand` + `runCommand` wiring where the duplication actually occurred, without mocking internals or restructuring the CLI; intentionally parent-passing invariant guard | Revert only the test delta |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Server typecheck | `bun run --filter @noname/server typecheck` | 0 | 1,288 files, no errors |
| Worker/workflow/bootstrap tests | `bun --no-env-file test --timeout=60000 packages/server/src/kernel/runtime/bullmq-workers-failure.test.ts packages/server/src/kernel/runtime/bullmq-workers-trace.test.ts packages/server/src/kernel/runtime/bullmq-workers-injection.test.ts packages/server/src/domains/worker-disable.test.ts packages/server/src/domains/workflows/event-worker.test.ts packages/server/src/domains/agent/worker-run.test.ts packages/server/src/domains/agent/worker-limiter.test.ts packages/server/src/domains/workflows/index.test.ts packages/server/src/bootstrap-size.test.ts` | 0 | 56 pass / 0 fail across 9 files |
| Handler-wiring integration | `bun --no-env-file test --timeout=60000 packages/server/src/domains/run-tree/handler-wiring.integration.test.ts` | 0 | 0 pass / 7 skip / 0 fail (DB-gated) |
| Lead stack tests | `bun --no-env-file test scripts/lead-core.test.mjs -t "stack"` | 0 | 5 pass / 0 fail |
| Bootstrap size guard | `bun --no-env-file test packages/server/src/bootstrap-size.test.ts` | 0 | 2 pass / 0 fail; bootstrap 974 split lines <= 985 |
| Lint | `bun run lint` | 0 | 1 pre-existing warning in `DocumentHistoryPanel.tsx` |
| Contracts | `bun run check:contracts` | 0 | routes 468, responders 446, validated 375 |
| Format check | `bun run format:check` | 0 | all formatted |
| Merge profile (lead service, `mybz5gnz-b2db6f3a`) | request `merge` target `228b3ffa`; base `b64e1beb` | 0 | merged/pushed `b04938de`; contracts/typecheck/lint/format exit 0; migration tests 22 pass/0 skip/0 fail; affected tests 6,655 tests / 0 failures / 167 skipped / 26,783 assertions (653,386 ms) |
| Wave gate (attempt 1) | request `mybzm5sd-8a315032` on `b04938de` | 1 | `verify` test step failed: 10,021 tests / 2 failures / 170 skipped / 47,217 assertions (540.5s); failures are 30s timeouts in pre-existing `duplicate-seams-guard.test.ts` and `encoding-guard.test.ts` |
| Wave gate (attempt 2) | request `myc0bc3h-bd3ba728` on `6241c99d` | 1 | `verify` test step failed: 10,022 tests / 1 failure / 170 skipped / 47,217 assertions (283,383 ms); 30s timeout in pre-existing `extensions-fetch-guard.test.ts` |

Affected-test gate attempts on the lane before merge:
- initial `--head a4af9c41`: 6,487 pass / 167 skip / 1 fail (bootstrap-size guard); fixed by extraction.
- rerun at `82b50ccf`: 6,487 pass / 167 skip / 1 fail (`dev-cli.test.mjs > failed --no-kill start...`
  30s timeout); file passed 5/5 isolated.
- rerun at `82b50ccf`: 6,485 pass / 167 skip / 3 fail (`dev-cli.test.mjs > CLI status...` and two
  `http-tracing-preloaded.test.ts` 30s timeouts); both files passed 7/7 isolated.
- The merge-profile affected gate then passed on the merged tree (6,655 tests, 0 failures).

Note: `bun run check:surface` is not part of the merge/wave gate; a manual run exits 1 on pre-existing
over-budget counts (transactions-in-adapters 12/11, ports-over-120 23/19) and lists none of this lane's
files.

## Evidence

- Worker sink DI: `docs/2026-12-31/ADR-L173-WORKER-ERROR-SINK-DI.md`; targeted tests above.
- Stack wiring production regression guard: `scripts/lead-core.test.mjs` test at line ~305; passes
  through real `lead serve --once` with stub stack argv assertion; parent-passing (documented above).
- Parent-failing new-behavior cases: `bullmq-workers-injection.test.ts` "routes each worker's final
  failure only to its injected sink" and "records only the observed worker when another worker gets an
  explicit null sink" (both fail on `b64e1beb` because `createTracedWorker` ignores the sink args and
  no global sink is registered); `bullmq-workers-failure.test.ts` cases fail at import on parent
  because `workerFailureHandler` does not exist there.
- Bootstrap ratchet: `bootstrap.ts` 974 split lines (`bootstrap-size.test.ts` 2/2 pass).
- Review baseline: `a4af9c41` initial reviews; fix commit `6f5ee415`; delta reviews PASS at
  `82b50ccf`.
- Merge request `mybz5gnz-b2db6f3a` done: target `228b3ffa`, base `b64e1beb`, merged/pushed
  `b04938de` (tree `c239f833`). Earlier request `mybz40sh-65e06429` failed before gating because I
  supplied a wrong full-SHA suffix; retried with the exact commit.
- Affected-test timeouts: every timed-out file (`scripts/dev-cli.test.mjs`,
  `packages/server/src/http-tracing-preloaded.test.ts`) passed in isolation on `82b50ccf`; the lane
  touches neither test nor its subject code. They were load-sensitive timeouts during the failed
  shared-stack period; the merge-profile parallel affected gate passed with 0 failures.
- Wave-gate attempt 1 timed out on two pre-existing repo-scan guards
  (`duplicate-seams-guard.test.ts`, `encoding-guard.test.ts`) while stack generation 69 was starting.
  Both guard files pass isolated on this tree (14/14 in 24.00s; the slow duplicate-seams scan is
  6.8-15.8s warm); the failures are 30s timeouts under full-suite parallel load, not assertions.
  Attempt 2 requested after the stack refresh settled.
- Wave-gate attempt 2 timed out on a third pre-existing repo-scan guard
  (`extensions-fetch-guard.test.ts`). The shared stack generation 70 at `6241c99d` was in `failed`
  (`not ready within 300s: api`), and the lead service process died during the run on an EPERM rename
  of `requests.json`; I restarted it with `bun run lead start --takeover` (PID 376148, started
  2026-12-31T22:01:28Z). The wave-gate failure is recorded as a load-timeout residual, not a lane
  assertion failure.

## Live walk

**Skipped/deferred - infrastructure down.** The shared stack was in `state: failed` at `b64e1beb`
(generation 68, `not ready within 300s: api`), and the owner instructed to skip the live walk until
infra is back. This lane changes only platform-internal worker wiring and a lead-service test; no
HTTP/user-facing surface changed. Walk evidence is therefore not claimed; the walk is queued for the
environment owner once the stack is healthy. Stack generation 69 at `b04938de` was starting.

## Blockers

- none for the lane (wave gate pending, not blocked)

## Resume here

> Lane merged at `b04938de`; wave gate `mybzm5sd-8a315032` pending behind stack refresh; live walk
> deferred until the shared stack is healthy. Next: record the wave gate result, commit this ledger
> update and merge it if needed, then release the worktree reservation.
