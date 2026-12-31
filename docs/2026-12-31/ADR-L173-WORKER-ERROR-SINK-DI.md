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
4. **Thread the sink explicitly through every worker-owning factory.** Domain and route factories take
   `workerErrorSink?: ErrorObservationSink | null` and pass it to each worker start function. The
   production composition root (`bootstrap.ts`) passes `observabilityErrors.service` to all 12
   worker-owning factories: notifications (tx/bulk/broadcast), analytics, integrations (extension
   delivery/provider events), LLM refresh, webhooks, agent, tenant catalog, tenant provisioning
   (repair worker), workflows, schedules, eval, and background provisioning. Every one of the 14
   `createTracedWorker` call sites now receives an explicit sink argument.
5. **The old registration is deleted, not kept as fallback.** `composition/observability-errors.ts` no
   longer imports or calls the removed registration function.

The optional `workerErrorSink` field on domain/route option bags lets a test or worker-disabled
composition explicitly pass `null` without constructing observability; production bootstrap supplies
the real service for every factory. Worker start functions likewise accept `null` as an explicit
choice, while the single `createTracedWorker` choke point enforces that no new worker can omit the
sink decision.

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

- Worker construction now fails to typecheck if a future worker does not decide its sink; bootstrap
  wiring is compile-checked through every domain/route factory because production passes
  `observabilityErrors.service` explicitly.
- Worker failure tests no longer mutate process state. New tests cover per-worker sink isolation and
  the explicit-null path through the real `createTracedWorker` binding.
- The test-only introspection registry (`workers` Set) remains process-wide by design: it exists to
  drain all in-process workers at shutdown and does not carry business state.
- No persisted format, HTTP surface, or user-facing behaviour changes; no migration or live walk is
  required for this platform-internal wiring. Rollback is a revert of the lane commit (which restores
  the removed global path); no compatibility layer remains to keep.

## Evidence

- `packages/server/src/kernel/runtime/bullmq-workers.ts`: global removed; required `errorSink`;
  `workerFailureHandler`; `runTracedJob` default `null`.
- `packages/server/src/kernel/runtime/bullmq-workers-injection.test.ts`: two workers with distinct
  sinks route their final failures only to their own sink; explicit `null` records nothing.
- `packages/server/src/kernel/runtime/bullmq-workers-failure.test.ts`: existing final-failure
  boundary tests now inject sink handlers explicitly; a separate-sinks test replaces the old
  process-registration test.
- `packages/server/src/bootstrap.ts`: `workerErrorSink: observabilityErrors.service` on every
  worker-owning factory and the background worker start call.
- `packages/server/src/composition/observability-errors.ts`: registration call removed.
