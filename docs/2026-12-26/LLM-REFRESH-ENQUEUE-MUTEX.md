# LLM refresh enqueue mutex — decision record (2026-12-26)

**Status:** accepted (lane L106, L96 residual closure; P3 residual accepted below)
**Scope:** `packages/server/src/kernel/runtime/redis-mutex.ts`,
`packages/server/src/composition/llm-refresh-queue.ts`,
`packages/server/src/domains/llm/refresh-job.ts`, `domains/llm/boundary.test.ts`
**Related:** `docs/progress/L106.md`, `docs/2026-12-26/OPEN-DISCOVERIES-CLOSURE.md` (L96 residuals),
`docs/progress/L96.md`

## Problem

`enqueueLlmRefreshOn` did `getJob` → `getState` → `remove` → `add` as separate BullMQ calls with no
mutual exclusion. Two overlapping requests (double click, two API replicas) could both read the same
terminal provider job; one caller's stale `remove()` then ran after the other caller's fresh `add()`
and deleted the fresh job. The `attemptId` check after `add` only detects a lost add race; it cannot
prevent the stale delete that already happened.

The worker body also lived in `composition/` only because it used `platform/logger`'s `logRaw`, forcing
the three LLM domain tests to import the composition root.

## Decision

1. **Bounded per-provider Redis mutex around the terminal replace.**
   - New reusable runtime primitive `kernel/runtime/redis-mutex.ts`:
     - acquire is one atomic `SET key token PX ttl NX` with a UUID token;
     - release is a compare-delete Lua script (`GET` equals token, then `DEL`), so an expired lease
       cannot delete a newer holder's token;
     - acquisition retries only within a bounded wait; the TTL bounds a crashed holder; Redis errors
       fail closed (`null`), never falling back to a process-local lock that would not coordinate
       replicas;
     - the client is a dedicated bounded command connection on the queue Redis (`REDIS_URL`,
       `maxRetriesPerRequest: 1`, 5 s command/connect timeouts), created lazily on the first refresh
       request.
   - `composition/llm-refresh-queue.ts` uses key `noname:llm:refresh:enqueue:<providerId>`, TTL 5 s,
     bounded wait 1 s, retry 25 ms. The lock is acquired before `getJob` and held through
     `getState`/`remove`/`add`, released in `finally`.
   - Lock unavailable (held past the bound, or Redis error) returns the typed retryable
     `LLM_MODEL_REFRESH_UNAVAILABLE` (503) without touching queue state; a live job from another
     credential still returns `LLM_MODEL_REFRESH_CONFLICT` (409). The post-`add` `attemptId` check is
     retained as a defensive ownership check, not as the primary mutual exclusion.

2. **Worker body is a domain module.** `processLlmRefreshJob` lives in
   `domains/llm/refresh-job.ts`, imports only `./errors`, `./refresh-attempt` and the
   `LlmService` type, and requires an injected raw log sink (`LlmRefreshLogSink`). Composition wires
   `logRaw`; the required audit sink, code-prefixed `failedReason`, and curated audit/wire errors are
   unchanged. `domains/llm/index.ts` exports the worker body + sink type.

3. **Domain test seam is enforced.** `domains/llm/boundary.test.ts` scans
   `domains/llm/**/*.test.ts` for imports resolving under `src/composition`, including the
   `@noname/server/*` alias and bare composition paths; non-literal dynamic imports/requires fail
   closed because their target cannot be verified.

4. **Client contract for the lock-unavailable error.** `packages/client/src/core/actions/llm-refresh.ts`
   treats `LLM_MODEL_REFRESH_UNAVAILABLE` as non-ambiguous (`isAmbiguousRefreshError` returns false):
   the error is surfaced precisely, not reconciled away. A transient connection failure/5xx without
   that code is reconciled by reading the retained attempt.

## Precedent

- **Redis distributed lock:** the Redis documentation's single-instance lock pattern (`SET NX PX` +
  token compare-delete Lua) and Redlock's single-node step. A single Redis deployment is the current
  topology; Redlock multi-node quorum would add configuration and failure modes without a second
  independent Redis.
- **Enqueue dedupe under an atomic Redis key:** Sidekiq's unique-job dedupe (and BullMQ's own
  scheduler lock) holds an atomic Redis `NX` key around the enqueue critical section.
