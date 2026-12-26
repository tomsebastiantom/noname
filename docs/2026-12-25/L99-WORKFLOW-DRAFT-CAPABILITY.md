# L99 — agent-holdable workflow draft capability

**Date:** 2026-12-25
**Finding:** D-019 (P2 security-review gap; RFC-WORKFLOW-005 §D7 not delivered)
**Implementation:** `lane/L99-workflow-draft` (worktree `C:\Workspace\noname-lane-L63`)
**Ledger:** [`docs/progress/L99.md`](../progress/L99.md)

## Mechanism and why it existed

`packages/auth/src/permissions.ts` had no `workflows:draft`; `packages/auth/src/actors.ts` excluded agents from
`runtime:define` through `AGENT_ALLOWED_PERMISSIONS`, and the HTTP guard re-intersected the recorded grant with the
token's role-derived permissions. Authoring therefore rode on `runtime:define`, so admitting an agent would also have
admitted it to publish, retire, start and the legacy runtime-definition routes. The shipped workaround declared
authoring human-only and recorded D7 as not delivered.

The root cause was a capability missing, not a route missing: the lifecycle already had a transition table, and the
routes and the service separately enforced the actor kind. A draft does nothing until a person publishes it, so the
choice is **which capability authoring needs**, not whether authoring and publishing share one.

## Decision

1. **A distinct tenant-grantable `workflows:draft` permission.** It is in `TENANT_GRANTABLE_PERMISSIONS` and
   `AGENT_ALLOWED_PERMISSIONS`; admin receives it through `TENANT_PERMISSIONS`, and no other built-in human role bundle
   was widened (Standards review P1). `runtime:define` is not in the agent allowlist. Granting the draft key to an
   agent therefore cannot reach publish/retire/start or the legacy runtime routes.
2. **The minting intersection is the second gate.** `intersectAgentPermissions(creator, requested)` keeps a
   permission only when the **creator** holds it and it is agent-allowable. The guard then intersects the token's
   role-derived permissions with the recorded grant. A creator without `workflows:draft` cannot mint it; a creator's
   `runtime:define` never implies it.
3. **Lifecycle split.** `WORKFLOW_TRANSITIONS.author` declares capability `workflows:draft` and actors
   `human`/`agent`. `publish`, `retire` and `start` keep `WORKFLOW_DEFINE_CAPABILITY` (`runtime:define`) and list no
   `agent`; `start` keeps `workflow-token` and `engine`. The service calls `mayPerform` on every mutating entry
   point, so an in-process caller cannot bypass the table.
4. **Session modes.** `reader` (`runtime:read`), `definition-reader` (`runtime:read` **or** `workflows:draft`, for the
   workflow list and one workflow), `drafter` (`workflows:draft`; human or agent; create/save a draft) and `writer`
   (`runtime:define` **and** a human; publish/retire/start/resume/cancel/events/tokens). A workflow token (`nnwf_…`)
   reaches none of the session modes.
5. **Accountability.** The draft's `createdBy` is the agent identity. Create/save record
   `workflow.definition.drafted` / `.draft_saved` in the evidence chain with the actor id/kind and the verified
   `onBehalfOf`; publish/retire remain human-only audited acts. An agent-authored draft executes only after a person
   publishes it. `onBehalfOf` is carried on the `WorkflowActor` as attribution only; it never enters `mayPerform`.
   The draft audit is written by the HTTP routes (the existing seam); direct in-process `WorkflowService` draft calls
   enforce `mayPerform` but do not write that seam. That is a named residual in [`L99.md`](../progress/L99.md) and RFC
   §7, owned by the coordinator/workflows owner.
6. **Client capability/route gating.** `@noname/auth` capability rules open the workflow list/editor to
   `workflows:draft` **or** `runtime:read` (never `runtime:define` alone), matching the server's `definition-reader`.
   Editing/Save/copy/Restore need `workflows:draft`; Publish/Retire/start need `runtime:define` independently, so a
   `runtime:define` session can publish/retire the stored version but cannot edit it. AI needs both (generation is
   `runtime:define`, applying a proposal is a draft edit). Run history is the `runtime:read` capability. A read-only
   session sees neither Publish nor copy/AI; Resume/Cancel in the run view need `runtime:define`. Generated workflows
   stay retirable by a human with `runtime:define` even though hand editing/publish is compile-owned. The server
   remains the authority; the UI does not offer actions it would refuse.
7. **The seeder marker stays out of draft authoring.** `POST /api/workflows` with a `seedKey` requires a human holding
   `runtime:define`; a drafter/agent supplying one is refused with 403 before the service runs.

## Alternatives

| Option | Cost | Blast radius | Rollback | Why rejected / chosen |
|---|---|---|---|---|
| **A. Keep authoring human-only on `runtime:define`** | 0 | D7 stays undelivered; agent proposals must be re-posted by a person, losing the attribution the feature exists for | — | The delivered interim; it leaves D-019 open. |
| **B. Add `agent` to the `author` rule while keeping `runtime:define`** | one actor list entry | Unreachable for real agents (the allowlist excludes `runtime:define`) or, if the allowlist widened, would open publish/retire/start | one line | A rule no authorization path can reach is not policy; widening `runtime:define` is the exact thing D-019 forbids. |
| **C1. A second agent-draft endpoint** | new route family + contract + tests | drifts from the one route table and the one lifecycle table; two authoring surfaces | delete the route family | The existing authoring routes are the right surface; the credential/actor split belongs in the caller, not a parallel API. |
| **C2. A distinct draft-only `workflows:draft` (chosen)** | one key + agent allowlist + admin grant + client map + mode/test changes | `packages/auth`, workflow `author`/routes, agent allowlist, client editor gating | code-only (see Rollback) | Fixes the capability root cause; publish/retire/start remain untouched on `runtime:define`, and the key is grantable, revocable and agent-holdable. |

