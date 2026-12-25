# Agent authority actor name

**Date:** 2026-12-25
**Status:** implemented
**Surface:** admin dashboard **Create with AI** card and `/admin/agents/create` composer

## Problem

The Create with AI card's authority line rendered the acting person as a raw ZITADEL identifier:

`Running as: 404321864576401444 · can read + propose drafts · can apply Layout, Content · cannot publish`

The identifier was `actor.userId` (the ZITADEL user id from the verified JWT `sub`), not the org id. It is the same
class of leak as the 2026-12-24 agent-slug fix ([AGENT-SLUG-SCOPING-AND-DISPLAY](../2026-12-24/AGENT-SLUG-SCOPING-AND-DISPLAY.md)),
but a different path: that fix removed the org prefix from agent slugs; this one was the authority line's actor.

## Root cause

1. `GET /api/agents/authority` returned only `actor: { userId }`. The DTO had no human label because the route
   did not consult the identity directory.
2. `authorityLine` in `agent-workspace-model.ts` interpolated `authority.actor.userId` directly. The registry
   owner display already used `UserIdentityResolver`, so the directory was available in the agent domain; it
   simply was not wired into the review routes or the authority response.

## Options

| Option | Cost / blast radius | Verdict |
|---|---|---|
| Format the client-side session display name (`sessionStorage`) | No API change, but creates a second identity source that can be stale after a profile rename and is missing on other login flows | Rejected — two sources of truth |
| Return `actor.email` and render it | Small contract change, but people are named by display name; email is only a fallback | Partly adopted as fallback |
| Resolve `displayName` server-side with the existing `UserIdentityResolver` and carry it on `actor` | One contract field; reuses the cached directory lookup already used for registry owners; server owns the label | **Chosen** |

**Precedent:** the admin registry already resolves owners through the same `UserIdentityResolver` and exposes
`owner: { displayName, email }` to the UI (`registry.ts`); the client `UserIdentity` component uses the same
`displayName → email → raw id (tooltip only)` order. This is the Sentry/GitHub profile-cache pattern already
implemented in `kernel/auth/user-identity.ts`, not a new identity seam.

## Decision

- `agentAuthoritySummaryDtoSchema.actor` now carries `displayName: string | null` and `email: string | null`
  (matching the registry owner projection; the two stay separate so a consumer can tell a name from an email).
- `registerAgentReviewRoutes` takes the domain's `UserIdentityResolver` (`identity`, passed from
  `createAgentRoutes`, required in the route deps so a miswired caller cannot silently regress to raw ids).
  `/authority` resolves the authenticated user (`orgId`, `actor.userId`) and returns trimmed
  `displayName` and `email`; the resolver already fails closed to `null` on an IdP outage.
- `authorityLine` uses `authorityActorLabel(authority)`: resolved display name, then email, then `userId` only
  when the directory resolved neither. Both the dashboard card and the composer share this formatter, so both
  are fixed by the same change.
- Accepted degraded mode: when the directory cannot resolve the acting user (IdP outage, deleted user), the
  line falls back to the raw `userId` rather than inventing a name. A neutral label would need a new
  launcher/composer label prop and a republished admin-home layout; that is a product-copy decision, not needed
  for the reported symptom. The fallback is pinned by tests.

Out-of-scope finding (recorded as `D-036`, originally `D-032`, in `docs/progress/discoveries.md`): other agent surfaces still render
raw `requestedBy` / `record.actorId` ids (review queue, run workspace, run-history reviewer column). They are
separate DTO projections and are not part of the Create with AI card.

## Verification

- Focused tests: `packages/contracts/src/agent.test.ts`, client `agent-workspace-model`, `agent-surfaces`,
  `core/actions/agent-workspace`, server `review-routes` — 111 passed, exit 0.
- Broader slice (agent, contracts, client agent tests): 131 files passed / 5 skipped; 1152 tests passed /
  23 skipped, exit 0.
- `pnpm -r typecheck` exit 0; Biome check clean on the 8 changed files.
- Parent-failing cases: the authority-line test expecting `Ada Admin`, the launcher test expecting
  `Running as: Ada Admin` and not `Running as: user-1`, and the server test expecting
  `actor.displayName`/`actor.email` all fail on the parent (parent has no such fields and renders `userId`).
  The null/whitespace fallback cases are guards for the degraded mode.
- Live walk: `/admin` shows `Running as: ZITADEL Admin`; API returns
  `actor: { userId: "404321864576401444", displayName: "ZITADEL Admin", email: "admin@zitadel.localhost" }`.
  Evidence:
  [agent-authority-display-walk.txt](./evidence/agent-authority-display-walk.txt).
