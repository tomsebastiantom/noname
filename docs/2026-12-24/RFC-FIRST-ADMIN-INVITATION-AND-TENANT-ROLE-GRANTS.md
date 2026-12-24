# RFC — first-admin invitation and tenant project-role grants (B1)

**Status:** Proposed — **Option A only selected by owner (2026-12-24)**; implementation not started.
**Date:** 2026-12-24 (America/New_York)
**Area:** `domains/tenant-registry` provisioning, `domains/auth` identity + transactional mail,
project-role assignment, platform onboarding, self-serve signup, tenant Team invites
**Fixes:** B1 in [LOCALE-ONBOARDING-CLOSURE.md](./LOCALE-ONBOARDING-CLOSURE.md) and
[WALK-LOCALE-ONBOARDING.md](./WALK-LOCALE-ONBOARDING.md)
**Related:** [SIGNUP-SELF-SERVE.md](../2026-12-08/SIGNUP-SELF-SERVE.md) ·
[PLATFORM-CONSOLE.md](../2026-11-12/PLATFORM-CONSOLE.md) ·
[TENANT-PROVISIONING-RFC.md](../2026-11-12/TENANT-PROVISIONING-RFC.md) ·
[EMBEDDED-LOGIN.md](../2026-07-25/EMBEDDED-LOGIN.md) ·
[RFC-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md](../2026-12-23/RFC-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md)

> **Owner correction (2026-12-24).** This RFC is **Option A only**: create the human **ACTIVE**
> at invite time with a server-generated random password (in memory only), grant its roles, ask
> ZITADEL for a password-reset code (`returnCode`), and send a Noname-branded set-password email
> using the existing `/login` reset view. **No** app-owned invitation token/table, **no** accept
> state machine, **no** create-at-accept, **no** native ZITADEL init flow for new tenants, and
> **no** ZITADEL email/SMTP dependency. The earlier note that ZITADEL project roles can be granted
> to an `INITIAL` user is technically true (verified) but is **not used** here; new tenants never
> create `INITIAL` users.

## 1. Summary

A tenant's first admin (platform onboarding invitee or signup owner) and an invited Team member
cannot currently reach the product's login/dashboard because invite-first creates a passwordless
ZITADEL user in `USER_STATE_INITIAL`, and the embedded login only works for `ACTIVE` users. A
second, independent defect is that tenant orgs receive only the `eval_reader` project role in their
project grant, so app roles (`admin`, `editor`, …) cannot be granted on a fresh tenant.

This RFC fixes both with **existing** state and mechanisms:

1. **Human + roles at invite, ACTIVE.** The provisioning `invite` step (and Team invite) creates or
   reuses a ZITADEL human in the tenant org **ACTIVE** with a 32-byte random password generated in
   memory and passed once to ZITADEL `AddHumanUser`; the password is never stored, logged, or
   emailed. It adds `ORG_OWNER` (first admin) and the intended project roles before sending mail.
2. **Tenant project-role catalog.** The tenant project grant carries all tenant-grantable project
   roles from one catalog (platform roles + declared vertical role keys + `eval_reader`), and
   existing grants are expanded idempotently.
3. **Set password through existing ZITADEL reset code + existing `/login` reset route.** The invite
   step asks ZITADEL for a one-time password-reset code (`returnCode: {}`); Noname builds
   `{tenantOrigin}/login?userID=<id>&code=<code>&orgID=<org>&redirect=%2Fadmin` and sends a branded
   email through the existing notifications transport. The invitee sets a password with the
   existing `LoginResetView` and `POST /api/auth/:slug/password-reset/confirm` route; ZITADEL
   validates and consumes the code. No new page, route, token, table, or state machine.
4. **No ZITADEL email dependency.** Remaining `sendLink` callers (Forgot password and Team invite)
   move to `returnCode` + Noname notifications as part of this RFC, so no active auth flow requires
   ZITADEL SMTP. `emailQueued` keeps its "enqueued, not delivered" meaning.
5. **Legacy repair.** Existing `INITIAL` owners cannot be activated through admin APIs in this
   ZITADEL build, and existing tenant grants are narrow. An explicit, dry-run-first repair command
   expands grants and converts `INITIAL` owners to the Option A flow (delete + recreate `ACTIVE`,
   re-grant, new set-password link). No native ZITADEL init flow is used.

No database migration, no new tables, no new endpoints, no new tokens, no new server-side
acceptance state. Provisioning/signup state machines and their retry/step reporting stay as they are.

## 2. Current behavior and verified findings

### 2.1 B1 root cause chain

- [`ensureHumanAdmin`](../../packages/server/src/domains/tenant-registry/provisioning/adapters/zitadel.ts)
  calls `POST /management/v1/users/human` with no password, producing a `USER_STATE_INITIAL`
  user, then adds only the ZITADEL org role `ORG_OWNER` via
  `POST /management/v1/orgs/me/members`.
