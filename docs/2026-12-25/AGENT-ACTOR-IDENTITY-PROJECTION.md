# Agent actor identity projection (D-036, originally recorded as D-032)

**Date:** 2026-12-25
**Status:** implemented
**Surfaces:** reviewer queue, run workspace review status, agent-settings run-history reviewer column

## Problem

Three tenant-facing agent surfaces printed raw ZITADEL ids as people:

- Reviewer queue rendered `review.requestedBy` (the `requested_by` user id) in "Requested by {actor}".
- Run workspace rendered `review.review.requestedBy` in the same sentence.
- Run-history reviewer column rendered `approvedBy.actorId` / `rejectedBy.actorId` (e.g. `404321864576401444 · Dec 25`).

The earlier Create with AI fix (`dcbc7987`) removed the raw id from the authority line; these were separate
DTO projections and stayed raw. They are recorded as D-036 in `docs/progress/discoveries.md` (renumbered from D-032 to avoid a collision with the B1 W2 row).

## Root cause

1. `agentReviewRequestDtoSchema.requestedBy`, `agentRunReviewDtoSchema.review.requestedBy` and
   `agentReviewQueueEntrySchema.requestedBy` were plain `string` ids. `agentTaskAuditDtoSchema` carried only
   `actorId`. The domain rows correctly store stable ids; the wire had no display fields.
2. The agent domain already had a cached `UserIdentityResolver`, and the registry used it for owners and the
   authority route used it for `actor`, but `AgentRouteDeps` did not carry it for the task routes, and review
   routes had no shared projection helper. Each surface therefore had only the id to render.
3. No shared contract shape or label rule existed for an agent actor, so resolution would otherwise be
   repeated per route with `requestedByName`-style parallel fields.

## Options

| Option | Cost / blast radius | Verdict |
|---|---|---|
| Client formats from `sessionStorage` / current-viewer name | No API change, but a second stale identity source and wrong for other people's approvals | Rejected |
| Add parallel `requestedByName` / `reviewedByName` fields per DTO | More wire surface and duplicated `displayName → email → id` logic in every route/client | Rejected |
| One shared actor schema + server projection helper, required on every agent route | One contract shape and two server helpers; all task/review payloads carry display fields | **Chosen** |

**Precedent:** the registry already projects an owner as `{ ownerUserId, owner: { displayName, email } }`
and uses the same `UserIdentityResolver`; the client `UserIdentity` component applies the same
display-name → email → id order. This is the Sentry/GitHub profile-cache pattern in
`kernel/auth/user-identity.ts`.

## Decision

- `@noname/contracts` owns `agentActorDtoSchema = { userId, displayName: string | null, email: string | null }`
  and `agentActorLabel(actor)` (`displayName → email → userId`). The authority DTO, review request, run review,
  reviewer queue and task audit `actor` all reuse it. The audit `actor` is additive/optional because draft DTOs
  and older audit producers carry the fact without a directory lookup.
- Server `domains/agent/actor-identity.ts` owns projection: `resolveAgentActor` for one id,
  `resolveAgentActors` for a page (one `resolveMany` per unique id set). It uses the existing cached resolver.
- Email is gated like the registry roster (`ADMIN_ROUTE_PERMISSIONS.access`): a viewer may always see their own
  email; other actors' emails are nulled without `scope:manage`/`auth:manage`. Display names stay visible.
  `viewerMaySeeActorEmail` is the one rule; all projection call sites pass the viewer.
- `AgentRouteDeps.identity` is required; `createAgentRoutes` forwards it to tasks, review and registry routes.
  Review routes project requesters; task routes enrich `createdBy`, `approvedBy` and `rejectedBy` for human
  actors when serialising (`wireTasks`). The reviewer queue resolves only requesters of rows that pass the
  viewer's review gate.
- Client uses `agentActorLabel` in the authority line, review-queue badge, run-workspace request line and
  run-history reviewer column (`task-columns.tsx`). The raw id remains only the last-resort label when the
  directory resolves neither a display name nor an email the viewer may see; `unresolvedAgentActor(userId)` is
  the single fallback shape. Those sentences are filled with `fillLabelTemplate` (one pass, function replacement)
  so an inserted name containing `{when}` or `$&` cannot be re-expanded.

## Verification

- Focused tests: 11 files / 150 passed (post-review). New/covered regressions:
  - server `review-routes.test.ts`: run review and queue return `requestedBy: { userId, displayName, email }`
    and call the resolver with `("org-1", "user-starter")`.
  - server `tasks-list.test.ts`: `approvedBy` keeps `actorId` and adds resolved `actor`; one `resolveMany` per
    page with duplicate ids deduped, `resolve` unused, non-human records left unprojected; own email visible
    and another actor's email hidden without roster access.
  - server `review-routes.test.ts`: requester display name/email with roster access; display name shown and
    email hidden without it.
  - client `agent-surfaces.test.tsx`: queue and run workspace assert `Rita Reviewer` / `Ada Admin` and not raw ids.
  - client `task-columns.test.ts`: reviewer column shows display name, email fallback, and raw id only when unprojected.
  - client `label-template.test.ts`: `$&` and a name containing `{when}` stay literal in one-pass templates.
  - contracts `agent.test.ts`: `agentActorLabel` precedence and contract fields.
- `pnpm -r typecheck` exit 0; `pnpm check:contracts` exit 0; `pnpm check` (2973 files) exit 0; broader
  agent/contracts/client slice re-run after final edits: 133 files passed / 5 skipped, 1163 tests passed /
  23 skipped (exit 0).
- Live walk (real API + DSH browser): run history shows `ZITADEL Admin · ...`, queue and run workspace show
  `Requested by ZITADEL Admin`; API payloads carry `displayName`/`email`; temporary fixtures were removed after.
  Evidence: [agent-actor-display-walk.txt](./evidence/agent-actor-display-walk.txt).

Out of scope / recorded residuals:

- Notification `requester` in `agent-review-notify.ts` resolves from the roster; if the requester is absent from
  the roster, `review-notify.ts` still falls back to the raw `requestedBy`. It is not one of the three admin
  surfaces and is recorded here as a follow-up.
- `agentApprovalRequest.decidedBy` and draft audit actor ids remain raw strings; neither is rendered on the three
  surfaces today. A future "decided by" / "applied by" render must use `agentActorLabel` with the same server
  projection instead of printing the id.
