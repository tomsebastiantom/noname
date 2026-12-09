# ADR — Runtime naming, the aggregate-type port, and the new vocabulary

**Status:** **Accepted** (owner approved 2026-12-08: hard rename, no compatibility; decisions 1–4 taken as recommended: untime, untime.*, metadata keys renamed, start after the three in-flight lanes merge)
**Date:** 2026-12-08
**Context:** A5 completed the move from XState to translated workflow documents. The data, routes, events and
metrics that remain still carry the old engine's name (`machine*`), and the domain that owns execution state is
still called `domains/machines`. Owner direction (2026-12-08): **go straight to the new way, forget the old
reporting, no aliases, no compatibility, no dual-run; remove the old names.** This ADR records that decision.

---

## 1. Where we are

Three concerns, three owners:

| Concern | Code today | Data today |
|---|---|---|
| **Definitions** (documents, versions, publish/retire) | `domains/workflows` | `workflow_definitions`, `workflow_definition_versions` |
| **Execution state** (aggregate instance, revision, transition log, relay, routes) | `domains/machines` (stale name) | `machine_definitions`, `machine_definition_versions`, `machine_instances`, `machine_transitions`, `machines` |
| **Policy** (guards, capabilities, projections) | `verticals/commerce` | evidence/order rows via capabilities |

### Vocabulary to replace (measured inventory)

- **Tables:** `machines` (legacy, unused), `machine_definitions`, `machine_definition_versions`,
  `machine_instances`, `machine_transitions`.
- **Routes:** `/api/machines/definitions[/:name]`, `/api/machines/cart/start`, `/api/machines/cart/:id[/:event]`,
  `/api/machines/start`, `/api/machines/:id/:event`, `/api/machines/instances[/:id]`.
- **Domain events:** `machine.defined`, `machine.started`, `machine.transition`, `machine.transition.rejected`.
- **Metrics:** `noname_machine_post_commit_hook_failures_total`.
- **Contracts:** `packages/contracts/src/machines.ts` (`machineInstanceDtoSchema`, …) and its route table.
- **Code:** `domains/machines/**`, `Machine*` type names, `createMachineDomain`, comments/docs across the tree.

---

## 2. Design goals

1. **One generic workflow capability** — any domain publishes documents and runs them; adding a domain adds data.
2. **One generic runtime capability** — stateful aggregates of all domains live in one store, keyed by an
   **aggregate type** that is data, addressed through an **aggregate-type port**.
3. **No per-domain storage and no per-domain code** — verticals contribute definitions, capabilities and policy
   through the manifest.
4. **One vocabulary** — `runtime` / `aggregate` everywhere; the old `machine*` names are gone from code, schema,
   routes, events, metrics and docs.
5. **Scale shape:** 100 domains = more rows and more document versions, never more tables/routes/branches.

---

## 3. Decision

**D1 — Hard rename, one phase.**
`domains/machines` → `domains/runtime`; `Machine*` → `Aggregate*`; routes `/api/machines/*` → `/api/runtime/*`;
events `machine.*` → `runtime.*`; metrics `noname_machine_*` → `noname_runtime_*`; contracts
`machines.ts` → `runtime.ts`; tables renamed by one migration (below). **No aliases, no dual routes, no dual
metrics, no old event names, no compatibility layer.**

**D2 — One migration that renames the schema.**

```sql
alter table machine_definitions            rename to aggregate_types;
alter table machine_definition_versions    rename to aggregate_type_versions;
alter table machine_instances              rename to aggregate_instances;
alter table machine_transitions            rename to aggregate_transitions;
drop table machines;                       -- legacy, unused since the cutover
-- column renames: machine_name -> aggregate_type, definition_version -> type_version, etc.
-- index/constraint renames to match; no data copy, no view layer.
```

One migration, journaled, applied once; the old tables do not survive.

**D3 — Aggregate-type port as the only seam.**

```ts
interface AggregateRuntime {
  create(orgId, type, typeVersion, initial, context): AggregateInstance;
  transition(orgId, type, instanceId, event, params, expectedRevision): TransitionOutcome; // CAS
  read(orgId, type, instanceId): AggregateInstance;
}
```

`type` is data (`"cart"`, `"subscription"`); the runtime never hard-codes a domain. Verticals register through the
manifest:

```ts
aggregateTypes: [{ type: "cart", definition: "cart", capabilities: [...], providerMappings: [...] }]
```

**D4 — Three-way ownership, named.**
`workflows` owns definitions and the **attempt** ledger (`workflow_runs`, joined by `occurrenceKey`);
`runtime` owns the **commit** ledger (`aggregate_transitions`) and instance state; verticals own **policy** and
read models. `aggregate_transitions` is authoritative for “the state changed”; `workflow_runs` for “an attempt
was made”.

**D5 — Genericity proved by a fabricated domain.**
A `widget` aggregate type must create → transition → read with **no runtime code change** and no vertical import;
exactly one generic route family; runtime imports no vertical.

**D6 — Scale order:** retention on both ledgers → indexes on `(org_id, aggregate_type, state)` and
`(org_id, aggregate_type, type_version)` → partition by `org_id` → read models → sharding. No per-domain code at any
step.

---

## 4. Options considered

