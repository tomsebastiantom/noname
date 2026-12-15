# Decision: browser telemetry must not instrument its own transport

**Date:** 2026-12-15 (America/New_York)
**Status:** implemented
**Scope:** `@noname/browser-sdk` performance instrumentation, the Noname client's SDK init, `scripts/dev.mjs`
readiness, and the dev ClickHouse telemetry rows.

## Symptom

Admin → Analytics → **Events by type** showed `resource_timing` at ~179,116 and rising (193,043 by the time of the
fix). The client/edge logs showed a continuous stream of `POST /api/analytics/track 201` — every few milliseconds in
bursts. ClickHouse inserts timed out, the API took ~190 s to boot, and the Rancher Desktop Kubernetes node briefly
went NotReady; all readiness probes timed out together, producing ClickHouse timeouts and edge `login` 503s.

## Root cause

`packages/browser-sdk/src/modules/performance.ts` registered a `PerformanceObserver({ type: "resource", buffered:
true })` and emitted one `resource_timing` analytics event per observer callback. The analytics module sends its
batch with `fetch` to `/api/analytics/track`. That request is itself a resource entry, so:

1. a page resource is observed → `resource_timing` event is queued;
2. the batch is POSTed to `/api/analytics/track` → that POST is observed as another resource;
3. the observer emits another `resource_timing` event → another batch → another POST …

This is a self-instrumentation feedback loop. It is amplified because:

- the product client did not need resource timings at all (nothing in the admin/analytics UI consumes them; they
  were pure event-count noise);
- `startObservers()` was called again by `reportNavigation()`, so every soft navigation could add another set of
  observers;
- navigation/resource observers were nested under `if (!captureWebVitals) return;`, which made the flags
  interdependent;
- the performance module had no `dispose()`, so `sdk.destroy()` left observers alive.

The runaway analytics traffic also explains the apparent "infra instability": the node wasn't failing on its own —
the API/ClickHouse load and host memory pressure made kubelet/readiness probes miss timeouts, and the dev stack's
client readiness timed out under the resulting load.

## How established projects handle it

The rule is the same across large RUM/APM SDKs: **auto-instrumentation excludes its own transport, and observers
have an owned lifecycle.**

- Sentry's browser automatic instrumentation exposes span/request filters and integration-level ignore options
  (and its user-timing integration documents an `ignore` list), so SDK/telemetry traffic is not sent into the same
  instrumentation it exports:
  [Automatic Instrumentation for Browser JavaScript](https://docs.sentry.io/platforms/javascript/tracing/instrumentation/automatic-instrumentation/).
- OpenTelemetry's browser fetch instrumentation provides URL ignore configuration (`ignoreUrls` / ignore hooks) for
  the same reason; exporters must not be traced as user requests:
  [@opentelemetry/instrumentation-fetch](https://www.npmjs.com/package/@opentelemetry/instrumentation-fetch).
- The browser API itself makes this a known hazard: every `fetch`/beacon/XHR is a `PerformanceResourceTiming` entry
  ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/PerformanceResourceTiming)), so any observer that feeds a
  network exporter needs an ignore predicate.

## Fix

1. **Exclude telemetry endpoints from the observer.** `createPerformanceModule` accepts the configured telemetry
   endpoints (analytics, errors, spans, flags, replay; defaults or overrides) and filters resource entries by
   origin + pathname. The SDK's own POSTs can never become `resource_timing` events again, even if a consumer opts
   into resource capture.
2. **Own the observer lifecycle.** `startObservers()` is idempotent; web-vitals capture no longer gates navigation
   or resource observers; `dispose()` disconnects all observers and `sdk.destroy()` calls it.
3. **Product choice:** `initBrowserObservability` sets `performance: { captureResourceTiming: false }`. Resource
   timing is a diagnostic feature with no product consumer here; web vitals and navigation timing remain. SDK
   consumers that want resource telemetry can still opt in.
4. **Clean up the runaway data:** 193,043 historical `resource_timing` rows were deleted from the dev ClickHouse
   (`analytics_events`) once no stack was running. The table/TTL stays; only the self-observed event type was
   removed.
5. **Harden the dev launcher** (`scripts/dev.mjs`): strip ANSI before matching the compile line, add an HTTP
   `/main.js` bundle fallback for client readiness (rspack only serves it after a compile), fail fast when a child
   exits before ready, and use a 300 s per-stage readiness default. The dev stack had taken 211.6 s to answer under
   the feedback-loop/host load; after the fix it reached `stack ready` in 66.6 s.

## Evidence

- `packages/browser-sdk/src/modules/performance.test.ts` 3/3: telemetry endpoint filtered, observers registered
  once and disconnected on dispose, web-vitals flag independent from navigation/resource capture.
- `init-subsystems` 8/8; `pnpm --filter @noname/browser-sdk build`, `pnpm --filter @noname/client typecheck` and
  `pnpm --filter @noname/client build` exit 0; `node --check scripts/dev.mjs` exit 0; `pnpm check` exit 0 (7
  pre-existing warnings). The full suite was intentionally not run after the owner asked to test only the edited
  surfaces; the prior round's full-suite result remains the latest full-suite evidence in
  `docs/progress/lead.md`.
- Live before the fix: 193,043 `resource_timing` rows (2026-11-21 → 2026-12-15), continuous analytics POSTs,
  ClickHouse insert timeouts, API boot 189.7 s, node NotReady/readiness-probe timeouts. After: historical rows removed;
  fresh stack `stack ready in 66.6 s` with API 44.0 s, edge 56.4 s, client 66.6 s. Existing open pages must be
  reloaded to drop the old SDK bundle; new pages use the opt-out.
- Local-stack caveat: the Rancher Desktop/WSL VM remains memory-tight on this host (4 GB VM, host ~500 MB free at
  the time; NodeNotReady/readiness timeouts and a Postgres restart were observed). The feedback loop was a major
  avoidable load, but the machine still needs Rancher restarted or more free memory if NodeNotReady returns (known
  E-01/E-02 in `docs/progress/ISSUES.md`).
