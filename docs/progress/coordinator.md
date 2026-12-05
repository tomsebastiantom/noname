# Coordinator — progress

**State:** wave-1-building
**Branch / SHA:** `main` @ `5a656f9f` (pushed); lane worktrees rebased to `5a656f9f`
**Coordinator:** generation 1, round 2
**Updated:** 2026-12-04T22:55:00-05:00

## Done

- **Round 0 (setup):** audit programme closed and bannered, agent control plane, operating contract, progress
  ledger, coordinator continuity — commits `1248b6a2`, `890937fe`, `be398139`, all pushed.
- **Round 1 (this round):** worktrees `C:\Workspace\noname-lane-L1|L2|L3` on branches `lane/L1|L2|L3` at
  `be398139`; `pnpm install --offline` green in all three; lane progress files created from the template.
- Wave 1 dispatched: L1 forms-logic, L2 reports-datasets, L3 release-detection.
- Added the **build-big / verify-big** rule (contract §6a) and the
  [live verification matrix](../2026-12-04/LIVE-VERIFICATION-MATRIX.md).
- **Gate policy refined:** after every merge to `main`, **regression first** (`verify-ui` 6/6) and then a **live
  walk in the DSH sidebar browser** of the RFC's acceptance for the merged surface; full suite + production build +
  the matrix at the **wave boundary**; restart the stack from the merged SHA when boot/auth/storage/permissions/
  contracts/edge changed. The headless script is regression, not live proof.
- **Round 2:** worktrees moved to `5a656f9f`; Wave 1 dispatched with the refined briefs (L1, L2, L3 building).

## In flight

- **L1 `forms-logic`** (`lane/L1`, worktree `noname-lane-L1`) — RFC-FORM-002: one `evaluateForm` shared by submit
  and renderer; hidden-field rejection; required-when-visible; forward refs; steps/endings/piping.
- **L2 `reports-datasets`** (`lane/L2`) — `commerce.orders`, `audiences.members`, `comms.deliveries`; run-time
  permission check; gate-skip expiry.
- **L3 `release-detection`** (`lane/L3`) — change detection, skip keys, recorded skips; verdict never upgrades a
  skip to a pass.

## Next

1. Read each `noname-lane-L<n>/docs/progress/L<n>.md` and the returned handoff; reject a stale ledger.
2. Dispatch dual review + DDD (L1, L2) pinned to each lane SHA; fix findings in-lane.
3. **Restart the stack from the merged SHA** before the first live gate (the running `:3100/:8787/:5173` predates
   `be398139`); record the generation.
4. Merge sequentially with per-merge gates; at the wave boundary run `pnpm verify` + core `6/6` + the matrix rows
   for forms, reports and release.

## Decisions

| Date | Decision | Options (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-04 | Coordinator is the lead/integrator | separate coordinator; none; lead | lead | one queue, one lock table, one authority | promote a separate agent later; state/locks unchanged |
| 2026-12-04 | Coordinator continuity by fenced lease + successor-verified fork | no rotation; autonomous self-fork | planned fork, human re-arm | a fork disarms the goal; successor must be verified before the old stops | rotate workers only if the fork is not needed |
| 2026-12-04 | Build in coherent slices; verify in batches, thoroughly | micro-patches; verify at the end only | build-big / verify-big + matrix | structure added this month breaks adjacent surfaces; the 6/6 floor misses that | tighten or widen the matrix by wave |
| 2026-12-04 | Gap-fixing during verification is in scope when aligned | record only; always fix | fix at root cause + record | the contract's overall-adventure rule; avoids a second pass | record as a named item if it changes architecture |
| 2026-12-04 | Regression `6/6` + **live DSH walk** after every merge; full matrix per wave | matrix per merge; live per wave only; unit tests only | regression then live walk per merge + matrix per wave | the regression catches "app stopped booting"; the live walk proves the RFC acceptance; the matrix is too expensive three times a wave | promote a touched-surface walk into the merge if a merge keeps breaking neighbours |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| preflight tree | `git status --porcelain` | 0 | only `traces.ts` (not ours) + `$null` |
| sync | `git rev-list --left-right --count origin/main...HEAD` | 0 | 0 / 0 |
| L1 deps | `pnpm install --offline --frozen-lockfile` | 0 | 57 s |
| L2 deps | same | 0 | 80 s |
| L3 deps | same | 0 | 80 s |
| regression 6/6 | `node scripts/verify-ui.mjs` | not run | interrupted before completion; no result claimed |

## Evidence

- Worktrees: `C:\Workspace\noname-lane-L{1,2,3}` on `lane/L{1,2,3}` @ `be398139`.
- Progress files: `noname-lane-L<n>/docs/progress/L<n>.md` (state `planned`, ownership recorded).
- `.dsh/run-state.json`: coordinator generation 1, round 1, lanes marked `building`.

## Blockers

- None for code. The stack is stale relative to `be398139`; restart before the first live gate. Owner-only ops
  (H1–H4) remain recorded, not blocking.

## Discovered (not acted on this round)

- **`/admin/orders` → "You do not have access to this panel"** for `admin@zitadel.localhost`, seen in the DSH
  sidebar browser on 2026-12-04. The regression gate did not complete this round, so this is a live observation
  only. Candidate causes: the admin role does not carry the orders permission after the vertical-role work
  (`VER-03`), or the permission projection regressed. Root-cause when the wave reaches commerce/roles; it is a
  candidate defect, not a pass.

## Resume here

> Round 1 dispatched Wave 1. Read `noname-lane-L<n>/docs/progress/L<n>.md` and the handoffs from each lane; if a
> lane returned partial work, its last commit must be green and the ledger must say exactly what is next. Then run
> the review pass, restart the stack from the merge SHA, and merge in order L1 → L2 → L3.