- The embedded login (`loginWithCredentials` in
  `packages/server/src/domains/auth/adapters/zitadel/client.ts`) uses OIDC authorize + ZITADEL
  Session API + code exchange. The token endpoint refuses `INITIAL` users with
  `Errors.User.NotFound`.
- `password_reset` also refuses `INITIAL` users with `User is not yet initialized`; so the invite
  copy "use Forgot password" was impossible to follow.
- `ORG_OWNER` is a ZITADEL org role; app permissions come only from project roles
  (`ROLE_PERMISSIONS` in `packages/auth/src/permissions.ts`: `admin`, `editor`, …). Provisioning's
  `identity` step calls `ensureProjectGrant(record.orgId, ["eval_reader"])`; ZITADEL rejects
  project-role grants not included in the tenant's project grant (`Errors.Project.Role.NotFound`).
- The original design assumed ZITADEL's hosted activation flow
  ([PLATFORM-CONSOLE.md](../2026-11-12/PLATFORM-CONSOLE.md)), while
  [EMBEDDED-LOGIN.md](../2026-07-25/EMBEDDED-LOGIN.md) decided product users never use ZITADEL's
  hosted login UI. The set-password email was an explicit unbuilt handoff in
  [SIGNUP-SELF-SERVE.md](../2026-12-08/SIGNUP-SELF-SERVE.md) §6.
- There is already a working in-repo pattern: `inviteHumanUser` creates an **ACTIVE** user with a
  random temporary password, requests a ZITADEL password-reset email, and `inviteTeamUser` grants
  the project role. It is used by Team invites, not by first-admin provisioning.

### 2.2 Live probes (2026-12-24, running stack, no ZITADEL SMTP configured)

| Probe | Result |
|---|---|
| `INITIAL` owner login (`walk-fr2`) | `400 AUTH_FAILED`, `Errors.User.NotFound` |
| Forgot password for `INITIAL` owner | `503` — `password_reset -> 400 User is not yet initialized` |
| `invite_code` returnCode -> `invite_code/verify` -> v2 `SetPassword` -> v1 `/password/_initialize` | All HTTP 200/OK (or 400 on `_initialize`), user stayed `USER_STATE_INITIAL`; login still `Errors.User.NotFound` |
| `ACTIVE` user: app management token `password_reset { returnCode: {} }` -> existing `/password-reset/confirm` -> login | All succeeded: 6-char code returned, password set, chosen password logs in, old password rejected |
| Admin v2 `SetPassword` (no code) on `ACTIVE` user -> `loginWithCredentials` | Succeeded; chosen password works, old password rejected |
| Fresh tenant `walk-fr3` with grant `["eval_reader"]`; `upsertUserProjectRoles(["admin"])` | Failed `400 Errors.Project.Role.NotFound`; succeeded after grant expanded with staff roles |
| Project role grant to an `INITIAL` user | Succeeded (roles are stored; unused by Option A) |
| Existing Team invite (`POST /api/auth/yogastore/users/invite`) | `201`; invited user state `USER_STATE_ACTIVE` |

ZITADEL source (`main`): `HumanVerifyInitCode` is called only from the hosted login handler
(`internal/api/ui/login/init_user_handler.go`), not from a public v2 API; the general user write
model moves `INITIAL -> ACTIVE` only on `HumanInitializedCheckSucceededEvent`. Native init therefore
requires ZITADEL's hosted UI; it is rejected for new tenants in this RFC.

## 3. Goals

- An owner invited by platform onboarding or signup can click one branded email link, set a
  password, sign in, and land on `/admin` with the full tenant-admin navigation (no tenant
  onboarding route, no site fallback).
- Every tenant staff role grant works on a fresh non-demo tenant; the project grant catalog is
  complete and maintained idempotently.
- No app-owned invitation token/table/state machine; no new login page/route; no new DB migration.
- No ZITADEL SMTP/email dependency for active auth flows; Noname owns the branded email and its
  `emailQueued` reporting.
- Existing provisioning/signup step state, retries, idempotency and replay semantics are preserved.
- Legacy `INITIAL` owners and narrow grants have an explicit, repeatable repair path.

## 4. Non-goals

- Native ZITADEL init/invite hosted flow, or granting roles to `INITIAL` users as the activation
  mechanism.
- App-owned invitation records/tokens, an accept endpoint, or a `pending -> accepting -> accepted`
  acceptance state machine.
- Create-at-accept (account created only when the invitee types a password).
- Pending-vs-accepted invitation tracking and excluding pending invites from the last-admin count
  (residual; see §12).
- Platform operator invite (`POST /api/platform/operators/invite`) and platform human operator
  seeding; kept on its existing path (`ensurePlatformOperator` remains separate).
- Passwordless/external-IdP login, customer self-registration, Team UI redesign.
- Changing ZITADEL's default 1h password-reset-code expiry.
- ZITADEL SMTP configuration or ZITADEL-branded email; the chosen path deliberately does not use it.

## 5. Decisions

