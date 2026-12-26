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

1. **A distinct tenant-grantable `workflows:draft` permission.** It is in `TENANT_GRANTABLE_PERMISSIONS`, in the
   editor and publisher human drafting bundles, and admin receives every tenant-grantable permission. It is in
   `AGENT_ALLOWED_PERMISSIONS`; `runtime:define` is not. Granting the draft key to an agent therefore cannot reach
   publish/retire/start or the legacy runtime routes.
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
6. **Client capability/route gating.** `@noname/auth` capability rules open the workflow list/editor to a
   `workflows:draft` session, and the editor reads the same keys: Save is offered with `workflows:draft`; Publish,
   AI generation and the start/run-history panel require `runtime:define` (and run history `runtime:read`). The server
   remains the authority; the UI does not offer actions it would refuse.

## Alternatives

| Option | Cost | Blast radius | Rollback | Why rejected / chosen |
|---|---|---|---|---|
| **A. Keep authoring human-only on `runtime:define`** | 0 | D7 stays undelivered; agent proposals must be re-posted by a person, losing the attribution the feature exists for | — | The delivered interim; it leaves D-019 open. |
| **B. Add `agent` to the `author` rule while keeping `runtime:define`** | one actor list entry | Unreachable for real agents (the allowlist excludes `runtime:define`) or, if the allowlist widened, would open publish/retire/start | one line | A rule no authorization path can reach is not policy; widening `runtime:define` is the exact thing D-019 forbids. |
| **C1. A second agent-draft endpoint** | new route family + contract + tests | drifts from the one route table and the one lifecycle table; two authoring surfaces | delete the route family | The existing authoring routes are the right surface; the credential/actor split belongs in the caller, not a parallel API. |
| **C2. A distinct draft-only `workflows:draft` (chosen)** | one key + role grants + agent allowlist + client map + mode/test changes | `packages/auth`, workflow `author`/routes, editor/publisher/admin bundles, client editor gating | code-only (see Rollback) | Fixes the capability root cause; publish/retire/start remain untouched on `runtime:define`, and the key is grantable, revocable and agent-holdable. |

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

- `@noname/auth`: new `PERMISSIONS.WORKFLOWS_DRAFT` (`"workflows:draft"`), in `TENANT_GRANTABLE_PERMISSIONS`,
  `AGENT_ALLOWED_PERMISSIONS`, and the editor/publisher/admin role bundles; `COMPONENT_PERMISSIONS`/`WORKFLOWS` nav
  admit `workflows:draft`; `STAFF_PERMISSION_ANY` now includes it (it is a staff capability).
- Workflows: `WORKFLOW_DRAFT_CAPABILITY`, `WorkflowTransitionActor` gains `"agent"`,
  `WorkflowActor.onBehalfOf?`, `WorkflowSessionMode` gains `"definition-reader"` and `"drafter"`, draft audit actions
  `workflow.definition.drafted` / `workflow.definition.draft_saved` (with `onBehalfOf` metadata).
- Client: `packages/client/src/core/workflows/authoring.ts` is the single editor affordance gate; the workflow list
  hides New when the session cannot draft, and the editor hides publish/start/AI unless the session holds
  `runtime:define`.
- No database migration, no wire-format change, no ZITADEL role/config change. Existing human admins receive
  `workflows:draft` through `TENANT_PERMISSIONS` (`admin`) and editors/publishers through the role bundles; no
  re-login is required because permissions are expanded from role claims server-side.
- **L97 inheritance (D-005/D-004):** no org-filtering code changed. The new key is resolved through the same
  acting-org-filtered permission resolver; an agent's grant is minted from the acting-org-filtered creator
  permissions and the guard re-intersects the recorded grant. `onBehalfOf` is recorded metadata, never a permission.
- Seeded admin-route required permissions follow `ADMIN_ROUTE_PERMISSIONS.workflows` at seed time. An existing
  deployment whose persisted route row is not re-seeded keeps the old `runtime:read + tenant:manage` requirement
  (admins still see the surface); re-seeding is what gives a draft-only human the nav entry.

## Rollback

Code-only, one revert: remove `workflows:draft` from `PERMISSIONS`, `TENANT_GRANTABLE_PERMISSIONS`,
`AGENT_ALLOWED_PERMISSIONS`, the role bundles and the capability tables; restore `author` to
`WORKFLOW_DEFINE_CAPABILITY` with actors `["human"]`; drop the `definition-reader`/`drafter` modes and the draft audit
events. Already-issued agent grants that contain `workflows:draft` stop being usable in the old code's allowlist
intersection; the draft rows they authored remain as ordinary drafts and human publish/retire behaviour is unchanged.
No stored format, migration or IdP state is to unwind. If a deployment wants to keep drafts but stop new agent
authoring without a deploy, remove `workflows:draft` from the relevant built-in human roles or revoke the agent grant;
revoking the agent token grant is the existing revocation path.

## Open questions / follow-ups

- Whether a tenant needs a **custom** workflow-only role key in ZITADEL (the code grant is already tenant-grantable
  but the built-in role names are admin/editor/publisher).
- Whether a future separate publish scope (`workflows:publish`) is useful; this lane deliberately keeps
  `runtime:define` so the legacy runtime-definition routes and live sessions are not migrated.
- The live browser walk must use a re-seeded admin manifest to exercise the draft-only editor path; the lane only ran
  scoped tests/typecheck/biome (per brief).
- A draft-only human (editor/publisher) can open the list/editor and save drafts, but the audience picker still calls
  the audience-definition list, which requires `tenant:manage`, so it is empty for that session. Allowing that read
  is a separate audience-domain decision, not a widening of `tenant:manage` in this lane.
