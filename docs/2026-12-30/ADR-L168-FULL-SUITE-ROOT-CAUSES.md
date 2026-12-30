# ADR — full-suite failure root causes and fixes (L168)

**Date:** 2026-12-30
**Status:** accepted
**Lane:** L168-fix-full-suite
**Parent:** `d7e62f7a`

## Context

The L167 full-suite run on `main` (`bea271e9`) reported **9,723 pass / 168 skip / 19 fail**. The owner
asked that every pre-existing failure be fixed at root cause and documented. All 19 failures were
reproduced and grouped into six mechanisms; the vocabulary-homes guard also timed out once under
parallel load and was reproduced as a performance defect in the guard itself.

## Root causes and fixes

### 1. AR-AA1 reviewer queue returned 500 when a page had no next cursor (13 tests)

- **Mechanism:** `domains/agent/pagination.ts` `agentCursorCodec()` returned the eager
  `cursorCodecFromEnv()`, unlike every other domain, which returns `lazyCursorCodecFromEnv()`.
  `routes/review.ts` resolved `deps.cursorCodec ?? agentCursorCodec()` when building the page
  response, so a page with no next cursor still read `PAGINATION_CURSOR_KEYS`; unit tests without
  the env key got `CURSOR_CONFIG_INVALID` and HTTP 500. `kernel/http/pagination.ts`
  `lazyCursorCodecFromEnv()` already defers resolution until the first encode/decode, so a
  first/final page never needs signing keys.
- **Why it existed:** the agent domain was the one caller that had not adopted the lazy helper;
  tests that never paginate had no reason to provide cursor keys.
- **Fix:** `agentCursorCodec()` now returns `lazyCursorCodecFromEnv()`; `review.ts` is unchanged
  apart from resolving the now-lazy codec. No kernel API change, no new lazy mechanism, no test env
  added. Existing 37 review-route tests (13 failing on parent) pass without keys.
- **Alternatives considered:** (a) set `PAGINATION_CURSOR_KEYS` in every review test — rejected, a
  response with no cursor must not depend on signing keys; (b) pass a test codec in every review
  test — rejected, hides a production latency/config defect; (c) add a thunk to the kernel
  `PageBuilderOptions.codec` — rejected because `lazyCursorCodecFromEnv()` already exists and is
  used by audiences/release/auth/flags/documents and others.
- **Precedent:** the repository's own `lazyCursorCodecFromEnv()` contract ("a first/final page with
  no cursor never requires key material") and standard cursor-pagination APIs that only return a
  next-cursor token when more rows exist.

### 2. Module-scope mutable `let` grew to 4 (module-state ratchet)

- **ClickHouse occurrence store client** (`domains/observability/adapters/clickhouse-occurrences.ts`):
  client was a module-level `let` lazy singleton. Moved into the store factory's closure, so each
  store instance owns its lazy client.