| # | Decision | Rationale |
|---|---|---|
| **D1** | **Option A only.** New first admins and invited staff are created **ACTIVE** at invite time with a 32-byte random password generated by Noname in memory and passed once to ZITADEL. New code never creates `INITIAL` users. | Avoids the `INITIAL` dead end, avoids new tokens/state, avoids ZITADEL hosted UI. There is no separate activation/pre-grant step: the password is one added field in the existing human-create call and roles are granted directly to the `ACTIVE` user; the only user-facing step is the ordinary set-password link click. |
| **D2** | ZITADEL performs the identity write, password hashing, org/project-role storage and reset-code validation. Noname orchestrates the calls, generates the random password, owns role policy and sends all email. | Matches the existing boundary: ZITADEL owns identity credentials; Noname owns login UX, role semantics and mail. |
| **D3** | **Tenant project role catalog** is one source of truth: `PLATFORM_ROLES` keys + declared vertical role keys (`ALL_VERTICAL_MANIFESTS`) + `eval_reader`. `ensureProjectGrant` creates or **updates** the grant to include the catalog (union with existing roles). | Fixes the independent grant defect and all tenant staff invites; avoids hand-maintained drift with `init:zitadel`. |
| **D4** | First admin receives `ORG_OWNER` (ZITADEL org role, customer ownership) **and** project roles `admin` plus the default vertical operator bundles. Today that is `["admin", "commerce:operator"]`, matching `DEMO_ADMIN_ROLE_KEYS`. `ORG_OWNER` is never mapped to app permissions. | App permissions are project roles; the demo admin already has `admin` + `commerce:operator`. |
| **D5** | Set-password link = ZITADEL `password_reset { returnCode: {} }` + Noname-branded email carrying `{origin}/login?userID=<id>&code=<code>&orgID=<org>&redirect=%2Fadmin`. The invitee uses the **existing** `LoginForm` reset view and existing `POST /api/auth/:slug/password-reset/confirm` route; no new endpoint/page. | Reuses ZITADEL single-use/expiry and the existing reset UX; keeps `emailQueued`; no ZITADEL SMTP. |
| **D6** | Invitation orchestration stays in the existing provisioning `invite` step and existing signup/team flows. The `invite` step **ensures the tenant project grant first** (the async `identity` run may not have finished when create-with-invitee calls `invite`), then creates/ensures the human and grants `ORG_OWNER` + project roles. The calling invite path (platform HTTP handler, signup owner invite, Team invite) then uses an auth-owned `SetPasswordLinkIssuer` to request the `returnCode` and build the URL, and mails it. The code is never persisted. | `provisioning.start` ensures the org in the request thread; `invite` can run before the queued `identity` step. Grant-first ordering makes role grants reliable; code/mail stay out of the provisioning domain and are only requested after roles succeed. |
| **D7** | Signup owner gets the same branded set-password email after ready (the ready copy can keep Forgot-password guidance as a fallback). Team invites keep their existing welcome notification and replace the ZITADEL reset email with the Noname set-password email. | One mechanism; primary path lands `/admin`; no ZITADEL SMTP. |
| **D8** | Forgot password moves from ZITADEL `sendLink` to `returnCode` + Noname mail; it keeps the constant-response/no-enumeration behavior, no redirect to `/admin` (customer accounts are not forced into admin). Team/first-admin invite links carry `redirect=%2Fadmin`. | Removes the last ZITADEL email dependency and keeps reset behavior safe for all account types. |
| **D9** | Existing-user rules at invite: **no user in org** -> create `ACTIVE` + roles; **existing `ACTIVE` user** -> reuse, add `ORG_OWNER`/roles (union of project roles), send a new set-password link (does not change the password until clicked); **existing `INITIAL` user** -> fail the invite step with a typed `INITIAL` reason and point to the repair command; never silently delete in the request path. | Idempotent retries/resends; avoids duplicate email users; legacy `INITIAL` is an explicit repair. |
| **D10** | No new database tables, migrations, routes, login views, or app tokens. Wire shapes stay as they are (`PlatformInviteResult` already has `email`, `status`, `userId?`, `emailQueued?`; Team invite returns `{userId}`; Forgot password returns `{ok:true}`). | Keeps the change small and reviewable; no new state machine. |
| **D11** | Pending-invite semantics are **not** added. An invited user is `ACTIVE` from invite and counts as an active admin in the existing last-admin guard; roster shows active. Documented residual; adding pending tracking would be new state and is out of scope. | Owner rejected new token/state; existing Team invites already have this behavior. |
| **D12** | Repair is an explicit CLI, dry-run by default: expand all tenant grants to the catalog; convert `INITIAL` first admins to `ACTIVE` + roles + fresh set-password link (delete/recreate, update provisioning step detail, audit). No native init, no auto-run on boot. | `INITIAL` cannot be activated via admin APIs; safe, repeatable production repair. |
| **D13** | Dev-only link logging flag `AUTH_SET_PASSWORD_LINK_LOG=1` (refused when `NODE_ENV=production`) logs the set-password/reset URL for walk/dev; existing `SIGNUP_VERIFICATION_LINK_LOG` stays for signup verification links. Codes/passwords are never logged in production. | Local stack has no mail credentials; matches existing dev affordance pattern. |

