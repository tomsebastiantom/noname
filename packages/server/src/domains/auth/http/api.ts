import { Hono } from "hono";
import type { TenantSettingsService } from "../../../kernel/documents/ports";
import type { CursorCodec } from "../../../kernel/http/pagination";
import type { AuthorizationService, IdentityService } from "../ports";
import { registerAuthAccountRoutes } from "./routes/account";
import { registerAuthConfigRoutes } from "./routes/config";
import type { IdentityRouteDeps, OrgLock } from "./routes/deps";
import { registerAuthLoginRoutes } from "./routes/login";
import { registerAuthMfaRoutes } from "./routes/mfa";
import { registerAuthOAuthRoutes } from "./routes/oauth";
import { registerAuthScopeRoutes } from "./routes/scope";
import { registerAuthSessionRoutes } from "./routes/session";
import { registerAuthTeamRoutes } from "./routes/team";

/**
 * Mounts the auth routes over the two services (SRV-ID-05).
 *
 * Each registrar takes the narrower dep type it needs — identity for login/config/account/MFA/IdP/team, the
 * authorization service for `/scope`, both for `/session` — and the full deps object satisfies all of them
 * structurally. The HTTP surface is unchanged: same paths, same bodies, same status codes.
 */
export function createAuthRoutes(deps: {
  identity: IdentityService;
  authorization: AuthorizationService;
  tenantSettings?: TenantSettingsService;
  /** The cross-replica org lock the lifecycle routes run inside (see `createOrgLock`). */
  withOrgLock: OrgLock;
  audit?: IdentityRouteDeps["audit"];
  /** Durable lifecycle-attempt protocol store (D-021). */
  lifecycleAttempts?: IdentityRouteDeps["lifecycleAttempts"];
  /** Shared transaction-bound audit writer. */
  auditWriter?: IdentityRouteDeps["auditWriter"];
  /** Per-person avatar upload admission; absent means no limit (fake/Redis-less compositions). */
  avatarUploadRateLimit?: IdentityRouteDeps["avatarUploadRateLimit"];
  /** Per-client-address anonymous avatar read admission; absent means no limit (fake/Redis-less compositions). */
  avatarAnonymousReadRateLimit?: IdentityRouteDeps["avatarAnonymousReadRateLimit"];
  /** Deployment cursor codec shared by the team roster and scope list pages (injectable in tests). */
  cursorCodec?: CursorCodec;
}): Hono {
  const routes = new Hono();

  registerAuthConfigRoutes(routes, deps);
  registerAuthOAuthRoutes(routes, deps);
  registerAuthLoginRoutes(routes, deps);
  registerAuthMfaRoutes(routes, deps);
  registerAuthAccountRoutes(routes, deps);
  registerAuthSessionRoutes(routes, deps);
  registerAuthTeamRoutes(routes, deps);
  registerAuthScopeRoutes(routes, deps);

  return routes;
}
