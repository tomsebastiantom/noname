# admin-work-first — work-first admin UX refactor

**State:** code verified; ready to merge
**Branch / code SHA:** lane/L70-admin-work-first @ 492a09be (this ledger is a docs-only commit immediately after it)
**Wave:** 1
**Owns:** admin dashboard, AI navigation, Draft reviews, Agents tabs and controls, agent policy/stop surfaces, related catalog/labels/spec/seed/tests; plus two upstream gate/privacy prerequisites in analytics error-issues
**Updated:** 2026-12-30T04:05:00Z

## Done

- Created fresh worktree `C:\Workspace\noname-lane-L70` from `origin/main` `962cd625` and reserved it as `L70-admin-work-first`; installed dependencies (`bun install --frozen-lockfile`, exit 0). Primary checkout has unrelated uncommitted docs/AGENTS edits that this lane must not touch.
- Rebased onto `origin/main` `70d7e9fa` (includes L161 observability and other merged work); resolved one navigation-seed count conflict (26 sidebar + 2 profile = 28).
- Implemented baseline `dca7c250`: Dashboard Start card (one landing-page job, no authority/agent identity/review shortcuts, no yoga preset), AI nav `Create / Draft reviews / Agents / AI & LLM`, one global review count in the top bar and no Agents badge/landing count, `Waiting on you` overview links, URL-backed Agents tabs `Agents | Run limits | Access | Run history`, Run history `awaiting_approval` finder, tenant/per-agent stop controls, typed Add agent form, label/schema/seed/test updates.
- Review-fix commits `c57d207a` and `de54ca1f`: Access is a shared-gated, paginated, error-aware picker with access-aware route rule; grant requires selected agent owner or organization-admin auth; Run limits policy-only; Run history waits for and surfaces ownership probe, uses history replace, and does not treat registry errors as probe failures; stop controls reload registry after tenant stop and never claim Running while state is unknown; dead kill-switch pager/cursor/registry reads, duplicate stop load, duplicate stop labels, and unused launcher agent state removed; composer preset and tab-permission decisions recorded.
- Upstream prerequisites fixed after rebasing onto current main: `df75372e` counts both malformed-URL catches for the silent-catch gate; `2ce2a3f3` uses `countSwallowed` so malformed userinfo/query URLs never reach logs; `492a09be` adds probe-decoupling/error-recovery tests.
- Independent reviews: Standards + Spec on `8b26ffee` (pre-rebase equivalent `dca7c250`), delta Standards + Spec on `d6986742` (pre-rebase equivalent `c57d207a`), and final Spec PASS on `de54ca1f`. Final Standards follow-ups found the raw-URL log privacy issue and missing probe tests; both are fixed in `2ce2a3f3` and `492a09be`. No further reviewer pass claimed after those last two commits; their tests and full verify pass.

## Gates (final code head 492a09be)

| Gate | Command | Exit | Counts / evidence |
|---|---|---|---|
| typecheck | `bun run typecheck` | 0 | `.dsh/scratch/typecheck-9.log` |
| lint | `bun run lint` | 0 | one pre-existing `DocumentHistoryPanel` warning |
| contracts | `bun run check:contracts` | 0 | 461 routes / 439 responders |
| format | `bun run format:check` | 0 | 3241 files formatted |
| full verify | `bun run verify` | 0 | 9573 pass / 163 skip / 0 fail; 9736 tests across 1295 files; `.dsh/scratch/verify-final-4.log` |
| build | `bun run build` | 0 | client + server + browser-sdk; `.dsh/scratch/build-final.log` |
| surface | `bun run check:surface` | 1 | pre-existing budgets (`transactions-in-adapters` 11/12, `ports-over-120-lines` 19/21), reproduced on primary main |

A prior full verify (`verify-final-3.log`) exceeded the 30s/60s guard timeouts while three lanes were active; the two guards passed in isolation in 7s (`guards-isolated.log`), and the rerun above is green.

## Decisions

| Date | Decision | Choice / why |
|---|---|---|
| 2026-12-30 | Admin IA | Work-first, admin secondary; agents are workers, runs are jobs, review is a human draft queue; no agent-fleet dashboard |
| 2026-12-30 | Review destination | Own Draft reviews menu; one top-bar count remains; Agents landing/badge link removed |
| 2026-12-30 | Action approvals | No org-wide inbox (owner-deferred); decisions stay in the run; run-history waiting filter is a read-only finder |
| 2026-12-30 | Agents tabs | URL-backed tabs matching Access; each tab has its own route permission matching its reads |
| 2026-12-30 | Agent type in Add agent | Required catalogue type; no Untyped (legacy) option in UI or new registrations |
| 2026-12-30 | Tab permission honesty | Access = content draft + scope/auth management; Run history = content draft; Agents = content draft |
| 2026-12-30 | URL filter writes | `replace` (admin URL-state decision), not push |
| 2026-12-30 | Grant authority | Selected agent owner or organization-admin auth, matching server `requireOwnedAgent`; hint hidden while session unknown |
| 2026-12-30 | Stop controls | Tenant stop in Agents header; per-agent controls on rows; state from server-derived `paused`, unknown never shown as Running; registry reloads after switch |

## Evidence / handoff

- Full verified code head: `492a09be`. This progress update is the final docs-only handoff commit.
- **Live walk was explicitly waived by the owner; no live walk was run.** The owner will test after merge.
- **Structural seed change:** after merge the owner must run `bun run env reset --yes --owner lead --run 2026-12-26-admin-ux-rollout` from the primary checkout (or an equivalent fresh migrate/reset + seed). A non-destructive re-seed alone will not rewrite existing `admin_agents` / `admin_agents_policy` specs or inject the new tab/route pieces.
- Merge target: rebase/merge onto current `origin/main`; no post-merge live walk. Release `L70-admin-work-first` worktree reservation after merge.
- Owner test checklist is delivered in the final response.

## Resume here

> Code verified at `492a09be`; ledger docs commit follows. Fetch origin; if origin/main still equals `70d7e9fa` merge the branch (otherwise rebase and rerun gates). Push main, release the L70 worktree reservation, and give the owner the reset/seed + test checklist. Do not run the live walk.