## 6. Flows

### 6.1 Platform onboarding with `inviteeEmail`

1. Operator `POST /api/platform/tenants {slug, defaultLocale, inviteeEmail?, idempotencyKey}`;
   `provisioning.start` validates the locale, ensures the ZITADEL org in the request thread, creates
   the record and enqueues the run (steps: directory, identity, eval_account, layouts, site_locale).
2. `inviteFirstAdmin` calls `provisioning.invite(orgId, email)`:
   - ensure tenant project grant has the **full catalog** (create or update; verify readback);
   - `ensureActiveHumanAdmin`: search by email in org; if absent, generate 32-byte random password
     and create `ACTIVE` with `email.isVerified: true`; if present `ACTIVE`, reuse; if present
     `INITIAL`, fail typed;
   - add `ORG_OWNER` org membership; grant first-admin project roles (union with any existing
     project roles); record credential/audit rows;
   - return the record (the `invite` step carries `detail.userId` / `detail.email`).
   The HTTP invite path then resolves the current slug, has the `SetPasswordLinkIssuer` request a
   ZITADEL password-reset code (`returnCode: {}`) and build
   `/login?userID&code&orgID&redirect=%2Fadmin`.
3. Mailer sends the Noname-branded "set your password" email; result
   `{email, status:"invited", userId, emailQueued}`; `steps.invite` merged with
   `{status:"done", detail:{userId,email}}`. `emailQueued` is transport acceptance only.
4. Invitee opens the link (on the tenant host), sees the existing reset view, chooses a password;
   `POST /api/auth/:slug/password-reset/confirm` calls ZITADEL `SetPassword` with code; existing
   login form then signs in; `redirect=/admin` lands the dashboard.

Failure ordering: grant -> human -> `ORG_OWNER` -> project roles -> code/link -> mail. If a grant/
user/role step fails, the existing `invite` step/result reports failure and the operator can retry
(or re-POST invite). If only code/mail fails, the account and roles are complete and `emailQueued`
is `false` (or the invite step reports mail failure); the operator re-invites. No link is sent
until the user has its roles, so an ACTIVE user cannot be left with an unknown password and a live
admin link at the same time.

### 6.2 Per-row invite / resend

`POST /api/platform/tenants/:orgId/invite {email}` is an explicit operator action (`fresh=true`):
it repeats 6.1, requests a new code (invalidating the previous one), re-sends the set-password
email, and returns the invite result. The idempotent create replay (`fresh=false`) keeps existing
behavior: if the invite step is already `done` for that address, it reports the prior invite without
sending a second mail.

### 6.3 Signup owner

1. `POST /api/signup` and the verification link are unchanged (existing token/state).
2. `signup/service.ts` `inviteOwner` calls `provisioning.invite` -> same ACTIVE human + `ORG_OWNER`
   + first-admin roles; then issues the set-password link via the same `SetPasswordLinkIssuer` and
   sends the branded set-password email (redirect `/admin`) through the existing platform mailer;
   logs `emailQueued`/link (dev flag).
3. Ready screen keeps its existing "use Forgot password" fallback and can mention the emailed
   set-password link; Forgot password now works because the user is `ACTIVE` (and uses Noname mail
   after 6.5). No separate signup invitation state.

### 6.4 Team invite

`POST /api/auth/:orgId/users/invite {email, role}`:
- `inviteHumanUser` creates the `ACTIVE` user with random password (existing behavior);
- project role is granted via `upsertUserTeamRole` (existing; requires the tenant project grant
  catalog, see §7);
- instead of `requestPasswordResetEmail` (`sendLink`), request a `returnCode` via the same
  `SetPasswordLinkIssuer`, then send the branded set-password email (redirect `/admin`) through the
  tenant-org notifications path; keep the existing welcome notification unchanged.
- Existing-user conflict behavior stays as currently implemented (duplicate email in org ->
  Conflict); pending invite = ACTIVE (D11 residual).

### 6.5 Forgot password

`POST /api/auth/:orgId/password-reset/request`:
- look up the user by email (unchanged);
- if found: request `returnCode`, build the existing reset URL (no `/admin` redirect), mail via
  Noname notifications (tenant org sender); if the code request or mail fails, log and still answer
  the constant success (no enumeration oracle);
- if not found: no code, no mail, same success.
- `POST /api/auth/:orgId/password-reset/confirm` is unchanged (`setPasswordWithVerificationCode`).

### 6.6 Repair (one-time command)

`pnpm platform:repair-first-admins` (dry-run prints planned work; `--apply` executes; `--grants-only`
or `--initial-only` narrows):
1. For every tenant org (not the platform org), ensure the full project-grant catalog (idempotent
   union update) and report changes.