- **ClickHouse span store client** (`platform/tracing/clickhouse-spans.ts`): same free function
  `let sharedClient`. Fixed by giving the store a required injected client (and moving creation to
  composition, see #3). No module-scope `let` remains.
- **Default span store** (`platform/tracing/observability-spans.ts`): module-level
  `let defaultSpanStore` cached the lazy store. Replaced by `createDefaultSpanStore()` in
  `composition/clickhouse-span-store.ts`; tracing and server analytics each own their instance.
  The analytics domain receives `spanStore` through explicit deps and bootstrap closes it with
  `createAnalyticsSpanStore(registerShutdownTask)`, which registers `analytics-span-store` and
  closes the lazily loaded writer (pinned by `composition/clickhouse-span-store.test.ts`). No
  module-scope `let` remains.
- **Worker failure sink** (`kernel/runtime/bullmq-workers.ts`): the composition root registered a
  process-wide late-bound `ErrorObservationSink` through module-level `let`. It is one
  process-wide fact wired before domains construct workers; it is now held in the named const
  holder `workerObservation` following the existing `tracingState` / `moduleState` pattern (the
  guard measures module-scope `let` declarations; the holder is accepted as the recordable
  long-term seam, with constructor injection the path if the sink ever becomes per-composition).
- **Alternatives considered:** (a) keep module `let`s — rejected, ratchet must not grow; (b) wrap
  every client in a module const holder — rejected because clients are per-composition resources,
  so per-instance ownership is the real owner and removes the platform→kernel error dependency too;
  (c) thread the error sink through all 13 worker factories — rejected for this round as a much
  larger surface for a single process-wide late-bound dependency; the const holder is the
  documented interim ownership.
- **Precedent:** ClickHouse's official Node client is a configuration-injected object with a
  `close()` lifecycle; OpenTelemetry stores/pipelines are constructed by the application and closed
  with the SDK; the repo's own `tracingState` holder is the precedent for a process-wide fact.
- **Guard evidence:** `module-state.test.ts` passes (0 offenders). The ratchet's "0" concerns
  module-scope `let`; other process-wide const holders (`workers` Set, `tracingState`) remain as
  pre-existing accepted state.

### 3. Platform imported kernel errors (`platform/tracing/clickhouse-spans.ts`)

- **Mechanism:** the span-store adapter imported `ServiceUnavailableError` from
  `kernel/errors/domain-error` for missing ClickHouse production credentials, creating a new
  unrecorded platform → kernel edge in the kernel-boundary ratchet.
- **Why it existed:** the platform adapter both chose credentials (env) and stored spans; error
  taxonomy is a kernel/composition concern.
- **Fix:** credential resolution and ClickHouse client creation moved to the composition layer
  (`composition/clickhouse-span-store.ts`, where kernel imports are allowed); the platform adapter
  receives an injected client and imports no kernel module. `tracing.ts` builds its default store
  through that composition factory. The kernel-boundary ratchet file is unchanged (no new entry).
- **Alternatives considered:** (a) add the edge to `KNOWN_EDGES` — rejected, the ratchet may shrink
  and never grow; (b) move the whole adapter out of platform — rejected, the span store is
  platform tracing infrastructure and moving it would invert dependencies; (c) inject the client
  from composition — chosen.
- **Precedent:** the repo's kernel-boundary rule (RFC-KERNEL-BOUNDARY rule 3)
  `platform/** imports nothing from kernel/**`; ports-and-adapters dependency inversion
  (composition owns policy/env, platform owns mechanism).

### 4. Swallowed promise in tracing error reporting (`platform/tracing/observability-spans.ts`)

- **Mechanism:** `defaultStoreError` lazily imported `swallowed` and ended with
  `.catch(() => undefined)`, swallowing a failure to load the reporting module.
- **Fix:** the catch logs the import failure via `console.error`, preserving the lazy load so
  tracing preload never loads the error hook eagerly. `error-taxonomy.test.ts` passes.
- **Alternative:** static-import `noteSwallowed` — rejected because it couples tracing preload to
  the error hook; losing the failure report silently was the defect.
- **Precedent:** Node's promise-rejection reporting practice: a fallback reporter must never
  silently swallow its own failure.

### 5. Silent catch in analytics span ingest (`domains/analytics/http/routes/ingest.ts`)

- **Mechanism:** malformed JSON on `POST /api/analytics/spans` was caught and answered 400 without
  recording the failure; the sibling replay route already records malformed-body failures with
  `noteSwallowed`.
- **Fix:** the span route records `analytics.span-payload` via `noteSwallowed` before returning 400.
  `silent-catch.test.ts` passes (0 silent catches).
- **Alternative:** drop the catch and let the global handler answer 500 — rejected, malformed input
  is a caller error and must be 400.
- **Precedent:** sibling `domains/analytics/http/routes/replay.ts` and the repo's
  silent-catch ratchet (`SRV-C-05`).

### 6. Duplicate `/api/analytics` mount (`bootstrap.ts`)

- **Mechanism:** two `app.route("/api/analytics", …)` calls mounted the analytics domain router and
  the observability error-occurrence ingest router separately. Hono merges sub-apps, so duplicate
  mounts compile and run while hiding what the composition root wires.
- **Fix:** `routes/analytics.ts` composes both routers into one sub-app and mounts it once via
  `mountAnalyticsRoutes(app, …)`. Neither domain knows about the other's routes and `bootstrap.ts`
  has one mount for the prefix. `mount-uniqueness.test.ts` passes without extending
  `COMPOSED_PATHS`.
- **Alternatives considered:** (a) add `/api/analytics` to `COMPOSED_PATHS` — rejected, the
  allowlist is for genuinely separate surfaces sharing a prefix, while these two routers can be
  composed under one sub-app; (b) merge error-occurrence ingest into the analytics router —
  rejected, it is an observability-domain route and cross-domain coupling would violate layering.
- **Precedent:** Hono's documented sub-app composition (`app.route` / `new Hono().route(...)`) and
  the repo's existing composed route helpers (e.g. `routes/integrations.ts`).

### 7. Vocabulary-homes guard timeout under parallel load (performance defect)

- **Mechanism:** `vocabularyHomeViolations()` walked every package file and, for each of ~10
  exported names, re-ran `withoutImports` (a whole-source regex replace), line split and filter over
  the same in-memory source. The repetition is O(names × source), ~4,000 files × ~10 whole-source
  passes; under full-suite CPU saturation it exceeded its 60s budget. It passed alone but timed out
  once in the full parallel run.
- **Fix:** normalize each file's imports/lines once and precompile per-name declaration/re-export
  patterns; skip `packages/contracts/` before reading. Violation behavior is unchanged (new
  synthetic re-export tests pin it); isolated scan dropped to ~1.8s. No test budget was raised or
  weakened.
- **Alternatives considered:** raise the 60s budget — rejected as masking the inefficiency;
  cache/snapshot results — rejected as brittle; read-once + precompiled regexes — chosen.
- **Precedent:** standard guard-test practice (precompiled patterns, read each file once; e.g.
  TypeScript-ESLint/Biome lint rules precompile matchers and scan AST/source once).

### 8. Debounced-search test raced the wall clock (flake surfaced in the post-fix full run)

- **Mechanism:** `FeatureFlagsAdmin.test.tsx` "debounces search…" waited a fixed 100ms then 250ms
  (350ms total) for a 300ms debounce timer and asserted the committed URL/pager after the fixed
  sleeps. Under full-suite CPU contention the timer can be delivered later than 350ms, so the
  positive assertion failed even though the product behaved correctly.
- **Why it existed:** the test used fixed sleeps to wait for an asynchronous React effect, leaving
  only a 50ms margin; it was load-sensitive rather than deterministic.
- **Fix:** check "not committed yet" immediately after the input event (the effect's 300ms timer has
  not fired), then poll for the committed URL/pager with `vi.waitFor(..., { timeout: 2000 })` instead
  of a fixed 250ms sleep. Assertions are unchanged; the test passed 5/5 isolated repeats and the
  full suite passed. No product behavior changed.
- **Alternatives:** raise the debounce wait to another fixed sleep (rejected: still wall-clock
  racing), fake timers (possible but more invasive), `vi.waitFor` polling (chosen; standard for
  asynchronous UI assertions, Testing Library's `waitFor`).
- **Precedent:** Testing Library's documented `waitFor` guidance to avoid arbitrary sleeps and poll
  for the expected async state.

### 9. Source-encoding guard timed out under parallel load (flake surfaced in the post-fix full run)

- **Mechanism:** `encoding-guard.test.ts` spawned two full `git grep -n -F <needle> -- packages`
  processes (one per mojibake needle) synchronously from a test worker. Under full-suite parallel
  load the scan took longer than the 30s default timeout, failing the "has no mojibake sequences"
  test. A separate BOM test already spawned `git ls-files` and opened every tracked text file.
- **Fix:** one `git ls-files` call and one in-process read per tracked file under `packages/`; every
  file buffer is checked for both mojibake byte sequences with `Buffer.indexOf` (same needles and
  same tracked-file scope as the old `git grep`, including `.env.example`, `.toml`, `.svg` and
  `.example` files), while the UTF-8 BOM check keeps its pre-existing text-extension scope
  (`TEXT_FILE`). Both tests share the one scan via `beforeAll`. Unreadable paths are skipped; the
  isolated run is ~0.9s including imports; no timeout was raised or test weakened.
- **Alternatives:** raise the test timeout (rejected: masks the external-process cost), keep
  `git grep` but run it once per needle in parallel (still spawns full scans under load), scan in
  memory once (chosen).
- **Precedent:** the same read-once/precompiled approach as the vocabulary-homes guard (#7);
  repository guards avoid spawning per-rule full-tree subprocesses where one pass suffices.

### 10. Merge gate ran affected tests without worker isolation (revealed when the lead service ran the merge profile)

- **Mechanism:** `scripts/gate-affected-tests.mjs` added `--parallel` only for the broad-fallback
  selection, not for an affected-scope selection. Without `--parallel`, Bun reuses one process and
  module graph across test files, so process env and module mocks written by one file leak into the
  next. Running the exact gate-affected command on the lane reproduced **38 failures** in analytics
  browser-ingest/read-auth and release-record tests in ~1ms each; the same targets with `--parallel`
  passed (only one environment-dependent dev-CLI test remained, see below). The full suite
  (`bun run test`) always uses `--parallel`, which is why lane verification was green while the
  service merge gate failed.
- **Fix:** `gate-affected-tests.mjs` now always passes `--parallel`, matching `bun run test`.
  No coverage is removed and no timeout is raised.
- **Related location-dependent test:** `scripts/dev-cli.test.mjs` assumed its `ROOT` was the primary
  checkout when asserting that the primary checkout cannot be reserved as a lane. In a linked
  lane/gate worktree `ROOT` is a linked worktree on a non-main branch, so the CLI returned the
  branch-mismatch error instead. The test now resolves the primary checkout from the first entry of
  `git worktree list --porcelain` and passes that path to `worktree acquire`; it passes whether the
  test runs from the primary checkout or a linked worktree.
- **Alternatives:** drop `scripts` from the affected targets (rejected: loses coverage of changed
  scripts), keep shared-process runs and make dozens of tests order-independent (large, unnecessary
  when the suite's own runner already uses worker isolation), always `--parallel` (chosen).
- **Precedent:** the repository's own `bun run test` command uses `--parallel`; tests asserting
  host layout resolve the layout from git rather than assuming the checkout they run in.

### 11. Lead-service gate inherited the developer `.env` (revealed after the isolation fix retry)

- **Mechanism:** the lead service was started through `bun run lead start`, so the service process
  inherited the repo's `.env` (`DATABASE_URL`, `REDIS_URL`, `WORKER_SERVER_SECRET`,
  `PAGINATION_CURSOR_KEYS`, R2/OTEL settings, …). `runCommand` passed `{ ...process.env, ...extraEnv }`
  to every gate child, and `cmdStart` passed `env: process.env` to the daemon. Tests run with
  `--no-env-file`, which stops loading files in the test process but does not remove inherited
  variables, so auth/Redis/analytics tests saw a configured environment and failed (84 failures;
  reproduced on the lane by exporting only `.env` keys: 29/38 failures in two analytics files).
  CI and a plain developer `bun run test` have no app `.env` exported, which is why lane and CI runs
  passed.
- **Fix:** `scripts/lead.mjs` now parses the repo `.env` key names once and constructs child
  environments with those keys removed (`serviceChildEnv`), for both `runCommand` (gates, merge,
  walk) and `cmdStart` (daemon spawn). Extra env passed explicitly by the service (e.g. stack
  ownership) still wins. Stack commands continue to load `.env` themselves in `dev.mjs` via
  `dotenv`, so stack lifecycle is unchanged.
- **Alternatives:** keep service env and add `--no-env-file` to tests (already present; inherited
  values remain), manually restart without `.env` (fixes one host only; future `bun run lead start`
  re-leaks), add per-test env allowlists (large, brittle) — strip repo `.env` keys at the service
  child boundary (chosen).
- **Precedent:** CI runs tests without developer secrets; child-process boundaries sanitize their
  environment (e.g. `npm` lifecycle scripts and CI runners pass a controlled env, not the
  operator's `.env`). The service owns host infrastructure, not developer app credentials.

## Parent-failing evidence (conducted on `d7e62f7a`)

- **13 AR-AA1 review-route tests** returned 500 (named in `review-routes.test.ts`: resolves the
  requester's name on the run review and the reviewer queue; shows the requester's display name but
  hides their email without roster access; filters the queue by the viewer's gates…; hides the queue
  from a user without any review gate; and 9 review-queue section/provenance cases).
- **Five guard tests** failed on parent (named): `module-state` "does not grow" (4 offenders),
  `mount-uniqueness` "mounts no path twice" (`/api/analytics` duplicate),
  `error-taxonomy` "leaves no swallowed promise in production source"
  (`observability-spans.ts`), `kernel-boundary` "has no edge outside the recorded ratchet list"
  (`clickhouse-spans.ts → kernel/errors/domain-error`), `silent-catch` "do not grow" (analytics=1).
- **Vocabulary-homes** is a performance/invariant guard, not a parent-failing behavior test: it
  passes alone on parent and now passes in the full parallel run (~1.8s isolated).
- On the lane (final): full suite **9,746 pass / 168 skip / 0 fail** (9,914 tests / 1,318 files,
  ~313s); the delta adds the synthetic re-export, injected-client close and two analytics-span-store
  shutdown-helper tests (the kernel thunk test was removed in the fix delta); the debounce test now
  polls and the encoding guard reads tracked files once.

## Verification & precedent summary

- Lane gates: typecheck 0, lint 0 (1 pre-existing warning), check:contracts 0, format:check 0, full
  suite 9,746 pass / 168 skip / 0 fail.
- OSS precedent: cursor signing only when a cursor is returned (Stripe-style `has_more`/next-cursor
  semantics), ClickHouse Node client as injected instance with `close()`, OpenTelemetry stores
  configured/owned by the application, Hono sub-app composition, and repository rails
  (`lazyCursorCodecFromEnv`, `tracingState`, kernel-boundary ratchet).

## Rollback

Each fix is independent: `agentCursorCodec`/review cursor codec timing; the four observability
adapter/sink holders; clickhouse-spans + composition span store + analytics deps + shutdown task;
the tracing catch; the analytics ingest catch; `routes/analytics.ts` + bootstrap mount; the
vocabulary helper optimization; the encoding/debounce guard fixes. Rollback for #10: revert
`scripts/gate-affected-tests.mjs` (restore broad-only `--parallel`) and `scripts/dev-cli.test.mjs`
(restore the ROOT-is-primary assumption).
