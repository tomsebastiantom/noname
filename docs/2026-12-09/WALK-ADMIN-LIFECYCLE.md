# W-ADMIN-LIFECYCLE — live walk (2026-12-10)

**Head:** `b26bc59f` · **Stack:** as W-ADMIN-NAV.

## Deactivate → login blocked → reactivate → login works

1. Admin → Team members → row `trace@zitadel.localhost` → drawer → **Deactivate**. Row and drawer state become
   `inactive`.
2. `POST /api/auth/yogastore/login` for `trace@zitadel.localhost` → **401**
   `{"error":"Invalid email or password","code":"UNAUTHORIZED"}`.
3. Drawer now offers **Reactivate** → click. State returns `active`; the success notice is “Member reactivated.”
4. Same login → **200**, access token returned for the trace user.

**PASS.**

## Last-admin guard (UI affordance; server is the authority)

Admin opens their own row: **Deactivate** and **Remove from store** are disabled with
“Add another admin first.” The role select is not a path to demote the last admin. **PASS** — the UI mirrors the
server 1→0 rule; the server lock/refusal is unit + DB-lock tested.

## Access-manager cap (UI affordance)

Signed in as `access@zitadel.localhost` (access_manager), open the admin row: Display name **Save name**,
Deactivate, Remove from store, Reset MFA and Send password reset are all disabled with
“Only a store admin may perform account actions on a store admin.” The role select lists only
access_manager/publisher/editor/analyst/replay_viewer/trace_viewer/flags_manager — **no admin**. **PASS.**

## Reset MFA with no factor

Access manager → `trace@` → **Reset MFA** → 200, UI “MFA reset.”; the audit row records
`auth.user.mfa_reset`, `before.mfaEnrolled:false`, `after.removed:false`, `factor:"totp"`. **PASS** — no false
success from a failed presence read (the removed flag is honest; the success copy is generic, P2 copy).

## Audit evidence (Postgres, 2026-12-10)

Latest `evidence_audit_events` rows for `auth.user.%`:

| action | actorType | subjectType | before | after |
|---|---|---|---|---|
| `auth.user.deactivated` | user | user | trace_viewer / ACTIVE | trace_viewer / INACTIVE |
| `auth.user.reactivated` | user | user | trace_viewer / INACTIVE | trace_viewer / ACTIVE |
| `auth.user.mfa_reset` | user | user | mfaEnrolled:false | removed:false, mfaEnrolled:false |
| `auth.user.password_reset_requested` | user | user | admin role/state | passwordResetRequested:true |

Actor id `398655937177124900` (admin) or `399165264765124654` (access manager); subject id
`399165283991814190` (Henry Trace). **PASS** — human actions carry `user`/`user`, before/after and the action name.

## Not proved here

- **2→1 admin demotion** (needs a second admin) and **remove from store** (would revoke a demo role) were not run
  live; both are covered by the L57 route tests and the DB advisory-lock test. The live walk proved the 1→0
  affordance is disabled and the server guard is tested.
- **Hard delete** is deferred by owner decision; no route.
- **Existing sessions** of a deactivated user were not checked for token-expiry behaviour; deactivate blocks new
  logins (proved), and the platform does not claim instant logout.

**Evidence:** browser text/state, `login-trace*` JSON in `.dsh/scratch/2026-12-09-admin-access/`, and the
`evidence_audit_events` query above.