2. For every `INITIAL` human who is `ORG_OWNER` of a tenant org (and/or referenced by
   `tenant_provisioning.steps.invite.detail.userId`):
   - dry-run reports org/email/userId;
   - `--apply`: delete the `INITIAL` ZITADEL user (never initialized, no usable credential), create
     an `ACTIVE` replacement via the same invite path (random password, verified email, `ORG_OWNER`
     + first-admin roles), request a fresh code, email the set-password link, update the
     provisioning step detail's `userId` and record audit.
3. Re-running is a no-op for converted users/expanded grants.

## 7. Role catalog, grants and first-admin roles

### 7.1 Catalog

One exported catalog (e.g. `TENANT_PROJECT_ROLE_KEYS` / a `tenantProjectRoleKeys(verticalRoleKeys)`
helper in `@noname/auth`) is the single source for:

- tenant role keys: `PLATFORM_ROLES` / `ROLE_PERMISSIONS` keys — `admin`, `access_manager`,
  `publisher`, `editor`, `analyst`, `replay_viewer`, `trace_viewer`, `flags_manager`, `customer`;
- vertical role keys: all keys declared by `ALL_VERTICAL_MANIFESTS` (`commerce:viewer`,
  `commerce:operator`, future verticals);
- service role `eval_reader`.

Platform-only roles (`platform_operator`, `eval_operator`) stay on the platform project and are
never included in tenant grants. `scripts/init/zitadel-oidc.ts` uses the same catalog when creating
project roles (replacing its hand-maintained `PLATFORM_PROJECT_ROLES` list); a guard test asserts the
catalog equals `PLATFORM_ROLES` + every `ALL_VERTICAL_MANIFESTS[].roles` key + `eval_reader`.

### 7.2 Project grant maintenance

- `ensureProjectGrant(orgId, roleKeys)`:
  1. ensure each role exists on the project (idempotent create; Already-Exists tolerated);
  2. search the project's grants by `grantedOrgId`; if absent create with `roleKeys`; if present
     compute `roleKeys` union existing `grantedRoleKeys` and update via
     `PUT /management/v1/projects/{projectId}/grants/{grantId}` (never drop an existing role);
  3. bounded readback (`grants/_search`; existing 6 x 250 ms retry pattern) until every role in
     `roleKeys` is visible; throw the existing `ContractError` after the bound;
  4. return only after readback (the grant is visible for role assignment).
- `provisioning.run` identity step calls it with the full catalog. `provisioning.invite` calls it
  first with the full catalog (D6), so create-with-invitee works even before the queued run reaches
  `identity`.
- `scripts/init/zitadel-oidc.ts` ensures the catalog roles exist on the project; fresh provisioning
  also ensures them (existing behavior).
- Existing grants are expanded by the repair command (§6.6); the first fresh provisioning creates the
  full grant. No migration is needed (ZITADEL state, not Postgres).

### 7.3 First-admin role assignment

- `ORG_OWNER` via `POST /management/v1/orgs/me/members` (existing; first admin only).
- Project roles: `FIRST_ADMIN_ROLE_KEYS = ["admin", "commerce:operator"]` (matches
  `DEMO_ADMIN_ROLE_KEYS`; future verticals add their default operator bundle).
- Assignment uses the existing `zitadel.authorization.v2.AuthorizationService` writer
  (`upsertUserProjectRoles`) with the project id `ZITADEL_PROJECT_ID`; for an existing user, union
  its current project roles with `FIRST_ADMIN_ROLE_KEYS` (do not drop existing roles).
- `ORG_OWNER` alone is never considered app admin; the project role `admin` is what unlocks
  `/admin` and the admin manifest.
- `recordCredential` audit: record `ORG_OWNER` and the granted project role keys.

## 8. Components and expected changes

