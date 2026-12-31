# L173 — worker error-observation sink dependency injection + lead stack wiring test

**State:** initial reviews raised P1/P2 findings; fixes implemented and verified; both delta re-checks PASS; merge pending
**Branch / SHA:** `lane/L173-worker-sink-di` @ `6f5ee4150614f0bd98c6dd4e055b20f1e870c9ab` (last code/test/ADR fix commit; base `origin/main` `b64e1beb`; the docs commit on this branch contains this ledger)
**Wave:** follow-up to L168/L169 residuals (worker failure sink global; lead stack-command test only pinned the pure helper)
**Owns:** `packages/server/src/kernel/runtime/bullmq-workers*.ts`, worker/domain/route/composition wiring listed below, `scripts/lead-core.test.mjs`, `docs/2026-12-31/ADR-L173-WORKER-ERROR-SINK-DI.md`, this ledger
**Updated:** 2026-12-31T19:50:00Z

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
  eval, and tenant-registry provisioning. `bootstrap.ts` creates `const worker =
  createWorkerDomains(observabilityErrors.service)` and uses it for all 12; all 14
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
    labelled as such in the test, ADR and here. L169 had only the pure helper test.
- Fixed the bootstrap-size ratchet hit by the first implementation: extracted the production sink
  binding to `composition/worker-domains.ts`; `bootstrap.ts` is now 974 split lines (`<= MAX_LINES
  985`). The `bootstrap-size.test.ts` guard passes (2/2).
- Reviewer findings addressed (initial reviews pinned `a4af9c41`):
  - Standards S-1 P1: explicit-null test was vacuous/parent-passing -> strengthened as above; delta
    re-check requested.
  - Standards S-2 P2 / Spec F2 P1: optional sink fields and defaults -> made required on all
    domain/route option bags and worker start args; all tests/disabled compositions pass explicit
    `null`; composition wrapper added.
  - Spec F1 P1: bootstrap-size guard red -> fixed by extraction; guard green.
  - Standards S-3 P3 / Spec F3 P2: guards not labelled -> labelled in test, ADR and ledger.
  - Spec F4 P3: stale observability-errors comment -> updated.
  - Spec F5 P3: ledger stale -> this update.
- Delta re-checks on `82b50ccf`: Standards/Architecture **PASS** (S-1, S-2, S-3 closed, no new
  findings); Spec **PASS** (F1-F5 closed, no new findings).
- ADR decision record: `docs/2026-12-31/ADR-L173-WORKER-ERROR-SINK-DI.md`.

## In flight

- Request merge through the lead service; resolve merge-gate issues if any.

## Next

1. Request lead-service merge of the lane HEAD (`82b50ccf` + this docs commit).
2. Resolve merge-gate issues if any; run merged-tree `wave_gate`.
3. Record wave-gate result, release the L173 worktree reservation, update timeline.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-31 | Remove the process-wide worker sink holder and inject the sink explicitly | Keep const holder (like Tracing's `tracingState`); service locator; required factory parameter + composition threading | Required sink on `createTracedWorker`, domain/route option bags and worker starts; `composition/worker-domains.ts` binds the production service | Removes mutable global and hidden registration order; omission is a type error at every layer; matches explicit DI used elsewhere in composition | Revert the lane commit (restores old global path); no compatibility layer kept |
| 2026-12-31 | Respect the bootstrap line ratchet without raising it | Raise `MAX_LINES` with justification; inline per-call wrappers | Extract production worker-dep binding to `composition/worker-domains.ts`; bootstrap calls its 12 methods | Keeps `bootstrap.ts` shrinking (974 <= 985) and gives one composition binding point; no budget relaxation | Revert the lane commit |
| 2026-12-31 | Pin lead-service stack args at the production `serve --once` path | Pure helper test only; refactor `lead.mjs` for importability; spawn the CLI with a stub stack command | Production regression test spawning `lead serve --once` with a stub stack command that records `process.argv` | Exercises `stackCommand` + `runCommand` wiring where the duplication actually occurred, without mocking internals or restructuring the CLI; intentionally parent-passing invariant guard | Revert only the test/kaizen delta |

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
| Format check | `bun run format:check` | 0 | all 3,368 files formatted |
| Affected-test gate (initial) | `bun --no-env-file scripts/gate-affected-tests.mjs --base b64e1beb --head a4af9c41` | 1 | 6,487 pass / 167 skip / 1 fail (bootstrap-size guard); fixed by extraction |
| Affected-test gate (rerun 1) | same, `--head 82b50ccf` | 1 | 6,487 pass / 167 skip / 1 fail: `dev-cli.test.mjs > failed --no-kill start...` 30s timeout; file passed 5/5 isolated on the same tree |
| Affected-test gate (rerun 2) | same, `--head 82b50ccf` | 1 | 6,485 pass / 167 skip / 3 fail: `dev-cli.test.mjs > CLI status...` 30s timeout + `http-tracing-preloaded.test.ts` two 30s timeouts; both files passed 7/7 isolated on the same tree (10.31s) |

Note: `bun run check:surface` is not part of the merge/wave gate; a manual run exits 1 on pre-existing
over-budget counts (transactions-in-adapters 12/11, ports-over-120 23/19) and lists none of this lane's
files.

## Evidence

- Worker sink DI: `docs/2026-12-31/ADR-L173-WORKER-ERROR-SINK-DI.md`; targeted tests above.
- Stack wiring production regression guard: `scripts/lead-core.test.mjs` test at line ~303; passes
  through real `lead serve --once` with stub stack argv assertion; parent-passing (documented above).
- Parent-failing new-behavior cases: `bullmq-workers-injection.test.ts` "routes each worker's final
  failure only to its injected sink" and "records only the observed worker when another worker gets an
  explicit null sink" (both fail on `b64e1beb` because `createTracedWorker` ignores the sink args and
  no global sink is registered); `bullmq-workers-failure.test.ts` cases fail at import on parent
  because `workerFailureHandler` does not exist there.
- Bootstrap ratchet: `bootstrap.ts` 974 split lines (`bootstrap-size.test.ts` 2/2 pass).
- Review baseline: `a4af9c41` initial reviews; fix commit `6f5ee415` (+ docs on top).
- Affected-test timeouts: every timed-out file (`scripts/dev-cli.test.mjs`,
  `packages/server/src/http-tracing-preloaded.test.ts`) passed in isolation on `82b50ccf`; the lane
  touches neither test nor its subject code. The parallel run overlapped a failed shared stack
  (`state: failed`, generation 68 at `b64e1beb`, error `not ready within 300s: api`), so these are
  recorded as load-sensitive timeouts, not lane evidence. The lead-service merge gate reruns affected
  tests; any repeat will be diagnosed from its gate log.

## Live walk

**Skipped/deferred — infrastructure down.** The shared stack is in `state: failed` at `b64e1beb`
(generation 68, `not ready within 300s: api`) and the owner instructed to skip the live walk until
infra is back. This lane changes only platform-internal worker wiring and a lead-service test; no
HTTP/user-facing surface changed. Walk evidence is therefore not claimed; the walk is queued for the
environment owner once the stack is healthy.

## Blockers

- none (delta re-check and merge pending, not blocked)

## Resume here

> Branch `lane/L173-worker-sink-di` @ `82b50ccf` (reviews clean; this docs commit on top). Next: request
> lead-service merge of the lane HEAD, then run the merged-tree `wave_gate` and record its result. Live
> walk remains deferred until the shared stack is healthy.
