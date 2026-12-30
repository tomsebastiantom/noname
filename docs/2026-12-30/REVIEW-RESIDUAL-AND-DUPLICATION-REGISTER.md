# Review residual and platform-duplication register

**Status:** decided 2026-12-30 (owner). Documentation only; no code changed.
**Companions:** [AGENT-OPERATING-CONTRACT §6b](../AGENT-OPERATING-CONTRACT.md),
[REVIEW-POLICY-AND-TEMPLATE](REVIEW-POLICY-AND-TEMPLATE.md),
[discoveries.md](../progress/discoveries.md).

## 1. Problem

Reviewers keep finding the same kinds of improvement — duplicated rules/helpers, shortcut implementations that put
work in the wrong layer, legacy/compatibility additions — as **P2/P3**. Because those are often platform-wide and
outside the lane that found them, they are "accepted as residual" and then live only in a review document, a lane
ledger or the coordinator's prose. Some reach
[`docs/progress/discoveries.md`](../progress/discoveries.md) (42 D-rows exist), but capture is inconsistent, the
table is ordered by discovery date, and there is no theme view, no scheduled sweep, and no page telling the platform
team what to unify.

## 2. Decisions

| # | Decision | Detail |
|---|---|---|
| R1 | **One register, mandatory capture** | `docs/progress/discoveries.md` is the single source of truth for review residuals. Every accepted P2/P3 from a review gets a `D-nnn` row **before the review closes / the lane merges**; the coordinator assigns the ID. No accepted residual lives only in review prose, a lane ledger, or `coordinator.md`. Closing without a row requires an explicit owner skip recorded in the row (with date). |
| R2 | **New duplication/shortcut/legacy is in-scope; pre-existing is registered** | Duplication, wrong-layer shortcuts or legacy/compat paths **introduced by the change** are in-scope defects: the lane fixes them before merge. They are never accepted as P2/P3. Pre-existing, platform-wide duplication discovered while reviewing is recorded (R1) with an owner and target; the lane is not required to perform the platform-wide refactor. |
| R3 | **Severity for duplication** | Copies that encode a rule that can drift (permissions, pagination, URL state, role keys, seed logic, shared contracts) = **P2**, with a target. Cosmetic/helper-level copies with no behaviour divergence = **P3**, still scheduled into a debt slice. "Accepted" is never a final state. |
| R4 | **Theme view from the same rows** | A planning view (`docs/progress/RESIDUALS.md` or a generated section) groups open D-rows by theme — duplication, wrong-layer shortcut, compat/legacy, security, tests, docs — with owner and target. It is derived from the `D-nnn` rows, never a second ledger. Each duplication row names both copies' `file:line` and the canonical shared module/owner package to unify into. |
| R5 | **Wave-boundary sweep promotes work** | At every wave boundary the coordinator reviews open P2/P3 D-rows and promotes a bounded set into a dedicated platform-debt lane/slice (one of the three reserved worktrees). A target is a concrete wave/slice, never "later". The owner may skip an item explicitly, with a date. |
| R6 | **Ratchet after unification** | When a duplicate is unified, add a guard/test that fails on a new copy (e.g., the admin-action schemas ratchet). Prevention is part of the fix. |
| R7 | **Template enforces it** | The review template's Residuals table carries a `D-row` column; the reviewer lists accepted findings there and the coordinator assigns IDs. Per [REVIEW-POLICY](REVIEW-POLICY-AND-TEMPLATE.md) §3.5. |

### Row shape

Existing columns stay: ID, Found, Surface, Expected, Seen, Class, Sev, Owner, Target, Status. Use:

- **Class:** `Platform debt / duplication`, `Review residual / shortcut`, `Review residual / compat-legacy`,
  `Review residual / security`, `Review residual / tests`, `Review residual / docs`.
- **Found:** review reference and SHA (`L163 Standards review @ <sha>`).
- **Seen:** both locations for duplication (`a.ts:41` duplicates `b.ts:77`), or the violated rule.
- **Owner:** the module/package that should own the canonical thing, or the coordinator for dispatch.
- **Target:** a named wave/slice (e.g., "platform sweep wave 2026-12-31 / shared pagination slice").
- **Status:** `OPEN` → `PROMOTED` → `CLOSED (<sha>)` or `SKIPPED — owner <date>`.

## 3. Flow

1. Reviewer records an accepted finding in the Residuals table with class, severity, both locations and the proposed
   canonical home.
2. Coordinator assigns a `D-nnn` row in `discoveries.md` before the lane closes or merges.
3. The theme view shows open items by theme/owner/target.
4. Wave boundary: coordinator promotes a bounded set into a platform-debt slice; `PROMOTED` rows are dispatched.
5. The slice unifies the canonical helper/rule, deletes the copies and adds the ratchet; the row is `CLOSED` with the
   commit SHA. Items not promoted are re-reviewed at the next boundary — never silently dropped.

## 4. Non-goals / boundaries

- This does not ask a lane to fix unrelated platform-wide duplication; only duplication it introduces itself.
- It does not create a second ledger: the grouped view is derived from `discoveries.md`.
- It does not schedule every P3 immediately; it guarantees each has an ID, an owner, a target and a boundary review.
- Status-document and communication ownership across sessions is a separate decision (next).

## 5. Status

Written 2026-12-30; no code, stack, DB or lease changed. Evidence: `discoveries.md` currently holds 42 D-rows, with
review residuals recorded inconsistently across review docs, lane ledgers and `coordinator.md` prose.