| Area | Expected changes |
|---|---|
| `packages/auth/src/...` | Export the tenant project-role catalog (or helper) and first-admin role constant; tests for catalog completeness. |
| `scripts/init/zitadel-oidc.ts` | Create project roles from the shared catalog instead of a second hard-coded list. |
| `packages/server/src/domains/tenant-registry/provisioning/adapters/zitadel.ts` | `ensureActiveHumanAdmin` (v2 `/users/human` with password + verified email; split from platform-operator `ensureHumanAdmin`); `ensureProjectGrant` union/update + readback; role-ensure/union helper; keep `ensurePlatformOperator` on its old path. |
| `packages/server/src/domains/tenant-registry/provisioning/service.ts` | `identity` uses full catalog; `invite` ensures grant, active human, ORG_OWNER, first-admin roles, returns record; no code/mail state in the service. |
| `packages/server/src/domains/tenant-registry/provisioning/http/api.ts` + `ports.ts` | Invite path resolves current slug, requests code/link through the injected `SetPasswordLinkIssuer`, sends mail; existing replay/explicit resend rules; `emailQueued` unchanged; audit unchanged. |
| `packages/server/src/domains/tenant-registry/signup/service.ts` | `inviteOwner` requests the link through `SetPasswordLinkIssuer` and sends the set-password email via the platform mailer; logs queued/failed; ready flow unchanged otherwise. |
| `packages/server/src/domains/auth/adapters/zitadel/users.ts` | Add `requestPasswordResetCode` (`returnCode: {}`) and URL builders (`redirect` param); `inviteHumanUser` uses returnCode + mailer; `requestPasswordResetEmail` (`sendLink`) no longer used by active flows; `setPasswordWithVerificationCode` unchanged. |
| `packages/server/src/domains/auth/identity-service.ts` + HTTP routes | Own the `SetPasswordLinkIssuer` (ZITADEL `returnCode` + URL builder); Forgot password uses it + Noname mail (constant response); Team invite sends the set-password email; existing reset confirm/login routes unchanged. |
| `packages/server/src/composition/signup.ts` (or a small auth-mail composition) | Build the branded set-password/reset email through `notifications.enqueueEmail`; dev-only link log flag; shared mailer for invite/team/forgot; inject into provisioning and auth. |
| `packages/workers/src/routes/route-manifest.ts` | No change: no new public endpoints; existing reset-confirm/forgot routes already declared. |
| `packages/contracts/src/...` | No wire-shape changes; comments for `emailQueued` invite semantics/links. |
| `packages/catalog/src/core.ts` | Signup ready copy only if wording changes (keeps Forgot password fallback); no new screens. |
| `scripts/` + `package.json` | `platform:repair-first-admins` repair CLI (dry-run/apply); tests. |

No migration, no new table, no new route, no new login view.

## 9. Security and failure handling

### 9.1 Random password

- Generated with `crypto.randomBytes(32)` (`base64url`) inside the invite step, passed only to
  ZITADEL `AddHumanUser`; never written to Postgres, logs, error messages, or email.
- ZITADEL hashes it; only the hash lives in ZITADEL. It is invalidated by the invitee's chosen
  password via the set-password link (verified live: old password rejected, chosen password logs
  in).
- 256-bit entropy; effectively "create a locked account". Server errors must not echo request
  bodies; do not enable request-body logging in the adapter.
- Same pattern as existing `inviteHumanUser`; not a new class of credential handling (login/register
  already pass user passwords through the API to ZITADEL).

### 9.2 Set-password code and link

- The 6-character code is ZITADEL's existing password-reset code (default 1h expiry, uppercase +
  digits); Noname does not mint or store it. Requesting a new code invalidates the previous one.
- Link format: `{origin}/login?userID=<id>&code=<code>&orgID=<org>&redirect=%2Fadmin`; the existing
  `LoginForm` reset view handles `userID`+`code`; `safeRedirect` accepts `/admin`.
- Never log the code/link in production; `AUTH_SET_PASSWORD_LINK_LOG=1` only (refused in
  production) for dev stacks without mail.
- The link is a one-time credential; expired/reused code: ZITADEL refuses; invitee uses Forgot
  password or a fresh platform/team invite. No new confirm endpoint or acceptance state.
- Existing reset-confirm route stays public, host-resolved, unchanged.

### 9.3 Failure matrix

| Failure | State / behavior |
|---|---|
| Project grant missing / update fails | `invite` fails before human creation; retry; typed error; operator/repair expands grant. |
| Human creation fails | `invite` fails; retry (idempotent by email); no mail sent. |
| `ORG_OWNER` or project-role grant fails | `invite` fails; retry. No set-password code/mail requested until roles succeed, so no live admin link without role. |
| Code request fails | Human+roles exist; result `status:"invited"`, `emailQueued:false`; operator re-invites; audit/log. |
| Mail enqueue/relay fails | `emailQueued` reports transport acceptance only (`true` = accepted, `false` = not queued); dev comms unconfigured remains a recorded boundary; link available in dev via flag/delivery row. |
| Create replay (`fresh=false`) with prior invite done | Prior result returned, no second email. |
| Explicit invite/resend (`fresh=true`) | New code requested (old invalidated), email sent, result returned. |
| Existing `ACTIVE` user | Reused; roles unioned; new code/link sent; password unchanged until clicked. |
| Existing `INITIAL` user | Typed invite failure naming `INITIAL`; repair command; no duplicate creation or silent deletion. |
| Same email in two orgs / duplicate username | Validate ZITADEL behavior during implementation; if creation conflicts, surface typed failure and document; no cross-org merge. |
| Forgot password unknown email | Constant success; no mail; no code. |
| Forgot password known email, code/mail fails | Constant success; log; no existence leak. |
| Role grant transient `Project role not found` after grant update | Ensure grant readback first; bounded retry on the role-grant call before failing the invite. |

### 9.4 Email verification semantics

`AddHumanUser` sets `email.isVerified: true` at invite, matching `registerHumanUser` / existing team
invites. The mailbox is proven when the invitee completes the set-password link; until then no
password is known. Strict pre-verification would require a different flow and is out of scope.

