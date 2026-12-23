# Flag stream live updates: client lifecycle fix

**Date:** 2026-12-23
**Status:** Implemented in the working tree; client-only change (no server, contract, schema or migration change).
**Parent:** `541ce5ca` (`packages/browser-sdk/src/modules/flags.ts` was unchanged from `cc0dec88`).
**Owner request:** keep the SSE + ticket design; fix reconnect resync, repeated reconnect timers, wake-up reconnects, the failed-initial-evaluate stream gap, and the small stale-value gap.

## Root cause

The flag stream is a **key-only invalidation channel**: on a flag change the server sends `{ key }`, and the browser re-evaluates that key through `POST /api/flags/evaluate`. That model is correct, but the client treated the stream as stateless best effort:

1. **Every error scheduled its own fixed 5 s retry.** `connectSSE` called `setTimeout` directly in both the ticket-failure catch and `onerror`, with no in-flight guard and no pending-timer check. Repeated errors could leave parallel timers and duplicate streams, and a fleet reconnecting after an API restart all woke at the same instant.
2. **The `connected` frame was ignored after a reconnect.** Changes during the disconnected period were silently missed. The older design note claimed "reconnect → refetch all", but the code did not do it.
3. **There was no browser wake-up path.** `online`, tab visibility and window focus could not retry a down stream; the 5 s timer was the only trigger.
4. **A successful evaluation only merged returned keys.** Archived/disabled flags were omitted from the next evaluation, so their old cached value stayed forever. A successful full evaluation was not treated as the complete active set.
5. **The stream only started from the first evaluate's `.then`.** If the initial evaluation failed, no stream was opened; a later successful `flags.evaluate()` still did not open one.
6. **Overlapping evaluations had no ordering guard.** A full evaluation that started before an SSE key update but returned after it could overwrite the newer value — a race the reconnect resync would make reachable.

Why it existed: the stream was treated as a notification-only optimization. Once it is the source of *freshness*, disconnect and deletion are part of its contract, not edge cases.

## Decision

Keep SSE and the short-lived signed ticket. Add an explicit client connection lifecycle and make successful evaluation authoritative.

| Choice | Options considered | Chosen | Why / OSS precedent | Rollback |
|---|---|---|---|---|
| Transport | WebSocket; polling; `fetch()` stream; SSE + ticket | **SSE + 60 s ticket** | Unidirectional change signal; `EventSource` reconnects and works through the existing edge. Flagsmith sends an SSE environment timestamp and the SDK refetches; Unleash and GrowthBook stream over SSE; LaunchDarkly streams change keys. A ticket is needed because `EventSource` cannot send `x-org-id`; the existing design is sound. | none for this change (unchanged) |
| Reconnect freshness | always resync; resync after reconnect; Last-Event-ID replay; no resync | **resync on `connected` after any failed/closed connection** | The first successful connect follows the initial evaluate, so it does not duplicate page-load work. Every reconnect or failed initial stream attempt may have missed changes. The server has no event log/version for `Last-Event-ID`. | remove the `connected` branch |
| Retry schedule | fixed 5 s; exponential without cap; one timer + exponential + jitter | **one timer: 1 s base, ×2, 30 s cap, ±20% jitter** | Matches the workspace retry policy's exponential-from-1s/20%-jitter shape (`packages/retry`), capped for an infinite stream. A single timer prevents duplicate reconnect chains; jitter avoids a synchronised wake-up after an API restart. | delete scheduler |
| Wake-up events | permanent listeners; listen only while reconnecting; no wake-ups | **online + focus + visibilitychange, bound only while a retry is pending** | A down stream should reconnect as soon as the browser is usable again. Binding only while down keeps the normal connected case free of global listeners. | remove listener bind/unbind |
| Failed initial evaluate | open the stream regardless; open only after success; open on later success | **open on any successful evaluation; never on a failed one** | Do not show a live subscription over unknown flag state. A later successful evaluate now starts the stream. | restore the one-shot `.then` |
| Removal of deleted/archived flags | add an SSE delete event (server + contract change); reconcile the evaluation result; keep stale values | **reconcile the client cache from successful evaluations** | The server's evaluation returns the active set; a keyed response with no entry removes that key, and a full response removes every cached key it no longer returns. This is the same effect as Flagsmith's full refetch and LaunchDarkly's delete handling without a new wire protocol. A malformed response is a failure, not an empty flag set. | remove missing-key loop |
| Overlapping responses | none; per-key request sequence; abort older request | **per-key "last started wins" sequence** | The latest request for a key wins even when an older, slower response returns later. This protects the new reconnect resync. | remove sequence map |

### The "ticket every minute" question

The 60 s value is the ticket's **handshake expiry**, not a refresh interval. The server verifies it only when the SSE connection opens ([stream-ticket.ts](../../packages/server/src/platform/stream-ticket.ts)); a live stream is not re-checked when the TTL passes. The client mints a ticket only in `connectSSE` (initial connect and reconnect), and the server sends a 30 s heartbeat ([stream.ts](../../packages/server/src/domains/flags/http/routes/stream.ts)).

No 60 s close timer was found in the server or edge paths. `fetchWithTimeout` clears its abort timer as soon as headers arrive, which is why the edge can proxy a long-lived SSE response (already recorded in [SSE-AUTH-ISSUES-ROOT-CAUSES](../2026-08-23/SSE-AUTH-ISSUES-ROOT-CAUSES.md)). **No heartbeat change was made.** If a real one-ticket-per-minute trace is observed, the ticket is the symptom of the stream closing; diagnose the proxy/browser/network that closed it rather than treating the ticket as a refresh loop.

