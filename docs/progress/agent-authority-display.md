# agent-authority-display — Create with AI actor name

**State:** merged
**Branch / SHA:** main @ dcbc7987
**Wave:** —
**Owns:** `packages/contracts/src/agent.ts`, `packages/server/src/domains/agent/http/{api.ts,routes/review.ts}`, `packages/client/src/admin/components/agents/agent-workspace-model.ts`, their tests, `docs/2026-12-25/AGENT-AUTHORITY-ACTOR-NAME.md`, `docs/2026-12-25/evidence/agent-authority-display-walk.txt`
**Updated:** 2026-12-25T12:12-05:00

## Done

- Root cause named: `/api/agents/authority` returned only `actor.userId`; `authorityLine` interpolated it, so the Create with AI card rendered the ZITADEL user id `404321864576401444` as "Running as". Prior slug fix (df3f43bd) never touched this path.
- Fix: DTO `actor: { userId, displayName: string | null, email: string | null }`; `/authority` resolves the actor through the required `UserIdentityResolver` (`orgId`, `actor.userId`); `authorityActorLabel` renders displayName, then email, then `userId` only when the directory resolved neither. Both dashboard card and composer share `authorityLine`.
- Tests updated/added: client authority line displayName, whitespace-name→email, unresolved→userId; server displayName+email projection, whitespace→email with `resolve("org-1","user-reviewer")` assertion, unresolved→null; launcher asserts human name and not raw id.
- Dual review completed: Standards — 4 low findings, all addressed (required identity dep, separate displayName/email fields, resolver-arg + trim tests, parent-failing cases named) or accepted (raw-id outage fallback documented); Spec — card/composer acceptance met, out-of-scope raw ids on other agent surfaces recorded as D-036 (originally D-032).
- Committed as `dcbc7987`.
- Docs: `docs/2026-12-25/AGENT-AUTHORITY-ACTOR-NAME.md`, evidence `docs/2026-12-25/evidence/agent-authority-display-walk.txt`.
- Live walk: `/admin` shows `Running as: ZITADEL Admin`; API returns `actor:{userId:"404321864576401444",displayName:"ZITADEL Admin"}`.

## In flight

- none — pushed with the docs follow-up; verify `HEAD == origin/main`.

## Next

1. Verify `git rev-parse HEAD` equals `git rev-parse origin/main` after the push.
2. If the admin stack is restarted, re-check `/admin` for `Running as: ZITADEL Admin` (the actor endpoint must return `displayName`/`email`).

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-25 | Where to get the actor's human label | (a) client sessionStorage display name — second stale source; (b) `actor.email` only; (c) server `UserIdentityResolver` reused from registry owners (Sentry/GitHub profile-cache precedent already in `kernel/auth/user-identity.ts`) | (c) `actor: { displayName, email }` (registry owner shape), client renders displayName → email → userId | Server owns identity, cached directory read already exists, consistent with registry owner labels, no name/email ambiguity in the DTO | Remove DTO fields + resolver wiring; client falls back to userId again |
| 2026-12-25 | Unresolved-identity fallback | (a) neutral label via a new launcher/composer label prop — needs republished admin-home layout; (b) raw `userId` | (b) documented degraded mode; tests pin it | Reported symptom is the resolved IdP id in normal operation; neutral copy is a product decision with a layout-republish dependency | Add the label prop + reseed admin-home layout |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| focused tests | `pnpm exec vitest run packages/contracts/src/agent.test.ts packages/client/src/admin/components/agents/agent-workspace-model.test.ts packages/client/src/admin/components/agents/agent-surfaces.test.tsx packages/client/src/core/actions/agent-workspace.test.ts packages/server/src/domains/agent/http/routes/review-routes.test.ts` | 0 | 5 files, 111 passed |
| typecheck (after review fixes) | `pnpm -r typecheck` | 0 | 20 of 21 projects (root excluded) |
| biome | `pnpm exec biome check <8 changed files>` | 0 | 8 files, no fixes |
| repo-wide biome | `pnpm check` | 1 | 2968 files checked; only failure is unrelated concurrent `packages/seeding/src/profiles/platform/keto-tuples.ts` formatting (not ours, left untouched) |
| contract check | `pnpm check:contracts` | 0 | routes 436, responders 413, validated 342 |
| broader slice | `pnpm exec vitest run packages/server/src/domains/agent packages/contracts/src packages/client/src/admin/components/agents packages/client/src/core/actions/agent-workspace.test.ts packages/client/src/admin/agent-review-surface.test.ts packages/client/src/auth/agents-pagination.test.ts` | 0 | 131 files passed / 5 skipped; 1152 tests passed / 23 skipped |

## Evidence

- Parent-failing cases: authority line `Ada Admin`, launcher `Running as: Ada Admin` and not `Running as: user-1`, server `actor.displayName`/`actor.email`. Fallback cases are guards.
- Live URL `http://yogastore.localhost:5173/admin`; snapshot text and API payload in `docs/2026-12-25/evidence/agent-authority-display-walk.txt` (re-checked after the email field: `Running as: ZITADEL Admin`).
- PNG capture refused by DSH ("window is covered and does not paint"); text evidence recorded instead.
- Note: `404321864576401444` is the ZITADEL **user** id (`sub`), not the org id; the reported symptom is the raw id on the actor line.
- Other agent surfaces still render raw `requestedBy`/`actorId` (review queue, run workspace, run-history reviewer): recorded as D-036 (originally D-032), out of this card's scope.

## Blockers

- none

## Resume here

> Shipped in `dcbc7987` (code+tests+evidence) with this ledger update on top, on `main`. Read `docs/2026-12-25/AGENT-AUTHORITY-ACTOR-NAME.md`. To re-verify: `pnpm exec vitest run packages/contracts/src/agent.test.ts packages/client/src/admin/components/agents/agent-workspace-model.test.ts packages/client/src/admin/components/agents/agent-surfaces.test.tsx packages/client/src/core/actions/agent-workspace.test.ts packages/server/src/domains/agent/http/routes/review-routes.test.ts`; live check `http://yogastore.localhost:5173/admin` (`Running as: ZITADEL Admin`). Stack is owned by a concurrent dev:stack run (ports 3300/5173/8787 healthy); do not start a second one without checking `.dsh/run/dev-stack.pid`.