## 10. Implementation phases

1. **P1 — Project-role catalog and grants.** Shared catalog + guard tests; `ensureProjectGrant`
   union/update + readback; `init:zitadel` role creation uses catalog; `identity` passes full
   catalog; adapter/service tests (create, existing-grant update, union, readback lag, role keys,
   platform-only exclusion). This phase alone fixes tenant staff role assignment.
2. **P2 — First admin ACTIVE + roles.** Split `ensureActiveHumanAdmin` from platform-operator path;
   `provisioning.invite` ensures grant, ACTIVE user, `ORG_OWNER`, first-admin project roles (union);
   `run` catalog; existing-user rules (D9); role-grant retry; tests for create/reuse/INITIAL/role
   failure; fresh-tenant live probe.
3. **P3 — Set-password link and mail.** Auth `returnCode` code/link helper; branded set-password
   email used by platform onboarding, per-row invite, signup owner, Team invite; Forgot password
   migration to Noname mail; dev link flag; `emailQueued` and copy; remove `sendLink` from active
   flows; tests for link URL, redirect, email content, enqueue semantics, no-enumeration Forgot
   password, expired/reused code handling; verify no ZITADEL email call.
4. **P4 — Repair CLI and closure.** `platform:repair-first-admins` dry-run/apply for grants and
   legacy `INITIAL` owners; idempotency; audit; docs; fresh reset + seed + live walk (§11); update
   LOCALE walk/closure references and progress docs.

No migration; expected files are confined to the areas in §8.

## 11. Acceptance checklist and live walk

Static/unit gates on the merged head: full typecheck, biome, contracts (route counts unchanged),
surface, affected suites + guards, DB-free integration where applicable.

Fresh reset + seed, then live walk:

- **Platform onboarding:** create tenant with non-English default + invitee; invite result
  `status:"invited"`, `emailQueued:true`; delivery row/email body contains
  `/login?userID=...&code=...&orgID=...&redirect=%2Fadmin`; open it in the browser -> reset view ->
  set password -> sign in -> `/admin`; full tenant-admin nav; no tenant onboarding route; ZITADEL
  user `ACTIVE`, org member `ORG_OWNER`, project roles include `admin` (+ commerce operator); tenant
  project grant has the full catalog; no ZITADEL email used.
- **Signup:** `/signup` -> verify -> ready; set-password email queued/sent with redirect `/admin`;
  link -> reset -> login -> `/admin`; owner roles/grant as above; no onboarding route; existing
  unprefixed default serving still holds.
- **Team invite on a fresh tenant:** admin invites editor; invite email link -> reset -> login;
  editor sees the projected limited nav; role stored in ZITADEL; non-demo tenant grant catalog
  present; welcome notification unchanged; no ZITADEL sendLink.
- **Forgot password:** known ACTIVE user -> Noname email link -> reset -> login; unknown address ->
  same response, no mail; old password replaced; no ZITADEL sendLink.
- **Existing users:** invite an existing ACTIVE user -> no duplicate, roles unioned, link works;
  invite an existing `INITIAL` owner -> typed failure; repair dry-run then `--apply` -> `ACTIVE`,
  roles, link, login; second apply no-op.
- **Expiry/resend:** resend via platform row or Team invite invalidates the old link; old link
  rejected; expired code -> Forgot password or resend works; invite link has `redirect=/admin` and
  lands dashboard after reset.
- **Negatives/security:** operator's own email still rejected by onboarding; invalid email/role
  rejected; no secret in logs/delivery rows except the link itself (dev flag); `emailQueued` not
  "delivered"; repair dry-run writes nothing.
- **No ZITADEL email:** with ZITADEL SMTP absent, all four flows above succeed through Noname
  notifications/dev link logs.

## 12. Risks, residuals and mitigations

