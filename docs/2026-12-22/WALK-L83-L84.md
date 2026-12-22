# WALK — L83 API validation / contract release + L84 inbox idempotency

**Date:** 2026-12-22
**Scope:** follow-up to WALK-CLEANUP-NOTIFY (L81/L82). Live browser walk was explicitly deferred by
the owner because the shared infrastructure host (`192.168.2.16`) became unreachable; this record
covers the code/gate evidence and the environment boundary.

## L83 — API validation, biome 0, wire-type ratchet, explicit contract release

Merged on main `075c5d4d` (first merge `5cd8b4c6`, tag `l83-merged`); base `6af502a8`; commits:
`40901210` (biome warnings 0), `52bf5386` (wire-named declarations ratchet), `d2707467` (runtime
schema enforcement), `1bda15b6` (contract-release migration 0022), `a3c97db0` (review edge fixes),
`f1819cdf` (SET NOT NULL classifier fix + docs), plus `67c010af` browser-sdk declaration fix.
Dual review: Standards PASS after SET NOT NULL fix; Spec/DDD PASS.

Verified:

- **API input validation:** `/api/flags/evaluate` and `/api/flags/evaluate-batch` parse the request
  with `flagEvaluationInputSchema` at the route boundary (legacy flag aliases refused); the replay
  ingest parser now throws typed `ValidationError` instead of falling back to a raw cast, so a
  malformed body is a 400. Parent-failing tests: non-array flagKeys/contexts and bad replay
  events/sessionId returned 200/201 before.
- **Ratchet:** `check:contracts` exit 0; wire-named declarations outside `@noname/contracts` 0
  (baseline 0). Scanner now counts `interface` and `type X =` declarations outside contracts;
  baseline was not raised. (Residual: eval response projections remain hand-typed `*Result`
  shapes; pre-existing architecture debt.)
- **Biome:** `pnpm check` exit 0, 0 errors / 0 warnings (7 template-literal warnings fixed by
  escaping only, identical runtime strings).
- **Contract-release path:** migration **0022** adds additive `releases.contract_release boolean
  NOT NULL DEFAULT false`; `POST /api/releases` accepts `contractRelease` only as an explicit
  boolean and defaults false; `assertMigrationsPromotable` allows a destructive set only for a
  marked release. Unmarked destructive 0021 still blocked. Embedded Postgres 17 (lane evidence)
  0000→0022 + migration integration 1/1 + approvals 2/2. (Residual: marker is self-attested under
  `releases:write`; separate approval flow D9 out of scope; contract release is a promotion-time
  acknowledgement, not pre-DDL authorization.)
- **Classifier:** correctly classifies Drizzle's `ADD COLUMN ... DEFAULT false NOT NULL` as safe
  expand; `SET NOT NULL` (even mixed with a safe ADD COLUMN) is backfill/unsafe;
  `classify-migrations 0023 --block-unsafe` is PROMOTABLE. `unsafe` is advisory to the classify CLI
  only; the release promotion gate consumes `destructive` + `contractRelease` (D16 semantics).

## L84 — in-app delivery idempotency

Merged on main `755bdec7` (tag `l84-merged`); base `1bda15b6`; commits `9d9bd51a` (implementation),
`d5683f16` (review fixes), `9f3b05f4` (format), `2aa72744` (migration guard). Dual review:
Standards PASS, Spec/DDD PASS after review fixes.

- Migration **0023** adds nullable `comms_inbox_items.idempotency_key`; unique index
  `comms_inbox_org_idempotency_idx (org_id, idempotency_key)` is built by
  `drizzle/concurrent/0023_comms_inbox_idempotency.sql` via the existing concurrent runner (0017
  pattern), not in the journaled transaction. `classify-migrations` on journaled 0023: PROMOTABLE.
- `insertInboxItem` inserts with `ON CONFLICT DO NOTHING` on the unique pair, returns the existing
  row with `duplicate: true` on conflict, and maps the internal key; the inbox DTO omits it.
  `deliverInApp` passes the notify idempotency key, suppresses the SSE broadcast on duplicate, and
  returns the existing id. Unkeyed (NULL) notifications still insert every time.
- `agent-task-notify` keys now include the task id
  (`agent-task:${type}:${taskId}:${userId}`), preventing a future in-app route from suppressing
  later task completions.
- Unit/DB evidence: notifications domain 55 files passed / 5 skipped; 228 tests passed / 14 skipped;
  in-app/fan-out/task-notify tests 10/10; classifier 24/24; migration index/journal guards 15/15
  after adding the 0023 split guard. The earlier shared-DB integration run passed 2/2; the new
  concurrent `Promise.all` case and migration-0023 DB application are **infra-blocked** (host
  unreachable) and are the named unverified item. Parent proof: new tests fail on base (4 failed +
  5 more failed on the review-fix tests).
- Shared DB migration 0023 was applied earlier; the shared migration journal may need the
  post-review journaled-SQL hash reconciled when the host returns (dev-only state from editing a
  not-yet-shipped migration; fresh/upgrade deployments apply the final files).

## Full gate

`pnpm verify` on merged L83+L84 main: see `docs/progress/coordinator.md` / final commit; the
combined run is the closure gate. The live browser walk is deferred by owner instruction while the
shared host is down.

## Residuals / owner actions

1. Shared host connectivity / live walk: owner will bring it back later; no live walk claimed.
2. DB-gated concurrent idempotency case and fresh/upgrade migration 0023 proof need an embedded
   Postgres or the shared host; migration index safety was verified statically + via 0017-pattern
   runner tests.
3. `contractRelease` marker is self-attested under `releases:write`; D9 approval flow out of scope.
4. Eval response projections remain hand-typed; `unsafe` classifier is advisory (comments updated
   only partially; D16 gate only consumes destructive + contractRelease).
5. In-app duplicate defense now storage-level; no outbox/retry for a failed first notification.
