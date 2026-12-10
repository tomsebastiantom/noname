# Admin access and user-management UX — why the menu and the page disagree

**Status:** analysis only — **no code changed**. Written for owner review/approval on 2026-12-05.
**Scope:** the admin shell (menu visibility), the Content access panel, the `/session` contract, the Account
area, and Team members (self-editing, reset, delete, access changes).
**Evidence:** code read + a projection simulation run against the real `adminShellSpec`. Live reproduction in
the running dev stack was attempted but the stack is currently unhealthy (see §4.3), so every claim below is
either code-proven or simulated, and marked as such.

---

## 1. The short answer

The menu is **not** supposed to show a panel you cannot open. The server projects the shell per session and
removes nav ids the caller may not use; `scope` (Content access) has a rule, and a role without
`scope:manage`/`auth:manage` does **not** receive it (verified: §4.2). So there are only three ways to see the
item:

1. **The schema that rendered the shell allowed it** — the session the shell was built for had
   `scope:manage` or `auth:manage` (an admin does), or
2. **The shell was cached** from an earlier, broader session and reused for the current panel navigation
   (`adminShellCacheRef`), or
3. **The nav id is not classified**, so the filter treats it as public — a real hole that exists today for
   `forms` (and for the dashboard shortcuts `auth_providers`/`account_security`), though **not** for `scope`.

The forbidden message is a **second, independent check**: the panel component asks the client
`useAdminRouteAccess("scope")`, which calls `/api/auth/:org/session` and evaluates the same permission table
against *that* response. The message is rendered whenever that call fails or returns a narrower permission
set — it does not prove the server denied the page. That is the core mechanism behind “the menu item is
visible, but the page says I need a role”.

**Leading hypothesis for your session:** the nav you pasted is the **full admin nav** (it includes Orders,
Auth settings, Integrations, Team members…). A user without store admin / access manager does not receive
that nav from a clean projection. So the page is most likely telling you that the **session read failed or
disagreed**, not that your account really lacks the permission. The `/session` lookup is a different request
from the schema projection, with a different failure mode (including the documented “userinfo error becomes
an empty permission set” behaviour, `AUTH-03`).

There is also a UX problem behind the bug: the panel-level check conflates **“you may not”** with **“I could
not establish what you may do”**, and it prints a role message for both. Even when the underlying data is
correct, the user is told something false.

---

## 2. How it is supposed to work (and what the code actually does)

### 2.1 The chain

