# L173 — worker error-observation sink dependency injection + lead stack wiring test

**State:** fix implemented and locally verified; independent reviews pending; merge pending
**Branch / SHA:** `lane/L173-worker-sink-di` @ `49d01f0275cb6c062ea8c5d9fd07959ed98e8885` (base `origin/main` `b64e1beb`)
**Wave:** follow-up to L168/L169 residuals (worker failure sink global; lead stack-command test only pinned the pure helper)
**Owns:** `packages/server/src/kernel/runtime/bullmq-workers*.ts`, worker/domain/route/composition wiring listed below, `scripts/lead-core.test.mjs`, `docs/2026-12-31/ADR-L173-WORKER-ERROR-SINK-DI.md`, this ledger
**Updated:** 2026-12-31T19:15:00Z

## Root cause

`kernel/runtime/bullmq-workers.ts` held the worker error-observation sink in a process-wide
`workerObservation` const holder registered by `composition/observability-errors.ts`.
`createTracedWorker` therefore silently depended on composition order and every worker shared one
mutable sink; tests mutated the same global. L169 tested `stackCommandArgs` only in isolation, so the
production `lead.mjs` → `runCommand(base, stackCommand(mode))` path that had duplicated
`scripts/dev.mjs` was not covered.

## Done

- Removed `workerObservation`, `registerWorkerErrorObservationSink`, and the implicit default sink in
  `recordWorkerFailure`. `createTracedWorker` now requires `errorSink: ErrorObservationSink | null`;
  `runTracedJob`'s final-failure callback defaults to `null`; `workerFailureHandler(sink)` is the
  single binding helper used by both the factory and tests.
- Removed the registration from `composition/observability-errors.ts`.
- Threaded `workerErrorSink` through all 12 worker-owning factories and the background worker start:
  notifications (tx/bulk/broadcast), analytics, integrations (extension delivery + provider events),
  LLM refresh composition, webhooks, agent, tenant catalog, tenant provisioning repair, workflows,
  schedules, eval, and tenant-registry provisioning. Production `bootstrap.ts` passes
  `observabilityErrors.service` to every one; all 14 `createTracedWorker` call sites now take an
  explicit sink argument.
- Tests:
  - `bullmq-workers-failure.test.ts` injects handlers instead of registering a process sink; adds a
    per-worker sink-isolation case.
  - New `bullmq-workers-injection.test.ts` mocks BullMQ `Worker` and exercises the real
    `createTracedWorker` binding: two workers route failures only to their own sink, and explicit
    `null` records nothing.
  - `scripts/lead-core.test.mjs` adds a production-path test: enqueue `stack_refresh`, run
    `lead serve --once` against a stub configured as `["bun", ".dsh/stub-stack.mjs"]`, and assert the
    stub receives exactly `["ensure", "--owner", "svc", "--run", "host-run", "--json"]` (no duplicated
    script path).
- ADR decision record: `docs/2026-12-31/ADR-L173-WORKER-ERROR-SINK-DI.md`.

## In flight

- Independent read-only reviews (Standards/Architecture incl. DDD checklist, and Spec) on the pinned
  commit; reviewer findings to be fixed or registered before merge.

## Next

1. Request reviews, apply fixes, run scoped checks and delta re-check.
2. Request merge through the lead service; resolve merge-gate issues if any.
3. Run the merged-tree wave gate and record evidence; release the L173 worktree reservation.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-31 | Remove the process-wide worker sink holder and inject the sink explicitly | Keep const holder (like Tracing's `tracingState`); service locator; required factory parameter + composition threading | Required `createTracedWorker` sink parameter, domain/route `workerErrorSink`, bootstrap passes observability service | Removes mutable global and hidden registration order; compile-checked at the single worker choke point; matches explicit DI used elsewhere in composition | Revert the lane commit (restores old global path); no compatibility layer kept |
| 2026-12-31 | Pin lead-service stack args at the production `serve --once` path | Pure helper test only; refactor `lead.mjs` for importability; spawn the CLI with a stub stack command | Production test spawning `lead serve --once` with a stub stack command that records `process.argv` | Exercises `stackCommand` + `runCommand` wiring where the duplication actually occurred, without mocking internals or restructuring the CLI | Revert only the test/kaizen delta |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Server typecheck | `bun run --filter @noname/server typecheck` | 0 | 1,287 files, no errors |
| Worker tests (targeted) | `bun --no-env-file test packages/server/src/kernel/runtime/bullmq-workers-failure.test.ts packages/server/src/kernel/runtime/bullmq-workers-trace.test.ts packages/server/src/kernel/runtime/bullmq-workers-injection.test.ts packages/server/src/domains/worker-disable.test.ts packages/server/src/domains/workflows/event-worker.test.ts packages/server/src/domains/agent/worker-run.test.ts packages/server/src/domains/agent/worker-limiter.test.ts` | 0 | 53 pass / 0 fail (6 files earlier 51 + new 2) |
| Lead stack tests (targeted) | `bun --no-env-file test scripts/lead-core.test.mjs -t "stack"` | 0 | 5 pass / 0 fail |
| Lint | `bun run lint` | 0 | 3,274 files; 1 pre-existing warning in `DocumentHistoryPanel.tsx` |
| Contracts | `bun run check:contracts` | 0 | routes 468, responders 446, validated 375 |
| Format check | `bun run format:check` | 0 | all 3,345 files formatted |

Note: `bun run check:surface` is not part of the merge/wave gate; a manual run exits 1 on pre-existing
over-budget counts (transactions-in-adapters 12/11, ports-over-120 23/19) and lists none of this lane's
files.

## Evidence

- Worker sink DI: `docs/2026-12-31/ADR-L173-WORKER-ERROR-SINK-DI.md`; targeted tests above.
- Stack wiring production test: `scripts/lead-core.test.mjs` test at line ~303; passes through real
  `lead serve --once` with stub stack argv assertion.
- `git diff --stat origin/main..HEAD` (before docs): 37 files changed, 394 insertions, 61 deletions.

## Blockers

- none (reviews and merge pending, not blocked)

## Resume here

> Branch `lane/L173-worker-sink-di` @ `49d01f02`. Next: run independent Standards and Spec reviews on
> `49d01f02` (read-only, no gates/tests), apply findings, then request lead-service merge and wave gate.
