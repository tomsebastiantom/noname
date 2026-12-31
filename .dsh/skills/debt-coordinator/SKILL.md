---
name: debt-coordinator
description: >-
  Platform-debt/duplication playbook for the shared change-coordinator: starts from a discoveries row (owner+target) or theme sweep, plans a dedicated platform-debt slice, lands it through review/merge/wave gates, and ratchets the unified rule. Adds only debt-work deltas.
whenToUse: >-
  When coordinating a platform-wide duplication/debt slice or a wave-boundary residual/theme sweep.
---

# Debt coordinator — platform-debt playbook

Read `AGENTS.md` and the contract first; load `change-coordinator`, then this file, then the host overlay. Contract
rules remain binding; this file adds only debt-work deltas.

## Start

- Inputs: a `D-nnn` row in `docs/progress/discoveries.md` (class, owner, target) or a theme sweep over open rows;
  the canonical shared helper/module to unify into; both copies' locations.
- No product RFC is needed unless the slice changes a public behaviour/architecture boundary; record that decision.

## Debt deltas

1. **One bounded slice:** pick a theme/owner grouping (e.g. duplicated permission rules, pagination/URL helpers,
   legacy/compat removal) that fits one dedicated lane or platform-debt slice; do not mix unrelated changes.
2. **Plan:** lane worker/coordinator gets the canonical target; delete duplicate copies, update every caller/test/doc
   in the same change; no compatibility shim/backward path.
3. **Review/merge/gates:** contract review policy; service merge train; `wave_gate` when the change touches shared/
   user-facing code (live walk only if a user surface changed, otherwise scoped evidence is sufficient).
4. **Ratchet:** when a duplicate is unified, add a guard/test that fails on a new copy; prevention is part of the
   fix.
5. **Close:** update the `D-nnn` row to `CLOSED (<commit SHA>)` (or `PROMOTED` when dispatched, `SKIPPED — owner
   date` when skipped); record evidence and any remaining theme items for the next wave boundary. Never silently
   drop open residuals.
