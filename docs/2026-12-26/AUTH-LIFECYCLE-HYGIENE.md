# Auth lifecycle hygiene — decisions and operator contract (L104)

**Date:** 2026-12-26
**Scope:** L100 residuals: lifecycle-attempt retention, project-role cache invalidation, lock-pool configurability,
and the recorded ZITADEL SUSPENDED decision.

## Decisions

| # | Decision | Alternatives considered (why lost) | OSS / repo precedent | Rollback |
|---|---|---|---|---|
| 1 | Sweep `auth_lifecycle_attempts` on the repo schedule (`auth-lifecycle-attempts-retention`, daily 04:40). Only `finalized`/`failed` rows whose terminal `updated_at` is strictly older than `AUTH_LIFECYCLE_ATTEMPT_RETENTION_DAYS` are eligible. The window accepts only a whole integer at least 1 (default 90); fractional (`0.5`, `30.9`), zero, negative, huge/unsafe or non-numeric values fall back to 90. Bounded 500 per run, oldest first. `pending`/`provider_applied` are never selectable. Dry-run default: dry run counts the bounded candidates, apply deletes; enabling the schedule is an operator decision. New concurrent index `(status, updated_at)` in journaled `0030` + `drizzle/concurrent/0030_*`. | (a) Delete on the lifecycle request path: turns a write into an unbounded sweep and repeats the GET-with-write-side-effect the audience decision rejected. (b) Table trigger/event: operational surprise and lock risk on a hot table. (c) No sweep: unbounded table growth (the L100 residual). (d) Delete open attempts: destroys the retry intent the L100 protocol depends on. (e) Flooring a fractional value: `0.5` becomes 0 days and makes every terminal row eligible. | Temporal/Cadence closed-execution retention; BullMQ `removeOnComplete`/`removeOnFail`; repo `workflows-retention` / `audience-receipts-retention` schedule pattern and two-phase concurrent-index pattern (`0017`/`0023`/`0028`). | Drop the schedule definition/handler and concurrent index; revert the two store methods; migration `0030` is comments-only and the concurrent index is additive, so history is untouched. Committed evidence rows remain authoritative. |
| 2 | Project-role cache invalidation after successful ZITADEL role writes: immediate in-process evict of `(org, project, user)` plus best-effort `auth.project_roles.changed` fan-out; other replicas subscribe and evict. A per-key generation fence stops an in-flight read that raced the write from re-storing stale roles; an invalidation of another subject does not discard unrelated fills. The 30 s TTL remains the backstop. The fire-and-forget publisher determination is recorded under `SRV-C-03.cacheInvalidationHints` in `docs/2026-11-28/OWNER-DECISIONS-TAKEN.json`. | (a) TTL-only: leaves a 30 s stale-permission window after every role change, including promotions/demotions. (b) Durable outbox event: the hint is not an integration event and losing it costs at most one TTL; an outbox row would add a table/relay to protect a cache hint. (c) Polling ZITADEL: adds provider load and cannot bound staleness better than the event. (d) In-process only: other replicas keep stale grants for the TTL. (e) One process-wide generation counter: safe but coarser; an unrelated invalidation discards any in-flight fill. | Keycloak not-before/revocation; GitHub App server-side permission resolution; repo `tenant_settings.updated` cache-eviction pattern with generation fence and TTL backstop. Redis fan-out is at-most-once by design. | Remove the eviction/publish calls and subscription; TTL returns to being the only bound. The event publisher surface ratchet is updated in the same change and rolls back with it. |
| 3 | `AUTH_LOCK_POOL_SIZE` is read at boot, default 2, minimum 2, fail-closed on any non-whole/invalid value; boot logs the resolved size and records `noname_auth_lock_pool_size`. Dedicated pool is still created separately from the request pool. | (a) Hardcoded 2 (the residual): no operator override. (b) Minimum 1: a lock transaction plus pointer work needs a second connection and would deadlock. (c) Silent fallback for typos: a deployment could believe it raised concurrency while running at 2. | Dedicated lock-connection pools (Redlock dedicated connections; separate pool sizing for long-held transactions); repo `WORKER_ROLE` fail-closed env precedent. | Revert to a fixed 2 in `lock-pool.ts`; env var is optional and absent means 2. |
| 4 | `SUSPENDED` remains terminal on the team drawer surface: no unlock control, truthful notice, route refuses `unlock` with typed 409 and does not call the provider. | (a) Call `UnlockUser` for SUSPENDED: ZITADEL v2 `POST /v2/users/{id}/unlock` accepts only LOCKED and would fail. (b) Use `ReactivateUser`: it handles deactivated users, not administrative suspension, and would conflate state semantics. (c) Add a fake local unlock: second source of truth and cannot change the IdP. | ZITADEL v2 exposes no unsuspend RPC (`UnlockUser` only LOCKED; `ReactivateUser` only deactivated). Keycloak separately distinguishes brute-force lockout unlock from account disable. | No code rollback needed; a future provider/product unsuspend flow would be a new additive slice. |

## Operator contract

- Schedule `auth-lifecycle-attempts-retention` ships **dry-run by default**; a run reports the bounded candidate count
  without deleting. Enable it from the schedules surface once the dry-run count is understood.
- `AUTH_LIFECYCLE_ATTEMPT_RETENTION_DAYS` (default 90) is read per run; only a whole integer at least 1 is accepted.
  Fractional, zero, negative, unsafe-huge and non-numeric values fall back to 90 rather than deleting everything or
  nothing.
- `AUTH_LOCK_POOL_SIZE` (default 2, minimum 2) is validated at boot and fails closed; an invalid value prevents serving.
- The 30 s project-role cache is invalidated immediately on API role writes; a write made outside this API or a lost
  Redis fan-out message is bounded by the TTL. There is no provider-level revocation, matching the existing accepted
  L97/L100 authority semantics.

## Existing coverage cited

- `packages/server/src/domains/auth/http/routes/team-lifecycle.test.ts` — unlock answers 409 naming
  `USER_STATE_SUSPENDED` and does not call `unlockUser` or audit.
- `packages/client/src/admin/components/team/users-admin.test.tsx` — a `USER_STATE_SUSPENDED` row has no unlock
  control.
