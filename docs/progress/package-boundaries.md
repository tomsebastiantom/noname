# package-boundaries — current package rules

**State:** review
**Branch / SHA:** main @ ee1932eb (policy diff staged on top)
**Wave:** n/a (docs-only policy update)
**Owns:** `docs/2026-12-30/PACKAGE-BOUNDARIES.md`, `docs/README-2026-12.md` (policy entry only), `packages/README.md`, `packages/shared/README.md`, `packages/auth/README.md`, `packages/documents/README.md`, `docs/2026-07-31/SHARED-PACKAGES.md`, `docs/AGENT-OPERATING-CONTRACT.md`, `docs/progress/package-boundaries.md`
**Updated:** 2026-12-30T11:18:00-05:00

## Done

- Analysis-only review of all 21 workspace packages: production/test LOC, export counts,
  consumer reach, and dependency cycles. All packages are private and `0.0.1`, four have build
  scripts, and the internal dependency graph has no cycles.
- Confirmed the small packages are reused across runtime boundaries: `http` (47 production
  lines, 4 consumer packages, 15 import files), `retry` (59 lines, 2 packages, 15 files),
  `shared` (199 lines, 6 packages, 31 files), `collab` (359 lines, 2 packages, 6 files),
  `signing` (365 lines, 2 packages, 7 files), `notification-defaults` (141 lines, 3 packages,
  8 files), and `fixtures` (146 lines; seeding plus server tests).
- Replaced the mixed package-creation rules with one seam-based policy in
  `docs/2026-12-30/PACKAGE-BOUNDARIES.md`, backed by primary-source research.
- Added `packages/README.md` as the discovery pointer, linked the policy from the operating
  contract and current-month docs index, updated the live package READMEs, and marked the
  2026-07-31 shared-packages document historical.
- Primary-source research saved to `.dsh/scratch/package-structure-research.md` (eight official
  Nx, Turborepo, pnpm, and Bun sources; no numeric package threshold found).
- Fixed Round-1 review findings: the policy now requires both the dated decision record and the
  round's progress file, the current-month docs index has the policy entry, the package wording
  no longer calls `notification-defaults` and `fixtures` "leaf" packages, `auth`'s README now
  reflects the `./service-account` subpath, and the progress state/SHA are current.

## In flight

- Round-2 dual review of the updated staged documentation diff.

## Next

1. Record Round-2 review verdicts here; fix any finding before staging again.
2. `bun run env lease check integration --owner lead --run 2026-12-26-admin-ux-rollout`
3. `git diff --cached --name-status HEAD` — must list only the nine policy docs paths.
4. `git commit -m "docs(packages): publish seam-based package boundary rules"`
5. `git push origin main`
6. `git rev-parse HEAD` and `git rev-parse origin/main` — verify equality.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-30 | Replace package rules with seam-based policy | Fixed consumer/LOC threshold; merge all small packages into a kernel; keep packages and adopt a seam rule | Seam-based rule | `http`/`retry` fail a numeric threshold but serve cross-runtime seams; `browser-sdk` has one internal consumer and no publishing; Nx/Turborepo/Bun guidance supports boundary reasoning over counts | Revert the policy commit; package structure and code are unchanged |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Staged whitespace | `git diff --cached --check HEAD` | 0 | no output |
| Worktree whitespace | `git diff --check` | 0 | no output |
| Relative Markdown links | local path resolver over the nine changed docs | 0 | 15 checked, 0 broken |
| Code tests/typecheck | not applicable | — | docs-only; no code or package manifest changed |
| Live browser walk | not applicable | — | docs-only; no runtime surface changed |

## Evidence

- Package metrics: 21 private `0.0.1` packages, 4 build scripts, 0 manifest dependency cycles.
- Staged set: the nine docs paths above; unrelated working-tree changes are not staged.
- Round-1 Standards review: NOT CLEAN — 2 P1 (dual record requirement, missing current-month
  index entry), 3 P2 (leaf wording, progress state/SHA, auth single-`.`. claim). All fixed.
- Round-1 Spec review: CLEAN — no P0/P1; 2 P2 ledger-state/SHA, both fixed.
- Round-2 review verdict and push SHA: pending.

## Blockers

- None.

## Resume here

> On `main` at `ee1932eb` (policy diff staged on top), finish Round-2 review, then run
> `git commit -m "docs(packages): publish seam-based package boundary rules"` and
> `git push origin main`. Do not stage unrelated worktree changes.
