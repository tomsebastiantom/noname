# ADR — Runtime naming, the aggregate-type port, and the wire vocabulary

**Status:** Proposed (owner approval required before implementation)
**Date:** 2026-12-08
**Context:** A5 cutover completed the move from XState to translated workflow documents. The data, routes and
metrics that remain still carry the old engine's name (`machine*`), and the domain that owns execution state is
still called `domains/machines`. A5c ("instance-store ownership") is the decision this ADR records.

---

## 1. Where we are

Three things used to be one engine; now they are three owners:

| Concern | Code today | Data today |
|---|---|---|
| **Definitions** (documents, versions, publish/retire) | `domains/workflows` | `workflow_definitions`, `workflow_definition_versions` |
| **Execution state** (aggregate instance, revision, transition log, relay, routes) | `domains/machines` (the name is a leftover) | `machine_definitions`, `machine_definition_versions`, `machine_instances`, `machine_transitions`, `machines` |
| **Policy** (guards, capabilities, projections, order/audit) | `verticals/commerce` | evidence/order rows via capabilities |

The invariants are already right — CAS on `revision`, append-only `machine_transitions`, relay marker,
post-commit projection hook. What is wrong is the **name**, the **wire vocabulary**, and the absence of a
**generic aggregate-type seam** that lets domain #100 land without touching core.

### Wire vocabulary inventory (measured)

- **Tables:** `machine_definitions`, `machine_definition_versions`, `machine_instances`, `machine_transitions`,
  `machines` (legacy, unused by the cutover path).
- **Routes:** `/api/machines/definitions[/:name]`, `/api/machines/cart/start`, `/api/machines/cart/:id[/:event]`,
  `/api/machines/start`, `/api/machines/:id/:event`, `/api/machines/instances[/:id]`.
- **Domain events:** `machine.defined`, `machine.started`, `machine.transition`, `machine.transition.rejected`.
- **Metrics:** `noname_machine_post_commit_hook_failures_total` (shadow metrics were deleted with the shadow).
- **Contracts:** `packages/contracts/src/machines.ts` (`machineInstanceDtoSchema`, …).

These are real contracts: clients, audits, dashboards and the event log read them. Renaming them is a **migration**,
not a refactor.

---

## 2. Design goals

1. **One generic workflow capability** — any domain publishes documents and runs them; adding a domain adds data.
2. **One generic runtime capability** — stateful aggregates of *all* domains live in one store, keyed by a
   **type** that is data, addressed through an **aggregate-type port**.
3. **No per-domain storage and no per-domain code** — verticals contribute definitions, capabilities and policy
   through the manifest.
4. **Wire compatibility is a product decision with a deprecation window**, not a side effect of renaming code.
5. **Scale shape**: 100 domains means more rows and more document versions — not more tables, routes or code
   branches.

---

## 3. Decision (recommended)

**D1 — Rename the code module now; keep the wire vocabulary behind aliases.**
`domains/machines` → `domains/runtime`; exported types that describe execution (`MachineInstance` →
`AggregateInstance`, etc.) are renamed behind internal re-exports. Tables, routes, events and metrics **keep
their names** in this step; they get a two-phase migration (D4).

**D2 — Formalise the generic runtime as a platform capability with an aggregate-type port.**

```ts
interface AggregateRuntime {
  create(orgId, type, definitionVersion, initial, context): AggregateInstance;
  transition(orgId, type, instanceId, event, params, expectedRevision): TransitionOutcome; // CAS
  read(orgId, type, instanceId): AggregateInstance;
}
```

`type` is data (`"cart"`, `"subscription"`), never a table, route or branch. The runtime owns CAS, the commit log,
the relay and the projection hook; it does not know any domain's vocabulary.

**D3 — Keep the three-way ownership explicit.**
`workflows` owns definitions and the **attempt** ledger (`workflow_runs`, joined by `occurrenceKey`);
`runtime` owns the **commit** ledger (`machine_transitions` / `aggregate_transitions`) and instance state;
verticals own **policy** and read models. The ADR names `machine_transitions` as authoritative for "the state
changed" and `workflow_runs` as authoritative for "an attempt was made".