## OSS precedent

- **GitHub App draft PR authoring vs protected merge.** An installation may open and update draft pull requests under
  its own identity; merging to a protected branch still requires a human merge capability or required reviewers.
  Authoring and merging are separate grants. `workflows:draft` is our draft-PR grant; `runtime:define` is the protected
  merge/review gate.
- **GitHub Actions.** A bot with write may author a workflow file on a branch; running where secrets live is gated by
  environment protection rules — authoring and gating are separate decisions.
- **Kubernetes RBAC.** Verbs are granted on a resource (`create`/`update` vs a cluster-admin `served` change); the
  controller may propose an object, admission decides whether it takes effect.
- **Stripe.** Test-mode objects are free; live-mode changes are gated by key type. Draft vs live is a capability
  boundary, not a label.

In all four the capability is grantable and the human gate is a separate grant. Before L99 ours was not: the only
authoring key also opened publish/retire/start.

## Shape changes to note for callers

- `@noname/auth`: new `PERMISSIONS.WORKFLOWS_DRAFT` (`"workflows:draft"`), in `TENANT_GRANTABLE_PERMISSIONS` and
  `AGENT_ALLOWED_PERMISSIONS`; admin holds it through `TENANT_PERMISSIONS`; `COMPONENT_PERMISSIONS`/`WORKFLOWS` nav
  admit `workflows:draft` or `runtime:read` (not `runtime:define`); `STAFF_PERMISSION_ANY` now includes it (it is a
  staff capability).
- Workflows: `WORKFLOW_DRAFT_CAPABILITY`, `WorkflowTransitionActor` gains `"agent"`,
  `WorkflowActor.onBehalfOf?`, `WorkflowSessionMode` gains `"definition-reader"` and `"drafter"`, draft audit actions
  `workflow.definition.drafted` / `workflow.definition.draft_saved` (with `onBehalfOf` metadata).
- Client: `packages/client/src/core/workflows/authoring.ts` is the single editor affordance gate
  (`workflowEditorAffordances`/`workflowListAffordances`/`workflowHistoryAffordances`); the list hides New/copy when
  the session cannot draft, the editor hides Publish/copy/AI/edit according to `workflows:draft` and `runtime:define`,
  and `HistoryTab` gates Restore/Copy on draft, Retire on define, while View stays read-only. A publish-only session
  keeps Publish (direct publish route, no save) but sees no AI/edit/copy. Run history follows `runtime:read`, and
  Resume/Cancel follow `runtime:define`; generated workflows remain retirable by a define-capable human.
- No database migration, no wire-format change, no ZITADEL role/config change. Existing human admins receive
  `workflows:draft` through `TENANT_PERMISSIONS` (`admin`); editor/publisher do not. No re-login is required because
  permissions are expanded from role claims server-side.
- **L97 inheritance (D-005/D-004):** no org-filtering code changed. The new key is resolved through the same
  acting-org-filtered permission resolver; an agent's grant is minted from the acting-org-filtered creator
  permissions and the guard re-intersects the recorded grant. `onBehalfOf` is recorded metadata, never a permission.
- Seeded admin-route required permissions follow `ADMIN_ROUTE_PERMISSIONS.workflows` at seed time. An existing
  deployment whose persisted route row is not re-seeded keeps the old `runtime:read + tenant:manage` requirement
  (admins still see the surface); re-seeding changes it to `runtime:read` or `workflows:draft`, matching the server.

## Rollback

Code-only, one revert: remove `workflows:draft` from `PERMISSIONS`, `TENANT_GRANTABLE_PERMISSIONS`,
`AGENT_ALLOWED_PERMISSIONS` and the capability tables; restore `author` to
`WORKFLOW_DEFINE_CAPABILITY` with actors `["human"]`; drop the `definition-reader`/`drafter` modes and the draft audit
events. Already-issued agent grants that contain `workflows:draft` stop being usable in the old code's allowlist
intersection; the draft rows they authored remain as ordinary drafts and human publish/retire behaviour is unchanged.
No stored format, migration or IdP state is to unwind. If a deployment wants to stop new agent authoring without a
deploy, revoke the agent token grants; admin human authoring is controlled by the code-level tenant grant.

## Open questions / follow-ups

- Whether a tenant needs a **custom** workflow-only role key in ZITADEL (the code grant is tenant-grantable, but only
  admin among the built-in role names holds it; editor/publisher were deliberately not widened by review P1).
- Whether a future separate publish scope (`workflows:publish`) is useful; this lane deliberately keeps
  `runtime:define` so the legacy runtime-definition routes and live sessions are not migrated.
- The live browser walk must use a re-seeded admin manifest to exercise the workflow surface; a built-in draft-only
  human role no longer exists, so the draft-only editor path needs a custom tenant grant (or the agent API path). The
  lane only ran scoped tests/typecheck/biome (per brief).
- If a custom `workflows:draft` human grant is used, the audience picker still calls the audience-definition list,
  which requires `tenant:manage`, so it is empty for that session. Allowing that read is a separate audience-domain
  decision, not a widening of `tenant:manage` in this lane.
- **Named residual:** draft create/save audit is emitted at the HTTP route after service success; a direct in-process
  `WorkflowService.createWorkflow`/`saveDraft` call enforces `mayPerform` but writes no evidence row. Owner:
  coordinator/workflows owner; trigger: an in-process agent/tool authoring path or a decision to move lifecycle audit
  into the service as one seam.
