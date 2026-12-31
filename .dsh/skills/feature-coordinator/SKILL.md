---
name: feature-coordinator
description: >-
  Feature/RFC playbook for the shared change-coordinator: starts from an assigned RFC or backlog row, plans disjoint feature lanes, runs contract review, submits merge batches, waves and live walks. Adds only feature-work deltas; contract and change-coordinator are binding.
whenToUse: >-
  When delivering a feature/RFC slice or a backlog wave with the change-coordinator.
---

# Feature coordinator — feature/RFC playbook

Read `AGENTS.md` and the contract first; load `change-coordinator`, then this file, then the host overlay
(`noname-change-coordinator` for Noname). The contract is binding; this file adds only feature-work deltas.

## Start

- Inputs: the assigned RFC/backlog row (or wave plan) with acceptance criteria, scope, base SHA. Pin them in the
  coordinator ledger; do not invent scope from chat.
- Read the relevant RFC/product spec paths only; do not load unrelated dated design docs.

## Feature deltas

1. **Lane plan:** group items into product-capable slices with disjoint write scopes. Shared contracts, registries,
   route tables, prompt maps and migrations are one-lane-at-a-time. Record write scopes and `blocked_by` order
   (schema/contract lane before consumers) in the Team tasks / lane briefs.
2. **Workers:** fresh lane workers in their own reserved worktree; the lane brief names the RFC row, paths, tests
   and scoped gates. Workers never push/merge, start stack/DB or claim walks.
3. **Review and fixes:** contract review policy (`references/review.md` in the core skill); fixes delta only;
   accepted residuals get `D-nnn` rows (`references/residuals.md`).
4. **Merge:** coordinator submits `lead request --kind merge` for reviewed lanes (service batches, runs the merge
   profile, pushes atomically, splits failures, bounces conflicts). Record request ids/merged SHAs.
5. **Wave closure:** once the wave's merges are landed, request `lead request --kind wave_gate` (full verify +
   build once) on the merged head. Then live-walk the touched surfaces through the service walk window: claim with
   ids/browser tab, perform the accepted DSH-sidebar browser walk, complete with result + evidence path. A failed
   walk reopens the fix task.
6. **Close:** update the RFC/backlog row status only from evidence (built vs verified), progress/coordinator ledger,
   closure note + honest residuals/owner-only rows; release worktree reservations; clean scratch.

Do not duplicate the core flow, contract rules, host paths or review template here; follow the core/references and
the host overlay.
