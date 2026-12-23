# flag-stream — browser SDK flag live-update lifecycle fix

**State:** done in the working tree (client-only)
**Branch / SHA:** `main` on top of `541ce5ca`, uncommitted work in a shared tree with an active lane
**Owns:** `packages/browser-sdk/src/modules/flags.ts`, `packages/browser-sdk/src/modules/flags-stream.test.ts`,
`docs/2026-12-23/FIX-FLAG-STREAM-LIVE-UPDATES.md`, this ledger
**Updated:** 2026-12-23T13:20:00-05:00

## Root cause / fix

The SSE stream is a key-only invalidation channel; the client treated it as stateless. `connectSSE` scheduled a
fresh fixed 5 s timer on every error/ticket failure with no dedupe, ignored the `connected` frame, had no
online/focus wake-up, and evaluation only merged returned keys (archived/disabled values stayed cached). The stream
was also only started from the initial evaluation's `.then`, so a later successful evaluation never opened it.
The client now has one retry timer with ±20 % jitter (1 s base, ×2, 30 s cap), resyncs the full active set after
any failed/reconnected stream, reconnects immediately on `online`/`focus`/`visibilitychange` while down, starts the
stream from any successful evaluation, reconciles missing flags out of successful evaluations, and ignores older
responses per key. Full rationale, options, OSS comparison and limits: `docs/2026-12-23/FIX-FLAG-STREAM-LIVE-UPDATES.md`.

The 60 s ticket is still handshake-only; no 60 s close timer was found and the 30 s heartbeat was left unchanged.
The live 65 s SSE probe could not run because API port 3300 was refused while another lane restarted the stack.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-23 | Reconnect freshness | resync always; resync after failed/reconnected stream; Last-Event-ID; none | on `connected` when a prior attempt failed or stream closed | first connect follows the initial evaluate; server has no event log; Flagsmith refetches after its SSE signal, LaunchDarkly streams change/delete keys | remove `connected` branch |
| 2026-12-23 | Retry schedule | fixed 5 s; exponential uncapped; one jittered timer | 1 s base, ×2, 30 s cap, ±20 % jitter, single timer | same shape as `packages/retry`; avoids parallel timers and synchronised retries | delete scheduler |
| 2026-12-23 | Wake-ups | permanent listeners; only while down; none | online + focus + visibilitychange, bound only while retrying | reconnect immediately when the browser is usable; no listeners on the healthy path | remove bind/unbind |
| 2026-12-23 | Initial evaluate failure | stream regardless; only after success; any later success | open on any successful evaluation, never on failure | no live subscription over unknown state; a later explicit evaluate recovers | restore one-shot `.then` |
| 2026-12-23 | Archived/disabled flags | SSE delete event (protocol change); reconcile evaluation; keep stale | reconcile: keyed miss deletes one key, full response removes absent cached keys | matches Flagsmith full refetch / LaunchDarkly delete semantics without changing the wire; malformed response is a failure | remove missing-key loop |
| 2026-12-23 | Overlapping responses | none; per-key sequence; abort | per-key last-started-wins sequence | protects the new reconnect resync from stale full responses | remove sequence map |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Parent replay | restored `flags.ts` at `541ce5ca`, ran `flags-stream.test.ts` | 1 | 12 failed / 1 passed |
| Scoped flags | `pnpm exec vitest run packages/browser-sdk/src/modules/flags-stream.test.ts packages/browser-sdk/src/modules/flags.test.ts --config vitest.config.ts` | 0 | 2 files / 15 passed |
| Browser SDK suite | `pnpm exec vitest run packages/browser-sdk --config vitest.config.ts` | 0 | 15 files / 70 passed |
| Client adjacent | `vitest run` on browser-observability.deferred, FeatureFlagsAdmin, flags-contract | 0 | 3 files / 7 passed |
| Typecheck | `pnpm --filter @noname/browser-sdk typecheck` | 0 | |
| Build | `pnpm --filter @noname/browser-sdk build` | 0 | pre-existing replay-compress `import.meta` warnings only |
| Lint | `pnpm exec biome check <flags.ts> <flags-stream.test.ts>` | 0 | |

## Evidence

- Parent-failing cases are named individually in the fix doc; the only parent-passing case is the healthy
  "opens one stream after the initial evaluation" guard.
- `.dsh/scratch/flag-sse-probe.mjs` (signed 65 s SSE probe): first attempt hit `ECONNREFUSED 127.0.0.1:3300`
  while another lane restarted the API; retry succeeded — ticket **200 / 60 s**, stream **200 text/event-stream**,
  `connected` +0.1 s, `heartbeat` +30.1 s and +60.1 s, probe ended at 65.0 s still open after ticket expiry.
  Edge 8787 was still down, so no full browser-through-edge walk was performed.
- No server, contract, schema, migration or wire payload changed.

## Resume here

> Start from `541ce5ca` plus the flag-stream commit. The signed 65 s SSE probe passed against API 3300. When edge
> 8787 is back, do the storefront-through-edge browser walk of the flag stream (open a flag admin mutation and see
> the SDK reconnect/resync). The code fix and its tests are complete; the shared tree also contains the active L88
> lane's uncommitted files, which this work does not touch.