**D4 — Wire rename in two phases with telemetry.**
Phase 0: alias surface (`/api/runtime/*` mounted beside `/api/machines/*`; table **views**
`aggregate_instances` / `aggregate_transitions` / `aggregate_types`; events gain an **envelope `type`** while the
`name` stays `machine.*`). Phase 1: our clients/docs move to the alias; dashboards read both metrics. Phase 2:
deprecate with a measured window (no traffic on the old path for 90 days, per-route counter), then remove.
**No table copy migration in this ADR** — views first; a real rename is a separate, later decision with a
maintenance window.

**D5 — Enforce genericity with tests, including a fabricated domain.**
A `widget` aggregate type must work end to end (create → transition → read) with **no runtime code change** and no
vertical import; exactly one generic route family; runtime imports no vertical.

**D6 — Scale plan, in order.** Retention on the commit/attempt ledgers → indexes on
`(org_id, type, state)` and `(org_id, type, definition_version)` → partition by `org_id` → read models → sharding.
None of these steps require per-domain code.

---

## 4. Options considered

| Option | Verdict | Why |
|---|---|---|
| **A. Keep the state, rename the code module, wire aliases later** (D1/D4) | **Chosen** | Cheap (2–3 days), no migration, reversible; removes the misleading name without breaking clients |
| **B. Move the aggregate into each vertical** | Rejected now | Every stateful vertical duplicates CAS/log/relay; inventory and cart would fork the same store; Medusa-style module ownership works when the module also owns the storage stack, which we do not want 100× |
| **C. Fold instance state into `workflows`** | Rejected | Couples the engine to domain aggregates; Temporal/Camunda deliberately keep runtime state in a service, not in definitions |
| **D. Extract `domains/runtime` with the aggregate-type port now, no rename of wire** | **Target** (D2) | The right long-term shape; formalise when a second vertical needs state (or before the 100th domain) |
| **E. Big-bang wire rename (tables/routes/events) in one migration** | Rejected | Breaks clients/audits/dashboards for cosmetic gain; a two-phase alias + telemetry is how Kubernetes/Temporal ship renames |
| **F. Never rename the wire** | Acceptable fallback | The vocabulary is accurate as *data*; the cost is reader confusion, not correctness |

---

## 5. How the best systems do it (and what we take)

| System | Pattern | What we take |
|---|---|---|
| **Kubernetes** | One API server + etcd stores **all** CRDs; controllers are plugs; CRD versioning + conversion | One runtime store for all aggregate types; type = data; versioned definitions; alias-first API changes |
| **Temporal** | Execution service owns mutable state/history; workflow definitions are versioned artifacts; namespaces isolate tenants | Definitions ≠ execution state; run/attempt ledger separate from commit; namespace ≈ `org_id` |
| **Camunda 8 / Zeebe** | Repository (definitions) vs runtime (broker state) vs read models (Operate/Elasticsearch) | Three-way ownership exactly as D3; read models for admin views |
| **AWS Step Functions** | State machine definition versions vs executions (`ListExecutions` is a service resource) | Executions are the platform's resource, not the definition's |
| **Medusa / Shopify** | Cart is a module-owned aggregate with its own service boundary; cross-module via events | Policy/read models belong to the vertical; storage is platform infrastructure (we differ deliberately: one shared store, not one per module) |
| **Spring StateMachine** | Runtime object persisted by a `StateMachinePersister`; definition separate | The persister is the seam; our port plays that role |
| **Axon / Eventuate** | Aggregate repository owns load/save + optimistic concurrency | Our CAS/commit log is the same idea; the aggregate-type port is the repository seam |
| **Dapr actors / Orleans** | Virtual actors: one generic runtime hosts any actor type; state per actor id | Type-as-data, one runtime, no per-type code — the strongest precedent for "100 domains" |

