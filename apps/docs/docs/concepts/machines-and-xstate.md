---
title: Machines and the document computer
sidebar_position: 3
status: current
owner: server/machines
last_verified: 2026-12-08
audience: [developer, architect]
---

# Machines and the document computer

Noname machine definitions are JSON-compatible data. Since RFC-WORKFLOW-006's cutover (2026-12-08) a transition is computed
by **executing the instance's published workflow document**; XState and the computer that used it are deleted.

The file keeps its old path (`concepts/machines-and-xstate`) so existing links resolve; the title and the content are the
current model, not the retired one.

## Runtime model

```text
request
  -> load persisted currentState/context (the instance row)
  -> resolve the instance's pinned (machine, version, event) to a PUBLISHED document id
  -> create one workflow run with { state, context, params, occurrenceKey }
  -> advance the run (no effect ports); read the target state and the merged context back
  -> contract-check the answer, then persist next state/context + revision (compare-and-swap)
  -> publish the transition, then run the post-commit projection hook
```

Durable state is the machine instance row (`currentState`, `context`, `revision`, `definitionVersion`) plus the workflow run
that computed each transition. Nothing survives in memory between requests.

## Why this matters

- Reloading a machine resumes from persisted state; the run is the receipt of how the current state was computed.
- The guard a transition evaluates is a **condition inside the document**; there is no process-global guard registry to keep
  in sync.
- A new instance starts on the newest version whose documents are **all published** (the start pin), so an instance and its
  next event cannot disagree about which rules are live.
- Definitions are stored, validated, and seeded as data; the translation to documents is an operator step
  (`pnpm --dir packages/server plan:machine-backfill`).

## Historic note

Until 2026-12-08 this page described an ephemeral XState actor per request. That path is gone: ADR-0005 is superseded by
RFC-WORKFLOW-006 (docs/2026-12-08/RFC-WORKFLOW-006-MIGRATION.md, sections 7 and 13).

## Related

- [System overview](./system-overview)
- [Verify a checkout](../operations/verify-a-checkout)
- [Machines API reference](../reference/api/machines)
