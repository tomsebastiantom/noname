# Decision — consumer-owned agent flag summary read port

**Date:** 2026-12-29  
**Status:** accepted, implemented in the flags P2 follow-up round  
**Related:** [flags P2 progress ledger](../progress/lead-flags-scale-ab.md), item 5

## Boundary and shape

`AgentToolReadPorts.flags` changes from the provider service slice
`Pick<FlagService, "listPage" | "count">` to the agent-owned `FlagSummaryReader`:

```ts
summarizeFlags(orgId, { q?, status?, type?, limit }): Promise<{
  items: FlagSummary[];
  total: number;
  truncated: boolean;
}>
```

`FlagSummary` contains only `key`, `type`, `description`, `status`, `defaultValue` and `updatedAt`
(ISO-8601 UTC string). The port is declared in `domains/agent/flag-summary-port.ts`; no targeting,
scope, owner, ids or signed cursor cross the agent boundary.

The flags domain implements a structurally compatible adapter in
`domains/flags/agent-summaries.ts` over raw `FlagStorage.listPage` (`limit + 1` rows) and `count`,
using the canonical `normalizeFlagFilters`. `bootstrap.ts` wires the adapter through an explicit
`FlagSummaryReader` assignment so a shape drift fails typecheck at composition. Neither domain
imports the other: the agent owns the port contract, the flags domain owns the data mapping.

## Options considered and precedent

| Option | Trade-off |
|---|---|
| A. Keep `Pick<FlagService, "listPage" | "count">` | Couples the agent to the flags service API, full DTOs, signed cursors and targeting/scope fields. |
| B. Agent imports a flags-owned mapper or port | Avoids the service slice but adds a new deep cross-domain import and makes the consumer depend on provider internals. |
| C. Consumer-owned port + flags-domain structural adapter, wired at composition | Rejected options A/B; keeps the port narrow and both domains independent, at the cost of a small mirrored type declaration checked at the composition root. |

In-repo `OrderRowSource` and `DeliveryRowSource` are **provider-owned** read ports imported by the
agent; this change deliberately chooses the opposite ownership for flags, matching the dependency
inversion/ports-and-adapters precedent (the consumer defines the interface; the provider
implements it). Structural assignability replaces a cross-domain import.

## Semantics and limits

- `truncated` comes from the raw list read finding one more row than the requested page; no cursor is
  signed and no cursor codec is involved.
- `items`/`truncated` and `total` are separate reads over the same normalized filters; under concurrent
  writes `total` can describe a different snapshot. This is documented on the port.
- The read tool remains the owner of the agent cap (`AGENT_READ_ROW_CAP`, default 25 via
  `clampReadLimit`). The adapter floors non-positive finite limits to one row and rejects non-finite
  limits defensively.
- The read tool output shape is unchanged: `{ count, total, truncated, flags }`, where `flags` is the
  summary array.

## Evidence and rollback

- Adapter tests (`domains/flags/agent-summaries.test.ts`) prove exact six-field projection, shared
  normalized filters for list/count, truncation from the extra row, empty pages, limit flooring,
  non-finite limit rejection, independent total snapshot and error propagation.
- Agent read-tool tests prove filter/limit forwarding, cap clamping and `count/total/truncated/flags`
  pass-through; parent comparison fails 3 tests plus the new-module import error.
- Rollback: revert the item-5 commit; the agent returns to `Pick<FlagService, "listPage" | "count">`
  with no storage, schema or migration change.
