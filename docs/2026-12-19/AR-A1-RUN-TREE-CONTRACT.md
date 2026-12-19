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

**Deviations and ownership**

- `run_refs` deliberately has **no `status` column** (the build plan's illustrative model had one):
  run status stays on `workflow_runs` / `agent_tasks`. A second status here would be a second
  source of truth.
- Two parent links exist by design: `workflow_runs.parent_run_id` remains the workflow engine's
  existing local nested-workflow link, and `run_refs.parent_run_id` is the shared cross-type tree
  used by authority and budget. The migration maps the existing link; new workflow runs must
  mirror it when they call `createRunRef`. D/C must not add a third parent model.
- Retention/purge of `run_refs`, `budget_envelopes`, `budget_reservations` and `budget_ledger` is
  owned by the platform/tenant lifecycle workstream (F/platform); AR-A1 adds no production
  cleanup job. That owner must include these tables when retention/purge covers run data.
- The shared depth cap `DEFAULT_MAX_RUN_DEPTH = 5` intentionally mirrors the workflow engine's
  non-exported `MAX_SUB_WORKFLOW_DEPTH = 5`; keep them in sync (run-tree does not import the
  workflow domain). Callers may pass a **narrower** `maxDepth`, never a wider one.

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
  the existing nested-workflow guard; a `maxDepth > 5` is refused with
  `RUN_TREE_MAX_DEPTH_WIDENING`), inherits the delegating user **and grant id** (a child cannot
  change either: `RUN_TREE_USER_CHANGE` / `RUN_TREE_GRANT_CHANGE`), treats a supplied
  `actor.agent` as one identity (inheriting both fields only when omitted), derives the snapshot inside the same transaction,
  and optionally creates the root/child envelope.
- A missing parent and a parent in another org get the same `RUN_TREE_PARENT_NOT_FOUND` answer, so a
  caller-supplied id is not an existence oracle. A supplied run id is validated as a UUID and a
  duplicate insert is mapped to `RUN_TREE_ID_CONFLICT`; `registeredAgentId` is UUID-validated.
- `checkRunCapability(db, { orgId, runId, capability, liveCheck? })` is the single authority read:
  missing run (`run_not_found`), missing snapshot (`authority_snapshot_missing`), absent from the
  ceiling (`capability_not_granted`), then the live revocation hook (`revoked` /
  `revocation_check_failed`, both fail closed). Workstream B calls this from `invokeCapability`;
  a failed lookup is a denial, never a pass. The hook receives an immutable attribution copy of
  the run (frozen object and capability array); `LiveRevocationCheck` is declared once in
  `authority.ts`, and `runSnapshotAllows` is the one snapshot-membership helper.

## Budget API

```ts
createRootBudgetEnvelope(db, { orgId, runId, tokenLimit, costLimitMicros? })
createChildBudgetEnvelope(db, { orgId, runId, tokenLimit, costLimitMicros? })
reserveBudget(db, { orgId, runId, idempotencyKey, tokens, costMicros?, provider?, model?, ref? })
consumeBudget(db, { orgId, reservationId, tokens, costMicros?, provider?, model?, ref? })
releaseBudget(db, { orgId, reservationId })
getBudgetEnvelope(db, { orgId, runId })
```

Every helper also has an executor-shaped `…Tx(tx, input)` variant for callers that already own a
Drizzle transaction (`createRunRefTx`, `createRootBudgetEnvelopeTx`, `createChildBudgetEnvelopeTx`,
`reserveBudgetTx`, `consumeBudgetTx`, `releaseBudgetTx`). Use them to create a child run and take
its first reservation atomically; the public functions wrap the same implementation in
`db.transaction`.

- Every mutation locks the **root envelope row** first, then re-reads the full ancestor chain.
  Reserving on a child increments `reserved` on every ancestor, so concurrent siblings cannot
  jointly exceed the parent's remainder; consuming moves the reservation to `spent` on every
  ancestor and releases the unused difference in the same transaction.
- A retried `reserve` with the same `idempotencyKey` returns the stored reservation
  (`replayed: true`) only while it is still `held`; replaying a `consumed`/`released` reservation
  raises `BUDGET_RESERVATION_ALREADY_SETTLED` so it never looks like a live hold. Reusing a key
  with a different amount raises `BUDGET_IDEMPOTENCY_CONFLICT`; the key is trimmed and bounded.
  A retried consume/release returns the settled row and never posts twice; a release after consume
  is a no-op.
- **A child's per-call reserves ARE its reservation.** There is no separate pre-create hold:
  every `reserveBudget` on a child already increments its whole ancestor chain. D must not take a
  second hold on the parent before creating the child, or the budget would be counted twice. For
  the "reserve before child is committed" case, use `createRunRefTx` + `reserveBudgetTx` inside
  one transaction instead.
- `consume` accepts actual ≤ the hold (the normal case) and can absorb a small overage only when
  every ancestor has that much free; otherwise it fails with `BUDGET_EXCEEDED` and leaves the hold
  for the caller to cancel/release. The envelope CHECK keeps `reserved + spent <= limit`.
- The existing org-period spend policy remains the root policy limit: callers derive the root
  envelope's limit from it; this table adds per-run concurrency safety, not a second quota model.
- Index hygiene: `budget_envelopes_run_unique` is the envelope-per-run key (no duplicate
  `(org_id, run_id)` index); the reservation unique key covers its envelope prefix; ledger lookups
  by reservation have `budget_ledger_org_reservation_idx`.

## Migration backfill rules

Migration 0018 maps every existing `workflow_runs.id` / `agent_tasks.id` into `run_refs` with
`effective_caps = NULL` (fail closed). Workflow ancestry is resolved from the topmost reachable
**same-org** ancestor: a missing or cross-org parent is dropped while a valid same-org child keeps
its immediate in-org parent; a same-org cycle is broken deterministically at the lexicographically
smallest run id in the cycle, which becomes the root. Re-running the statements is idempotent
(`ON CONFLICT (id) DO NOTHING`). The committed integration test executes the backfill inside a
rolled-back transaction, including cross-org, missing-parent, cycle and re-run cases, so it never
mutates a shared database.

## Boundary of this lane

AR-A1 ships the schema, migration, helpers and their tests. It does **not** build the capability
catalogue/exposure metadata or external connection grants (B), the loop/gateway (C), the workflow
`agent` step/wake (D), the trace store (E), or the tenant limiter/load harness (F). The handler
that creates an agent task or starts a workflow must call `createRunRef` with its real
catalogue/user permissions/channel; the helper never invents a context.

## Handler wiring ownership (for the next wave)

- **B1 owns the pre-existing handler wiring**: the existing workflow start path (root run and the
  nested-workflow child creation) and agent task creation (`createAgentService.create`) call
  `createRunRef` with the real capability catalogue, user permissions and channel. Until that
  lands, runs created by those old paths have no `run_refs` row (old-style / fail closed).
- **C/D use the shared helper for new runs**: the workflow `agent` step and agent child runs use
  `createRunRefTx`/`reserveBudgetTx` for atomic child creation plus first reservation, and
  `reserveBudget`/`consumeBudget`/`releaseBudget` around gateway calls. They never create a second
  parent hold (see Budget API).
- The lane plan records this ownership on AR-B1/AR-D1; the coordinator tracks it as part of the
  post-A1 wave.
