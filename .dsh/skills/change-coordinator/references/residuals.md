# Residuals and platform duplication

## One register

`docs/progress/discoveries.md` is the single source of truth for review residuals and platform debt. Reviewers/lanes
propose findings; the coordinator assigns/updates the `D-nnn` row. No accepted residual lives only in review prose,
a lane ledger or `coordinator.md`.

Every accepted P2/P3 from a review gets a `D-nnn` row **before the review closes / the lane merges**, with class,
severity, owner and target — or an explicit owner skip with date. A residual without a row is not accepted.

## New vs pre-existing

- Duplication, wrong-layer shortcuts or legacy/compatibility code **introduced by the change** is in-scope: the lane
  fixes it before merge; it is never accepted as P2/P3.
- Pre-existing platform-wide duplication discovered while reviewing is registered with owner and target; the lane
  does not perform a platform-wide refactor.
- Copies that encode a rule that can drift (permissions, pagination, URL state, role keys, seed logic, shared
  contracts) = P2 with a target. Cosmetic/helper copies with no behaviour divergence = P3, still scheduled.

## Row shape and classes

Existing columns: `ID | Found | Surface | Expected | Seen | Class | Sev | Owner | Target | Status`.
Use classes such as `Platform debt / duplication`, `Review residual / shortcut`, `Review residual / compat-legacy`,
`Review residual / security`, `Review residual / tests`, `Review residual / docs`. `Found` names the review and SHA;
`Seen` both locations or the violated rule; `Owner` the module/package that owns the canonical thing (or coordinator
for dispatch); `Target` a named wave/slice (never "later"); `Status` `OPEN → PROMOTED → CLOSED (<sha>)` or
`SKIPPED — owner <date>`.

## Theme view and wave sweep

- The coordinator maintains a theme-grouped planning view derived from the same D-rows (duplication, wrong-layer
  shortcut, compat/legacy, security, tests, docs) with owner and target; never a second ledger.
- At every wave boundary the coordinator reviews open P2/P3 D-rows and promotes a bounded set into a dedicated
  platform-debt slice (one of the three lane worktrees); a target is a concrete wave/slice. Items not promoted are
  re-reviewed at the next boundary — never silently dropped.
- When a duplicate is unified, add a guard/test that fails on a new copy (ratchet); prevention is part of the fix.
- Aside from duplication: regression = fix before anything merges; in-scope gap = fix in the lane with a parent-failing
  test; out-of-scope defect = D-row + severity + target; expected behaviour = fix seed/expectation/doc; environment/
  tooling = repair/re-run and record the rule preventing recurrence.
