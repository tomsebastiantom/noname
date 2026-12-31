# ADR — Explicit worker error-observation sink injection

**Date:** 2026-12-31
**Status:** accepted (implemented on lane L173; merge pending)
**Decision owner:** lead coordinator (owner request: finish the root-cause follow-up left as a residual by L168)
**Related:** [L173 lane record](../progress/L173-worker-sink-di.md) · [L168 root-cause ADR](../2026-12-30/ADR-L168-FULL-SUITE-ROOT-CAUSES.md)

## Context

L168 removed the module-scope `let` offenders in the worker/runtime boundary, but left one accepted
interim: the worker final-failure sink (`ErrorObservationSink`) lived in a process-wide
`workerObservation` const holder, populated by `registerWorkerErrorObservationSink(...)` from
`composition/observability-errors.ts`. Every `createTracedWorker` read that holder through
`recordWorkerFailure`'s default parameter. That made worker error observation:

- an implicit process-wide dependency, invisible at each worker factory call site;
- order-dependent (the composition module had to register before any worker could fail);
- untestable per composition and impossible to give different workers different sinks;
- impossible to reason about when `RUN_WORKERS=false` or in tests that start workers without composition.

A const object avoided the module-state guard, but did not fix the mechanism: the sink was still a
mutable global. The current contract forbids compatibility/legacy layers; the replacement is direct
constructor-style dependency injection.

## Decision

1. **Delete the global.** `workerObservation`, `registerWorkerErrorObservationSink`, and the implicit
   default parameter in `recordWorkerFailure` are removed. There is no process-global sink or
   late-bound registration in `kernel/runtime/bullmq-workers.ts`.
2. **The worker factory requires the sink.** `createTracedWorker` now takes a required fourth parameter
   `errorSink: ErrorObservationSink | null`. Passing `null` is an explicit "no observation" decision;
   omitting the argument is a compile error. `runTracedJob`'s `onFinalFailure` defaults to `null`,
   not to a global sink.
3. **One binding helper.** `workerFailureHandler(errorSink)` returns either `null` or the final-failure
   handler bound to that sink. `createTracedWorker` uses this helper, and tests exercise the same
   helper, so the production binding path is what is tested.
4. **Thread the sink explicitly, and require it, through every worker-owning factory.** Every
   worker-owning domain and route option bag takes a required
   `workerErrorSink: ErrorObservationSink | null`; every worker start function takes a required
   `errorSink: ErrorObservationSink | null` (or carries it as a required field in its deps object).
   `composition/worker-domains.ts` binds `observabilityErrors.service` once and exposes one
   composition method for each of the 12 worker-owning factories: notifications
   (tx/bulk/broadcast), analytics, integrations (extension delivery/provider events), LLM refresh,
   webhooks, agent, tenant catalog, tenant provisioning (repair worker), workflows, schedules, eval,
   and background provisioning. `bootstrap.ts` uses those bound methods, so adding a worker-owning
   factory to the composition requires it to accept the sink and the composition wrapper to pass it.
   Every one of the 14 `createTracedWorker` call sites receives an explicit sink argument.
5. **The old registration is deleted, not kept as fallback.** `composition/observability-errors.ts` no
   longer imports or calls the removed registration function.

Tests and worker-disabled compositions pass `null` explicitly where they do not construct
observability (for example the live-eval LLM composition, which starts no refresh worker because it
has no audit sink). No factory option or worker start argument defaults the sink to `null`; omission
is a compile error at every layer, and production supplies the real service for every factory.

## Why this shape

The sink is a composition concern, not a module-global service locator. Making the worker factory's
parameter required moves the decision to the only place that knows the composition, and guarantees the
dependency is visible in the type system at every worker construction. Threading it through the
factory chains preserves the existing ownership boundaries (domains own their workers; `bootstrap.ts`
owns composition) without introducing a service locator or changing any worker's job semantics.

Smaller patches considered and rejected:

| Alternative | Why not chosen |
|---|---|
| Keep the const holder, add tests around it | Still a mutable process global; cannot isolate per composition or per worker, and the registration-order hazard remains. |
| Read the observability service from a module singleton inside `createTracedWorker` | Reintroduces global mutable state and inverts the dependency direction; the kernel would import composition. |
| Default `errorSink = null` and pass only where convenient | Silent omission would preserve the original failure mode (worker failures quietly unobserved). A required parameter makes omission a compile error. |
| Give each worker an options object instead of a fourth parameter | A larger signature churn across 14 call sites for no behavioural gain; the required positional argument is the smallest explicit contract. |

## Consequences

- Worker construction and every domain/route factory option now fail to typecheck if a future worker
  does not decide its sink. Production bootstrap uses `createWorkerDomains(observabilityErrors.service)`,
  which binds the real sink into every factory while preserving the domain ownership boundary.
- Worker failure tests no longer mutate process state. New tests cover per-worker sink isolation and
  the explicit-null path through the real `createTracedWorker` binding; both sync assertions fail on
  the parent because its factory ignores the sink argument and its only sink is the unregistered global.
- The test-only introspection registry (`workers` Set) remains process-wide by design: it exists to
  drain all in-process workers at shutdown and does not carry business state.
- No persisted format, HTTP surface, or user-facing behaviour changes; no migration or live walk is
  required for this platform-internal wiring. Rollback is a revert of the lane commit (which restores
  the removed global path); no compatibility layer remains to keep.

## Evidence

- `packages/server/src/kernel/runtime/bullmq-workers.ts`: global removed; required `errorSink`;
  `workerFailureHandler`; `runTracedJob` default `null`.
- `packages/server/src/kernel/runtime/bullmq-workers-injection.test.ts`: two workers with distinct
  sinks route their final failures only to their own sink; a second worker with an explicit `null`
  sink records nothing while the observed worker records exactly once (both assertions fail on parent
  `b64e1beb`).
- `packages/server/src/kernel/runtime/bullmq-workers-failure.test.ts`: existing final-failure
  boundary tests now inject sink handlers explicitly; a separate-sinks test replaces the old
  process-registration test.
- `packages/server/src/composition/worker-domains.ts`: the single production binding point; every
  wrapper passes the required sink to its worker-owning factory.
- `packages/server/src/bootstrap.ts`: creates `worker` from `observabilityErrors.service` and uses it
  for all 12 worker-owning factories. File stays under the `bootstrap-size` line ratchet (`<=985`).
- `packages/server/src/composition/observability-errors.ts`: registration call removed.
- `scripts/lead-core.test.mjs`: production `stack_refresh` test through `lead serve --once`;
  intentionally passes on the parent and is labelled as a regression guard (the production
  `stackCommand`/`runCommand` wiring was already fixed by L169; the new test pins it).
