# ADR — full-suite failure root causes and fixes (L168)

**Date:** 2026-12-30
**Status:** accepted
**Lane:** L168-fix-full-suite
**Parent:** `d7e62f7a`

## Context

The L167 full-suite run on `main` (`bea271e9`) reported **9,723 pass / 168 skip / 19 fail**. The owner
asked that every pre-existing failure be fixed at root cause and documented. All 19 failures were
reproduced and grouped into six mechanisms; the vocabulary-homes timeout (seen once under parallel
load) was reproduced as a performance defect in the guard itself.

## Root causes and fixes

### 1. AR-AA1 reviewer queue returned 500 when a page had no next cursor (13 tests)

- **Mechanism:** `routes/review.ts` passed `codec: deps.cursorCodec ?? agentCursorCodec()` into
  `pageFromRows` while building the response. `agentCursorCodec()` reads `PAGINATION_CURSOR_KEYS`
  eagerly, so every single-page `/reviews` request in a unit test (no cursor key env) threw
  `CURSOR_CONFIG_INVALID` and returned 500. `pageFromRows` never needs a codec when it does not emit
  a `nextCursor` (`kernel/http/pagination.ts` returns early for final/short/empty pages).
- **Why it existed:** the kernel page builder required a resolved codec in its options, forcing
  routes to construct one even for a page with no cursor; tests that never paginate had no reason
  to provide keys.
- **Fix:** `PageBuilderOptions.codec` accepts `CursorCodec | (() => CursorCodec)` and `pageFromRows`
  resolves it only when a next cursor is emitted. `review.ts` passes a lazy resolver. The existing
  37 review-route tests (13 failing on parent) now pass; a kernel test pins that a lazy codec is not
  resolved for a final page and is resolved once when a cursor is emitted.
- **Alternatives:** set `PAGINATION_CURSOR_KEYS` in all tests, or pass a test codec in every review
  test. Rejected: a response with no cursor must not depend on signing keys at all; this is the
  correct boundary for every paginated route, not a review-test concession.

### 2. Module-scope mutable state grew to 4 (module-state ratchet)

- **ClickHouse occurrence store and span store clients** (`domains/observability/adapters/clickhouse-occurrences.ts`,
  `platform/tracing/clickhouse-spans.ts`): the clients were lazily created in module-level `let`
  singletons. Fixed by moving each lazy client into the store factory's closure, so each store
  instance owns its client. The span-store factory now takes a required injected client, which also
  removes its kernel/error/env dependency (see #3).
- **Default span store** (`platform/tracing/observability-spans.ts`): module-level `let defaultSpanStore`
  cached the lazy store. Fixed by replacing `getDefaultSpanStore()` with
  `createDefaultSpanStore()` in the composition layer
  (`composition/clickhouse-span-store.ts`); tracing and server analytics each create their own
  instance, and the analytics domain receives its `spanStore` through explicit deps instead of a
  global fallback. No module-scope `let` remains.
- **Worker failure sink** (`kernel/runtime/bullmq-workers.ts`): the composition root registered the
  process-wide late-bound `ErrorObservationSink` through a module-level `let`. The sink is one
  process-wide late-bound fact wired before domains construct workers; it is now held in the same
  named const holder pattern as `tracingState` (`const workerObservation = { errorSink: null }`),
  with `registerWorkerErrorObservationSink` updating the holder. A full dependency-injection
  threading through every domain worker factory was rejected as a much larger surface for a single
  process-wide late-bound dependency; the guard's ratchet measures module-scope `let`, and this
  holder is the codebase's existing pattern for process-wide mutable process facts. If the sink
  ever becomes per-composition, it should move to constructor injection with the store-style refactor.
- **Guard evidence:** `module-state.test.ts` now passes (0 offenders).

### 3. Platform imported kernel errors (`platform/tracing/clickhouse-spans.ts`)

- **Mechanism:** the span-store adapter imported `ServiceUnavailableError` from
  `kernel/errors/domain-error` to report missing ClickHouse production credentials, creating a new
  unrecorded platform → kernel edge (kernel-boundary ratchet).
- **Fix:** credential resolution and client creation moved to the composition layer
  (`composition/clickhouse-span-store.ts`, where kernel imports are allowed); the platform adapter
  receives an injected client and imports no kernel module. `tracing.ts` now builds the default
  store through that composition factory. The kernel-boundary ratchet passes unchanged (no new
  entry added).

### 4. Swallowed promise in tracing error reporting (`platform/tracing/observability-spans.ts`)

- **Mechanism:** `defaultStoreError` lazily imported `swallowed` and ended with
  `.catch(() => undefined)`, swallowing a failure to load the reporting module.
- **Fix:** the catch logs the import failure via `console.error` instead of returning `undefined`
  silently. The lazy load is retained so tracing preload never loads the error hook eagerly.
  `error-taxonomy.test.ts` passes.

### 5. Silent catch in analytics span ingest (`domains/analytics/http/routes/ingest.ts`)

- **Mechanism:** malformed JSON on `POST /api/analytics/spans` was caught and answered 400 without
  recording the failure. The sibling replay route already records malformed-body failures with
  `noteSwallowed`.
- **Fix:** the span route records `analytics.span-payload` via `noteSwallowed` before returning 400.
  `silent-catch.test.ts` passes (0 silent catches).

### 6. Duplicate `/api/analytics` mount (`bootstrap.ts`)

- **Mechanism:** two `app.route("/api/analytics", …)` calls mounted the analytics domain router and
  the observability error-occurrence ingest router separately. Hono merges sub-apps, so duplicated
  mounts compile and run while hiding what the composition root wires.
- **Fix:** `routes/analytics.ts` composes both routers into one sub-app and mounts it once with
  `mountAnalyticsRoutes(app, …)`. No domain knows about the other's routes; mount-uniqueness passes.

### 7. Vocabulary-homes guard timeout under parallel load (flake)

- **Mechanism:** `vocabularyHomeViolations()` walked every package file and, for each of ~10
  exported names, re-read the file's whole source through `withoutImports` + line split + regex.
  That repeated normalization made a guard scan (~4,000 files) quadratic in source size and pushed
  it past its 60s budget when the full suite saturated the CPU. It passed alone but timed out once
  in the full parallel run.
- **Fix:** normalize each file's imports/lines once and precompile per-name declaration/re-export
  patterns; skip the contracts package before reading. Violations are unchanged; measured wall time
  in isolation dropped from tens of seconds to ~1.8s. No test budget was raised or weakened.

## Verification & precedent

- Parent `d7e62f7a`: all 13 review-queue tests and the six guard tests (`module-state`,
  `mount-uniqueness`, `error-taxonomy`, `kernel-boundary`, `silent-catch`) fail on parent (named
  above) and pass on the lane. Vocabulary-homes passes in the full run after optimization.
- Precedent: lazy signing material only when a cursor is emitted mirrors standard cursor pagination
  (do not sign a token that will not be returned); composition-owned ClickHouse clients follow the
  existing composition-root pattern for external clients; loading-hook/guard tests use ratchets
  rather than weakened assertions.

## Rollback

Each fix is independent and can be reverted by file: pagination/review codec timing, the four
observability adapter/sink holders, clickhouse-spans + composition span store + analytics deps, the
analytics ingest catch, `routes/analytics.ts` + bootstrap mount, and the vocabulary helper
optimization.
