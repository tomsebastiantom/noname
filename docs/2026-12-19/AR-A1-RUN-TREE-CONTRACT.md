# AR-A1 — shared run tree, authority snapshot, budget envelopes

**Status:** implemented in lane L61, 2026-12-19. Shared vocabulary for workstreams B/C/D/E/F.
**Plan:** [AGENTIC-RUNTIME-BUILD-PLAN.md](./AGENTIC-RUNTIME-BUILD-PLAN.md) §4.2–4.4, §4.9.
**Code:** `packages/server/src/domains/run-tree/`.
**Migration:** `packages/server/drizzle/0018_run_tree_budget_envelopes.sql`.

## Stored model

- `run_refs` — one row per run, keyed by the **existing public id** (`workflow_runs.id` for
  `kind='workflow'`, `agent_tasks.id` for `kind='agent'`, generated for `external_call`).
  It owns `org_id`, `kind`, `root_run_id`, `parent_run_id`, `depth`, `agent_type`,
  `registered_agent_id`, actor fields (`actor_user_id`, `actor_agent_kind`, `actor_agent_id`),
  `grant_id`, `channel`, and `effective_caps` (sorted capability-name JSON array).
  `effective_caps = NULL` means **no snapshot** (old/backfilled run) and fails closed; it never
  means "all capabilities".
- `budget_envelopes` — one envelope per run (`run_id` unique), optional `parent_envelope_id`,
  `token_limit`, `token_reserved`, `token_spent`, optional `cost_limit_micros`,
  `cost_reserved_micros`, `cost_spent_micros`. CHECKs keep totals non-negative and
  `reserved + spent <= limit`.
- `budget_reservations` — a hold identified by `(envelope_id, idempotency_key)`, moving
  `held → consumed | released`, carrying the estimate, actual consume and released amounts.
- `budget_ledger` — append-only `reserve | consume | release | adjust` rows, one per affected
  envelope, with provider/model/ref and a unique `(envelope_id, reservation_id, kind)`.

No tree/actor columns were added to `workflow_runs` or `agent_tasks`; their state and public ids
stay where they are, and `workflow_runs.actor_permissions` stays readable. Migration 0018
backfills every existing workflow/agent id into `run_refs` with `effective_caps = NULL`.

## Authority

```ts
effective = (parent snapshot | root grant)
          ∩ child catalogue
          ∩ user permissions
          ∩ channel exposure
```

- `deriveEffectiveCapabilities(...)` is pure and only subtracts; unknown capability→permission
  mappings are excluded, and the result is sorted/de-duplicated.
- A child requires a non-null parent snapshot; an old parent is refused with
  `RUN_TREE_PARENT_SNAPSHOT_MISSING`.
- `createRunRef(db, input)` validates same-org parent, computes `depth` (default cap 5, matching
  the existing nested-workflow guard; callers may pass a narrower `maxDepth`), inherits the
  delegating user (a child cannot change it), derives the snapshot inside the same transaction,
  and optionally creates the root/child envelope.
- `checkRunCapability(db, { orgId, runId, capability, liveCheck? })` is the single authority read:
  missing run (`run_not_found`), missing snapshot (`authority_snapshot_missing`), absent from the
  ceiling (`capability_not_granted`), then the live revocation hook (`revoked` /
  `revocation_check_failed`, both fail closed). Workstream B calls this from `invokeCapability`;
  a failed lookup is a denial, never a pass.

## Budget API

```ts
createRootBudgetEnvelope(db, { orgId, runId, tokenLimit, costLimitMicros? })
createChildBudgetEnvelope(db, { orgId, runId, tokenLimit, costLimitMicros? })
reserveBudget(db, { orgId, runId, idempotencyKey, tokens, costMicros?, provider?, model?, ref? })
consumeBudget(db, { orgId, reservationId, tokens, costMicros?, provider?, model?, ref? })
releaseBudget(db, { orgId, reservationId })
getBudgetEnvelope(db, { orgId, runId })
```

- Every mutation locks the **root envelope row** first, then re-reads the full ancestor chain.
  Reserving on a child increments `reserved` on every ancestor, so concurrent siblings cannot
  jointly exceed the parent's remainder; consuming moves the reservation to `spent` on every
  ancestor and releases the unused difference in the same transaction.
- A retried `reserve` with the same `idempotencyKey` returns the stored reservation
  (`replayed: true`); a retried consume/release returns the settled row and never posts twice.
  A release after consume is a no-op.
- `consume` accepts actual ≤ the hold (the normal case) and can absorb a small overage only when
  every ancestor has that much free; otherwise it fails with `BUDGET_EXCEEDED` and leaves the hold
  for the caller to cancel/release. The envelope CHECK keeps `reserved + spent <= limit`.
- The existing org-period spend policy remains the root policy limit: callers derive the root
  envelope's limit from it; this table adds per-run concurrency safety, not a second quota model.

## Boundary of this lane

AR-A1 ships the schema, migration, helpers and their tests. It does **not** build the capability
catalogue/exposure metadata or external connection grants (B), the loop/gateway (C), the workflow
`agent` step/wake (D), the trace store (E), or the tenant limiter/load harness (F). The handler
that creates an agent task or starts a workflow (B/C/D) must call `createRunRef` with its real
catalogue/user permissions/channel; the helper never invents a context.
