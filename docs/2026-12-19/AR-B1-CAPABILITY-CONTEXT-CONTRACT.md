# AR-B1 — capability context, metadata and internal run invocation

**Status:** implemented in lane L64 (AR-B1), 2026-12-19. Contract for workstreams B2/B3/C/D.
**Plan:** [AGENT-RUNTIME-LANE-PLAN.md](./AGENT-RUNTIME-LANE-PLAN.md) wave 2 brief,
[AGENTIC-RUNTIME-BUILD-PLAN.md](./AGENTIC-RUNTIME-BUILD-PLAN.md) §4.1–4.4/§4.9,
[AR-A1-RUN-TREE-CONTRACT.md](./AR-A1-RUN-TREE-CONTRACT.md).

## Capability context (`@noname/verticals`)

`CapabilityContext` keeps its existing fields (`orgId`, `actorId`, `requestId`, `idempotencyKey`,
`clientAddress`) and gains two optional records:

```ts
actor?: {
  userId?: string;
  public?: boolean;            // anonymous publishable-key caller
  agent?: { kind: "internal" | "external"; id?: string };
  grantId?: string;
  scopes?: readonly string[];
  channel: "internal" | "mcp" | "http";
}
run?: { runId: string; rootRunId: string; parentRunId?: string; depth: number }
```

`actorId` remains the delegating user for existing handlers (ownership checks, audit chain). The
fields are optional on the shared type so pre-B1 handler callers/tests keep compiling; every server
invocation fills them: HTTP → `channel: "http"`, MCP → `channel: "mcp"`, internal run → the stored
run row's channel/actor and run position. A context prepared by an internal caller is verified
against the stored run row; a mismatch is denied.

## Capability metadata

`CapabilityDescriptor` / `CapabilityPolicy` gain optional `effect`, `exposure`, `approval`.
The registry resolves defaults at registration and `definition()` always exposes concrete values:

| Field | Default |
|---|---|
| `effect` | `query` → `read`, `command` → `apply` |
| `exposure` | `publicAccess` set → `public`, else `external` |
| `approval` | `none` |

Existing commerce/forms capabilities declare none and keep their behaviour (no metadata becomes a
gate). B2 sets `propose`/`human`/`internal` on the first-slice capability definitions.

## Run authority derivation (B1)

`capabilityRunAuthority(registry, { permissions, channel })`:
- root grant and catalogue ceiling = current registry names (existing capabilities are the ceiling
  until B2 adds per-agent catalogues);
- `userPermissions` = the handler's real resolved permissions (kernel + vertical);
- `channelCapabilities` = channel exposure:
  - `internal` sees `internal` + `external` + `public` (trusted server surface);
  - `mcp` / `http` see `external` + `public` (never an `internal`-only capability);
- `permissionOf` comes from each definition's required permission. The actual intersection is
  still A1's single `deriveEffectiveCapabilities` (unknown permission excluded, sorted, never widens).

**Exposure is declarative only in B1.** The matrix above is used when deriving a run's capability
snapshot; it is not yet enforced by the HTTP capability route or the MCP endpoint/tools-list
(those transports still authorize by permission/publicAccess and list every registered
capability). Enforcing `exposure` on external transports and filtering `tools/list` is a B2/B3
prerequisite, not a claim of this lane.

## Internal run seam

`invokeCapabilityForRun(registry, { orgId, actor, run, name, input, requestId, idempotencyKey?,
deriveIdempotencyKey? }, deps)` is the one seam for agents/workflows. It shares the HTTP/MCP policy
tail: extension gate, command idempotency, resource `authorize`, handler execution and the audit
sink are one implementation. Differences:
- requires `deps.runAuthority` (composition wires `(input) => checkRunCapability(db, input)`);
  absent → 503 denial, never an unguarded execution;