## Implementation

All changes are in [flags.ts](../../packages/browser-sdk/src/modules/flags.ts):

- one pending retry timer (`reconnectTimer`) and in-flight guard; stale EventSource `onerror`/`onmessage` callbacks are ignored after replacement;
- exponential backoff with ±20% jitter, reset by the server's `connected` frame;
- `needsResync` set by any ticket/stream failure and cleared only after the reconnect full evaluation succeeds;
- wake-up listeners added while a retry is pending and removed on `connected`;
- every successful `evaluate` calls `ensureStreamConnected` (the initial one and later recovery);
- successful full evaluation reconciles cached keys; keyed evaluation removes a missing key; a missing `evaluations` array is a failure and leaves the cache intact;
- per-key evaluation sequence guards against out-of-order responses.

The only production file changed is `packages/browser-sdk/src/modules/flags.ts`. The new test file is `packages/browser-sdk/src/modules/flags-stream.test.ts`.

## Evidence

| Gate | Command | Result |
|---|---|---|
| Parent replay | `git show HEAD:packages/browser-sdk/src/modules/flags.ts` temporarily restored, then `pnpm exec vitest run packages/browser-sdk/src/modules/flags-stream.test.ts --config vitest.config.ts` | **12 failed / 1 passed** of 13; the failing cases are listed below |
| Scoped flag tests | `pnpm exec vitest run packages/browser-sdk/src/modules/flags-stream.test.ts packages/browser-sdk/src/modules/flags.test.ts --config vitest.config.ts` | 2 files / **15 passed** |
| Browser SDK suite | `pnpm exec vitest run packages/browser-sdk --config vitest.config.ts` | 15 files / **70 passed** |
| Client adjacent tests | `pnpm exec vitest run packages/client/src/platform/browser-observability.deferred.test.tsx packages/client/src/admin/components/flags/FeatureFlagsAdmin.test.tsx packages/client/src/data/flags-contract.test.ts --config vitest.config.ts` | 3 files / **7 passed** |
| Typecheck | `pnpm --filter @noname/browser-sdk typecheck` | exit 0 |
| Build | `pnpm --filter @noname/browser-sdk build` | exit 0; Vite warnings are pre-existing `import.meta` notes from the replay-compress worker, not this change |
| Lint/format | `pnpm exec biome check packages/browser-sdk/src/modules/flags.ts packages/browser-sdk/src/modules/flags-stream.test.ts` | exit 0 |

Parent-failing cases (all observed on `541ce5ca`):

- re-evaluates the full flag set after a reconnect, not on the first connect
- resyncs after a failed first connection attempt later succeeds
- starts the stream after a later successful evaluation when the initial one failed
- uses exponential backoff with 20% jitter
- shortens the first retry by the jitter lower bound
- lengthens the first retry by the jitter upper bound
- keeps a single reconnect timer when the same source errors repeatedly
- reconnects immediately on online, focus and visibility while the stream is down
- drops a cached flag when its keyed evaluation no longer returns it
- removes cached flags missing from a successful full evaluation
- keeps cached flags when an evaluation response has no evaluations array
- does not let an older full evaluation overwrite a newer keyed update

The one parent-passing case is "opens one stream after the initial evaluation", a regression guard for the existing healthy path.

### Live verification

A 65 s signed SSE probe was written to `.dsh/scratch/flag-sse-probe.mjs`. The first attempt hit
`ECONNREFUSED 127.0.0.1:3300` while another lane restarted the stack; after the API returned, the probe succeeded:

| Step | Observed |
|---|---|
| `POST /api/flags/stream/ticket` | **200**, `expiresIn: 60` |
| `GET /api/flags/stream?stream_ticket=…` | **200**, `text/event-stream` |
| Server frames | `connected` at **+0.1 s**, `heartbeat` at **+30.1 s**, `heartbeat` at **+60.1 s** |
| Probe duration | **65.0 s** — still open after the ticket's 60 s expiry |

This proves the server does not close the stream at the ticket TTL and that the 30 s heartbeat is emitted. It is
not a full browser walk: edge port 8787 was still down at verification time (only API 3300 and client 5173 were
up), so the storefront-through-edge path was not re-walked. The client state machine is covered by the unit tests
above.

## Known limits (recorded, not hidden)

- A change in the small window between the initial evaluation response and the first stream subscription is not re-fetched; every failed connect and every reconnect is. Avoiding that would require a second full evaluation on every page load.
- The stream still carries `{ key }` with no `Last-Event-ID` or version; reconnection resync is the catch-up mechanism.
- The admin `FeatureFlagsAdmin` panel still reads REST only and does not subscribe to the flag stream (pre-existing; this change is the storefront SDK).
- Heartbeat stays 30 s. If a real 60 s drop is observed, inspect edge/client-proxy buffering or idle timeouts before changing it.
- Wake-up listeners are bound only while retrying; if the SDK is destroyed while a retry is pending, that module's listeners remain until page unload (the flags module has no dispose in `BrowserSDK.destroy()` today).

## Rollback

Revert the `flags.ts` diff and delete the new test file. No database, contract, wire payload, or server behavior changes are involved.
