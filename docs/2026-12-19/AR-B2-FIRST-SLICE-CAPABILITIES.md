# AR-B2 — first-slice agent capabilities (site_builder + localization)

**Status:** implemented in lane L66 (AR-B2), 2026-12-20. Contract for C/D and B3.
**Plan:** [AGENT-RUNTIME-LANE-PLAN.md](./AGENT-RUNTIME-LANE-PLAN.md) wave 3 brief,
[AGENTIC-RUNTIME-BUILD-PLAN.md](./AGENTIC-RUNTIME-BUILD-PLAN.md) §4.1/4.3/4.5,
[AR-B1-CAPABILITY-CONTEXT-CONTRACT.md](./AR-B1-CAPABILITY-CONTEXT-CONTRACT.md),
Stage 0 synthesis C-9.

## What changed

The five tools required by the deterministic first slice are domain-owned capability
definitions. The Mastra tool definitions are derived from them, and no production path calls
their handlers directly.

| Legacy tool id | Capability name | Kind | Effect | Permission | Exposure | Approval |
|---|---|---|---|---|---|---|
| `readDocument` | `documents.read` | query | read | `storefront:view` | internal | none |
| `readContentInventory` | `documents.content.inventory` | query | read | `content:draft_write` | internal | none |
| `generateLayoutDraft` | `documents.layout.propose` | command | propose | `layout:draft_write` | internal | human |
| `generateContentDraft` | `documents.content.propose` | command | propose | `content:draft_write` | internal | human |
| `generateTranslatedContentDraft` | `documents.content.translate` | command | propose | `content:draft_write` | internal | human |

The legacy tool ids are preserved because `AGENT_CATALOGUE`, `AGENT_TOOL_GUARDS`, approval
rows, the per-agent modules and the prompt tool list all speak them. The capability names use
the registry's `namespace.action` vocabulary. One table
(`domains/agent/capabilities/first-slice.ts`) maps the two; the derived tool takes its id from
that table and its description/input schema from the capability definition built from the same
Zod schema (`capabilityToolDescriptor`).

`readDocument` uses the tenant-wide `storefront:view` baseline because the old tool had no
static permission and its real gate is the per-document Keto check (`agentCanViewDocument`).
Requiring `content:draft_write` would have removed the read from analyst/read-only runs that
legitimately held only a per-document view. `readContentInventory` keeps its old
`content:draft_write` actor-grant check; the proposal tools keep the old `readContentInventory`
/ content-write / layout-write semantics (the actor-grant check for the inventory read and the
content/layout validators remain).

## Run-local catalogue (not the global registry)

Each agent run builds a **run-local capability catalogue** once per run scope from the
definitions, binding the per-run deps that cannot live in a deployment-global registry:

- the worker's draft sink (`AgentDraftSink`) and the run's artifact collector / token meter;
- the agent `AgentRunContext` (per-document agent scope, `onBehalfOf`, target layout/content
  ids, the delegator's actor grant).

The five definitions are **not registered on the global capability registry**. B1's
`exposure` is declarative only; the HTTP capability route and MCP `tools/list` still list
every capability in the registry they receive. Keeping the internal definitions out of that
registry is what makes them unreachable over HTTP/MCP until B3 enforces connection grants and
filtered `tools/list`.

A separate metadata-only registry
(`firstSliceAgentCapabilityAuthorityRegistry`) carries the same names/metadata for run-authority
derivation. It is combined with the global registry only to compute an agent run's snapshot
and is never passed to a transport route.

## Invocation seam

The derived Mastra tool (domain `agent/mastra/tools/registry.ts`, adapter in
`domains/agent/capabilities/capability-tool.ts`) calls
`invokeCapabilityForRun(runLocalRegistry, { orgId, actor, run, name, input, requestId, ... }, deps)`.
The shared tail is the B1 one: extension gate, run-authority snapshot, live revocation,
resource authorization, command idempotency, handler and the capability audit sink. The agent
capability runtime is wired in composition (`bootstrap.ts`) with:

- `runAuthority: (input) => checkRunCapability(db, input)`;
- the same `CapabilityIdempotencyStore` and `CapabilityCallAudit` the HTTP/MCP routes use;
- the same `isExtensionInstalled`;
- `resolveRun({ orgId, taskId })`: reads the stored `run_refs` row for the agent task (A1 uses
  the agent task id as the run id) and maps its actor/channel/tree position to
  `CapabilityActor`/`CapabilityRun`. A missing row resolves to `null` and the adapter refuses;
  a row with no `effective_caps` snapshot is denied by `checkRunCapability` (fail closed).

The adapter refuses without executing a handler when the runtime or run row is absent. Proposal
commands pass `deriveIdempotencyKey: true`, so the seam derives a key from run + actor +
capability + args; an identical retried tool call in the same run replays the first result
instead of creating a second draft. Reads are queries and write no idempotency row.

A seam denial is returned to the model as
`{ allowed: false, denied: true, reason, status?, tool }`; the handler does not run and the
audit row records the denial. The old per-document/actor-grant refusals still return their
original shapes. The native loop's rule that authorization/grant/revocation failures abort the
run (C-3) belongs to C and is not claimed here.

## Agent authority snapshot

`createCapabilityHandlerRunTree` accepts an optional internal agent-capability registry and
defaults it to the first-slice metadata registry (the composition wiring passes no extra
argument). For
`kind: "agent"` the root snapshot is derived from the global catalogue names **plus** the internal
capability names mapped from the agent type's catalogue tools:

- typed agents get only the internal names their `AGENT_CATALOGUE` entry names (intersected by
  A1's single derivation with the caller's real permissions and the channel exposure);
- a legacy/untyped run gets all five internal names, then the same permission/channel
  intersection; the tool allowlist still narrows what is offered;
- workflow runs keep the AR-B1 authority (the global registry alone);
- without the internal registry the AR-B1 authority is unchanged.

The registered agent's `allowedTools` remains the tool-offer ceiling (catalogue ∩ registration);
the snapshot uses the catalogue entry as the agent catalogue allowlist. Old runs without the
internal names in their stored snapshot fail closed (`capability_not_granted` /
`authority_snapshot_missing`).

## Preserved safety semantics

Per-document agent scope, draft-sink refusal (`draft_sink_unavailable`), artifact/token
collectors, AI-pipeline validation/retry, read caps, the untrusted-data envelope and secret
redaction, and no live writes are unchanged in the handlers. Capability `approval: "human"` is
metadata for C; the existing `agent_approvals` executor gate remains the current enforcement.
The `exposure: "internal"` metadata is declarative; no transport exposure was added.

## Boundaries / follow-ups

- **B3** owns external connection identity/grants, connection-filtered `tools/list` and
  transport enforcement of `exposure`. AR-B2 does not claim that enforcement.
- **C** owns the native loop, `ModelGateway`, abort-on-authorization-failure semantics and the
  use of the capability metadata (`effect`, `approval`) in the loop. `@mastra/core` remains the
  adapter behind `AgentExecutor` here.
- The registered-agent `allowedTools` narrows offered tools but is not folded into the run
  snapshot; the snapshot is the catalogue ceiling (same shape as B1's global ceiling). A future
  per-registration grant can narrow it further without changing this contract.
- No migration and no new table; the stored `run_refs.effective_caps` gains the internal names
  for newly created agent runs.