| Step | What happens | Where |
|---|---|---|
| 1 | The catalogue declares the shell nav ids: `home`, `pages`, `content`, `forms`, `workflows`, `layout`, `orders`; settings `auth`, `domain`, `integrations`, `users`, `scope`, `login`, `agents`, `audiences`; observability `analytics`, `flags`, `replay`, `traces`. | [`labels.ts:21-49`](../../packages/layout-defaults/src/labels.ts#L21-L49) |
| 2 | The edge serves the admin panel schema; the origin resolves the caller’s permissions and projects the document. Every nav prop and every dashboard `links` entry is filtered against `ADMIN_ROUTE_PERMISSIONS`. | [`filter-spec.ts:56-77`](../../packages/server/src/domains/edge/filter-spec.ts#L56-L77), [`filter-spec.ts:167-174`](../../packages/server/src/domains/edge/filter-spec.ts#L167-L174), [`service.ts:264-281`](../../packages/server/src/domains/edge/service.ts#L264-L281) |
| 3 | `scope` is classified as `auth:manage` **or** `scope:manage`. `editor`, `analyst`, `replay_viewer`, `trace_viewer`, `flags_manager` do not hold either, so they lose the item. `admin` and `access_manager` keep it. | [`capabilities.ts:132-153`](../../packages/auth/src/capabilities.ts#L132-L153) (`scope` at `:142`), [`permissions.ts:168-209`](../../packages/auth/src/permissions.ts#L168-L209) |
| 4 | On a clean load the client renders exactly the shell it was sent. The shell is cached per `shellRef` in `adminShellCacheRef` and reused on soft admin navigation; the panel spec is cached too. | [`use-app-page-loader.ts:190`](../../packages/client/src/platform/use-app-page-loader.ts#L190), [`use-app-page-loader.ts:360-388`](../../packages/client/src/platform/use-app-page-loader.ts#L360-L388) |
| 5 | The panel body separately asks `useAdminRouteAccess("scope")`. That hook fetches `/api/auth/:org/session` and checks `ADMIN_ROUTE_PERMISSIONS.scope` against `session.permissions`. While loading it returns `null`; on failure the session is `null`, so the rule fails. | [`admin-access.ts:27-91`](../../packages/client/src/auth/admin-access.ts#L27-L91), [`ScopeAdminForm.tsx:26`](../../packages/client/src/admin/components/team/ScopeAdminForm.tsx#L26) |
| 6 | If that check is `false`, the panel renders the destructive alert with “Content access requires store admin or access manager role.” | [`ScopeAdminForm.tsx:244-254`](../../packages/client/src/admin/components/team/ScopeAdminForm.tsx#L244-L254), label at [`labels.ts:785`](../../packages/layout-defaults/src/labels.ts#L785) |

So the menu question is answered by the **server projection** (step 2), and the page question by a
**client-side re-check against a second endpoint** (step 5). They are two authorities, not one.

### 2.2 They are not the same read

- The schema path is **optional auth** at the edge: the edge verifies the token, resolves roles (with a
  userinfo fallback), signs them into the assertion, and the origin projects from the assertion. The bearer
  token is deliberately not forwarded on that path.
- The session path is authenticated: the edge forwards the token, and the origin **re-resolves roles itself**
  (`resolveAuthContextFromVerifiedPayload` → `resolveRolesFromTokenPayload` → userinfo fallback).
- Both call the same role table, so in a healthy environment they agree. They are still **two requests, two
  resolvers, two failure domains**. The edge copy can succeed while the origin copy fails (or the reverse),
  and nothing compares the two answers.

The failure semantics make this worse. The code audit already records it: when the OIDC userinfo call fails,
`rolesFromUserinfo` returns `[]` on any error, and callers treat the empty set as “no permission”
([`AUTH-03`](../2026-11-26/code-audit/PKG-auth.md#L113-L139)). An availability failure therefore looks exactly
like an authorization denial in the UI. That is how a real admin can see “requires store admin” on a page the
server sent them.

### 2.3 The shell cache

`contentRef.current` / `adminShellCacheRef` make panel-to-panel navigation fast, and the shell props are
reused for the whole page lifetime when `shellRef` matches. That is fine for the same session, but it means a
permission change does **not** re-filter the already-rendered nav; only the panel body re-checks. If an admin
changes a user’s role while that user has the tab open, the user keeps the old menu until a **hard reload**,
and the next panel can show a forbidden message for an item they no longer hold. This is a second, distinct
cause of “the menu item is still there”.

### 2.4 Deep links and the “no access” fallback

Decision 19 says a caller who may see nothing gets the `NoAccessPanel` layout inside the normal shell
([`PERMISSIONS-PROJECTION-RFC`](../2026-11-16/PERMISSION-PROJECTION-RFC.md#L99)). The implementation only
fires that fallback when the **root itself** is dropped, or when the root had children and all of them were
dropped ([`service.ts:81-86`](../../packages/server/src/domains/edge/service.ts#L81-L86),
[`service.ts:488-509`](../../packages/server/src/domains/edge/service.ts#L488-L509)).

Most admin panels are `StackBase` roots with `[MountAction, Panel]`. When the panel component is dropped, the
`MountAction` survives (read actions are intentionally not in `ACTION_PERMISSIONS`), so the root still has one
child. The result is not the honest no-access panel and not a 403: it is an **empty page inside the shell**.
That is a third visible symptom, and it is the one a deep link produces when the nav is filtered correctly.

### 2.5 The filter holes that make “hide what you can’t use” not yet true

The projection treats an **unlisted nav id as public**:
`if (!Object.hasOwn(ADMIN_ROUTE_PERMISSIONS, id)) return true;`
([`filter-spec.ts:72`](../../packages/server/src/domains/edge/filter-spec.ts#L72)).

Measured against the real config:

| Nav id | Rule? | Consequence |
|---|---|---|
| `scope` | yes | removed for editor/analyst/customer (correct) |
| `forms` | **no** | **kept for every role, including `customer`** |
| `domain` | yes | removed for non-tenant managers (correct) |
| `workflows` | yes | removed without workflow permission (correct) |
| `security` | yes | public by design (`{}`, self-service MFA) |
| `auth_providers` (dashboard card) | **no** | always shown |
| `account_security` (dashboard card) | **no** | always shown |

Two more facts about the holes:

1. The completeness test that is supposed to prevent this hardcodes its own list and omits `forms` (and
   `domain`, `workflows`, `security`), so adding a nav item without a rule does not fail the build:
   [`capabilities.test.ts:73-95`](../../packages/auth/src/capabilities.test.ts#L73-L95).
2. The Account section’s “Account security” link is rendered directly from shell props
   (`accountSecurityHref`) outside `settingsItems`, so the nav filter never sees it
   ([`AdminNav.tsx:157-168`](../../packages/client/src/admin/components/shell/AdminNav.tsx#L157-L168)). That is
   acceptable today because the surface is self-service and public, but it is not permission-driven by
   construction.

The dashboard shortcut list is a fourth list that already drifted from the nav: it includes
`auth_providers`/`account_security` and omits `content`, `forms`, `workflows`, `orders`, `domain` and
`traces` ([`labels.ts:625-640`](../../packages/layout-defaults/src/labels.ts#L625-L640)). It is filtered with
the same route table, so its unlisted ids are always visible.

---

## 3. What this means for the reported case

### 3.1 The nav you pasted is the admin nav

It includes Pages, Content, Forms, Workflows, Layouts, Orders, Auth settings, Site domain, Integrations, Team
members, Content access, Login appearance, Agents, Audiences, Analytics, Feature flags, Session replay,
Traces and Account security. A caller without staff permissions cannot receive that set from a clean
projection; an `editor` loses Orders/Auth/Integrations/Team/Scope, an `analyst` loses almost everything. So
the pasted menu is consistent with an **admin-like** session (or a cached shell from one).

### 3.2 The most likely mechanism

Given §3.1, the menu is right and the panel’s message is wrong. The panel’s check does not ask the server
“may I open this panel?”; it asks a **second endpoint** for the session’s permission list and then re-applies
the rule locally. If `/session` is 404 (store slug not resolvable for that route), 401, 5xx, times out, or
returns an empty/narrower `permissions` array, the hook returns `false`, the component prints the role
message, and the user reasonably concludes they have no access. Nothing in the UI distinguishes that from a
true denial.

This fits the existing audit finding `AUTH-03` (“an IdP outage looks like a permission denial”) and the fact
that the projection and `/session` resolve roles independently. It also explains why the same person can be
an admin in the nav and a “non-admin” in the panel.

### 3.3 Alternative mechanisms (check these before concluding it is a bug)

1. **Cached shell after a role change.** If the item disappears after a hard reload (Ctrl+F5), the shell was
   reused from the wider session. That is the `adminShellCacheRef` path, not a projection failure.
2. **The nav id is unclassified.** This is true for `forms`, not for `scope`, but check the actual item: if
   the item you clicked came from the dashboard shortcut list, `auth_providers`/`account_security` are
   unlisted and always shown.
3. **You are looking at two different sessions.** The access token lives in `sessionStorage` per tab but is
   also mirrored into a `.localhost` cookie; two tabs can hold different users. A tab opened after an admin
   login can carry the admin cookie, while a panel in another tab re-checks a different session. Compare the
   `/session` response in the exact tab that shows the menu.
4. **A genuinely different user.** If the user really lacks `auth:manage`/`scope:manage`, a clean load must
   not show the item. If it does, it is (1) or (2), not a role-model failure.

### 3.4 Troubleshooting — decide it in one minute

With the affected tab signed in, open DevTools → Network, hard reload the Content access URL, and inspect:

1. `GET /api/edge/schema/<slug>?template=admin_scope`
   - `data.shell.elements.shell.props.settingsItems` — is `{ id: "scope", href: "/admin/settings/scope" }`
     present?
   - `data.dropped` — is `ScopeAdminForm` listed?
2. `GET /api/auth/<slug>/session`
   - HTTP status (404/401/5xx is the smoking gun).
   - `data.roles` and `data.permissions` — do they contain `scope:manage` or `auth:manage`?
3. The access token payload (DevTools → Application → Session Storage → `noname:access_token`, or
   `jwt.io` on a throwaway token): is the role claim
   `urn:zitadel:iam:org:project:<ZITADEL_PROJECT_ID>:roles` present, and does it contain the expected role
   keys?
4. Hard reload the page. If the item disappears, it is the cached shell; if it stays, compare (1) and (2).

Expected outcomes:

| Observation | Meaning |
|---|---|
| `scope` present in schema, `/session` has `scope:manage`/`auth:manage` | both agree; the message must have come from an older render — recheck after reload |
| `scope` present in schema, `/session` lacks the permission | **the two reads disagree**; this is the bug class in §2.2 |
| `scope` present in schema, `/session` non-200/empty | **the session read failed** and is being shown as a permission denial |
| `scope` absent from schema | the projection already hid it; the menu should not have it — cached shell or another tab |
| only `forms`/dashboard cards survive for a customer | the unclassified-id hole in §2.5 |

---

## 4. Evidence

### 4.1 Code facts (static)

- Nav ids and labels: [`labels.ts:21-49`](../../packages/layout-defaults/src/labels.ts#L21-L49).
- Projection filter and its “unlisted = public” rule:
  [`filter-spec.ts:62-77`](../../packages/server/src/domains/edge/filter-spec.ts#L62-L77).
- Capability table: [`capabilities.ts:132-153`](../../packages/auth/src/capabilities.ts#L132-L153).
- Panel-level re-check: [`admin-access.ts:84-91`](../../packages/client/src/auth/admin-access.ts#L84-L91) and
  [`ScopeAdminForm.tsx:26`](../../packages/client/src/admin/components/team/ScopeAdminForm.tsx#L26).
- Session DTO has no name/email: [`team.ts:32-39`](../../packages/contracts/src/team.ts#L32-L39); the
  identity facts live only in the login response and client storage
  ([`session.ts:28-47`](../../packages/client/src/auth/session.ts#L28-L47)).
- The shell cache: [`use-app-page-loader.ts:360-388`](../../packages/client/src/platform/use-app-page-loader.ts#L360-L388).
- Root-drop-only fallback: [`service.ts:81-86`](../../packages/server/src/domains/edge/service.ts#L81-L86).

### 4.2 Projection simulation (real `adminShellSpec`, real role bundles)

Run with the real spec and `expandPermissions`, no mocks:

| Role | Nav kept | Settings kept | Observability kept |
|---|---|---|---|
| `admin` | home, pages, content, **forms**, workflows, layout | auth, domain, integrations, users, scope, login, agents, audiences | analytics, flags, replay, traces |
| `access_manager` | home, **forms** | users, **scope** | — |
| `editor` | home, pages, content, **forms**, layout | agents | — |
| `analyst` | home, **forms** | — | analytics |
| `customer` | **forms** | — | — |

Two conclusions:

1. `scope` is correctly removed for `editor`/`analyst`/`customer` and kept for `access_manager`/`admin`.
   **A clean projection cannot produce the reported combination for a genuinely unprivileged user.**
2. `forms` survives for every role, including `customer`. That is a real “menu shows a page you cannot use”
   instance, and it is caused by the missing rule + the hardcoded completeness test, not by the session.

`admin` loses `orders` in this simulation because the commerce vertical key is a second ZITADEL role, not
part of `ROLE_PERMISSIONS.admin`; a real admin with the commerce role keeps it (the D-001 discovery in
[`discoveries.md`](../progress/discoveries.md) is the same mechanism). That is expected, not a defect.

### 4.3 Live reproduction attempt

The local stack is up (`/health` 200 on API and edge, client 200) but not usable for this walk:

- `GET /api/tenants/resolve/yogastore` returns **400** from the edge (“org id required …”) and the storefront
  renders `Error: HTTP 400`.
- Direct Postgres connects from the host to `127.0.0.1:30432` time out at the protocol handshake, so the
  tenant/seed row cannot be inspected or repaired from here.

That is an **environment/tooling** condition, not evidence about the authorization path. I did not restart
infra or touch volumes. The code and simulation above do not depend on it.

---

## 5. Product proposal

### 5.1 One authority for “can I open this?”

**The server projection is the authority.** If a panel is in the document, the user may open it. Delete the
notion that a panel’s body decides whether the caller may be there at all.

- Remove the “if `canX === false` render forbidden” branch from admin panels **for route access**.
- Keep a capability check only for **write affordances** (publish, delete, invite, role change) so a reader
  sees a read-only surface instead of a lie. That is a different question from “may I see this page?”.
- If an endpoint returns 403 on load, show the real 403 message from the server (“you need X”), not a generic
  “requires store admin”.
- If the session cannot be read, show **“We couldn’t verify your access — retry”**, with the failing request
  and a retry button. Never translate an unknown into a denial.

This is exactly Payload’s model: the same access function that guards the API is executed for the admin panel
and hides what the user cannot use ([Payload access control](https://payloadcms.com/docs/access-control/overview)).
Medusa states the runtime rule just as clearly: roles decide which parts of the admin open; a page outside
them shows **Access Denied with the permission it requires**, and an account with no permissions gets a
dedicated “No permissions yet” page ([Medusa roles](https://docs.medusajs.com/user-guide/settings/roles)).

### 5.2 Make the nav complete, and keep it complete

- Add the missing `forms` classification (content draft write or publish, matching `FormsAdmin`).
- Classify `auth_providers` as auth/content access, not public; classify the `account_security` shortcut as
  self-service (`security: {}` is fine, but it should be an explicit entry).
- **Derive the completeness test from the seed config**, not a hand-copied list: every id in
  `adminShellNavConfig` and `adminHomeLinkConfig` must have a rule. That is the check that would have caught
  `forms` and would catch the next addition.
- Filter the account link through the same table instead of rendering it unconditionally (even if its current
  rule is `{}`), so there is one path.
- Optionally show a small “You don’t have access to X — ask an admin” line in the Account panel rather than
  listing disabled admin items. Hidden is the right default for authorization; a disabled item is only right
  for **entitlement/upsell** (plan limits), and those are a different mechanism.

### 5.3 Account area: “who am I, and what can I do?”

Today the Account section contains **Account security** (TOTP/MFA) only. The shell’s bottom area has “Sign
out”; the storefront header says only “Signed in”
([`AuthBar.tsx:91-92`](../../packages/client/src/core/components/AuthBar.tsx#L91-L92)). There is no profile,
no role, no email, no list of abilities anywhere in the UI.

Proposed `/admin/settings/account` (“My account”), or a `Current user` card reused in the Account section:

| Block | Content | Source today |
|---|---|---|
| Identity | initials avatar (later: picture), display name, email, store, user id (copy) | `sessionStoredDisplayName()` / `sessionStoredEmail()` already exist ([`session.ts:28-47`](../../packages/client/src/auth/session.ts#L28-L47)); ID token email as fallback |
| Role & access | primary team role badge, the list of admin areas this user can open, MFA state | `/session` (`roles`, `permissions`, `teamRole`, `mfaEnrolled`) |
| Security | change password (reset email), manage authenticator, sign out | password-reset request already exists; account-security panel exists |
| Profile | edit display name; avatar (phase 2) | no write path today; ZITADEL is the identity source |
| Admin shortcut | “Manage people” (only if `users` is permitted) | Team members |

The session DTO currently returns `userId`, `requireMfaForAdmin`, `mfaEnrolled`, `roles`, `permissions`,
`teamRole` — no `email`/`displayName`/`avatar`
([`team.ts:32-39`](../../packages/contracts/src/team.ts#L32-L39)). Two options:

- **Now (no backend change):** read the displayed identity from the login response/sessionStorage and fall
  back to the email claim in the JWT. This works for password, OIDC and MFA logins because all three call
  `setSessionIdentity`.
- **Proper (small backend change):** add `email`, `displayName` and optional `avatarUrl` to the session
  response, resolved from ZITADEL. Then the account card survives a cleared `sessionStorage` and is the same
  for every login path. Recommended for phase 2.

### 5.4 Profile picture — what “storage” means here

The original caveat (“ZITADEL metadata is the likely home, needs a spike”) was too vague. Break it into the
three things an avatar actually needs:

| Layer | What it is | Exists today? | Where |
|---|---|---|---|
| **Bytes** | the image file itself | **Yes** — content-addressed upload to private R2, with image variants and a published delivery bucket | [`assets.ts`](../../packages/server/src/domains/documents/http/routes/assets.ts) (`POST /api/documents/assets/upload`), [`binary.ts`](../../packages/server/src/domains/documents/assets/binary.ts) |
| **Pointer / profile field** | “this user’s avatar is asset X” | **No** — no `avatar` column, no session field, no identity-port method, no UI | session DTO [`team.ts:32-39`](../../packages/contracts/src/team.ts#L32-L39); adapter [`users.ts`](../../packages/server/src/domains/auth/adapters/zitadel/users.ts) |
| **Delivery** | a URL the browser can render | **Yes, but not for this case** — private assets need a read grant; published ones get a public URL. The upload route requires `content:draft_write`, which an `analyst`/`access_manager` does not hold | [`assets.ts`](../../packages/server/src/domains/documents/http/routes/assets.ts) |

So the accurate statement is: **we do have somewhere to put the bytes; we do not have a user-profile field
that says which bytes are this person’s avatar.** That field is the missing piece, not object storage.

**Why ZITADEL owns the pointer.** Users are created, invited, deactivated and deleted in ZITADEL; our
Postgres has no users table (`listTeamUsers` reads ZITADEL). If the avatar pointer lived in our DB, it would
be a second identity record that has to be kept in step with invites, deletes and IdP changes. ZITADEL’s v2
user metadata is a per-user key/value store, which is exactly a pointer: store `avatarAssetId` (or a relative
key), not the image bytes and not a signed URL.

**Spike result (run against the running instance on 2026-12-05):**

| Step | Endpoint | Result |
|---|---|---|
| Set | `POST /v2/users/{id}/metadata` with `{ metadata: [{ key, value: base64 }] }` | **200**, `setDate` returned |
| Read | `POST /v2/users/{id}/metadata/search` with `{ filters: [{ keyFilter: { key, method: "TEXT_FILTER_METHOD_EQUALS" } }] }` | **200**, value returned base64 (`c3Bpa2UtdmFsdWU=` → `spike-value`) |
| Delete | `DELETE /v2/users/{id}/metadata?keys=<key>` | **200**, `deletionDate`; search afterwards empty |

The probe used the backend service account already in the repo (`zitadel_keys/noname-backend-sa.json`),
so no new credential is needed; `user.write` is already held. It wrote a temporary key on the demo admin and
deleted it in the same run. That removes the ZITADEL-capability question: **metadata storage and permissions
work on the running version.** Caveat: the compose image is `ghcr.io/zitadel/zitadel:latest`, not a pinned
tag, so the evidence is for “latest as of 2026-12-05” — pin the tag before relying on version-specific
behaviour.

What remains is application wiring, not storage capability:

1. Add `avatarAssetId` (or `avatarKey`) to the identity adapter’s user read/write and to `/session` as a
   resolved URL (server mints it; never trust a client-supplied URL).
2. Decide the upload permission. Reusing the CMS upload as-is only works for staff who hold
   `content:draft_write`; a self-service avatar needs either a narrow `profile:write` capability or “any
   authenticated user may upload their own avatar”, with size/type limits and org-scoped keys.
3. Decide delivery. A team-visible avatar can use the published delivery URL (public but unguessable if
   keyed by digest) or a signed read behind the session. Do **not** put a private signed URL in metadata —
   it expires and it is a credential.
4. Keep initials as the fallback for users with no avatar; that part needs no storage.

Recommended sequence:

1. **Phase 1 (cheap):** initials avatar derived from display name/email, deterministic colour, no storage.
2. **Phase 2:** asset upload for the avatar + metadata pointer + `/session` URL; keep the pointer optional
   and fall back to initials. The spike above says the ZITADEL half is ready.

### 5.5 Team members: from one table to a user detail view

Today `/admin/settings/users` is a table with email/name, a role `<select>` on **every row**, MFA, state, and
an invite form ([`UsersAdminForm.tsx:108-157`](../../packages/client/src/admin/components/team/UsersAdminForm.tsx#L108-L157)). That is
the whole user-management surface.

Gaps:

| Capability | Today | Risk/impact |
|---|---|---|
| See a person’s details | only the four columns | cannot answer “who is this and what can they touch?” |
| Change role | inline select, including **your own row** | an admin can demote themselves; nothing prevents removing the last admin |
| See object access | separate Content access panel | two screens to answer one question |
| Reset password | self-service request only, not admin-initiated | support cannot help a locked-out member |
| Reset MFA | not exposed | lost authenticator = locked out of admin |
| Deactivate / suspend | not exposed (ZITADEL `state` is displayed but not editable) | must revoke the role to remove access; there is no way to block sign-in |
| Remove from store | not exposed (role removal is the only lever) | revoking the project role loses their access but leaves the account |
| Delete | not exposed | no lifecycle end (deliberately deferred — see below) |
| Audit | role changes are not shown to the operator | no “who changed what” |
| Self-editing | role select is enabled on self | accidental lockout, last-admin lockout |

#### Lifecycle actions — the three different things

These are not synonyms, and the product needs all three concepts even if delete ships later. **Owner
decision 2026-12-08: deactivation is in scope now; deletion is deferred.**

| Action | What changes | Can they sign in? | What survives | Reversible? | Use when |
|---|---|---|---|---|---|
| **Remove from store** | Revoke the staff project role(s). The ZITADEL org account stays; there is no separate “membership” row in our DB. | **Yes**, as a customer (the storefront default); no admin/staff access | Account, authored content, audit identity, MFA enrolment | Yes — grant the role again | They are no longer staff but may still shop or come back |
| **Deactivate** | ZITADEL user state to inactive (`POST /v2/users/{id}/deactivate`). The role can remain assigned but is unusable. | **No** | Everything: account, content, audit, MFA; reactivate restores it | Yes — `reactivate` | Offboarding, security leave, contractor pause |
| **Delete** | ZITADEL user state to deleted (`DELETE /v2/users/{id}`); lookups return “user not found”. | **No** | Audit rows remain, but they reference an id that no longer resolves; rehiring creates a **new** user id | **No** | Erasure/cleanup only, and deliberately later |

Consequences that matter for support:

- **Audit and rehire:** deactivation keeps continuity (same user id, same history, reactivate and they are
  back). Deletion breaks continuity; a rehire is a new account and the old audit trail no longer maps to a
  live user unless we snapshot name/email into the audit row.
- **Access is not only the role:** deactivating blocks sign-in, but an already-issued access token remains
  valid until it expires (the platform’s tokens are short-lived). Do not promise “instant logout” unless the
  action also revokes sessions; plan that explicitly.
- **Customer vs staff:** “remove from store” does **not** remove their storefront customer account. If the
  intent is “no access at all”, deactivate; if it is “no staff access”, revoke the role.
- **Deletion is not the same as erasure.** It ends the account; whether personal data is fully erased depends
  on ZITADEL retention and on what our audit/notification tables copied. Treat true erasure as its own
  reviewed slice.

#### Last-admin policy — what “block” vs “typed warning” means

**The failure it prevents.** Team members and Content access require `auth:manage` or `scope:manage`. Only a
store **admin** may grant the `admin` role; an access manager is capped to “every staff role except admin”
([`role-assignment.ts:20-30`](../../packages/auth/src/role-assignment.ts#L20-L30)). So if the last active
admin demotes themselves, deactivates themselves, or is deleted, **nobody left in the tenant can create
another admin**. The product cannot recover; it needs the ZITADEL console, a platform operator, or a database
fix. That is an outage with a support ticket, not a preference.

**Block (recommended).** The server counts active admins and rejects any action that would take the count
from 1 to 0:

- applies to role change, “remove from store”, deactivate **and** delete;
- deactivated/deleted admins do not count; a pending invite does not count;
- UI disables the control and says “Add another admin first” (a disabled control is an affordance; the check
  is still server-side);
- self-targeting is allowed only when at least one other active admin remains;
- the count must be read from ZITADEL and re-checked after the write (or serialized per org). Two admins
  demoting each other at the same time would otherwise both see “2 admins” and race to zero.

**Typed warning.** The action is allowed after typing the store name or `DEMOTE`. It is still 1 → 0 and still
unrecoverable from the product; the typing only proves intent, not safety. Use it for genuinely destructive
actions that are recoverable elsewhere, not for a lockout.

Medusa blocks removing the last **Super Admin** for the same reason; the equivalent here is “last active
store admin”. If a break-glass path is wanted, make it an explicit platform-operator action with an audit
row, not a self-service warning.

Proposed: a **user detail drawer/page** opened from a row (click, not just the select), modelled on
Medusa/Directus:

1. **Identity** — avatar/initials, display name, email, state (invited/active/suspended), MFA, joined.
2. **Access** — role (select, server-capped), effective permission summary, team/folder memberships (read from
   the Content-access data, with a link to edit there), and “what this role can open”.
3. **Actions** — send password reset, reset MFA/sessions, remove from store, activate/deactivate; delete is
   a separate, later action (typed confirmation + retention policy). Each explains its scope in one line.
4. **Guardrails** — “You” badge on the current user; self-demotion/self-deactivation only when another active
   admin remains; **cannot remove the last admin**; access managers cannot touch an admin or grant admin
   (already enforced server-side for granting, [`role-assignment.ts:20-30`](../../packages/auth/src/role-assignment.ts#L20-L30),
   but there is no last-admin or self guard).
5. **Audit** — one row per action (actor, target, before/after), surfaced in the drawer.

Server work this needs (phase 2, not now):

- Extend `IdentityService` (and the ZITADEL adapter) with `deactivateUser`, `reactivateUser`, `resetMfa`,
  `updateProfile` **now**, and `deleteUser` **later** (C2). The port today has only login, MFA, session, team
  list/invite/role ([`ports.ts:159-190`](../../packages/server/src/domains/auth/ports.ts#L159-L190)).
- Add the routes under `/api/auth/:orgId/users/:userId/...`, guarded by `requireScopeOrAuthManage` + the
  self/last-admin rules. Reuse the existing password-reset request for “send reset” (audited).
- Extend the session response with identity fields (§5.3).
- Preserve the existing caps: access manager may assign every staff role **except** admin; only admin may
  grant admin.

UI must stay spec-driven: this repo renders org-facing surfaces from layout documents, not hand-written
routes (see the `spec-driven-ui` skill). The detail drawer is a catalog component, the panel remains a layout
document, and the new actions are catalog actions with `ACTION_PERMISSIONS` entries — no ad-hoc route.

### 5.6 Wording

“Content access requires store admin or access manager role” describes the **rule**, but not the **situation**
when the session read failed, and it is not exactly the rule either: the rule is `auth:manage` OR
`scope:manage`, and a future role holding either would pass. Prefer:

- Denied by the server: “You need the Team & access permission. Ask a store admin to grant it.” plus the
  permission key in a details line (the Medusa pattern).
- Could not verify: “We couldn’t check your access. Retry.” (never a role message).
- Write disabled on a readable page: “You can view this page but not change it.”

---

## 6. OSS precedent

| Concern | Payload | Directus | Medusa | What to copy |
|---|---|---|---|---|
| Nav visibility | Access functions run across all collections on login; a collection the user cannot read is **hidden from the admin panel entirely** ([docs](https://payloadcms.com/docs/access-control/overview)) | Permissions are per collection+action; a user starts with none; policies add access ([docs](https://directus.com/docs/guides/auth/access-control)) | Roles decide which parts of the admin open ([docs](https://docs.medusajs.com/user-guide/settings/roles)) | One access model; the UI is a projection of it |
| Direct URL | hidden from nav; the route itself still checks access | request returns 403 | “Access Denied” page **with the permission it requires**; no permissions → “No permissions yet” | Honest denied page; never a blank panel |
| No permissions | empty admin | no access | dedicated page + “ask an administrator” | dedicated state, not a shell full of dead links |
| User detail | users collection | users collection, statuses (draft/invited/unverified/active/suspended/archived) | Settings → Users → click → roles; role page lists users | row click → detail; lifecycle status |
| Last admin | — | — | cannot remove the last Super Admin | block the lockout |
| Granting | — | policies | can only grant permissions you hold; lock icon otherwise | already implemented here for admin vs access manager |
| Profile | users collection (name, avatar) | users collection | user profile | name/email/avatar in the account area |

Take: Payload’s “same function, one source”, Medusa’s denied-page and last-admin guard, Directus’s lifecycle
statuses. Do **not** copy Directus’s folder-hiding workaround for nav; it exists because the UI list is not
derived from permissions, which is the problem we are fixing.

---

## 7. Options and recommendation

| Option | What it changes | Cost | Verdict |
|---|---|---|---|
| **A. Minimal correction** | Classify `forms` + shortcuts, derive the completeness test, distinguish “denied” from “could not verify”, split route access from write affordance | S/M | **Do first** — removes the false message and the known holes |
| **B. Single-source nav + account panel** | Server is the only authority; remove panel-level route checks; add `/admin/settings/account` with identity, role, abilities, security | M | **Recommended next** — answers the reported confusion and the “who am I” request |
| **C. Full user lifecycle** | User detail drawer, self/last-admin guards, reset MFA/password, deactivate/delete, audit | M/L | **After B**, because it depends on the same session/identity contract |

Why B over A alone: A stops the lie but still leaves the user without an answer to “what can I actually do?”.
The account panel is the place to make permissions legible, and it is also the natural home for “request
access” and profile. Why C after B: the lifecycle actions need the identity/session additions from B, and
delete/deactivate are destructive enough to deserve their own reviewed slice.

No compatibility shims: the panel `forbiddenLabel` branches should be removed, not left as a fallback — a
second source of truth is what produced this bug.

---

## 8. Implementation plan (for approval; nothing built yet)

**A — correctness (1 small slice)**
1. Add `forms` to `ADMIN_ROUTE_PERMISSIONS` (content draft write, matching `FormsAdmin`) and classify the two
   dashboard shortcut ids.
2. Replace the hardcoded `seededNavIds` test with one derived from `adminShellNavConfig` +
   `adminHomeLinkConfig`; add a test that a customer receives no admin nav id.
3. Make the account link go through the filtered props (or explicitly classify it).
4. Split `useAdminRouteAccess` into “page is in the document” (no check) and “write affordance” (capability).
   When the session call fails, expose `error` and render a retry state, not the permission label.
5. Add a shell-cache invalidation on identity change (login/logout/role change) and on a 401/403 from a panel
   load.

**B — account surface**
6. Add `/admin/settings/account` (spec layout + component + labels) with identity (initials), role, openable
   areas, MFA, sign out, password reset, profile edit.
7. Extend `/session` with `email`, `displayName`, optional `avatarUrl`; keep the client fallback for one
   release.
8. Add “Manage people” link when `users` is permitted.

**C1 — lifecycle now (approved 2026-12-08)**
9. User detail drawer from the Team members row; identity + role + object access summary.
10. Server: `deactivate`, `reactivate`, `resetMfa`, `updateProfile` in the identity port/adapter;
    self/last-admin guards; audit entries.
11. “Send password reset”, “reset MFA/sessions”, “remove from store”, “deactivate/reactivate” actions with the
    existing role caps; explain what each keeps.
12. Avatar upload (phase 2) reusing assets + ZITADEL metadata.

**C2 — deletion later (deferred)**
13. `deleteUser` + typed confirmation + the retention/erasure decision (what our audit/notification rows keep
    when the ZITADEL account is gone). Do not ship delete before that policy exists.
14. Optional platform-operator break-glass path for restoring an admin, audited.

**Tests (the ones that must fail before the change)**
- Projection: a customer/editor never receives `forms` or `scope`; an access manager receives `scope` but not
  `auth`; no nav id is unclassified (derived test).
- UI: a failed `/session` renders “couldn’t verify + retry”, not a role message.
- Shell cache: a permission change invalidates the cached shell on the next load.
- Team: cannot demote/deactivate the sole admin (self or by another admin); two concurrent demotions cannot
  reach zero admins; access manager cannot touch an admin; deactivated admins do not count toward “another
  admin remains”.
- Account: identity renders from session for password/OIDC/MFA logins; no-name fallback to initials.

**Verification:** the repo’s normal gates plus a live walk of every touched surface (admin nav as
admin/access manager/editor/customer, deep links, account, team detail), and the `noname-issue-loop` /
`noname-test` protocols.

---

## 9. Decisions

**Decided 2026-12-08 — user lifecycle:** deactivation is in scope now; hard deletion is deferred to C2. “Remove
from store” stays a separate action (revoke the staff role, keep the account), because it is the right move for
“no longer staff but may still shop / may return”, while deactivate is the right move for “must not sign in”.

1. **Nav policy:** hide unopenable items (recommended) or show them disabled with “request access”? I recommend
   hide for authorization, and a single “Request access” entry in the account panel.
2. **Account surface:** `/admin/settings/account` (new) vs a card added to the existing Account security page.
   I recommend a new page, with Account security linked from it.
3. **Profile picture:** initials now + upload later (recommended), or wait until upload exists?
4. **Last-admin policy:** block the last admin demotion/deactivation (recommended, Medusa does this) or allow
   it with a typed warning? See §5.5 — the lockout is unrecoverable from the product if no admin remains.

---

## 10. Open questions / risks

- **ZITADEL avatar pointer** is now verified (v2 user metadata set/search/delete works with the existing
  backend service account), but it is not wired into the adapter or `/session` yet. Two open details: the
  compose image is `latest` rather than a pinned tag, and the metadata value limit must be checked before
  choosing “asset id” vs “URL” (the probe stored a tiny string, not a large value).
- **`/session` availability** is now part of the UI’s correctness. If it is going to stay on the render path,
  it needs a discriminated result (ok / unauthorized / unavailable) rather than “empty permissions”;
  otherwise every transient IdP failure will look like a denial again.
- **Cross-tab identity:** the `.localhost` cookie is shared while `sessionStorage` is per tab. If two tabs are
  used with different users, “which user am I?” must be answered per tab consistently; the account panel
  should read the same source the API calls use.
- **Existing `orders` behaviour** is data-dependent (admin + commerce role). A user who loses the second role
  loses the Orders nav; this is by design but should be explained in the role summary, not discovered by
  support.
- **Live verification** of this analysis is blocked by the current stack (tenant resolve 400, Postgres
  handshake timeout). The gate should be re-run once the stack is healthy; the code/simulation claims above
  do not depend on it.

---

## Appendix — the one-command reproduction of the filter behaviour

The simulation behind §4.2 imports the real spec and role bundles (`filterSpecForPermissions(adminShellSpec,
expandPermissions([role]))`) and prints the surviving ids. It is a temporary script, not committed. The
equivalent permanent test is the derived completeness test proposed in A2.
