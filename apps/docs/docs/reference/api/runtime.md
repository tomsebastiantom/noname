---
title: Runtime API
sidebar_position: 2
status: current
owner: server/runtime
last_verified: 2026-12-08
source_paths:
  - packages/server/src/domains/runtime
  - packages/server/src/composition/runtime.ts
---

# Runtime API

The runtime API keeps the instance store and orchestrates transitions: each transition resolves the instance's pinned
`(state machine, typeVersion, event)` to a **published workflow document**, executes it as one workflow run, and persists the
resulting state and context with a compare-and-swap on `revision`.

## Contract principle

```text
persisted currentState/context
  -> pinned (state machine, type version, event) resolves to a published document id
  -> one workflow run executes the document (no effect ports)
  -> contract-check the answer, then CAS the instance row (+1 revision) and append the transition row
  -> publish runtime.transition, run the post-commit projection hook
```

The exact route request and response schema should be generated from the current server route definitions. Do not infer a
new contract from this conceptual page.

## What a caller can rely on

- **Start** (`POST /api/runtime/cart/start`, `POST /api/runtime/start`) pins the newest version whose documents are all
  published. With nothing published it answers **400** naming the missing document set and the publish action; it never
  creates an instance whose first event cannot run.
- **A refused event** answers **400** with the state machine's own sentence, e.g.
  `Validation failed for transition: Event addToCart was rejected in state paid`, and leaves the instance and its revision
  untouched.
- **A no-op self-transition** (`addToCart` with the same items, `clear` on an empty cart) is a **success** since the cutover:
  the document takes the declared edge, the revision advances and the projection hook runs. It used to be a 400.
- Provider payment events (`PAYMENT_SUCCEEDED` / `PAYMENT_FAILED`) are **not** accepted on the cart routes (403); they arrive
  through the provider-event path.

## Related

- [The state machine runtime and the document computer](../../concepts/runtime-and-aggregates)
- `packages/server/src/domains/runtime/engine.ts`
- `packages/server/src/composition/runtime.ts`
