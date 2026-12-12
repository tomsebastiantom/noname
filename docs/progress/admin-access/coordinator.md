# Coordinator — admin access and user-management run

**Run:** `2026-12-12-admin-access` · **Base:** `f5846b43` (`origin/main`) · **Generation:** 1 · **Round:** 0
**Spec of record:** `docs/2026-12-05/ADMIN-ACCESS-AND-USER-MANAGEMENT-UX.md` (analysis-only; §8 is the approved split)
**Plan:** `docs/2026-12-05/LANE-PLAN-ADMIN-ACCESS.md` · **State:** `.dsh/runs/2026-12-12-admin-access/state.json` (untracked)

## State

- Nothing dispatched yet. Spec committed; plan written; run state created; scratch at
  `.dsh/scratch/2026-12-12-admin-access/`.
- Known concurrent-writer divergence: local `main` is **1 commit ahead** of `origin/main` with a commit we did not
  author (`2828dc2f “state machines + workflow documents; publish compiles (RFC-WORKFLOW-008)”`). This run bases on
  `origin/main` (`f5846b43`) and does **not** push that commit — reconcile before any push of `main`.

## Next action

Dispatch **L57** (correctness slice §8-A: nav classification, derived nav test, account-link projection,
`useAdminRouteAccess` split, shell-cache invalidation) in a reused worktree, dual review, merge, walk.

## Decisions carried from the spec

- §9.1 hide unopenable nav (authorization) + one "Request access" entry in the account panel.
- §9.2 new `/admin/settings/account` page.
- §9.3 initials now, avatar upload later (phase 2, out of scope).
- §9.4 block last-admin demotion/deactivation (C1).
- C2 (hard delete) deferred by the owner: do not ship delete before the retention/erasure policy.
