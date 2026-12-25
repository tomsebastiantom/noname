# agent-actor-display — D-036 actor identities on agent review surfaces

**State:** merged
**Branch / SHA:** main @ e3cf4e11
**Wave:** —
**Owns:** `packages/contracts/src/agent.ts`, `packages/server/src/domains/agent/actor-identity.ts`, `packages/server/src/domains/agent/http/{api.ts,routes/{deps,review,tasks}.ts}`, `packages/client/src/admin/components/agents/{AgentReviewQueue.tsx,AgentRunWorkspace.tsx,task-columns.tsx,agent-workspace-model.ts}`, their tests, `docs/2026-12-25/AGENT-ACTOR-IDENTITY-PROJECTION.md`, `docs/2026-12-25/evidence/agent-actor-display-walk.txt`
**Updated:** 2026-12-25T15:00-05:00

## Done

- Root cause: review/queue/run-review DTOs carried only raw `requestedBy` strings; task audit carried only `actorId`; `AgentRouteDeps` had no identity resolver for task routes and there was no shared actor shape/label.
- Shared contract `agentActorDtoSchema` + `agentActorLabel`; authority, review request, run review, reviewer queue and task audit `actor` reuse it.
- Server `actor-identity.ts` projects with the existing `UserIdentityResolver` (`resolveAgentActor` / one `resolveMany` per page), with the registry's roster email gate (`scope:manage`/`auth:manage`; own email always visible). `AgentRouteDeps.identity` required and wired; review routes enrich requesters (queue resolves only visible rows); task routes enrich human audit actors in `wireTasks`.
- Client renders `agentActorLabel` through one-pass `fillLabelTemplate` (also used by the workflow label helper): review queue badge, run workspace request line, run-history reviewer column (plus the prior authority line).
- Live walk after the email gate: all three surfaces show `ZITADEL Admin`; API payloads carry `displayName`/`email`; temporary fixtures were deleted and the lists verified empty afterward.
- Review round resolved: Standards P1 (roster email gate) + P3 batching/fallback consistency; Spec count/ID docs; conditional acceptance and unnamed-actor fallbacks tested; label interpolation single-pass.
- Tests: focused 11 files / 150 passed (contracts agent, client label-template/workspace/surfaces/task-columns/actions, server review/tasks-list/tasks-reject/tasks-create/tool-approvals).
- Committed as `e3cf4e11`; D-036 closed in `discoveries.md`.

## In flight

- none — pushed with the docs follow-up; verify `HEAD == origin/main`.

## Next

1. Verify `git rev-parse HEAD` equals `git rev-parse origin/main` after the push.
2. If a stack restart is needed, re-walk the three surfaces (fixtures require the platform LLM credential or temporary DB rows).

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-25 | How to project human actors on three review surfaces | (a) client session name — stale/wrong for other people; (b) per-DTO `requestedByName`/`reviewedByName` fields — duplicated label logic and more wire fields; (c) shared `agentActorDtoSchema` + server `resolveAgentActor(s)` reusing `UserIdentityResolver` (registry owner / Sentry profile-cache precedent) | (c), with required `AgentRouteDeps.identity` | One shape and one label rule everywhere; batched lookup per page; no client-side identity guessing | Revert contract fields to strings and remove projection calls; UI falls back to raw ids |
| 2026-12-25 | Task audit actor projection | (a) change `actorId` to an object — broad wire break; (b) add optional `actor` next to the stable `actorId` | (b) | Keeps audit evidence stable; optional field preserves draft/older producers; registry already separates `ownerUserId` from resolved owner | Drop `actor` field and `wireAudit` enrichment |
| 2026-12-25 | Email visibility on projected actors | (a) expose directory emails to every run reader; (b) hide all emails; (c) match the registry roster gate (`ADMIN_ROUTE_PERMISSIONS.access`), own email always visible | (c) | Same rule as agent registry owner projection and team roster; display names still visible; no new email leak to content writers | Remove `viewerMaySeeActorEmail` gate and return raw emails |
| 2026-12-25 | Sentence interpolation | (a) `String.replace` per placeholder (interpreted `$&` and re-scanned names); (b) one-pass regex with function replacement | (b) `fillLabelTemplate`, shared with `fillWorkflowLabel` | Values are data; a name containing `{when}` or `$&` stays literal | Inline the old replaces |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| focused D-036 | `pnpm exec vitest run` (11 files: contracts agent, client label-template/workspace/surfaces/task-columns/actions, server review/tasks-list/tasks-reject/tasks-create/tool-approvals) | 0 | 11 files, 150 passed |
| typecheck | `pnpm -r typecheck` | 0 | 20 of 21 projects |
| contracts | `pnpm check:contracts` | 0 | routes 436, responders 413, validated 342 |
| biome | `pnpm exec biome check --write <changed files>` | 0 | 24 files, fixes applied |
| broader slice (post-edit) | `pnpm exec vitest run packages/server/src/domains/agent packages/contracts/src packages/client/src/admin/components/agents packages/client/src/core/actions/agent-workspace.test.ts packages/client/src/admin/agent-review-surface.test.ts packages/client/src/auth/agents-pagination.test.ts packages/client/src/lib/label-template.test.ts` | 0 | 133 files passed / 5 skipped; 1163 tests passed / 23 skipped |
| repo biome | `pnpm check` | 0 | 2973 files, no fixes |
| workflow tests | `pnpm exec vitest run packages/client/src/admin/components/workflows` | 0 | 7 files, 47 passed |

## Evidence

- Live walk: `docs/2026-12-25/evidence/agent-actor-display-walk.txt` (URLs, snapshot text, API payloads, fixture cleanup proof).
- Parent-failing cases: server `review-routes` run-review/queue actor assertion, `tasks-list` approvedBy actor assertion, client queue/run-workspace `Ada Admin`/`Rita Reviewer` assertions, `task-columns` display-name assertion. Unresolved/email-gate fallback cases are guards.

## Blockers

- Platform LLM credential is absent in the dev stack (`No active platform credential is available`), so new LLM runs could not be created for the live walk; temporary DB fixtures were used instead and cleaned up. Does not affect the fix.

## Resume here

> Shipped in `e3cf4e11` with this ledger update on top, on `main`. Read `docs/2026-12-25/AGENT-ACTOR-IDENTITY-PROJECTION.md`. To re-verify: focused test command in Gates; live `http://yogastore.localhost:5173/admin/settings/agents`, `/admin/settings/agents/review`, `/admin/agents/runs/<runId>` (all should show `ZITADEL Admin` when signed in as the demo admin). The dev stack started for the walk is running on 3300/5173/8787; do not start a second `dev:stack` without checking `.dsh/run/dev-stack.pid`.
