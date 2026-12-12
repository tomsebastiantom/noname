---
title: The state machine runtime and the document computer
sidebar_position: 3
status: current
owner: server/runtime
last_verified: 2026-12-12
audience: [developer, architect]
---

# The state machine runtime and the document computer

Noname **state machine** definitions are JSON-compatible data. Since RFC-WORKFLOW-006's cutover (2026-12-08) a
**transition** is computed by **executing the instance's published workflow document**; XState and the computer that used
it are deleted.

The words on this page are the ones RFC-WORKFLOW-008 §1 decided:

| Concept | Name | Table |
|---|---|---|
| The kind, and its current definition (`cart`) | **state machine** | `state_machines` |
| Its versions | **state machine version** | `state_machine_versions` |
| One live cart | **state machine instance** | `state_machine_instances` |
| One move | **transition** | `state_machine_transitions` |
| What the engine executes | **workflow document** | `workflow_documents` |
| One execution of a document | **workflow run** | `workflow_runs` |

`runtime` is the domain that owns execution state, and the **state machine** is the data key the runtime is asked for.
"Publish" (a document, `draft → published → retired`) is not "publishing" (the bundle pipeline).

## Three owners

| Concern | Code | Data |
|---|---|---|
| Workflow documents (the published artifacts) | `domains/workflows` | `workflow_documents`, `workflow_runs` |
| Execution state (instance, revision, transition log, relay) | `domains/runtime` | `state_machines`, `state_machine_versions`, `state_machine_instances`, `state_machine_transitions` |
| Policy (guards, capabilities, projections) | the vertical (`verticals/commerce`) | evidence/order rows through capabilities |

`state_machine_transitions` is authoritative for "the state changed"; `workflow_runs` is authoritative for "an attempt
was made".

## Runtime model

```text
request
  -> load persisted currentState/context (the instance row)
  -> resolve the instance's pinned (state machine, state machine version, event) to a PUBLISHED document id
  -> create one workflow run with { state, context, params, occurrenceKey }
  -> advance the run (no effect ports); read the target state and the merged context back
  -> contract-check the answer, then persist next state/context + revision (compare-and-swap)
  -> publish the transition, then run the post-commit projection hook
```

Durable state is the state machine instance row (`currentState`, `context`, `revision`, `typeVersion`) plus the workflow
run that computed each transition. Nothing survives in memory between requests.

## The state machine port

The runtime never names a domain: `type` is data. A vertical contributes its state machines through the manifest
(`stateMachines: [{ type, definition, capabilities, providerMappings }]`), and the runtime's entry points take the type
as an argument:

```ts
create(orgId, stateMachine, typeVersion, initial, context): StateMachineInstance
transition(orgId, stateMachine, instanceId, event, params, expectedRevision): TransitionOutcome
read(orgId, stateMachine, instanceId): StateMachineInstance
```

A fabricated `widget` state machine creates, transitions and reads with **no runtime change**; the test that proves it
is `packages/server/src/domains/runtime/widget-state-machine.test.ts`. Adding a domain adds rows and document
definitions, never tables, routes or branches.

## Why this matters

- Reloading a state machine resumes from persisted state; the run is the receipt of how the current state was computed.
- The guard a transition evaluates is a **condition inside the document**; there is no process-global guard registry to keep
  in sync.
- A new instance starts on the newest state machine version whose documents are **all published** (the start pin), so an
  instance and its next event cannot disagree about which rules are live.
- State machine versions are stored, validated and seeded as data. Compiling them into workflow documents is
  **internal server code**, invoked when a version is published (RFC-WORKFLOW-008 §4); there is no operator command, script
  or CLI for it, and a converged document set simply reports `reuse`. A version whose events cannot all be published is
  refused, and the runtime says so instead of starting an instance whose events cannot run.

## Historic note

Until 2026-12-08 this page described an ephemeral XState actor per request, under the old vocabulary. That path is gone: ADR-0005 is superseded by RFC-WORKFLOW-006 (docs/2026-12-08/RFC-WORKFLOW-006-MIGRATION.md,
sections 7 and 13), and the vocabulary followed in L34 and RFC-WORKFLOW-008.

## Related

- [System overview](./system-overview)
- [Building an application](../architecture/building-an-application)
- [Verify a checkout](../operations/verify-a-checkout)
- [Runtime API reference](../reference/api/runtime)
