import type { CommerceStaticContribution } from "@noname/verticals/commerce";
import type { Hono } from "hono";
import { createIntegrationsDomain } from "../domains/integrations";
import { getEmailSender } from "../domains/notifications/adapters/email";
import { createProviderEventReceiptStore } from "../domains/integrations/provider-event-receipts";

type IntegrationsDeps = Parameters<typeof createIntegrationsDomain>[0];
type WorkerErrorSink = IntegrationsDeps["workerErrorSink"];

/**
 * Composes and mounts the integrations domain. Extracted from `bootstrap.ts` (SRV-C-01): five dependencies, all of which the caller already holds, and the
 * domain's own receipt store is built here because nothing else reads it.
 */
export function mountIntegrationRoutes(
  app: Hono,
  options: {
    /** The event bus and the installed-extension gate: registration belongs to the domain, so they arrive here (SRV-C-02). */
    subscribe: IntegrationsDeps["subscribe"];
    isExtensionInstalled: IntegrationsDeps["isExtensionInstalled"];
    secrets: IntegrationsDeps["secrets"];
    tenantSettings: IntegrationsDeps["tenantSettings"];
    providerEventRuntime: IntegrationsDeps["providerEventRuntime"];
    /** The vertical's contribution, from the composition root (VER-04): mappings, cart vocabulary and the rest come from this one value. */
    commerce: CommerceStaticContribution;
    db: Parameters<typeof createProviderEventReceiptStore>[0];
    workerErrorSink?: WorkerErrorSink;
  },
): ReturnType<typeof createIntegrationsDomain> {
  const integrations = createIntegrationsDomain({
    subscribe: options.subscribe,
    isExtensionInstalled: options.isExtensionInstalled,
    secrets: options.secrets,
    tenantSettings: options.tenantSettings,
    // Credential tests use the exact transport a real email delivery picks, never a second client.
    emailSender: {
      send: (credentials, input) => getEmailSender(credentials.provider).send(credentials, input),
    },
    providerEventRuntime: options.providerEventRuntime,
    providerEventMappings: [...options.commerce.providerMappings],
    providerEventReceipts: createProviderEventReceiptStore(options.db),
    cartVocabulary: options.commerce.cart,
    workerErrorSink: options.workerErrorSink ?? null,
  });
  app.route("/api/integrations", integrations.routes);
  return integrations;
}