- reads the run snapshot through `checkRunCapability` and supplies a live revocation hook that
  re-reads the **stored run actor's** current ZITADEL project-role permissions (default
  `projectAuthorizationPermissions`; injectable in tests), expanding core, service and vertical
  roles by the same rules as the request guard. Revocation is bounded by the existing 30-second
  project-role cache (`cachedProjectRoles`); a failed lookup throws and maps to
  `revocation_check_failed` (503, "Capability authorization is unavailable"), never permission.
- refuses a prepared actor/run that does not match the stored run row;
- the idempotency request hash includes actor + run, so the same key in another run/actor is a
  conflict (409), never a replay of another run's result. Derived internal command keys include
  the run id.
- `actor.scopes` are **caller-supplied and not stored** on `run_refs`. Until B3 binds scopes to a
  stored connection grant, a non-empty prepared `actor.scopes` is refused fail-closed (403,
  "capability scopes are not bound to a stored grant"). The hash and derived key already include
  `scopes` for the day B3 binds them; B3 must derive/verify scopes from the stored grant before
  allowing a non-empty value. There is also a test for this refusal.

Audit events (`capability.call`) gain optional `actor`/`run` attribution in metadata (surface
`internal` for the run seam). HTTP/MCP authorization statuses and sequences are unchanged.

## Handler run-tree wiring

`createHandlerRunTree({ db, authority, budget })` is the shared writer the pre-existing handlers
call; composition (`composition/run-tree.ts`) supplies `capabilityRunAuthority` and the existing
agent budget policy. It calls A1's `createRunRef` (never a second tree).

- **Workflow start** (`startRun` / `startEngineRun` → `beginRun`): root `run_refs` row with
  `kind: "workflow"`, actor from the workflow actor (`human` → delegating user; `agent` → internal
  agent; `workflow-token`/`engine` → system, no user/agent), current actor permissions, channel
  `internal`.
- **Nested workflow child** (`runSubWorkflow`): child `run_refs` row with `parentRunId` and the
  parent's recorded permissions; actor user/agent/grant inherited by A1's `createRunRef`; channel
  `internal`; child envelope clamped to the parent envelope token limit.
- **Agent task creation** (`createAgentService.create`): root `run_refs` row with `kind: "agent"`,
  delegating user from the creation audit, internal agent id = catalogue type when known else
  registered agent id else task type, `agentType`/`registeredAgentId` from the service, permissions
  from the route-recorded `actorGrant` (kernel + vertical), channel `internal`. Composition wires a
  dedicated `agentTypeOf` resolver (registered agent → agent catalogue type) into the service's run
  deps **and** its budget guard, independent of whether the evidence/audit sink exists; the same
  resolver and `policyForAgentType` feed the pre-enqueue per-agent rate/budget checks.
- Both create the run-tree row **before** the workflow/agent row, using a service-generated id
  passed to the store (`CreateRunInput.id` is the new optional field). A run-tree refusal therefore
  creates no executable run/child row. (A run-tree row that succeeds and a subsequent row insert
  that fails leaves a fail-closed run ref with no run; it is never used to grant authority.)
- Envelopes: workflow roots use the tenant org `runCeiling`; agent roots use the effective
  per-agent-type `runCeiling` (existing `resolveAgentPolicy`); no cost limit exists in today's
  policy. Org-period `monthlyBudget` remains the existing org guard.

**Fail-closed / old rows:** an old parent with no `run_refs` row → `RUN_TREE_PARENT_NOT_FOUND`; a
backfilled parent with `effective_caps = NULL` → `RUN_TREE_PARENT_SNAPSHOT_MISSING`; an old run's
invocation → `authority_snapshot_missing` denial. The old nested-workflow **reuse** path (an
existing child) is untouched; only creating a new child requires authority. Compiled state-machine
runs (`document-interpreter`) and external capability calls are not wired in B1 and remain
old-style/fail-closed; B3 adds external connection runs/grants, B2 adds the per-agent capability
catalogue.
