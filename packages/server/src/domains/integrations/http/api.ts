import { Hono } from "hono";
import type { TenantSettingsService } from "../../../kernel/documents/ports";
import type { IntegrationOAuthPort, IntegrationsService } from "../ports";
import { registerIntegrationsCommsRoutes } from "./routes/comms";
import { registerIntegrationsLlmRoutes } from "./routes/llm";
import { registerIntegrationsNangoRoutes } from "./routes/nango";

/** The integrations HTTP surface; the domain barrel stays free of Hono. */
export function createIntegrationsRoutes(deps: {
  service: IntegrationsService;
  tenantSettings: TenantSettingsService;
  oauth: IntegrationOAuthPort | null;
}): Hono {
  const routes = new Hono();

  registerIntegrationsLlmRoutes(routes, {
    service: deps.service,
    tenantSettings: deps.tenantSettings,
  });
  registerIntegrationsCommsRoutes(routes, {
    service: deps.service,
    tenantSettings: deps.tenantSettings,
  });
  registerIntegrationsNangoRoutes(routes, {
    service: deps.service,
    tenantSettings: deps.tenantSettings,
    oauth: deps.oauth,
  });

  return routes;
}
