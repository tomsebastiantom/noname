# admin-work-first — work-first admin UX refactor

**State:** review fixes built; awaiting delta review and final gates
**Branch / SHA:** lane/L70-admin-work-first @ 8b26ffee (+ uncommitted review fixes)
**Wave:** 1
**Owns:** admin dashboard, AI navigation, Draft reviews, Agents tabs and controls, agent policy/stop surfaces, related catalog/labels/spec/seed/tests
**Updated:** 2026-12-30T02:45:00Z

## Done

- Created fresh worktree `C:\Workspace\noname-lane-L70` from `origin/main` `962cd625` and reserved it as `L70-admin-work-first`.
- Baseline: main == origin/main == `962cd625` at branch creation; primary checkout has unrelated uncommitted docs/AGENTS edits that this lane must not touch. Origin/main has since advanced; rebase before merging.
- Installed worktree dependencies: `bun install --frozen-lockfile` exit 0, 769 packages.
- Committed implementation baseline `8b26ffee`: Dashboard Start card, `Create / Draft reviews / Agents / AI & LLM` navigation, one global review count in the top bar, `Waiting on you` overview links, Agents URL tabs, Run limits policy-only view, Access tab, Run history `awaiting_approval` finder, tenant/per-agent stop controls, typed Add agent form, label/schema/seed/test updates.
- Independent Standards + Spec reviews pinned to `8b26ffee` completed. Findings and fixes:
  - P1 Access: added shared `AdminWriteScope`/session gate, registry error + retry, folder loading/error + retry, scope-aware route permission, and agent-picker pagination. Access now requires content-draft + scope/auth management; Run history requires content-draft — matching backing reads.
  - P1 Run history: waits for the ownership probe and surfaces probe errors instead of flashing/settling on a denial. Filter changes use history `replace`.
  - P1 Stop controls: tenant Stop all runs reloads the registry after the switch so row paused state is truthful; unknown/loading switch state no longer says Running. Per-row state uses server-derived `paused` and reloads the registry after a switch.
  - P2: filter URL replace; doc records composer preset removal and tab permission honesty; dead kill-switch pager/cursor/registry state and duplicate stop-load reads removed; stop labels shared via one row/tenant shape; typed label props refactored; removed dead `agentLaunch.agent` state; seed uses shared AGENTS_ROUTE_PATHS; tests use labels and cover access/read failure + probe loading/error.
- Typecheck exit 0; lint exit 0 with one pre-existing DocumentHistoryPanel warning; contract checks exit 0.
- Full exact `bun run test` at `8b26ffee`: 9514 pass / 163 skip / 1 fail (`AgentsAdmin` needed adding to the public structural-component allowlist); that allowlist fix is in the current uncommitted review fixes. A raw unscoped test run is not the repository gate.
- `check:surface` exit 1 on pre-existing budgets (`transactions-in-adapters` 11/12, `ports-over-120-lines` 19/21), reproduced on the primary main checkout.

## In flight

- Commit review fixes, delta review, final `bun run verify` + `bun run build`, rebase onto current origin/main, merge.

## Next

1. Commit the review fixes.
2. Delta review of the fix commit; exact `bun run test`/`bun run verify` and build.
3. Rebase onto current origin/main, merge and push; release worktree reservation and write the user test checklist.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-30 | Admin information architecture | (A) patch current cards, (B) work-first with admin setup secondary, (C) agent-fleet operations console | B | The admin's job is to build/import and review; agent registration is rare setup. Comparable platforms keep work, evaluation, approvals and administration distinct. | Revert the UI/seed commits |
| 2026-12-30 | Draft review destination | (A) keep Agents landing links/counts, (B) promote queue to its own AI nav item and keep one global top-bar actionable count | B | Removes `Needs review 0` from Agents and the duplicated Agents badge; top-bar count keeps the existing global affordance. | Revert nav/route seed and shell count wiring |
| 2026-12-30 | Action approvals | (A) full org-wide approval inbox now, (B) read-only run finder now plus decisions in the run | B | Approvals are grouped per run and require exact action/arguments; no org-wide approval-request list exists. Owner explicitly deferred the inbox. | Remove query filter/link; run detail unchanged |
| 2026-12-30 | Agents tabs | (A) one panel with all tabs, (B) URL-backed panels sharing an Agents wrapper | B | URL-backed tabs match Access; per-tab route permissions avoid widening Run limits. | Revert routes/panels |
| 2026-12-30 | Agent type in Add agent | (A) keep optional untyped default, (B) require a real catalogue type | B | Owner explicitly rejected legacy UI; server POST /registry now requires a type. | Restore optional field/label |
| 2026-12-30 | Tab permission honesty | (A) share agents rule for all tabs, (B) match each backing read | B | Access lists folders (scope/auth) and reads agents (content draft); Run history reads tasks (content draft); viewer only sees tabs they can use. | Revert permission rules |
| 2026-12-30 | URL filter writes | (A) push history, (B) replace | B | Admin URL-state decision: filters use replace, selection uses push. | Revert two setter options |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| dependencies | `bun install --frozen-lockfile` | 0 | 769 packages |
| typecheck | `bun run typecheck` | 0 | all packages |
| lint | `bun run lint` | 0 | 3170 files; 1 pre-existing warning |
| contracts | `bun run check:contracts` | 0 | 461 routes / 439 responders |
| surface | `bun run check:surface` | 1 | pre-existing baseline budgets, reproduced on main |
| full tests at 8b26ffee | `bun run test` | 1 | 9514 pass / 163 skip / 1 fail; allowlist fix now uncommitted |
| affected tests after fixes | client + seeding + registry batch | 0 | `.dsh/scratch/client-tests-7.log` |

## Evidence

- Test logs: `.dsh/scratch/client-tests-7.log`, `.dsh/scratch/full-test-exact-1.log`, `.dsh/scratch/lint-3.log`, `.dsh/scratch/typecheck-5.log`, `.dsh/scratch/contracts-3.log`.
- No live walk in this lane or after merge, per owner instruction.
- Structural seed change means the owner must run `bun run env reset --yes` (or a fresh migrate/re-seed) after merge before testing; non-destructive re-seed alone will not rewrite the existing panels.

## Blockers

- none (live walk explicitly waived by owner; reset/seed required for the owner's test).

## Resume here

> Branch `lane/L70-admin-work-first`. Current HEAD `8b26ffee`; uncommitted fixes cover both review reports. Commit, run delta review, `bun run verify`, `bun run build`, rebase onto current `origin/main`, merge to main, then give the owner reset/seed + test checklist. Do not run the live walk.