**Not taken:** per-module databases (Medusa) — we want one operational stack; event sourcing as the primary store
— the CAS + transition log is enough and keeps reads simple; CRD code generation — our definitions are JSON
documents, not Go types.

---

## 6. What changes, and what does not

**Changes (code/doc only, phase 0–1):**

- `domains/machines` → `domains/runtime`; internal type names; imports; docs/ADR/CONTEXT.
- New alias: `/api/runtime/*` (same handlers), `aggregate_*` views, event envelope `type` field, dual-emitted
  metrics (`noname_runtime_*` beside `noname_machine_*`).
- Manifest gains `aggregateTypes` (type → definition name, capabilities, provider mappings) so a domain registers
  by data.

**Does not change:**

- Table and column names, existing route paths, existing event names, existing metric names — until telemetry
  says otherwise.
- Behaviour: no CAS/log/relay/projection change; no data migration.
- The `workflow_runs` attempt ledger and `occurrenceKey` join.

**Will change later (separate ADRs):** table renames; removal of the `machine.*` event names; removal of the old
routes/metrics; sharding.

---

## 7. Test plan (what proves the decision)

1. **Widget proof:** a fabricated `widget` type creates, transitions and reads through the runtime with no code
   change — the core "generic" claim.
2. **Boundary:** runtime imports no vertical; exactly one generic route family; no definition-editing route.
3. **Alias parity:** `/api/runtime/x` and `/api/machines/x` return identical bodies for the same request.
4. **View parity:** `aggregate_instances`/`aggregate_transitions` expose the same columns as the tables.
5. **Telemetry:** the old route counter is readable; the deprecation gate can be evaluated.
6. **Scale fixture:** 50 aggregate types × 10 instances transition in one test to prove no per-type code path and
   acceptable query plans (index checks).

---

## 8. Risks and rollback

| Risk | Mitigation | Rollback |
|---|---|---|
| Alias drift (two handlers diverge) | Alias mounts the **same** handler; parity test | Remove alias mount |
| View/table drift | Views derive from tables; parity test | Drop views |
| Renaming breaks an import | `tsc` + `check:import-surface`; mechanical commit | Revert commit (no data) |
| Wire rename confuses dashboards | Dual-emit metrics; deprecation window | Keep old names |
| Port extraction overfits commerce | Widget proof + no-vertical-import test | Keep A; defer D |

---

## 9. Phases and effort

| Phase | Content | Effort |
|---|---|---|
| **P0 (A5c now)** | Rename module + docs/ADR; boundary + widget tests; manifest `aggregateTypes` (data only) | 2–3 days |
| **P1** | Alias routes/views/events/metrics; parity + telemetry tests | 1 week |
| **P2** | Aggregate-type port extraction (D2) when a second stateful vertical arrives; migrate call sites | 1–2 weeks |
| **P3** | Deprecate old wire names after 90 days of zero traffic; remove | 2–3 days + window |
| **Later** | Table renames / partitions / sharding | separate ADRs |

---

## 10. Open decisions (owner)

1. **Wire rename timing:** alias now (P1) or defer until after F4? Recommended: alias now, removal later.
2. **Table names:** keep `machine_*` indefinitely (fallback F) or plan a view-backed rename? Recommended: views now,
   tables never renamed unless a compliance/scale reason appears.
3. **Event names:** keep `machine.*` (data vocabulary is accurate) or emit a parallel `aggregate.*`? Recommended:
   envelope `type` + keep names; do not fork the event stream.
4. **Runtime naming:** `runtime` vs `instances` vs `aggregates`. Recommended: `runtime` (matches Temporal/Camunda
   vocabulary; `instances` is one level too narrow).
5. **When to extract the port (P2):** second stateful vertical, or before the 100th domain. Recommended: on the
   second vertical — it is the honest trigger, and the widget proof keeps the seam honest until then.

**Approval needed on 1–5 before implementation starts.**
