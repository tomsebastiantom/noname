import { Hono } from "hono";
import type { AuthService } from "../../../kernel/auth/ports";
import type { TenantSettingsService } from "../../../kernel/documents/ports";
import type { ScopeService } from "../scope/service";
import { registerAuthAccountRoutes } from "./routes/account";
import { registerAuthConfigRoutes } from "./routes/config";
import type { AuthRouteDeps } from "./routes/deps";
import { registerAuthLoginRoutes } from "./routes/login";
import { registerAuthMfaRoutes } from "./routes/mfa";
import { registerAuthOAuthRoutes } from "./routes/oauth";
import { registerAuthScopeRoutes } from "./routes/scope";
import { registerAuthSessionRoutes } from "./routes/session";
import { registerAuthTeamRoutes } from "./routes/team";

export function createAuthRoutes(
  service: AuthService,
  tenantSettings?: TenantSettingsService,
  scope?: ScopeService,
  audit?: AuthRouteDeps["audit"],
) {
  const routes = new Hono();
  const deps: AuthRouteDeps = { service, tenantSettings, audit };

  registerAuthConfigRoutes(routes, deps);
  registerAuthOAuthRoutes(routes, deps);
  registerAuthLoginRoutes(routes, deps);
  registerAuthMfaRoutes(routes, deps);
  registerAuthAccountRoutes(routes, deps);
  registerAuthSessionRoutes(routes, deps);
  registerAuthTeamRoutes(routes, deps);
  if (scope) {
    registerAuthScopeRoutes(routes, { ...deps, scope });
  }

  return routes;
}
