# agent-actor-strict — remove legacy actor fields and make actor display strict

**State:** merged (live verification delegated to owner)
**Branch / SHA:** main @ 0fcf8e1c
**Wave:** —
**Owns:** `packages/contracts/src/agent.ts`, `packages/server/src/domains/agent/{actor-identity,wire-actors,wire-drafts}.ts`, agent HTTP routes `{api,drafts,kill-switches,review,tasks}.ts`, `packages/server/src/composition/agent-review-notify.ts`, `packages/server/src/domains/agent/review-notify.ts`, agent label/UI files, `packages/catalog/src/admin-components.ts`, `packages/layout-defaults/src/labels.ts`, tests and the two dated docs
**Updated:** 2026-12-25T16:45-05:00

## Done

- Label is strict: `agentActorLabel(actor, unknownActorLabel)` returns displayName → email → neutral copy, never `userId`. Every agent UI surface passes layout copy (`unknownUserLabel`, default `"Unknown user"`), including authority line, reviewer queue, run workspace, reviewer column and kill-switch table.
- Legacy/backward-compat actor fields removed from the wire: `agentTaskAuditDtoSchema` is now `{ actorType, actor, at }` (required actor; no `actorId`, no `onBehalfOf`, no optional actor). Draft/task audit records are projected in `wire-actors.ts` / `wire-drafts.ts`; draft routes and review batch-apply return projected audit actors.
- `agentApprovalItemDtoSchema.decidedBy` and `agentKillSwitchDtoSchema.updatedBy` are now `agentActorDtoSchema | null`; task/kill-switch routes project them with the shared resolver and viewer gate. `AgentRouteDeps.identity` is required; draft and kill-switch routes now receive it.
- Notification `requester` is resolved through `agentActorLabel`; missing roster entry renders `"A reviewer"` instead of the raw `requestedBy` id.
- All agent label types + catalog props + layout-default labels gained `unknownUserLabel`; `ownerUnknownLabel` renamed to `unknownUserLabel` for one name. Published admin panels need a re-seed to receive the new prop.
- Tests updated/added: strict label neutral fallbacks, legacy audit shape rejection, draft audit projection, approval decidedBy projection, kill-switch updatedBy projection, notification neutral requester, plus prior roster email-gate projections.
- Gates: focused 18 files / 209 passed; layout+catalog 9 files / 35 passed; broader slice 143 files passed / 5 skipped, 1207 tests passed / 23 skipped; seeding admin-registry 10 tests passed; `pnpm -r typecheck` 0; `pnpm check:contracts` 0; `pnpm check` (2977 files) 0.
- Admin panels re-seeded: `pnpm seed:admin-registry` published panels=31 / routes=42 (revision 2) with the new `unknownUserLabel` props in platform org `404317833112059940`.
- Live stack is owned by the owner (they said they will run `dev:stack`); I will not start it. At last check ports 3300/5173/8787 were down. Live walk pending when their stack is back.
- Live verification is delegated to the owner: exact checks and expected results are in
  `docs/2026-12-25/LIVE-VERIFY-AGENT-ACTORS.md` (combined with the authority-line and review surfaces).
- Committed as `0fcf8e1c`; push pending.

## In flight

- none — committed to main for the owner's combined live verification.

## Next

1. Owner runs the combined live verification using `docs/2026-12-25/LIVE-VERIFY-AGENT-ACTORS.md` after starting their own `dev:stack`.
2. If the walk finds a gap, fix it on the same shared projection path and re-seed/re-walk.
3. Otherwise, record the live-walk evidence in a dated evidence file and keep this ledger's commit SHA current.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-25 | Legacy actor fields | (a) keep optional `actor` + `actorId`/`onBehalfOf` for older producers; (b) remove all legacy/compat actor fields and project every audit on the wire | (b) | Pre-production; one correct actor shape, no duplicate raw ids, no optional fallback | Revert contract audit schema and wire helpers |
| 2026-12-25 | Label fallback | (a) keep raw id last resort; (b) neutral layout copy | (b) `unknownUserLabel` (`"Unknown user"`); server notification uses `"A reviewer"` | No raw actor id in UI/notification text; layout owns copy | Revert helper signature and label props |
| 2026-12-25 | Audit projection | (a) server internal DTO keeps ids, wire maps; (b) change storage records | (a) | Storage/authorization needs stable ids; wire is display-ready; internal worker/audit logic untouched | Remove wire mapping, expose internal records |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| focused | `pnpm exec vitest run` (18 files: contracts, label-template, client agent surfaces/policy/registry/actions, server review/tasks/drafts/approvals/notify/kill-switch) | 0 | 18 files, 209 passed |
| layout+catalog | `pnpm exec vitest run packages/layout-defaults packages/catalog` | 0 | 9 files, 35 passed |
| typecheck | `pnpm -r typecheck` | 0 | 20 of 21 projects |
| contracts | `pnpm check:contracts` | 0 | routes 437, responders 414, validated 343; wire-named 0 |
| biome | `pnpm check` | 0 | 2977 files |
| admin seed | `pnpm seed:admin-registry` | 0 | panels created 31 / published 31; routes created 42 / published 42 |
| broader slice | `pnpm exec vitest run packages/server/src/domains/agent packages/contracts/src packages/client/src/admin/components/agents packages/client/src/core/actions/agent-workspace.test.ts packages/client/src/admin/agent-review-surface.test.ts packages/client/src/auth/agents-pagination.test.ts packages/client/src/lib/label-template.test.ts packages/server/src/composition/agent-review-notify.test.ts packages/layout-defaults packages/catalog` | 0 | 143 files passed / 5 skipped; 1207 tests passed / 23 skipped |
| admin seed tests | `pnpm exec vitest run packages/seeding/src/profiles/platform/admin-registry-seed.test.ts` | 0 | 10 passed |

## Evidence

- Combined live-verification checklist: `docs/2026-12-25/LIVE-VERIFY-AGENT-ACTORS.md` (exact URLs, expected text/API payloads, fixture + cleanup steps).
- Prior D-036 walk (before strict pass): `docs/2026-12-25/evidence/agent-actor-display-walk.txt`.
- Parent-failing cases: contracts legacy audit rejection; client neutral-label assertions; server audit/projection assertions; notification neutral requester; draft/kill-switch/approval actor assertions.

## Blockers

- Live walk is pending the owner's dev stack; owner explicitly owns `dev:stack` and asked the agent not to start it.

## Resume here

> Strict actor pass committed as `0fcf8e1c` on `main` (docs follow-up on top). Read `docs/2026-12-25/LIVE-VERIFY-AGENT-ACTORS.md` for the owner's combined live verification. Do NOT start `dev:stack`; the owner runs it.
