# Agent actor identity projection (D-036, originally recorded as D-032)

**Date:** 2026-12-25
**Status:** implemented (strict actor pass)
**Surfaces:** Create with AI authority line, reviewer queue, run workspace, run-history reviewer column,
kill-switch table, approval/item and draft/task audit payloads, review-request notification

## Problem

Agent surfaces printed raw ZITADEL ids as people:

- Reviewer queue and run workspace rendered `requestedBy` ids in "Requested by {actor}".
- Run-history reviewer column rendered `approvedBy.actorId` / `rejectedBy.actorId`.
- Create with AI authority line rendered `actor.userId`.
- Kill-switch table rendered `updatedBy`.
- The notification requester fell back to the raw id when the roster had no row.
- Approval `decidedBy` and draft/task audit records carried raw actor ids; the task audit
  `actor` projection was optional "for older producers" and kept `actorId`/`onBehalfOf` beside it.

Pre-production policy: no backward-compatibility or legacy actor fields retained, even when they
are not currently rendered. All actor fields on the wire are one display-ready shape; every surface
uses one label rule and neutral copy instead of an id.

## Root cause

1. Actor fields were split across several shapes: raw `string` ids (`requestedBy`, `updatedBy`,
   `decidedBy`, audit `actorId`), a half-projected task audit (`actor` optional), and the actor
   object only on the authority DTO. There was no single contract shape or server projection point.
2. The agent domain already had a cached `UserIdentityResolver`, but `AgentRouteDeps` only carried it
   for some routes (not drafts or kill switches), and task/draft audit records were passed through as
   internal rows instead of being projected before the wire.
3. The client label helper fell back to `userId`, so an unresolved/non-human actor still printed a
   raw id. Label copy is layout-owned, so a neutral fallback had to be a shared `unknownUserLabel`
   prop on every agent surface and seeded into the admin panels.

## Options

| Option | Cost / blast radius | Verdict |
|---|---|---|
| Client formats from `sessionStorage` or shows the id | Second identity source; wrong for other people; raw-id leak when lookup fails | Rejected |
| Add parallel display fields per DTO | More wire surface and duplicated label logic; legacy id fields would remain | Rejected |
| One actor object everywhere + required server projection + neutral label copy | One contract shape, one server projection, no raw actor id on the wire or in UI | **Chosen** |

**Precedent:** the registry already projects an owner through `UserIdentityResolver` and the admin
`UserIdentity` component applies display name → email → neutral copy. This reuses the Sentry/GitHub
profile-cache pattern in `kernel/auth/user-identity.ts` and removes the old id fallback.

## Decision

- `@noname/contracts` owns `agentActorDtoSchema = { userId, displayName, email }`, `agentActorLabel(actor, unknownActorLabel)`
  (`displayName → email → neutral copy`, never `userId`), and `unresolvedAgentActor(userId)`.
- Every actor field on the wire is `agentActorDtoSchema`: authority `actor`, review request / run review /
  reviewer queue `requestedBy`, kill-switch `updatedBy`, approval item `decidedBy`, and task/draft audit `actor`.
- `agentTaskAuditDtoSchema` is now `{ actorType, actor, at }`: the legacy `actorId`, `onBehalfOf`, and optional
  `actor` compatibility fields are removed. The internal storage row still keeps the stable acting id for
  authorization/audit, but the wire always carries the projected actor.
- Server `domains/agent/actor-identity.ts` owns resolution (`resolveAgentActor`, `resolveAgentActors`) and the
  roster email gate (`viewerMaySeeActorEmail`: own email always visible; others' email only with
  `scope:manage`/`auth:manage`). `wire-actors.ts` and `wire-drafts.ts` project audit records and approval items.
- `AgentRouteDeps.identity` is required and wired into task, review, draft, registry and kill-switch routes.
  Task, draft, approval and kill-switch responses project every human actor in one batch per page.
- Client surfaces use `agentActorLabel` with the layout-owned `unknownUserLabel` (`"Unknown user"`):
  authority line, reviewer queue, run workspace, run-history reviewer column and kill-switch table. The
  label is required on the catalog/layout props for the relevant agent panels; admin panels must be
  re-seeded so published layouts carry the new prop.
- Notification `requester` uses the roster-resolved actor through `agentActorLabel` with neutral
  `"A reviewer"` copy; the raw `requestedBy` id never reaches notification text.
- Sentence placeholders use one-pass `fillLabelTemplate` (function replacement), shared with the workflow
  label helper, so inserted names containing `{when}` or `$&` are not re-expanded.

Stable keys that are not display actors remain: `registeredAgentDtoSchema.ownerUserId` (ownership key),
`registeredAgentDtoSchema.zitadelAgentUserId` (IdP machine account) and internal `TaskAuditRecord.actorId`
(storage/audit). None is rendered by a tenant UI.

## Verification

- Contract tests cover the actor label precedence, the removed legacy id-only audit shape, and the
  actor-shaped kill-switch/approval fields.
- Server tests cover: authority/queue/run-review projection; task audit projection with one batched lookup,
  dedupe, non-human actors left unresolved and email-gated; draft audit projection; approval `decidedBy`
  projection; kill-switch `updatedBy` projection; notification neutral requester copy.
- Client tests cover: authority line, queue, run workspace, reviewer column and label-template edge cases;
  neutral copy replaces the raw id when no name/visible email resolves.
- Gates: focused 18 files / 209 passed; layout+catalog 9 files / 35 passed; `pnpm -r typecheck` exit 0;
  `pnpm check:contracts` exit 0; `pnpm check` (2977 files) exit 0; broader agent/contracts/client slice
  re-run after final edits (see progress ledger).
- Live walk after re-seeding admin panels: see [agent-actor-display-walk.txt](./evidence/agent-actor-display-walk.txt)
  (run history, review queue and run workspace show `ZITADEL Admin`; API payloads carry actor display fields;
  temporary fixtures removed after the walk).
