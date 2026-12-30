# @noname/auth

Cross-runtime **auth wire contract** — permissions, JWT/OIDC helpers, edit-mode rules — shared by `@noname/server`, `@noname/workers`, and `@noname/client`.

Not a junk drawer. No ZITADEL SDK wiring, no Hono routes, no React session storage.

Repo-wide policy: [Package boundaries — current rules](../../docs/2026-12-30/PACKAGE-BOUNDARIES.md).

---

## Add here

- Permission keys and role → permission expansion (`PERMISSIONS`, `ROLE_PERMISSIONS`, `hasPermission`)
- Edit-mode URL check (`?edit=true`)
- Pure JWT decode / claim extraction (no signature verify — callers gate trust)
- OIDC userinfo fetch + role resolution from access tokens

## Never add

| Do not put here                             | Use instead                                      |
| ------------------------------------------- | ------------------------------------------------ |
| Login UI, session storage, `clearSession`   | `@noname/client` `auth/`                         |
| ZITADEL management API, route handlers      | `@noname/server` `domains/auth/`                 |
| CMS types, ref/label helpers                | `@noname/documents`                              |
| Generic slug/string helpers                 | `@noname/shared`                                 |
| HTTP / `fetch` wrappers and timeout budgets | `@noname/http`                                   |
| DB, Redis, env-specific config              | Server domain or `packages/server/src/platform/` |

---

## Current exports

| Module                         | Contents                                                                                                                                             |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `permissions.ts`               | `PERMISSIONS`, `PLATFORM_ROLES`, `ROLE_PERMISSIONS`, `hasPermission`, `expandPermissions*`, `canDraft`, `canDraftFromPermissions`, `primaryTeamRole` |
| `edit-mode.ts`                 | `isEditModeUrl`, `EDIT_MODE_FORBIDDEN_ERROR`                                                                                                         |
| `jwt/decode.ts`                | `decodeAccessTokenPayload`, `userIdFromAccessToken`                                                                                                  |
| `jwt/claims.ts`                | `orgIdFromTokenPayload`                                                                                                                              |
| `jwt/roles.ts`                 | `rolesFromTokenPayload`, `zitadelProjectRolesClaimKey`                                                                                               |
| `http/request-token.ts`        | `accessTokenFromRequest`                                                                                                                             |
| `oidc/userinfo.ts`             | `fetchUserinfo`, `rolesFromUserinfo`                                                                                                                 |
| `oidc/resolve-auth-context.ts` | `resolveAuthContextFromVerifiedPayload`, `permissionsFromJwt`, `teamRoleFromJwt`, …                                                                  |

Import the browser-safe surface from `@noname/auth`. The Node-only service-account exchange uses the
explicit `@noname/auth/service-account` subpath; client and workers must not import it.

---

## Consumers

| Package           | Typical use                                                                        |
| ----------------- | ---------------------------------------------------------------------------------- |
| `@noname/server`  | `denyUnless(c, PERMISSIONS.*)`, JWT context on requests                            |
| `@noname/workers` | Edge JWT gate, edit-mode check, permission expansion                               |
| `@noname/client`  | `PERMISSIONS` constants, `canDraftFromPermissions` — avoid permission string drift |

---

## Dependencies

- **Workspace runtime dependencies** — `@noname/http` owns outbound fetch deadlines and budgets;
  `@noname/signing` owns the Ed25519 primitives used to verify assertions. No external runtime packages.
- Uses Web `fetch` / `AbortController` through `@noname/http` (workers + Node 18+).

## Tests

Colocated `*.test.ts` (`permissions.test.ts`, `jwt/decode.test.ts`, …). Run via root `bun run test`.

---

## Related packages

| Package             | Role                                 |
| ------------------- | ------------------------------------ |
| `@noname/auth`      | Permissions + JWT/OIDC pure helpers  |
| `@noname/http`      | Outbound fetch deadlines and budgets |
| `@noname/signing`   | Runtime-neutral signing primitives   |
| `@noname/documents` | CMS wire types + ref/label helpers   |
| `@noname/shared`    | Domain-agnostic pure helpers         |
