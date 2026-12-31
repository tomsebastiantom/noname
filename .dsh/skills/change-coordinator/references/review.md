# Review checklist and template

## Stages

- **Lane commit:** two independent read-only reviewers — **Standards/Architecture** (includes the DDD checklist) and
  **Spec** — pinned to the lane commit for code changes. Docs-only changes need no review by default; one reviewer
  only when the user (owner) asks. Domain-heavy server change: the coordinator may add a separate DDD reviewer.
- **Fixes:** delta re-check by each axis that raised an open finding, pinned to the new SHA; scope is the fix diff and
  the named findings, not a full re-run of both axes.
- **Merged tree:** no repeat dual review. Combined gates + live walk; if the merge changed code after review
  (conflict resolution, shared-file/contract/migration overlap, multi-lane batch) one integration-delta reviewer
  scoped to the merge resolution.
- **Post-merge exception:** only if a lane that required review was merged without independent review (e.g.
  self-reviewed), full review of that commit; not the normal path.

## Reviewer rules

- Reviewers are independent, read-only, pinned to the SHA; no edits, no stack/DB/browser, no running gates or tests
  (the lead service/coordinator runs gates). Evidence is `file:line`, the rule violated, the defect, the required
  fix, and the test/check that proves it. No vague "consider".
- Every new-behavior test fails on the parent and passes on the change, with cases named; invariant guards that pass
  on the parent are labelled separately.
- Accepted P2/P3 → `D-nnn` row per `residuals.md` before the review closes (or explicit owner skip).

## Verdicts and severity

- **Verdict:** any open P0/P1 = FAIL; any open P2 = PASS WITH FIXES; P3-only = PASS WITH FIXES until listed with a
  home, then PASS.
- **P0:** tenancy, security, money, data loss, boot, red gate on `main`.
- **P1:** must fix before merge; core user surface broken or contract violated.
- **P2:** should fix; scheduled with owner and target before the review closes.
- **P3:** judgement/cosmetic; listed as accepted or fixed, never silently dropped.

## Checklist (Standards / Architecture, incl. DDD when domain/server touched)

- Root cause mechanism named (what happens, why it exists, why this shape fixes it); no shortcut.
- Correct layer: SQL/query owns selection, pagination, aggregation; route thin; domain owns rules.
- No legacy/compatibility shim/alias/dual read-write/backfill; old path deleted; every caller updated.
- One source of truth; no duplicated rule/helper that can drift.
- Persistence: migration + reset + seed in the same change; dev data disposable.
- Tests: parent-failing cases named; pass on change; no weakened tests; guards labelled.
- Errors not swallowed; docs/progress/decisions updated.
- DDD when applicable: aggregate ownership, ports/adapters, no domain logic leaked to transport/SQL duplication.

## Checklist (Spec)

- Every RFC/issue acceptance criterion mapped to a test or observed behaviour.
- Scope matches the request; no smuggled feature or unrelated rewrite.
- Edge, error and security cases covered.
- Live surface verified or a walk requested.

## Template

```markdown
# Review — <change> (<mode>: full | delta | integration-delta)
- Reviewed commit: `<sha>` (parent `<sha>`)
- Diff scope: `<base>..<sha>` | fixes for `<review id>`
- Reviewers (independent, read-only): Standards `<agent>` · Spec `<agent>`
- Verdict: Standards PASS | PASS WITH FIXES | FAIL · Spec PASS | PASS WITH FIXES | FAIL

## Findings
| ID | Axis | Sev | Location (file:line) | Rule violated | Defect | Required fix | Proof (test/check) |
|---|---|---|---|---|---|---|---|

## Residuals (accepted)
| ID | Finding | Sev | D-row (discoveries.md) | Owner | Target | Note |
|---|---|---|---|---|---|---|

## Checklist (PASS/FAIL/N/A + evidence)
...contract/standards, spec items above...

## Evidence
- Commands actually run / exit codes / counts / what was seen, or "not run — read-only review"

## Residual risk / boundaries
- Accepted behaviour, unverified items, skipped checks
```
