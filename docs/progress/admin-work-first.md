# admin-work-first — work-first admin UX refactor

**State:** built; pre-review gates running
**Branch / SHA:** lane/L70-admin-work-first @ 962cd6255a23fa270bbc8bfe5bf623024324404a
**Wave:** 1
**Owns:** admin dashboard, AI navigation, Draft reviews, Agents tabs and controls, agent policy/stop surfaces, related catalog/labels/spec/seed/tests
**Updated:** 2026-12-30T02:20:00Z

## Done

- Created fresh worktree `C:\Workspace\noname-lane-L70` from `origin/main` `962cd625` and reserved it as `L70-admin-work-first`.
- Baseline: main == origin/main == `962cd625`; primary checkout has unrelated uncommitted docs/AGENTS edits that this lane must not touch.
- Installed worktree dependencies: `bun install --frozen-lockfile` exit 0, 769 packages.
- Implemented Dashboard Start card, `Create / Draft reviews / Agents / AI & LLM` navigation, the one-global-count top bar, and the `Waiting on you` overview links.
- Implemented the Agents URL-backed tabs, Run limits policy-only view, Access tab, Run history with `awaiting_approval` finder, tenant/per-agent stop controls, and typed Add agent form.
- Reviewed + updated affected client/seeding/registry tests; new component tests cover tabs, stop controls, run-history filter and folder access.
- Fixed a per-agent stop truthfulness issue: row state uses server-derived `paused` and reloads the registry after a switch, so a multi-page switch list cannot show a stale "running" state.
- Typecheck exit 0; lint exit 0 with one pre-existing `DocumentHistoryPanel` warning; contract checks exit 0.
- `check:surface` exit 1 on pre-existing budgets (`transactions-in-adapters` 11/12, `ports-over-120-lines` 19/21), reproduced on the primary main checkout.

## In flight

- Independent Standards/Spec reviews and the exact full-suite `bun run test` gate remain.

## Next

1. Commit the implementation baseline; run independent Standards + Spec (and DDD for the server/domain/route change) reviews.
2. Run exact `bun run test` (not the raw unscoped runner), fix findings at root cause.
3. Amend? No — review the current SHA and add a separate fix commit if needed; then full `bun run verify`/build on the final head and merge.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-30 | Admin information architecture | (A) patch current cards, (B) work-first with admin setup secondary, (C) agent-fleet operations console | B | The admin's job is to build/import and review; agent registration is rare setup. Comparable platforms keep work, evaluation, approvals and administration distinct. | Revert the one UI/seed commit |
| 2026-12-30 | Draft review destination | (A) keep Agents landing links/counts, (B) promote queue to its own AI nav item and keep one global top-bar actionable count | B | Removes `Needs review 0` from Agents and the duplicated Agents badge; the top-bar count keeps the existing global affordance. | Revert nav/route seed and shell count wiring |
| 2026-12-30 | Action approvals | (A) full org-wide approval inbox now, (B) read-only run finder now plus keep decisions in the run | B | Approvals are grouped per run and require exact action/arguments; no org-wide approval-request list exists. A run-history filter using the existing status-filtered task read avoids new backend behavior. The owner explicitly deferred the inbox. | Remove query filter/link; run detail is unchanged |
| 2026-12-30 | Agents tabs | (A) one panel with all tabs, (B) URL-backed panels sharing an Agents wrapper | B | URL-backed tabs match Access; per-tab route permissions avoid widening Run limits to editors. | Revert routes/panels |
| 2026-12-30 | Agent type in Add agent | (A) keep optional untyped default, (B) require a real catalogue type and remove the legacy label from new-agent creation | B | The owner explicitly rejected legacy UI. New registrations must choose a type. | Restore optional field/label |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| typecheck | `bun run typecheck` | 0 | all packages |
| lint | `bun run lint` | 0 | 3170 files; 1 pre-existing warning |
| contracts | `bun run check:contracts` | 0 | 461 routes / 439 responders |
| surface | `bun run check:surface` | 1 | pre-existing baseline budgets, reproduced on main |
| affected tests | agent/seeding/registry batches | 0 | see `.dsh/scratch/*tests-4.log` |

## Evidence

- Baseline code and tests inspected; current app screenshots/docs read for the analysis round.
- Test logs: `.dsh/scratch/client-tests-4.log`, `.dsh/scratch/seeding-tests-4.log`, `.dsh/scratch/lint-2.log`, `.dsh/scratch/typecheck-3.log`.
- Exact full-suite run is owed; a raw unscoped `bun test` was stopped/rejected because it was not the repository `bun run test` command and was edited during the run.
- No live walk is performed in this lane or after merge per owner instruction.

## Blockers

- none

## Resume here

> Branch from `962cd625`, now two commits behind origin/main; rebase onto current origin/main before merging. Review the committed SHA, fix findings, run `bun run verify` and `bun run build`, merge to main, skip the post-merge live walk per owner instruction, and hand the user the test checklist.
