# L107 — workflow lifecycle audit at the service authority

**Date:** 2026-12-26
**Finding:** L99 residual (RFC-WORKFLOW-005 §D6 draft audits were HTTP-route-only; generated and in-process authoring
unaudited)
**Implementation:** `lane/L107-draft-audit` (worktree `C:\Workspace\noname-lane-L63`)
**Ledger:** [`docs/progress/L107.md`](../progress/L107.md)

## Mechanism and why it existed

`createWorkflowsRoutes` accepted `lifecycleAudit` and, after a successful service call, called
`recordWorkflowDocumentAudit` for draft create/save and for publish/retire. `WorkflowServiceDeps` had no audit port, so
a caller that held the service directly — the generated compile/apply path, the runtime state-machine publish route
built in `composition/runtime.ts`, or any future in-process tool — enforced `mayPerform` but wrote no evidence row.
Production bootstrap wired the evidence adapter into the HTTP route only. The seam was therefore attached to one
transport rather than to the domain act, which is exactly how the generated family became unaudited.

## Decision

1. **The service is the single emission authority.** `WorkflowServiceDeps` has optional
   `documentAudit?: WorkflowDocumentAudit`. After the successful store write, `createWorkflow` / `saveDraft` /
   `createGeneratedWorkflow` / `saveGeneratedDraft` emit `workflow.definition.drafted` / `draft_saved`, `publish` emits
   `workflow.definition.published`, and `retire` emits `workflow.definition.retired`. `publishWorkflow` calls `publish`
   and emits nothing of its own, so a manual publish is one row. Refusals and validation failures emit nothing.
2. **Rich attribution.** Each row carries org, actor id/kind, optional `onBehalfOf`, workflowId, definitionId, workflow
   name, version, optional compiled `source`, and the ambient request id from `currentRequestId()` (no signature
   churn; `release/environment-service.ts` precedent). Retire keeps `stateMachineInstances` (`null` = not measured).
   `createEvidenceWorkflowDocumentAudit` persists `workflowId` and `source` in the evidence metadata. Sink failure
   stays swallowed and counted by `recordWorkflowDocumentAudit`.
3. **Generated workflows are audited as themselves.** Create/save map to drafted/draft_saved, publish to published,
   retire to retired; the optional `source` field (state machine, version, event) is copied into evidence metadata so
   the chain distinguishes generated from hand-authored versions without a second action vocabulary. No generated
   exemption.
4. **One adapter, both compositions.** `workflows/index.ts` passes `documentAudit` to the service and no longer passes
   `lifecycleAudit` to the routes. `composition/runtime.ts` accepts optional `documentAudit` and builds its service
   with it; `bootstrap.ts` passes the existing `workflowDefinitionAudit` closure to both compositions. The
   missing-sink production warning moved from route construction to `createWorkflowService` construction. Both
   forwarding paths are pinned by tests (`workflows/index.test.ts`, `composition/runtime.test.ts`).

## Alternatives

| Option | Cost | Blast radius | Rollback | Why rejected / chosen |
|---|---|---|---|---|
| **A. Keep route-side emission** | 0 | Generated compile/apply, runtime publish and in-process authoring remain unaudited; a second authoring channel keeps drifting | — | The residual itself; a fix that leaves two sources of truth is not a fix. |
| **B. Emit in both route and service** | one helper kept | Every HTTP act writes two evidence rows; operators cannot tell a duplicate from a second act | remove route helper | Double counting is worse than the gap; the route has no authority the service lacks. |
| **C. Event-bus or outbox subscriber** | subscriber + delivery/retry state | New infrastructure for a row that is part of the act's evidence; ordering and failure semantics change | remove subscriber | The repo's evidence seam is synchronous and already swallows/counts failures; an outbox adds a second delivery path for a simple lifecycle row. |
| **D. Route emission plus a compile-apply hook** | extra hook in the compile path | Two emission seams (HTTP and compile); any other in-process caller remains unaudited | remove hook | Fixes one path, not the authority boundary. |
| **E. Service authority with optional sink (chosen)** | one optional dep + import | Service constructors without the dep stay unaudited and warn in production; both production compositions wired now | remove emissions/dep | Makes every channel audited by construction and keeps the existing swallow/count semantics; no wire, stored-format or migration change. |

## OSS precedent

- **GitHub audit log / organization audit events.** Actions are recorded server-side for every actor channel (web UI,
  REST/GraphQL, GitHub Apps, CLI), not by a particular UI route.
- **GitLab audit events.** Audit records are written by the application services for API, UI and CI-token actions
  alike; the transport is not the audit authority.
- **Repository precedent.** `token-audit.ts` (mint/revoke), `capabilities/audit.ts` and the evidence service all record
  privileged mutations at the domain seam, with the sink injected by composition; optional audit ports and
  production missing-sink warnings are the established shape.

The service-level placement is the same boundary GitHub/GitLab use: the act's authority records the act, whatever
channel invoked it.

## Shape changes to note for callers

- `WorkflowServiceDeps.documentAudit?: WorkflowDocumentAudit`; `WorkflowsDomainOptions.documentAudit` now feeds the
  service instead of the route; `RuntimeCompositionDeps.documentAudit?` added and forwarded to the runtime publish
  service.
- `createWorkflowsRoutes` no longer accepts `lifecycleAudit`; callers construct it with only token/cursor options.
- `WorkflowDocumentAuditEvent.source?: WorkflowDocumentSource`; the evidence writer persists `workflowId` and
  `source` in metadata (additive; no new action names).
- No database migration, no wire-format change, no action-name change, no new permission.

## Rollback

Code-only: remove the service emissions and `documentAudit` wiring, restore `lifecycleAudit` on the route and its
emissions, and return the production warning to route construction. No stored format, migration, IdP state or wire
contract needs unwinding; already-written evidence rows remain normal evidence rows.

## Open questions / risks

- A future production composition must pass the adapter to `createWorkflowService`; the construction warning is the
  visible signal, not a hard failure. The service-level warning test and both composition tests pin the wired and
  missing-sink cases.
- Audit is awaited after the successful write, so sink latency remains on the response path; a thrown sink is counted
  and never turns a successful act into a failure.
- **Accepted crash window:** the store commit and the audit row are not transactional. If the process dies after the
  store write and before the sink resolves, the successful act has no row; the same fail-open applies to a thrown
  sink. This is accepted because the store write is the authority and the evidence seam deliberately does not undo or
  block an act; the missing-sink construction warning and the fail-open counter are the operational signals.
- `workflowId` and `source` are additive evidence metadata; consumers that assert an exact metadata key set must
  allow them.

## Review-fix delta (2026-12-26)

- Standards P3s: retire comment reworded to service authority; composition forwarding tests for the workflows domain
  and runtime composition (one audit row via the composition, no missing-sink warning, positive warning control).
- Spec P3s: evidence metadata persists `workflowId` and `source` (mapping test); HTTP route→service agent attribution
  restored end-to-end alongside the human duplicate regression; service construction warning test added; sink
  fail-open and the store-commit → crash-before-audit window recorded above as accepted.
