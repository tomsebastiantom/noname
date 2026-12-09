---
title: The aggregate runtime and the document computer
sidebar_position: 3
status: current
owner: server/runtime
last_verified: 2026-12-08
audience: [developer, architect]
---

# The aggregate runtime and the document computer

Noname aggregate type definitions are JSON-compatible data. Since RFC-WORKFLOW-006's cutover (2026-12-08) a transition is
computed by **executing the instance's published workflow document**; XState and the computer that used it are deleted.

The path of this page follows the vocabulary decision
([ADR-RUNTIME-NAMING-AND-AGGREGATE-PORT](https://github.com/noname) is recorded in the repository as
`docs/2026-12-08/ADR-RUNTIME-NAMING-AND-AGGREGATE-PORT.md`): `runtime` is the domain that owns execution state,
`aggregate type` is the data key the runtime is asked for, and `aggregate instance` is one row of its execution.

## Three owners

| Concern | Code | Data |
|---|---|---|
| Definitions (the published documents) | `domains/workflows` | `workflow_definitions`, `workflow_definition_versions`, `workflow_runs` |
| Execution state (instance, revision, transition log, relay) | `domains/runtime` | `aggregate_types`, `aggregate_type_versions`, `aggregate_instances`, `aggregate_transitions` |
| Policy (guards, capabilities, projections) | the vertical (`verticals/commerce`) | evidence/order rows through capabilities |

`aggregate_transitions` is authoritative for "the state changed"; `workflow_runs` is authoritative for "an attempt was
made".

## Runtime model

```text
request
  -> load persisted currentState/context (the instance row)
  -> resolve the instance's pinned (aggregate type, type version, event) to a PUBLISHED document id
  -> create one workflow run with { state, context, params, occurrenceKey }
  -> advance the run (no effect ports); read the target state and the merged context back
  -> contract-check the answer, then persist next state/context + revision (compare-and-swap)
  -> publish the transition, then run the post-commit projection hook
```

Durable state is the aggregate instance row (`currentState`, `context`, `revision`, `typeVersion`) plus the workflow run
that computed each transition. Nothing survives in memory between requests.

## The aggregate-type port

The runtime never names a domain: `type` is data. A vertical contributes its aggregate types through the manifest
(`aggregateTypes: [{ type, definition, capabilities, providerMappings }]`), and the runtime's entry points take the type
as an argument:

```ts
create(orgId, aggregateType, typeVersion, initial, context): AggregateInstance
transition(orgId, aggregateType, instanceId, event, params, expectedRevision): TransitionOutcome
read(orgId, aggregateType, instanceId): AggregateInstance
```

A fabricated `widget` type creates, transitions and reads with **no runtime change**; the test that proves it is
`packages/server/src/domains/runtime/widget-aggregate-type.test.ts`. Adding a domain adds rows and definition documents,
never tables, routes or branches.

## Why this matters

- Reloading an aggregate resumes from persisted state; the run is the receipt of how the current state was computed.
- The guard a transition evaluates is a **condition inside the document**; there is no process-global guard registry to keep
  in sync.
- A new instance starts on the newest version whose documents are **all published** (the start pin), so an instance and its
  next event cannot disagree about which rules are live.
- Definitions are stored, validated, and seeded as data; the translation to documents is an operator step
  (`pnpm --dir packages/server plan:aggregate-backfill`).

## Historic note

Until 2026-12-08 this page described an ephemeral XState actor per request, under the old vocabulary. That path is gone: ADR-0005 is superseded by RFC-WORKFLOW-006 (docs/2026-12-08/RFC-WORKFLOW-006-MIGRATION.md,
sections 7 and 13), and the vocabulary followed in L34.

## Related

- [System overview](./system-overview)
- [Building an application](../architecture/building-an-application)
- [Verify a checkout](../operations/verify-a-checkout)
- [Runtime API reference](../reference/api/runtime)
