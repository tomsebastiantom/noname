# Review policy and template

**Status:** decided 2026-12-30 (owner). Documentation only; no code changed. Refines the review steps in
[AGENT-OPERATING-CONTRACT §6](../AGENT-OPERATING-CONTRACT.md) and complements
[STACK-KEEPER-AND-INTEGRATION-COORDINATOR](STACK-KEEPER-AND-INTEGRATION-COORDINATOR.md). The merged tree still gets
its combined gates and live walk; nothing here replaces verification.

## 1. Why

The old flow ran a full dual review on every lane commit and then re-reviewed the merged tree, and each review round
(including trivial fixes) re-ran both axes. That duplicated work and still missed recurring contract failures
(shortcut implementations, wrong-layer work such as loading everything in a route instead of letting SQL select/page,
legacy/back-compat/shim layers, two sources of truth, unnamed parent-failing tests). Reviews also had no shared
template or verdict shape.

## 2. Policy

| Stage | Purpose | Reviews that run |
|---|---|---|
| **Lane commit (pre-merge)** | catch design/spec/standards defects while the author still has context | **2 independent read-only reviewers**: **Standards/Architecture** (includes the DDD checklist) and **Spec**, pinned to the commit. Docs-only lane: **1** reviewer. Domain-heavy server change: a separate DDD reviewer is added at the coordinator's discretion. |
| **Review fixes** | confirm findings are closed without redoing the whole review | **Delta re-check** by each axis that raised an open finding, pinned to the new SHA; scope = the fix diff and the named findings. No full re-run of both axes. |
| **Merged tree (pre-push)** | integration correctness | **No repeat dual review.** Combined gates (typecheck, contracts, merged-area tests, lint) + live walk, per contract §6.2–6.3. |
| **Integration delta** | only if the merge changed code after review | **1 integration-delta reviewer** when the rebase/merge resolved code conflicts, two lanes overlapped a shared contract/file/migration, or several lanes are merged as a batch. Scope = the merge resolution/delta, not the whole lane diff. Otherwise 0 reviewers. |
| **Post-merge (exception)** | a lane was merged without independent review / was self-reviewed | Full review of that commit; not the normal path. |

Verdicts: any open P0/P1 = **FAIL**; any open P2 = **PASS WITH FIXES**; accepted P3s must be listed with a home.

## 3. Rules that make it better

1. **Same template for every axis** (below), so findings are comparable and nothing is remembered ad hoc.
2. **Evidence at the SHA:** `file:line`, the rule violated, the defect, the fix required, and the test/check that
   proves it. No "consider", no vague judgement without a location.
3. **The contract checklist is mandatory** in Standards: root cause, correct layer, no shortcut, no
   legacy/compat/shim/dual read-write, one source of truth, old path deleted + callers updated, migration/reset/seed,
   parent-failing tests named, docs updated. This is where the recurring failures are caught.
4. **Reviewers are independent and read-only** (no edits, no stack/database/browser). The coordinator runs gates and
   live walks.
5. **Every accepted P2/P3 residual gets a home** before the review is closed: a row in
   [`docs/progress/discoveries.md`](../progress/discoveries.md) with class, severity, owner and target (or an
   explicit owner decision to skip), per
   [REVIEW-RESIDUAL-AND-DUPLICATION-REGISTER](REVIEW-RESIDUAL-AND-DUPLICATION-REGISTER.md). A residual that lives
   only in the review prose is not recorded. Duplication/shortcut/legacy the change itself introduces is in-scope
   and fixed by the lane, never accepted as a residual.
6. **DDD is a checklist in Standards**, not a third reviewer, unless the coordinator makes it one for a
   domain-heavy change.

## 4. Review template

Copy this block into `docs/<date>/REVIEW-<change>.md` (or return it from the reviewer):

```markdown
# Review — <change> (<mode>: full | delta | integration-delta)

- Reviewed commit: `<sha>` (parent `<sha>`)
- Diff scope: `<base>..<sha>` | fixes for `<review id>`
- Reviewers (independent, read-only): Standards/Architecture `<agent>` · Spec `<agent>`
- Mode: full | delta | integration-delta
- Verdict: Standards PASS | PASS WITH FIXES | FAIL · Spec PASS | PASS WITH FIXES | FAIL

## Findings

| ID | Axis | Sev | Location (file:line) | Rule violated | Defect | Required fix | Proof (test/check) |
|---|---|---|---|---|---|---|---|
| S1 | Standards | P2 | | | | | |

## Residuals (accepted)

| ID | Finding | Sev | D-row (discoveries.md) | Owner | Target | Note |
|---|---|---|---|---|---|---|
| P3-1 | | P3 | D-xxx | | | |

## Checklist (PASS / FAIL / N/A + evidence)

### Contract + Standards/Architecture (and DDD checklist for domain/server changes)
- [ ] Root cause mechanism named (what happens, why it exists, why this shape fixes it)
- [ ] No shortcut; correct layer: SQL/query owns selection, pagination, aggregation; route stays thin; domain owns rules
- [ ] No legacy / compatibility layer / shim / alias / dual read-write / backfill; old path deleted; every caller updated
- [ ] One source of truth; no duplicated rule or helper that can drift
- [ ] Persistence: migration + reset + seed handled in the same change; dev data disposable
- [ ] Tests: parent-failing cases named individually; pass on change; no weakened tests; invariant guards labelled
- [ ] Errors not swallowed; docs/progress/decisions updated
- [ ] DDD (when applicable): aggregate ownership, ports/adapters, no domain logic leaked to transport/SQL duplication

### Spec
- [ ] Every RFC / issue acceptance criterion mapped to a test or observed behaviour
- [ ] Scope matches the request; no smuggled feature or unrelated rewrite
- [ ] Edge, error and security cases covered
- [ ] Live surface verified or a walk requested

## Evidence

- Commands actually run, exit codes, counts, URLs, what was seen (or "not run — read-only review")

## Residual risk / boundaries

- Accepted behaviour, unverified items, skipped checks
```

## 5. Severity and verdict

- **P0** merge-blocker: security, tenancy, money, data loss, boot, red gate on `main`.
- **P1** must fix before merge: core user surface broken or contract violated.
- **P2** should fix; scheduled with owner and target before merge is allowed to close.
- **P3** judgement/cosmetic; listed as accepted or fixed, never silently dropped.

Any open P0/P1 → FAIL. Any open P2 → PASS WITH FIXES. P3-only → PASS WITH FIXES until listed with a home, then PASS.

## 6. Gaps from the old flow this closes

- Repeats: fixed — no full dual review on the merged tree; fixes get delta re-checks.
- Format drift: fixed — one template and mandatory checklist.
- Recurring shortcut/legacy/back-compat findings: fixed — explicit mandatory items with required evidence.
- Lost residuals: fixed — §3.5 plus
  [REVIEW-RESIDUAL-AND-DUPLICATION-REGISTER](REVIEW-RESIDUAL-AND-DUPLICATION-REGISTER.md): mandatory `D-nnn` row
  before close, theme view, wave-boundary sweep into a platform-debt slice, and a ratchet after unification.