| Option | Verdict | Why |
|---|---|---|
| **Hard rename + migration, no compatibility** (D1/D2) | **Chosen (owner)** | One vocabulary, no legacy names to reason about; the only consumers are in this repo, so the break is contained and verified by the full suite + walk |
| Two-phase alias + deprecation | Rejected (owner) | Keeps the old names alive for months and splits every reader's mental model |
| Never rename the wire | Rejected | The vocabulary is the visible contract; leaving `machine*` preserves the old engine's ghost |
| Per-vertical stores (Medusa-style) | Rejected | 100 domains would mean 100 CAS/log/relay stacks |
| Fold state into `workflows` | Rejected | Couples the engine to domain aggregates; Temporal/Camunda keep them separate |

---

## 5. How the best systems do it (and what we take)

| System | Pattern | What we take |
|---|---|---|
| **Kubernetes** | One API server + etcd stores all CRDs; type = data; versioned definitions | One runtime store, aggregate type as data |
| **Temporal** | Execution service owns mutable state; definitions are versioned artifacts; namespaces | Definitions ≠ execution state; runs/attempts separate from commits |
| **Camunda 8 / Zeebe** | Repository vs runtime vs read models | Three-way ownership |
| **Step Functions** | Definition versions vs executions as service resources | Executions are the runtime's resource |
| **Dapr actors / Orleans** | One generic runtime hosts any actor type; state per actor id | The strongest precedent for “100 domains”: type-as-data, one runtime |
| **Axon / Eventuate** | Aggregate repository: load/save + optimistic concurrency | CAS + commit log is the same idea; the port is the repository seam |
| **Medusa / Shopify** | Module-owned aggregates | We take the *ownership* idea, not per-module databases |
| **Spring StateMachine** | Runtime persisted by a `StateMachinePersister` | The persister is the seam |

**Not taken:** per-module databases; event sourcing as the primary store; code-generated CRD types — our
definitions are JSON documents.

---

## 6. What changes (all in one breaking release of local main)

**Schema (one migration):** tables/columns/indexes renamed as in D2; `machines` dropped.

**Code:** `domains/runtime/**`; `Aggregate*` types; `createRuntimeDomain`; contracts `runtime.ts`
(`aggregateInstanceDtoSchema`, …); routes `/api/runtime/*`; events `runtime.*`; metrics `noname_runtime_*`;
manifest `aggregateTypes`.

**Clients and tools updated in the same commit:** storefront cart calls, admin panels, seeding, load scripts, tests,
docs, dashboards, the CLI/provider mapping (`machineEvent`/`machineInstanceId` metadata keys → `aggregateType` /
`aggregateEvent` / `aggregateInstanceId`), guards/declarations, and the translation fixtures.

**Removed:** every `machine*` identifier reachable from code/schema/routes/events/metrics/contracts. No alias, no
compatibility shim, no dual read.

**Not changed:** the invariants (CAS, append-only log, relay, projection), the workflow engine, and the attempt
ledger semantics.

---

## 7. Test plan

1. **Widget proof:** fabricated `widget` type works with no runtime change; runtime imports no vertical.
2. **No legacy vocabulary:** a repository scan fails if `machine(s)?` appears in code/schema/routes/events/metrics/
   contracts/docs (allow-list empty), including migrations after the rename.
3. **Migration:** migrate an empty DB and a DB with existing rows; both yield the new schema; the old tables are
   absent; row counts preserved.
4. **End-to-end:** full suite + the A5 money-path walk + the G3 signup walk on the renamed tree.
5. **Scale fixture:** 50 aggregate types × 10 instances transition in one test; query plans use the new indexes.

---

## 8. Risks and rollback

| Risk | Mitigation | Rollback |
|---|---|---|
| A missed `machine*` reference breaks build/runtime | `tsc` + repository scan + full suite | Revert the single breaking commit |
| Migration renames data incorrectly | Migrate a copy with rows first; assert counts/columns | Restore from backup; migration is reversible by a reverse rename |
| External consumers (none in-repo) | Declared: this is a local/dev product with no external API consumers; if one appears, it targets the new names only | — |
| Churn in one large commit | Land after L31/L32/L33 merge; single commit, no parallel lanes | Revert commit |
| Docs/dashboards stale | Repository scan covers docs; dashboards are local | — |

---

## 9. Phases and effort

| Phase | Content | Effort |
|---|---|---|
| **Precondition** | L31 (cutover), L32 (signup), L33 (checkout auth) merged; stack green; walk evidence recorded | — |
| **R1** | Schema migration + `domains/runtime` + types/contracts/routes/events/metrics rename; manifest `aggregateTypes` | 3–4 days |
| **R2** | Client/seeding/CLI/tests/docs sweep; repository scan to zero legacy names | 2–3 days |
| **R3** | Aggregate-type port extraction (D3) when a second stateful vertical arrives | 1–2 weeks |
| **Later** | Partitioning/sharding ADRs | separate |

**No compatibility window. One vocabulary from R1 onward.**

---

## 10. Open decisions (owner)

1. **Runtime naming:** `runtime` vs `instances` vs `aggregates`. Recommended: `runtime`.
2. **Event namespace:** `runtime.*` vs `aggregate.*`. Recommended: `runtime.*` (matches the domain that emits it; the
   aggregate type is a payload field).
3. **Metadata keys in provider mappings:** rename `machineInstanceId`/`machineEvent` to
   `aggregateInstanceId`/`aggregateEvent` (breaking for stored provider mappings) — recommended: yes, since we are
   removing the old vocabulary.
4. **When:** after L31/L32/L33 merge and their walks are recorded — recommended, so the rename is verified against a
   working baseline.

**Approval needed on 1–4; then R1 starts.**
