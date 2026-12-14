---
title: ADR-0005 - XState is the transition authority
sidebar_position: 5
status: superseded
superseded_by: RFC-WORKFLOW-006 (docs/2026-12-08/RFC-WORKFLOW-006-MIGRATION.md)
owner: server/machines
recorded: 2026-09-14
last_verified: 2026-12-08
source_documents:
  - docs/2026-09-08/XSTATE-REUSE-MIGRATION-PLAN.md
implementation_evidence:
  - packages/server/src/composition/runtime.ts
  - packages/server/src/domains/workflows/document-interpreter.ts
---

# ADR-0005: XState is the transition authority

- **Status:** **superseded on 2026-12-08** by RFC-WORKFLOW-006 sections 7 and 13 (the machine -> workflow migration)
- **Date:** 2026-09-14

## Superseded by

Machine transitions are no longer computed by XState. The published workflow document for the instance's pinned
`(machine, definitionVersion, event)` is the computation, executed as one workflow run
(`packages/server/src/domains/workflows/document-interpreter.ts`), and the XState implementation, its normaliser, its guard
registry and the `xstate` dependency of `packages/server` were deleted in the same change. The instance store, the
compare-and-swap, the transition log, the relay and the post-commit projection hook survive and are what this ADR's
"one authority / reloadable state / testable engine" consequences still hold for.

## Context (as recorded)

Machine definitions need one predictable transition engine while actors remain request-scoped.

## Decision (as recorded, now retired)

XState owns machine transitions. The server normalizes JSON definitions, creates an ephemeral actor per request, reloads
persisted state/context, executes the transition, and persists the result.

## Consequences (as recorded, still true in shape)

- Guards and transitions are not duplicated in route handlers.
- Persisted state is reloadable.
- Tests can exercise the engine independently of HTTP.

## Evidence

- Superseding change: `packages/server/src/composition/runtime.ts` (the composition file, renamed by L34),
  `packages/server/src/domains/workflows/document-interpreter.ts`,
  `docs/2026-12-08/RFC-WORKFLOW-006-MIGRATION.md` sections 7 and 13.
