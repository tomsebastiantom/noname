import { createCommerceProviderEventMappings } from "@noname/verticals/commerce";
import type { Hono } from "hono";
import { createIntegrationsDomain } from "../domains/integrations";
import { createProviderEventReceiptStore } from "../domains/integrations/provider-event-receipts";

type IntegrationsDeps = Parameters<typeof createIntegrationsDomain>[0];

/**
 * Composes and mounts the integrations domain. Extracted from `bootstrap.ts` (SRV-C-01): five dependencies, all of which the caller already holds, and the
 * domain's own receipt store is built here because nothing else reads it.
 */
export function mountIntegrationRoutes(
  app: Hono,
  options: {
    secrets: IntegrationsDeps["secrets"];
    tenantSettings: IntegrationsDeps["tenantSettings"];
    providerEventMachines: IntegrationsDeps["providerEventMachines"];
    db: Parameters<typeof createProviderEventReceiptStore>[0];
  },
): ReturnType<typeof createIntegrationsDomain> {
  const integrations = createIntegrationsDomain({
    secrets: options.secrets,
    tenantSettings: options.tenantSettings,
    providerEventMachines: options.providerEventMachines,
    providerEventMappings: createCommerceProviderEventMappings(),
    providerEventReceipts: createProviderEventReceiptStore(options.db),
  });
  app.route("/api/integrations", integrations.routes);
  return integrations;
}
