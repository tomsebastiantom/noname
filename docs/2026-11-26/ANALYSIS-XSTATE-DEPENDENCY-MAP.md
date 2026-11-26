# ANALYSIS — what still depends on XState, and the order to remove it

**Date:** 2026-11-26
**Epic:** [EPIC-WORKFLOW-ENGINE](2026-11-25/EPIC-WORKFLOW-ENGINE.md)
**Replaces:** [2026-09-08 XSTATE-REUSE-MIGRATION-PLAN](../2026-09-08/XSTATE-REUSE-MIGRATION-PLAN.md) as the current map (that plan predates the workflow engine decision)

---

## 1. One correction first

**The comms layer does not depend on XState.** Verified by search: no file under
`packages/server/src/domains/notifications` imports `machines`; the only shared dependency comms has is
the **scheduler** (`comms_scheduled` + the one-minute scanner), which is ours and has nothing to do
with machines.

| Claim | Reality |
|---|---|
| "comms was dependent on XState" | **no** — comms depends on `notify()`, the gate, and the scheduler |
| "comms needs the workflow engine" | **yes, but as a consumer of a new engine**, not as a replacement for a current dependency |
| "replacing XState unblocks comms" | comms is already unblocked; workflows give it sequences, not capability |

That distinction matters for sequencing: **nothing in comms waits for this migration.**

## 2. What actually depends on machines today

| # | Consumer | What it does | Migration target | Order |
|---|---|---|---|---|
| 1 | `bootstrap.ts` — `createMachineDomain` | creates the domain, starts the transition relay, mounts `/api/machines` | workflow domain + `/api/workflows` | 6 |
| 2 | `verticals/commerce` (cart capabilities) | cart/checkout lifecycle over the engine | cart on the **inline driver** | 5 |
| 3 | `integrations/provider-event-worker.ts` | provider events (Stripe, …) → `engine.transition` | workflow runner's event intake | 5 |
| 4 | `seeding/commerce` cart definition | seeds the `cart` machine | a `cart` workflow document | 5 |
| 5 | `webhooks/outbound-router.ts` + `domain-events.ts` | publishes machine events on the bus | workflow run events | 4 |
| 6 | `agent/mastra/tools/generate-machine-draft.ts` | agent drafts a machine and **saves it live** | draft a workflow document (gated by publish) | 4 |
| 7 | `drizzle.ts` (schema registry) | registers machine tables | drop after data migration | 7 |
| 8 | tests: `machines/*`, `provider-event-worker.test`, `verticals/commerce/*`, `seeding/cart-definition.test` | verify the above | ported or deleted with their subject | 5–7 |
| 9 | client | **nothing** — there is no machine UI | — | — |
| 10 | docs | ~40 historical files mention XState | history stays; this doc is the map | — |

Note #9: because no UI reads machines, the migration is **server-side only** — no screen to rebuild.

## 3. The removal order

```
1. Runner ships (RFC-002)            → new engine exists, no consumers
2. Comms workflows on it (COMMS-005) → first real consumer proves send/wait/branch
3. Vocabulary + governance (004,005) → publish, agent drafts, validation
4. Cart on inline driver             → the only production consumer moves
5. Translator + data freeze          → machine tables stop receiving writes
6. Drop tables + delete domain       → `domains/machines` removed
7. Delete this document's table      → done
```

**Step 4 is the only risky one.** Steps 1–3 add capability with zero risk to commerce; step 5–7 remove
code nobody is writing to.

## 4. Gates before deletion

1. **No new imports**: a lint/CI rule fails if anything outside `domains/machines` imports it. Cheap,
   and it is what keeps the debt from growing.
2. **Translator tested against the seeded cart**: `machine → workflow` output must reproduce the same
   transitions for the cart's event set.
3. **Load harness**: checkout p95 within the agreed tolerance on the inline driver.
4. **Production inventory**: `select org_id, name from machine_definitions` — if a tenant authored a
   definition, it is migrated by the translator or exported before the engine is deleted.
5. **`/api/machines` has a sunset**: endpoint returns 410 with a pointer to `/api/workflows` for one
   release before removal.

## 5. What is safe to do immediately

| Action | Why now |
|---|---|
| Repoint the agent's `generateMachineDraft` to workflow drafts | stops new machine definitions being created; the current tool writes live definitions |
| Add the CI import rule | freezes the dependency surface |
| Stop documenting machines as the way to build automations | the 2026-11-23 [WORKFLOW-BUILDER](../2026-11-23/WORKFLOW-BUILDER.md) decision already says we are not building a Knock competitor; machines are infrastructure, not a product surface |

## 6. What must not be touched yet

- **Cart capabilities and their tests** — they are production money-path; they move once, in step 4.
- **Provider event mappings** (`createCommerceProviderEventMappings`) — the translation from Stripe
  events to cart events is orthogonal to which engine consumes them; port the mapping, not the engine,
  when the time comes.
- **Historical docs** — 40 files describe how the cart was built on XState. They are history; rewriting
  them would destroy the record of *why*. This analysis is the forward map.

## 7. Risks

| Risk | Signal | Mitigation |
|---|---|---|
| Hidden tenant-authored machines | inventory query returns rows | translator or export before deletion |
| Checkout latency on the inline driver | load harness regression | keep the in-process path; the split becomes "one language, two storage engines" (001 §6) |
| Event-bus names leak into analytics/consumers | grep `MachineEvents` consumers | dual-publish for one release |
| The migration stalls with two engines live | new machine imports | the CI rule is the tripwire |
| Seeded cart diverges from translated cart | translator test | run both against the same event sequence |

---

## Appendix — evidence

- No comms → machines imports: search of `packages/server/src/domains/notifications`.
- Consumers: `bootstrap.ts:338,375,397,403,452,470`; `integrations/provider-event-worker.ts`;
  `webhooks/outbound-router.ts`; `domain-events.ts`; `verticals/commerce`; `seeding/commerce`;
  `agent/mastra/tools/generate-machine-draft.ts`; `drizzle.ts`.
- Prior audits: [02-backend-workflows](../2026-11-25/eval/02-backend-workflows.md) (execution model as built),
  [DECISION-XSTATE-QUEUES-EVENT-BUS](../2026-09-09/DECISION-XSTATE-QUEUES-EVENT-BUS.md).
- Product boundary: [WORKFLOW-BUILDER](../2026-11-23/WORKFLOW-BUILDER.md) — do not build a Knock competitor.
