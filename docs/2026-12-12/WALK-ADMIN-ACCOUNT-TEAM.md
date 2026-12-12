# Walk — admin access / account / team (live, DSH sidebar, 2026-12-12)

Stack: `origin/main` `f5846b43` (dev stack on `:3100/:8787/:5173`, ZITADEL forward up). Browser: DSH sidebar, agent-run;
seeded accounts only. End state: one tab at `/login`, signed out.

## PASS — account page (`/admin/settings/account`)

| Check | Observation |
|---|---|
| admin identity | initials `ZA`, `ZITADEL Admin`, `admin@zitadel.localhost`, store `yogastore`, role `admin`, 2FA `Off` |
| “What you can open” (admin) | 21 areas: Overview, Pages, Content, Forms, Workflows, Layouts, Orders, Auth settings, Site domain, Integrations, Team members, Content access, Login appearance, Agents, Audiences, Analytics, Feature flags, Session replay, Traces, My account, Account security |
| profile photo + display name | “Upload photo” (JPEG/PNG/WebP ≤5 MB), display-name field + **Save name** |
| account security | “Manage authenticator”, “Send password reset”, “Sign out” |
| editor (role `editor`) | nav collapses to 8 items (Overview, Pages, Content, Forms, Layouts, Agents, My account, Account security); “What you can open” lists the same 8 |
| access_manager | nav = Overview, Team members, Content access + account; page lists exactly those 5 areas |
| “request access” copy | **present**: “Need another area? Ask a store admin to grant it.” → **GAP-1 closed, no code needed** |

## PASS — team members drawer (`/admin/settings/users`)

- Row click opens the drawer: identity (initials, name, email), `Status`, `MFA`, role select, “Teams & folders”
  (“Object access is managed in Content access”, “Open Content access”), actions: **Save name / Deactivate / Remove from
  store / Reset MFA / Send password reset**, and the note “Deleting an account is not available yet; deactivate instead.”
  (matches the owner decision that hard delete is deferred).
- **Deactivate** (warm) → row flips to `inactive`, banner **“Member deactivated.”**
- **Reactivate** → row back to `active`, banner **“Member reactivated.”** (analyst restored; verified
  `GET /api/auth/yogastore/users` → `USER_STATE_ACTIVE`)
- Server cross-check: repeat deactivate → **409 `CONFLICT` — “User is already deactivated”** (correct, coded).

## PASS — last-admin guard

Opening the **admin** row and clicking **Deactivate** renders **“Add another admin first.”** for the self/last-admin
case; the account is unchanged. (Server guard: `scope/last-admin.ts`, refusals at `routes/team.ts:336/385/479`.)

## PASS — session-failure retry state (the reported “page says no role” bug)

With `/api/auth/yogastore/session` forced to fail (in-page fetch stub, no product change), the account page renders:

```
We couldn't check your access.
Retry
```

It does **not** print a role message. Reload extends the check normally again. This is the honest state the spec asked for
(`useAdminRouteState` + `AdminWriteStateNotice`).

## Defect found

**BUG-ADMIN-1 (P3, transient/reliability):** the first deactivate of the session (cold origin) returned to the UI as
**“Upstream unavailable”** while the mutation had in fact succeeded, and the list kept the stale `active` row — the user
cannot tell success from failure and there is no retry on that banner. Warm retries work and show the right banners.
Server evidence: the follow-up call returns `409 “User is already deactivated”`. Root-cause family: cold-start/transient
origin timeouts (see ISSUES **OP-01/OP-03**); fix is a retry/“reload list” affordance on a transient mutation result.

## Gaps decided (no code change)

- **GAP-1** “Request access” — already covered by “Ask a store admin to grant it.” ❌ no action.
- **GAP-2** account → Team members deep link — the permission-filtered `Team members` nav item is the entry; the account
  page is self-service. ❌ no action (recorded).
