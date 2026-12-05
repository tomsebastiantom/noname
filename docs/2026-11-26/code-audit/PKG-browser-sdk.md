> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/browser-sdk` — audit

> **Scope:** 15 source files, 1,519 lines under `packages/browser-sdk/src`; 1 test file, 76 lines;
> `vite.config.ts`, `package.json` (`git ls-files packages/browser-sdk`, counted with `Get-Content`).
> **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md)

## 1. Contract — what this package is for

The browser half of observability: analytics events, error reports, flag evaluation, Web Vitals and
optional session replay, all posted to the Worker/API ingest routes (`index.ts:17-21`). Public surface is
`init(options) → BrowserSDK` with six modules (`index.ts:124-196`).

**Who consumes it:** exactly one first-party consumer — `@noname/client`
([`browser-observability.ts:1`](../../../packages/client/src/platform/browser-observability.ts:1)), which
depends on the *workspace* (`client/package.json:25 workspace:*`) and resolves it to raw build output
([`rspack.config.mjs:98`](../../../packages/client/rspack.config.mjs:98)). No CDN, no `<script>` embed, no
`window.Noname` reader anywhere (`git grep '"Noname"\|window.Noname'` → 0).

**What ships to a tenant page** (measured from the existing `dist/`, untracked, `.gitignore:10`):
`index.js` **34,087 B** ES entry; lazy chunks `rrweb-*.js` **259,152 B** and `web-vitals-*.js` **9,908 B**
(both dynamic imports, [replay.ts:25](../../../packages/browser-sdk/src/modules/replay.ts:25),
[performance.ts:26](../../../packages/browser-sdk/src/modules/performance.ts:26)); plus an unreferenced
`noname.js` **295,264 B** IIFE built for a global embed nobody loads
([`vite.config.ts:11-12`](../../../packages/browser-sdk/vite.config.ts:11)). Sourcemaps are built
(`vite.config.ts:15`). Dependencies: `rrweb`, `web-vitals`, `fflate` (`package.json:26-30`).

**Init contract — and it is the consent contract.** `init()` is async and can only *succeed or throw*:
throws in non-browser environments (`index.ts:24-26`), on a detected bot (`:30-32`), and on DNT/GPC
(`:34-36`). It starts collection *inside* the call: replay begins recording
([`replay.ts:160`](../../../packages/browser-sdk/src/modules/replay.ts:160)) and flags fetch + open an SSE
loop ([`flags.ts:174-177`](../../../packages/browser-sdk/src/modules/flags.ts:174)). There is **no consent
concept**: `git grep -i consent packages/browser-sdk` → 0 hits; the only gate is DNT/GPC, and the only
consumer switches that gate off
([`browser-observability.ts:106`](../../../packages/client/src/platform/browser-observability.ts:106)).

**Must never do:** ship PII by default, start recording before a consent decision, throw into the host
page, or hold state that cannot be torn down. `BSDK-01`, `BSDK-03`, `BSDK-08` are three ways it does.

## 2. Findings

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `BSDK-01` | S1 | SEC | Redaction decided per module: raw URL in two, raw text in replay | `analytics.ts:89`; `errors.ts:73`; `replay.ts:107-111` | LRC-1 |
| `BSDK-02` | S1 | SEC | 8 of 32 option leaves never consulted; consumer disables DNT | `types.ts:139-186` vs `index.ts` | LRC-2 |
| `BSDK-03` | S2 | AX | Opt-out is modelled as an exception | `index.ts:25,31,35` | LRC-3 |
| `BSDK-04` | S2 | SCALE | Two unbounded client buffers, no fetch timeout | `transport.ts:36,84`; `errors.ts:94` | LRC-4 |
| `BSDK-05` | S2 | DDD | Session identity is a mutable field read two ways | `index.ts:129`; `replay.ts:12` | LRC-5 |
| `BSDK-06` | S2 | AX | The replay sampler owns the id the render path needs | `replay.ts:21-23,164-173`; `proxy.ts:82-87` | LRC-6 |
| `BSDK-07` | S2 | SEC | Flag failure is indistinguishable from "no flags" | `flags.ts:46,60,174-177` | LRC-7 |
| `BSDK-08` | S2 | AX | Module-scope state, un-restored `fetch` patch, empty `destroy()` | `trace.ts:5-9,116-167` | LRC-8 |
| `BSDK-09` | S3 | AX | No version pin or embed contract | `package.json:3-4`; `rspack.config.mjs:98` | LRC-9 |
| `BSDK-10` | S3 | DX | 20 catch handlers, 1 test file for 15 sources | counted; `analytics.test.ts` only | LRC-10 |

## 3. Findings in detail

### `BSDK-01` — Redaction is a per-module decision, and two modules send the raw URL
- **Symptom:** query strings (password-reset tokens, emails, checkout refs) and page text reach the
  analytics, error and replay stores.
- **Evidence:** `pageView()` posts `window.location.href`
  ([`analytics.ts:87-90`](../../../packages/browser-sdk/src/modules/analytics.ts:87)); every error report
  carries `url: window.location.href` ([`errors.ts:73`](../../../packages/browser-sdk/src/modules/errors.ts:73));
  a `sanitizeUrl` that strips the query exists **only** in the trace module
  ([`trace.ts:23-30`](../../../packages/browser-sdk/src/modules/trace.ts:23)). Replay passes
  `maskAllInputs` + `maskInputOptions: {password:true}` + class-based `maskTextClass`
  ([`replay.ts:107-111`](../../../packages/browser-sdk/src/modules/replay.ts:107)) and never
  `maskTextSelector`/`maskTextFn`, so DOM **text** (names, emails, addresses) is recorded verbatim;
  masking requires the *tenant's* markup to carry `noname-mask`
  ([`replay.ts:111`](../../../packages/browser-sdk/src/modules/replay.ts:111)).
- **Root cause:** LRC-1 — there is no redaction policy object; each module formats its own payload, and
  three of four independently choose the raw URL while the fourth proves a sanitizer was known to be needed.
- **Impact now:** the URL path is **live** — `pageView()` runs on every non-preview rendered page
  ([`browser-observability.ts:183`](../../../packages/client/src/platform/browser-observability.ts:183)).
  The replay-text path is **latent**: the only wiring samples replay at 0 in production
  ([`browser-observability.ts:107`](../../../packages/client/src/platform/browser-observability.ts:107)),
  so it is one config value away rather than active today.
- **Impact at 10×:** more tenants, more URL shapes, and any future "turn replay on" decision silently
  creates a PII archive with no schema-level protection.
- **Fix:** one `core/redact.ts` exporting `scrubUrl()`, `scrubPayload()` and a frozen rrweb option set
  (`maskAllInputs: true`, `maskTextSelector: "*"`, class-based blocking as an *addition*), imported by every
  module; make `replay.ts` accept only the frozen set so a caller cannot weaken it.
- **OSS precedent:** Sentry — `beforeSend` plus `sendDefaultPii: false` applies one redaction hook at the
  boundary instead of trusting each transport to remember.
- **Effort / risk:** S / low; **Depends on:** `BSDK-02`.
- **Do not:** rely on `noname-mask` classes — a tenant cannot be expected to know the SDK's class names.

### `BSDK-02` — The consent switches are declarative only, and the one consumer turns privacy off
- **Symptom:** `enabled: false` changes nothing; GPC cannot be honoured separately; the storefront tracks
  visitors who explicitly opted out.
- **Evidence:** `BrowserSDKOptions` declares 32 leaves (`types.ts:139-186`); **8 are accepted and never
  consulted**: `analytics.enabled` (`:141`), `errors.enabled` (`:147`), `errors.breadcrumbsEnabled` (`:149`),
  `trace.enabled` (`:154` — passed at `index.ts:63` and then never branched on in `trace.ts`, which only
  declares it at `:46`), `performance.enabled` (`:164`), `flags.enabled` (`:170`), `replay.enabled` (`:174`),
  `privacy.respectGPC` (`:182`). DNT and GPC are folded into one function
  ([`privacy.ts:12-14`](../../../packages/browser-sdk/src/core/privacy.ts:12)), so `respectGPC` has no
  effect either way. The single consumer passes `privacy: { respectDNT: false }`
  ([`browser-observability.ts:106`](../../../packages/client/src/platform/browser-observability.ts:106)).
- **Root cause:** LRC-2 — options are a bag of booleans handed straight to factories; nothing normalizes
  them into a resolved config, so every factory re-defaults and any leaf nobody reads is silently ignored.
- **Impact now:** every "disable telemetry" instruction in tenant or operator hands is a no-op; the
  platform's own wiring overrides the only privacy gate that exists.
- **Impact at 10×:** consent is per-jurisdiction; the option surface will grow and the unread fraction with it.
- **Fix:** `resolveConfig(options): ResolvedConfig` — one total function with defaults and the gates
  (`collect.analytics`, `collect.replay`, …) resolved once; modules receive booleans from it, and a test
  asserts every declared leaf appears in the resolved config. Split `respectGPC` from `respectDNT`. The
  consumer's `respectDNT: false` needs a recorded legal basis or should be deleted.
- **OSS precedent:** Segment analytics.js consent middleware / PostHog `opt_out_capturing()` — one consent
  state consulted before enqueue, not a per-plugin flag.
- **Effort / risk:** M / low; **Depends on:** —
- **Do not:** add `if (!options.x.enabled) return` in six places — that is this bug with six copies.

### `BSDK-03` — Opt-out is an exception, so the host page inherits it
- **Symptom:** every bot and every DNT/GPC visitor produces a rejected promise inside the page; a host that
  does not `catch` gets an unhandled rejection, and bots that execute JS see an error.
- **Evidence:** three `throw new Error("browser-sdk: …")` for bot / DNT / non-browser
  ([`index.ts:25,31,35`](../../../packages/browser-sdk/src/index.ts:25)); no disabled instance is ever
  returned; a no-op implementation exists but only inside replay
  ([`replay.ts:164-173`](../../../packages/browser-sdk/src/modules/replay.ts:164)). The one consumer wraps
  `init` in try/catch with the comment "Unavailable in SSR, bots, or when privacy blocks init"
  ([`browser-observability.ts:103-115`](../../../packages/client/src/platform/browser-observability.ts:103)) —
  the workaround is documented, which is how it spreads.
- **Root cause:** LRC-3 — "disabled" is modelled as failure rather than as a state, so the return type has no
  way to say "not collecting".
- **Impact now:** consent is only enforceable by making the caller's page throw; every future embedder copies
  the catch.
- **Impact at 10×:** any non-first-party embedder breaks its own page on the first DNT visitor.
- **Fix:** return a `BrowserSDK` whose methods are no-ops and whose `isEnabled()` returns false, built from a
  single `createNoopSdk()`; keep `throw` only for programmer error (non-browser) and type it.
- **OSS precedent:** PostHog / Segment clients return an inert instance when disabled or blocked, so the
  host's call sites never branch.
- **Effort / risk:** S / low; **Depends on:** `BSDK-02`.
- **Do not:** document "always wrap init in try/catch" — that is the current state.

### `BSDK-04` — Two client buffers with no capacity and no deadline
- **Symptom:** one stalled request turns the SDK into a memory leak for the rest of the session, and error
  payloads grow monotonically and are re-sent on unload.
- **Evidence:** `Batcher` holds `buffer: T[]` with no cap (`transport.ts:7`); `flush()` returns early when
  `flushing` **before** it clears `flushTimer` (`:36` vs `:39-42`), so one hung `onFlush` leaves `flushTimer`
  non-null forever, `scheduleFlush` (`:30-33`) never re-arms, and every later `push` accumulates. The
  underlying `fetch` has no `AbortController` or timeout (`:84`), so "hung" is reachable. Separately,
  `queuedErrors` is pushed on every send (`errors.ts:94`) and never removed; the unload handler re-sends the
  whole array (`:106-110`).
- **Root cause:** LRC-4 — the buffer owner has no capacity or deadline: `Batcher` exposes neither a cap nor a
  flush timeout, and errors keep a second, parallel queue with its own (absent) drain.
- **Impact now:** a single slow connection is enough; the failure is silent because the drop-on-error path
  (`transport.ts:49-50`) looks identical to success.
- **Fix:** `Batcher({maxItems, flushTimeoutMs, onDrop})` with a hard cap that drops oldest, `AbortSignal.timeout`
  in `sendWithRetry`, and delete `queuedErrors` (the error POST already uses `keepalive: true`,
  `errors.ts:100`).
- **OSS precedent:** Sentry's browser transport caps its envelope queue and drops on overflow, so a dead
  endpoint costs bounded memory.
- **Effort / risk:** S / low; **Depends on:** —
- **Do not:** raise `batchSize` or add a retry — the hang, not the size, is the mechanism.

### `BSDK-05` — Session identity is one mutable field read two different ways
- **Symptom:** after `identify()`, analytics and flags switch to the new id while replay keeps the old one,
  and a reload reverts everything; joins between replay and events break for exactly the identified sessions.
- **Evidence:** `identify(id) { session.id = id; }` mutates the object in place
  ([`index.ts:128-130`](../../../packages/browser-sdk/src/index.ts:128)). Replay received the value **by
  copy** at construction ([`index.ts:118`](../../../packages/browser-sdk/src/index.ts:118) →
  [`replay.ts:12`](../../../packages/browser-sdk/src/modules/replay.ts:12)); flags and analytics read it
  **live** through closures (`index.ts:102-114`, `:55-58`); errors read it through `() => session.id`
  (`:86`). Nothing calls `persistSession` after the mutation
  ([`session.ts:40-58`](../../../packages/browser-sdk/src/core/session.ts:40)), so the change is not durable.
  The module's own `identify` is a documented no-op (`analytics.ts:93-95`) while the wrapper reimplements it.
- **Root cause:** LRC-5 — session identity is a mutable property on a plain object with no change
  notification, so half the readers captured a copy and half did not.
- **Impact now:** two identities for one visit, and `types.ts:85` documents the argument as a *session* id
  while the consumer never calls it (`git grep 'analytics.identify'` → 0).
- **Fix:** a `Session` value object with `id` + `assign(id)` that persists, notifies subscribers and returns a
  fresh snapshot; modules receive `getSessionId: () => string` only, never a captured string.
- **OSS precedent:** Amplitude/Segment `identify()` semantics — identity is set once and every later event
  references it; no module keeps a stale copy.
- **Effort / risk:** M / med; **Depends on:** `BSDK-06`.
- **Do not:** make `session.id` a getter over storage — the copies are already taken.

### `BSDK-06` — The replay sampler owns a session id the render path depends on
- **Symptom:** turning replay sampling down silently changes which schema/personalization the origin returns.
- **Evidence:** `getBrowserSessionId()` returns `sdk?.replay.getSessionId() ?? null`
  ([`browser-observability.ts:210-212`](../../../packages/client/src/platform/browser-observability.ts:210));
  replay returns `""` from the sampled-out no-op module
  ([`replay.ts:21-23,164-173`](../../../packages/browser-sdk/src/modules/replay.ts:21)). The client then sets
  `x-session-id` from it ([`use-app-page-loader.ts:234-235`](../../../packages/client/src/platform/use-app-page-loader.ts:234)),
  and the Worker forwards that header on `/api/edge/schema/:siteId`
  ([`proxy.ts:82-87`](../../../packages/workers/src/routes/proxy.ts:82)). Default sampling is 0.05
  (`index.ts:119`); the only wiring sets **0** in production
  ([`browser-observability.ts:107`](../../../packages/client/src/platform/browser-observability.ts:107)).
- **Root cause:** LRC-6 — the session id has no owner: an analytics module is the only producer of a value the
  render path consumes, so its sampling rate leaks into rendering.
- **Impact now:** ~95 % of visitors (100 % in production as wired) send no session id, so any session-scoped
  projection at the origin sees an anonymous session — a privacy-shaped sampling decision silently redefining
  a product behaviour.
- **Fix:** move the id into `core/session.ts` and export `getSessionId()`; replay consumes it as an input;
  `getBrowserSessionId()` reads from session, not replay; a test asserts the header is present when replay is
  disabled.
- **OSS precedent:** analytics SDKs separate `session.id` (always present) from sampling of *recording*, so a
  sampled-out recorder never changes the session identity.
- **Effort / risk:** S / low; **Depends on:** `BSDK-05`.
- **Do not:** force `sampleRate: 1` — that records every visitor to fix an id.

### `BSDK-07` — Flag failure is indistinguishable from "there are no flags"
- **Symptom:** an expired token or an origin 500 leaves `isReady() === true` and an empty flag map, so the UI
  renders defaults with no signal, while the SSE loop retries forever.
- **Evidence:** a non-2xx response is discarded (`flags.ts:46 if (!res.ok) return;`) and every throw is
  swallowed (`:60 catch { /* use cache */ }`), so 401/403/5xx/timeout all become `undefined`; `ready` is set
  by `.then()` regardless of outcome (`:174-177`). The SSE reconnect is a fixed `setTimeout(…, 5000)` with no
  cap, jitter or attempt count (`:121-125`, `:126-129`).
- **Root cause:** LRC-7 — the module erases the failure taxonomy at its own boundary by returning `void`, so
  success and failure are the same value and `ready` has nothing to key on.
- **Impact now:** an auth regression in flags is invisible in the field and indistinguishable from a tenant
  with no flags; a broken ticket endpoint produces a 5 s retry storm per tab.
- **Fix:** `evaluate(): Promise<{ok: boolean; reason?: "unauthorized"|"network"|"server"}>`; set `ready` only
  on a parsed 2xx; expose `onError`; exponential backoff with jitter capped at ~60 s.
- **OSS precedent:** standard reconnect policy (exponential backoff + jitter, capped) and OpenTelemetry-style
  `status` on an operation result, instead of a swallowed error.
- **Effort / risk:** M / low; **Depends on:** —
- **Do not:** add a `console.warn` — there is no log pipeline; the caller must be able to branch.

### `BSDK-08` — Module-scope state, a permanent `fetch` patch, and `destroy()` that does nothing
- **Symptom:** a second `init()` (two bundles, hot reload, a test) rewrites the trace id of the first and
  wraps `fetch` twice, producing duplicate spans with mismatched parents; nothing can be torn down.
- **Evidence:** trace identity lives in module scope and is overwritten by every construction
  ([`trace.ts:5-9,56-60`](../../../packages/browser-sdk/src/modules/trace.ts:5)); `window.fetch` is replaced
  and never restored (`:116-167`); `destroy()` is deliberately empty ("No persistent cleanup needed",
  `index.ts:192-195`) while every module registered `beforeunload`/`visibilitychange` handlers
  ([`lifecycle.ts:6-19`](../../../packages/browser-sdk/src/core/lifecycle.ts:6),
  [`replay.ts:150-157`](../../../packages/browser-sdk/src/modules/replay.ts:150), `flags.ts:89`).
- **Root cause:** LRC-8 — the SDK has no lifecycle owner: state is module scope and listeners are registered
  without returning a handle, so teardown has nothing to call.
- **Impact now:** `destroy()` is a false promise in the public type (`types.ts:136`), and the singleton trace
  id makes isolated tests impossible.
- **Fix:** an `Instance` object owning all state, listeners and the saved `fetch`; `destroy()` restores
  `fetch`, closes the SSE, stops rrweb and removes listeners; a module-level `installed` guard rejects a
  second `init()`.
- **OSS precedent:** Sentry's `Hub`/client instance — state per client, `close()` walks every integration.
- **Effort / risk:** M / med; **Depends on:** `BSDK-05`.
- **Do not:** guard `init()` with a boolean and keep the globals — the leak is the state, not the call count.

### `BSDK-09` — There is no version to pin, because there is no embed
- **Symptom:** a tenant cannot pin an SDK version, and the server cannot tell which SDK a request came from.
- **Evidence:** `"version": "0.0.1"`, `"private": true`, no CDN/`unpkg` field
  ([`package.json:3-4`](../../../packages/browser-sdk/package.json:3)); no version constant in `src`
  (`git grep -n version packages/browser-sdk/src` → 0). The consumer pins `workspace:*`
  (`client/package.json:25`) and rspack aliases the raw build file
  ([`rspack.config.mjs:98`](../../../packages/client/rspack.config.mjs:98)), so the SDK is compiled into the
  platform's client bundle and every tenant receives the new one on the next platform deploy. The IIFE
  `noname.js` (295 KB) has no loader and no reader.
- **Root cause:** LRC-9 — the SDK is a build artifact of the client, not a versioned product, so there is no
  distribution contract to pin.
- **Impact now:** old embeds cannot break by version skew *today* precisely because nothing is independently
  embedded; the flip side is that a behaviour change reaches every tenant atomically and invisibly.
- **Impact at 10×:** the first external embed forces an improvised versioning scheme; ingest payloads have no
  version field to branch on.
- **Fix:** publish with semver and immutable artifacts, send `x-sdk-version` on every ingest call, and let the
  server's normalizer keep a one-minor compatibility window.
- **OSS precedent:** jsDelivr/unpkg semver URL pinning (`@scope/pkg@1.2.3`) — the embed names its version and
  the CDN guarantees immutability.
- **Effort / risk:** M / med; **Depends on:** —
- **Do not:** add a `version` constant without a versioned artifact — a string nobody publishes is not a pin.

### `BSDK-10` — 20 catch handlers, 1 test; the untested half is the half that is wrong
- **Evidence / classification** (20 handlers: 17 `catch` clauses + 3 `.catch()` callbacks):
  - **Justified best-effort (16):** `transport.ts:49` (drop batch), `:93`/`:95` (retry then give up), `:103`
    (beacon), `:114`/`:124` (byte-beacon fallbacks); `lifecycle.ts:25` (never throw in unload);
    `replay-compress.ts:17`/`:44` (feature detect, worker construct) and `replay.ts:64` (fall back to JSON
    upload); `errors.ts:101` (error POST); `trace.ts:27` (URL parse fallback) and `:162` (rethrow **after**
    recording — correct); `flags.ts:70`/`:78` (listener isolation), `:116` (malformed SSE event).
  - **Conceals a real failure (2):** `flags.ts:60` and `:126` — a blind retry and a swallowed evaluate, both
    `BSDK-07`.
  - **Degrades silently (2):** `session.ts:21` and `:56` — with storage blocked, every call creates a *new*
    session id instead of reusing one, which is the standard private-mode path and resets all joins per event.
  - **Coverage:** 1 test file, 76 lines, for 15 source files / 1,519 lines. Nothing tests replay masking,
    `transport`, `session`, `flags` or `privacy`.
- **Root cause:** LRC-10 — modules construct listeners, timers and `fetch` at factory time, so there is no
  seam to test; the single existing test only shapes an analytics payload.
- **Impact now:** the highest-consequence code (redaction, buffering, identity) has no assertion, and the
  private-mode session reset has never been observed in a test.
- **Fix:** inject `{fetch, now, storage, rrweb}` into each factory; add five tests — masking options passed to
  rrweb, batcher cap on a hung flush, `identify` propagation, flags failure ⇒ `isReady() === false`, URL scrub.
- **OSS precedent:** MSW + injected clock/storage — modules accept their environment, so the failure paths are
  reachable from a test.
- **Effort / risk:** M / low; **Depends on:** `BSDK-01`, `BSDK-04`.
- **Do not:** count catch blocks as coverage; the 16 justified ones are exactly the ones already safe.

## 4. What is already right (protect it)

- **Unload delivery is correct**: `sendBeacon` with a `keepalive` fetch fallback, including a byte variant for gzip replay chunks ([`transport.ts:100-127`](../../../packages/browser-sdk/src/core/transport.ts:100)).
- **DNT/GPC honoured by default** in the library ([`privacy.ts:12-14`](../../../packages/browser-sdk/src/core/privacy.ts:12)) — the defect is the consumer, not this file.
- **Lazy heavy modules**: rrweb (259 KB) and web-vitals (9.9 KB) are dynamic imports, so they stay out of the entry chunk.
- **Bounded where it is easy**: 5 stored sessions (`session.ts:3,50-52`), 20 breadcrumbs (`errors.ts:20-23`), a dedup window, and SDK frames stripped from stacks (`errors.ts:44-49`).
- **No-op replay for SSR and unsampled visitors** already exists (`replay.ts:17-23,164-173`) — the pattern `BSDK-03` needs.
- **Endpoint injection everywhere**: every module takes its endpoint, so a tenant can re-point ingest without a fork.

## 5. Enforcement (make it stay fixed)

1. **Redaction test** — `packages/browser-sdk/src/core/redact.test.ts`: table of URLs and payloads containing `token=`, `email=`, `reset=`; the serialized analytics/error body must not contain them.
2. **Options test** — assert that every key of a `DEFAULTS`/`ResolvedConfig` object maps from `BrowserSDKOptions`, so an unread leaf fails the build (`satisfies` + `exactOptionalPropertyTypes`).
3. **Lifecycle test** — `getBrowserSessionId()` returns a non-empty id with `replay.sampleRate: 0`; a second `init()` throws instead of double-patching `fetch`.
4. **Fake-timer batcher test** — a `flush` that never resolves must stop accepting and drop oldest after `maxItems`.

## 6. Not verified

1. **rrweb semantics of `maskInputOptions: {password:true}` alongside `maskAllInputs: true`** — whether the granular option narrows masking to password only was not run (rrweb 2.x is in `node_modules`); `BSDK-01` rests on the *absence* of `maskTextSelector`, which is a source fact. One Playwright test settles it.
2. **Whether any tenant URL actually carries sensitive query strings** — the code path is unconditional, but no deployed URL was inspected, so the PII exposure is a capability, not an observed incident.
3. **Production replay rate** — inferred from the only wiring (`browser-observability.ts:107`); a direct integrator could set any rate. No evidence either way outside this repo.
4. **Bundle sizes** are read from an existing untracked `dist/` build, not rebuilt here; treat them as indicative, not regression baselines.
5. **Whether `pageView()` runs on tenant pages in production** — the call site is unconditional, but the deployed client bundle was not exercised.
