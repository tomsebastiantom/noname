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

## Re-scope after the gap audit (2026-12-12)

`docs/2026-12-12/GAP-AUDIT-ADMIN-ACCESS.md` proved that spec §8 A1–A5, B6/B7, C9–C11 and even C12 (avatar) are
**already implemented** on `f5846b43` (the contracts name lanes L58/L59/L60), and the per-role projection shows the
reported symptom does not reproduce. **Cancelled: the planned L57/L58/L59 build lanes (duplicate work).**

Remaining: **GAP-1** ("Request access" copy, P3), **GAP-2** (account → Team members deep link, P3), and one
**verification walk** of the account page + team drawer (deactivate/reactivate/reset MFA/last-admin refusal) + the
session-failure retry state. No code lane is required for the audit findings themselves.

## Walk completed (2026-12-12) — run close

Live walk in the DSH sidebar (agent-run, seeded accounts) recorded in `docs/2026-12-12/WALK-ADMIN-ACCOUNT-TEAM.md`:
account page **PASS** for admin/editor/access_manager; team drawer **PASS** (deactivate → "Member deactivated.",
reactivate → "Member reactivated.", server 409 on repeat); last-admin guard **PASS** ("Add another admin first.");
session-failure state **PASS** ("We couldn't check your access. Retry"); per-role nav matrix **PASS** (no over-exposure).

GAP-1 and GAP-2 are **closed without code**: "Ask a store admin to grant it." covers request-access, and the
permission-filtered `Team members` nav item is the people entry. New defect recorded: **BUG-ADMIN-1 (P3)** — a transient
post-mutation read showed "Upstream unavailable" + stale row after a successful deactivate.

**Run state:** `complete`; archived to `docs/progress/run-state-snapshots/2026-12-12-admin-access-close.json`;
live run dir and scratch deleted.

,## Idempotency decision (2026-12-12),,Owner review rejected adding `Idempotency-Key` to the team-lifecycle routes: they are **state-idempotent and,observable** (a GET reconciles deactivate/reactivate/role/profile/MFA/remove), and a manual retry is a new intent, so a,key would not dedupe it. Keys stay where they already are: capabilities/checkout/forms (money and non-observable side,effects). Revisit only for automated retries or a duplicate invite/reset email, and then scope to those routes.,