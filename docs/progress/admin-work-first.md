# admin-work-first — work-first admin UX refactor

**State:** merged to local `main` at `3e187b8e`; owner-run testing pending
**Branch / verified code:** lane/L70-admin-work-first; feature head `e7356470` (merge of local main `f0642309` into verified `492a09be`; this ledger is a docs-only commit after it)
**Wave:** 1
**Owns:** admin dashboard, AI navigation, Draft reviews, Agents tabs and controls, agent policy/stop surfaces, related catalog/labels/spec/seed/tests; plus two upstream gate/privacy prerequisites in analytics error-issues
**Updated:** 2026-12-30T04:25:00Z

## Done

- Created fresh worktree `C:\Workspace\noname-lane-L70` from `origin/main` `962cd625`; reserved it as `L70-admin-work-first`; installed dependencies.
- Implemented feature on top of origin/main: Dashboard Start card with one landing-page job and no canned yoga prompt, authority/agent identity removed; AI nav `Create / Draft reviews / Agents / AI & LLM`; Draft reviews own menu; no Agents landing/badge review count; `Waiting on you` overview links; URL-backed Agents tabs `Agents | Run limits | Access | Run history`; Run history `awaiting_approval` finder with replace history writes; tenant/per-agent stop controls; typed Add agent (no Untyped/legacy); labels/specs/seeds/tests.
- Independent Standards + Spec reviews on `8b26ffee` (pre-rebase feature commit) and delta reviews on `d6986742` (pre-rebase fix commit) completed. Fixes: Access shared gate, error/loading states, pagination, per-tab permissions, owner-or-admin grant gating, session-unknown hint suppression, probe/error decoupling; Run limits policy-only; tenant stop registry refresh and unknown-state honesty; dead kill-switch pager/read/state removal; stop label sharing; shared AGENTS route paths in seed; dead launcher agent state removed; URL replace semantics; test failure-path coverage. Final Spec deltas PASS; final Standards findings (raw URL logging, missing probe tests, stale ledger) fixed.
- Upstream prerequisites fixed after rebasing/merging current main: `df75372e` counts malformed URL catches for the silent-catch gate; `2ce2a3f3` uses `countSwallowed` so raw userinfo/query never logs; `492a09be` adds probe-coupling tests. The rebased merge then took main's equivalent privacy-safe `countSwallowed` implementation for error-issues.
- Merged local `main` (`f0642309`, includes L162 observability) into the lane at `e7356470`; conflict in `error-issues.ts` resolved to main's privacy-safe version. Ran `bun install --frozen-lockfile` after the merge for L162 OpenTelemetry modules.
- Fast-forwarded local `main` to `3e187b8e` (feature + L162 + handed-off docs); primary checkout's unrelated uncommitted docs remain untouched. This ledger update is a final docs-only commit after it.

## Gates

| Gate | Command | Exit | Counts / evidence |
|---|---|---|---|
| typecheck | `bun run typecheck` | 0 | `.dsh/scratch/typecheck-9.log` (on `492a09be`) |
| lint | `bun run lint` | 0 | one pre-existing `DocumentHistoryPanel` warning |
| contracts | `bun run check:contracts` | 0 | 461 routes / 439 responders |
| format | `bun run format:check` | 0 | 3241 files formatted |
| full verify on feature head | `bun run verify` | 0 | **9573 pass / 163 skip / 0 fail**; 9736 tests / 1295 files; `.dsh/scratch/verify-final-4.log` (at `492a09be`) |
| build on feature head | `bun run build` | 0 | `.dsh/scratch/build-final.log` |
| build on integrated head | `bun run build` | 0 | client + server + browser-sdk; `.dsh/scratch/build-merged.log` (at `e7356470`) |
| full verify on integrated head | `bun run verify` | 1 | 9616 pass / 163 skip / 2 fail; both failures are L162 `http-tracing.test.ts` full-parallel flakes (0 spans/undefined attrs); the file passes isolated (`merged-fails-isolated.log`, exit 0). Earlier integrated run also hit unrelated parallel timeouts/flakes; no product diff touched tracing. |
| surface | `bun run check:surface` | 1 | pre-existing budgets (`transactions-in-adapters` 11/12, `ports-over-120-lines` 19/21), reproduced on primary main |

## Evidence / handoff

- **Live walk was explicitly waived by the owner; no live walk was run.** Owner tests after merge.
- **Structural seed change:** after merge the owner must run `bun run env reset --yes --owner lead --run 2026-12-26-admin-ux-rollout` from the primary checkout (or equivalent fresh migrate/reset + seed). A non-destructive re-seed alone will not rewrite the existing `admin_agents`/`admin_agents_policy` specs or inject the new tabs/routes.
- Final local main integration target: branch `e7356470` + this docs ledger; fast-forward local `main` (primary main was at `f0642309`; its unrelated uncommitted docs/AGENTS edits must remain untouched). Origin/main is behind local main by L162 commits; do not push unrelated L162 work without owner instruction.
- Residual risk: L162's `http-tracing.test.ts` is order/timing-sensitive in the full parallel suite; it passes isolated and is unrelated to this UI diff. The feature head `492a09be` passed the complete `verify` gate.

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

## Resume here

> Merged locally at `3e187b8e`; code verified at `492a09be` and combined build at `e7356470`. Release the L70 worktree reservation and hand the owner the reset/seed + test checklist. Do not run the live walk; do not push unrelated local L162 work without owner instruction.
