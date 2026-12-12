# Lane plan — admin access (2026-12-12)

Spec of record: `docs/2026-12-05/ADMIN-ACCESS-AND-USER-MANAGEMENT-UX.md`.
Run: `2026-12-12-admin-access` · Base: `origin/main f5846b43` · Plan/state: `.dsh/runs/2026-12-12-admin-access/state.json` (untracked)
Ledger: `docs/progress/admin-access/coordinator.md` · Audit: `docs/2026-12-12/GAP-AUDIT-ADMIN-ACCESS.md`

## Re-scope (owner direction, 2026-12-12)

The spec's §8 work is **already built** (audit proves it with file:line). Every audit finding A1–A5, B6–B8, C9–C12
and D is **STALE — already built, no action**; the reported "menu shows a page it cannot open" symptom does not
reproduce. L57/L58/L59 build lanes are **cancelled**.

## Remaining lanes

| Lane | Scope | Walk |
|---|---|---|
| **L60 — copy gaps** | GAP-1: add a single "Request access" entry to the account panel (or record the decision that the permission-filtered nav is enough). GAP-2: link the account page to Team members when `users` is permitted. Labels/props only, no new route. | account page shows the entry for a role without `users`; a role with `users` sees the Team members link |
| **L61 — verification walk** | DSH sidebar walk (agent-run, no user clicks): account page, team drawer, deactivate/reactivate, reset MFA, last-admin refusal (UI + server response), session-failure retry state, and the admin/editor/access/customer nav matrix. Evidence → `docs/2026-12-12/WALK-ADMIN-L60.md`, `WALKS.md` | walk evidence |

## Run closure

Close the run after L60 (review + merge + gates) and L61 evidence. Then archive state
(`docs/progress/run-state-snapshots/2026-12-12-admin-access-close.json`), delete `.dsh/runs/2026-12-12-admin-access`,
clear `.dsh/current-run`, remove `.dsh/scratch/2026-12-12-admin-access`.
