# package-boundaries — current package rules

**State:** merged
**Branch / SHA:** main; policy content landed at `7aa9a0fe`; landing correction at `d97d8251`; this final ledger-only commit records the verified push
**Wave:** n/a (docs-only policy update)
**Owns:** `docs/2026-12-30/PACKAGE-BOUNDARIES.md`, `docs/README-2026-12.md` (policy entry only), `packages/README.md`, `packages/shared/README.md`, `packages/auth/README.md`, `packages/documents/README.md`, `docs/2026-07-31/SHARED-PACKAGES.md`, `docs/AGENT-OPERATING-CONTRACT.md`, `docs/progress/package-boundaries.md`
**Updated:** 2026-12-30T11:31:00-05:00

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
- Fixed all Round-1 review findings: the policy requires both the dated decision record and
  progress file; the current-month index has the policy entry; package wording is
  `lower-level` throughout; `auth`'s README documents the `./service-account` subpath; root
  test commands use `bun run test`; the ledger records the real landing base.
- **Landing incident and correction:** another agent's concurrent `git commit` swept the nine
  staged policy files, plus its own `docs/progress/L166.md`, into already-pushed commit
  `7aa9a0fe` under the message `docs(progress): record L166 merged and pushed`. The policy
  content and all Round-1 fixes are intact there and passed Round-2 content review. Shared
  history was not rewritten; this follow-up records the actual landing, closes the stale
  ledger, and fixes the residual `leaves` wording. Unrelated `L166.md` changes were preserved.
- **Pushed and verified:** `origin/main` advanced `7aa9a0fe..d97d8251`; after push,
  `HEAD == origin/main == d97d8251`. This final ledger-only commit records that verification;
  it changes no policy text.

## In flight

- None — the policy and landing correction are pushed; work is closed.

## Next

No further action. To verify the handoff: `git rev-parse HEAD` and
`git rev-parse origin/main` must match; the policy paths must have no local edits.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-30 | Replace package rules with seam-based policy | Fixed consumer/LOC threshold; merge all small packages into a kernel; keep packages and adopt a seam rule | Seam-based rule | `http`/`retry` fail a numeric threshold but serve cross-runtime seams; `browser-sdk` has one internal consumer and no publishing; Nx/Turborepo/Bun guidance supports boundary reasoning over counts | Revert the policy content in a follow-up commit; package structure and code are unchanged |
| 2026-12-30 | Preserve shared history after the concurrent landing | Force-push rewritten history; revert/reapply the mixed commit; record reality in a follow-up commit | Follow-up record | The content was already on `origin/main`; rewriting shared history while other agents work is riskier than recording the mixed landing and closing the ledger | Revert this follow-up; policy content remains in `7aa9a0fe` |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Whitespace (reviewed commit) | `git show --check d97d8251` | 0 | no output |
| Relative Markdown links | local path resolver over the changed docs | 0 | 15 checked, 0 broken before the race; rerun on follow-up |
| Review-round 1 | Standards + Spec | — | Standards NOT CLEAN (2 P1, 3 P2); Spec CLEAN (2 P2); all fixed |
| Review-round 2 | Standards + Spec | — | Content clean; both NOT CLEAN only on the concurrent mixed/pushed landing and stale ledger; fixed in this follow-up |
| Review-round 3 | Standards + Spec | — | CLEAN on reviewed commit `d97d8251` (two changed docs paths) |
| Push | `git push origin main` | 0 | `7aa9a0fe..d97d8251`; `HEAD == origin/main == d97d8251` |
| Code tests/typecheck | not applicable | — | docs-only; no code or package manifest changed |
| Live browser walk | not applicable | — | docs-only; no runtime surface changed |

## Evidence

- Package metrics: 21 private `0.0.1` packages, 4 build scripts, 0 manifest dependency cycles.
- Policy landing: `7aa9a0fe` on `origin/main` contains the reviewed nine-file policy diff plus
  unrelated `docs/progress/L166.md`; `git show --stat 7aa9a0fe` records 10 files.
- Round-1 Standards findings: dual record requirement, missing current-month index entry, leaf
  wording, stale ledger, auth single-`.`. claim — all fixed.
- Round-1 Spec: clean on content; ledger-state/SHA P2 fixed.
- Round-2 Standards/Spec: policy content and every delta fix verified correct, links resolve,
  whitespace clean; not clean solely because the concurrent commit landed mid-review and the
  ledger still recorded pre-landing state. This follow-up closes those items.
- Round-3 Standards/Spec: both CLEAN on the two-file corrective commit `d97d8251`; no content
  findings. Push carried pre-existing local commits `37b9dbe9` and `e82acba4` too.
- Working tree has unrelated agent edits (`AGENTS.md`, infra docs, `docs/README-2026-12.md`'s
  pending VPS entry, and others); none are staged or included by this task.

## Blockers

- None.

## Resume here

> Work closed. Policy content landed at `7aa9a0fe`; the landing correction is at `d97d8251`;
> this final ledger-only commit records the verified push. Verify with
> `git rev-parse HEAD` and `git rev-parse origin/main`; no further action is needed.