| Risk / residual | Impact | Mitigation / status |
|---|---|---|
| Pending invite is ACTIVE and counts as active admin | A sole admin could leave while an unaccepted invitee holds `admin`; existing Team-invite behavior | Accepted residual (D11); invitee can use Forgot password/reset link; do not add state in this RFC. |
| ZITADEL reset code default 1h expiry | Invite link expires; user needs Forgot password or re-invite | Documented in email copy; re-invite/Forgot password issue fresh codes; expiry is ZITADEL policy (no app token). |
| `ACTIVE` + random bootstrap password | If anything logs it or code leaks | Generated in memory only; never DB/log/mail; 256-bit; replaced at set-password; tests/guards; same pattern as Team invite. |
| Email marked verified at invite | Verification precedes mailbox click | Mailbox proven at set-password link; matches existing `inviteHumanUser`; not a new risk. |
| Legacy `INITIAL` owners | Cannot log in; admin APIs cannot activate | Repair CLI delete/recreate `ACTIVE` + roles + link; dry-run/apply; no native init. |
| Narrow existing tenant grants | Role grants fail with `Errors.Project.Role.NotFound` | Catalog + idempotent union repair; grant-first ordering in `invite`; tests. |
| Existing email in another tenant org | ZITADEL username/email uniqueness behavior not yet tested | Implementation spike with two orgs; typed conflict handling; document if ZITADEL forbids reuse. |
| Vertical role bundles for first admin | Commerce admin needs `commerce:operator`; wrong set may over/under-grant | Explicit `FIRST_ADMIN_ROLE_KEYS` matching demo admin; catalog includes vertical roles; future verticals update the constant. |
| Two emails for Team invite (welcome + set-password) | Slight noise | Existing welcome notification kept; set-password email replaces ZITADEL reset email; can be merged later if product wants. |
| Comms transport unconfigured in dev | Mail queued then failed; link not delivered | Existing dev boundary; `AUTH_SET_PASSWORD_LINK_LOG=1`/delivery row; production requires comms credentials. |
| Role grant propagation lag | Transient `Project role not found` | `ensureProjectGrant` readback + bounded retry on role grant. |
| Platform operator invite unchanged (`INITIAL`) | Platform human invites still not login-capable via invite route | Out of scope; platform human operator is seeded via `init:platform-accounts`; follow-up if the operator invite route is used. |
| Same-tab/stale caches | Invite/role changes visible on next manifest load | Existing admin manifest behavior; not changed. |

## 13. Considered and rejected alternatives

| Option | Why rejected |
|---|---|
| **Native ZITADEL init + pre-granted roles on `INITIAL`** | Technically workable (roles can be granted to `INITIAL` users; verified), but ZITADEL's hosted init page is required for `INITIAL -> ACTIVE`; `HumanVerifyInitCode` is called only by the hosted login handler; this contradicts the embedded-login decision, needs ZITADEL SMTP, and custom API invite-code verification does not activate in this build. **Not part of Option A.** |
| **App-owned invitation token/table + accept endpoint + resumable state machine** | New token minting, DB state, unauthenticated endpoint, multi-step partial-failure handling; explicitly excluded by owner. |
| **Create-at-accept** | Avoids the random password but needs an invitation credential before the account exists (app token/state) and carries the same multi-step accept risk. |
| **Keep `INITIAL` + "Forgot password"** | Impossible: `password_reset` refuses `INITIAL`; `SetPassword`/`/password/_initialize` cannot activate `INITIAL` via admin API. |
| **ZITADEL `sendLink` (ZITADEL sends the email)** | Requires ZITADEL SMTP and ZITADEL-branded mail; `returnCode` + Noname notifications is proven and keeps delivery observable. |
| **Let ZITADEL generate/set the first password** | No such API; ZITADEL only auto-sends an initialization link when no password is set, and that requires its hosted flow. |
| **Map `ORG_OWNER` to app permissions / set a known password** | Wrong authorization layer / insecure; app roles must be project roles. |
| **`AddOrganization` admin shorthand** | Creates org + admin with org role `ORG_OWNER` only, not our project roles; our flow creates the org before the optional invitee is known; adds no benefit. |

## 14. Implementation instructions (ordered)

1. Add the shared tenant project-role catalog + guard tests; refactor `init:zitadel` role creation.
2. Change `ensureProjectGrant` to create-or-union-update grants with the catalog and verify readback;
   call it from `identity` and `invite`; add adapter/service tests (fresh grant, existing narrow
   grant update, readback lag, platform-only roles excluded).
3. Add `ensureActiveHumanAdmin` and `ensureFirstAdmin` (human + `ORG_OWNER` + project roles union)
   to the ZITADEL provisioner; keep `ensurePlatformOperator` separate; wire `provisioning.invite`
   and `run`; tests for new user, existing ACTIVE, existing `INITIAL` failure, role failure/retry.
4. Add auth `requestPasswordResetCode` (`returnCode`) + set-password/reset URL builders and branded
   Noname mail for: platform onboarding, per-row invite, signup owner, Team invite, Forgot password;
   dev link flag; remove `sendLink` from active flows; tests for URL/redirect/copy/`emailQueued`/
   no-enumeration/expiry; verify no ZITADEL email call.
5. Add `platform:repair-first-admins` CLI (grants + legacy `INITIAL` owners, dry-run/apply,
   idempotent, audit) and tests.
6. Fresh reset/seed + live walk per §11; update [WALK-LOCALE-ONBOARDING.md](./WALK-LOCALE-ONBOARDING.md)
   / [LOCALE-ONBOARDING-CLOSURE.md](./LOCALE-ONBOARDING-CLOSURE.md) B1 status and progress docs;
   run full gates and merge behind dual review.

## 15. Approval

- **Owner decision (2026-12-24):** **Option A only** is approved for the next RFC/implementation
  round; the RFC is created to capture the chosen design and the correction that native init +
  pre-granted `INITIAL` roles are **not** selected. Implementation is not part of this document
  commit.