- **Injected logging at a domain boundary:** ports-and-adapters injected logger, consistent with the
  repo's existing injected `LlmRefreshAuditSink` and Spring/NestJS injectable logging rather than a
  domain importing the platform logger.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Redlock multi-node / Redlock client library | Requires multiple independent Redis masters and quorum config; current deployment is one Redis. More surface and failure modes for a ms-scale critical section. |
| Process-local mutex (per API instance) | Does not coordinate API replicas; exactly the cross-replica race remains. |
| BullMQ dedupe/scheduler lock alone | BullMQ's dedupe protects `add` id uniqueness but does not make the separate `getJob` + `remove` + `add` calls linearizable; a stale `remove` can still delete a fresh job. |
| Custom Lua script embedding BullMQ internals | Couples the lock to BullMQ's internal key layout/version; would silently break on BullMQ upgrades. |
| Wait indefinitely on the lock | Unbounded HTTP request/spin; violates the bounded path budget and retry contract. |
| Map lock failure to 409 | A held lock or transient Redis outage is retryable infrastructure, not a permanent state conflict; 503 `LLM_MODEL_REFRESH_UNAVAILABLE` matches the contract and lets the client surface it. |
| Leave the worker in composition | Keeps the composition-root test seam; the domain body only needs domain types + an injected sink. |

## Rollback

- **Queue mutex:** delete `kernel/runtime/redis-mutex.ts` + its test, remove the `lock` parameter and
  factory wiring from `enqueueLlmRefreshOn`, and restore the previous unlocked sequence (the L96 P3
  race returns). No schema or stored-format change.
- **Domain move:** move `processLlmRefreshJob` back to composition, drop the domain export, restore
  the three test imports (the boundary guard will then fail until removed too).
- **Boundary guard:** remove the two test blocks/helper from `boundary.test.ts`.

## Verification

- Lane gates and commands: `docs/progress/L106.md` (scoped vitest, server typecheck, biome,
  `pnpm check:surface`).
- Concurrency tests reproduce the stale-remove race with a delayed stale `remove()`: with the mutex
  one same-credential request is accepted and the other coalesces; the fresh job survives. Lock
  unavailable returns typed retryable unavailable without touching queue state.
- Client tests pin that `LLM_MODEL_REFRESH_UNAVAILABLE` is surfaced rather than reconciled away.

## Accepted P3 residuals (not absolute guarantees)

1. **Lease expiry / stale remove.** The 5 s lock TTL can expire if a critical section stalls longer
   than 5 s (for example queue Redis stalls mid-`remove`). If that happens another replica can enter
   the critical section; `attemptId` verification still prevents it from being reported as a fresh
   acceptance, but a stale `remove()` could theoretically delete a fresh job. We did **not** add
   lease renewal or BullMQ-level fencing: renewal needs a timer/extension lifecycle and still has a
   window if the process pauses; true fencing needs an atomic conditional remove that BullMQ does not
   expose without coupling to its internals. The critical section is a handful of Redis commands
   (ms-scale) against a 5 s TTL, the bounded client fails closed before entry, and the residual is
   explicitly accepted at P3. This is not claimed as an absolute mutual-exclusion guarantee under an
   arbitrarily long stall or partition.
2. **Old-code replica during a rolling deploy.** An API replica running the pre-L106 build takes no
   lock, so while old and new replicas run concurrently an old replica's unlocked
   `getJob`→`remove`→`add` can still race with a new replica holding the mutex. There is no runtime
   protocol that makes old code participate in the new lock. Deploy/drain all API replicas serving
   refresh traffic together (or accept the transient rollout race); do not run mixed versions long
   term. This is an accepted P3 operational residual of the rollout, not a defect in the new lock.
3. **GET attempt read is not locked.** A status GET during another request's remove→add window can
   transiently see no job/404. Pre-existing; the POST path is serialized and the client reconciles on
   a 404/ambiguous failure. Closing it would need a read lock and is not required for the terminal
   replace race.
4. **Contention beyond 1 s returns retryable 503.** A double-click during a slow queue critical
   section can receive `LLM_MODEL_REFRESH_UNAVAILABLE` instead of a coalesced 200. The client surfaces
   that code precisely; the user retries. Intentional bound.
