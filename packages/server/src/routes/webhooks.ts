import type { Hono } from "hono";
import { createWebhooksDomain, registerWebhookOutboundRouter } from "../domains/webhooks";
import { createWebhooksStorage } from "../domains/webhooks/adapters/postgres";
import type { Database } from "../drizzle";
import { eventBus } from "../platform/event-bus";

type WebhookDeps = Parameters<typeof createWebhooksDomain>[0];

/**
 * Composes, wires and mounts the webhooks domain: construction, the outbound router that turns domain events into deliveries, and the `/api/webhooks` mount.
 * Returns the domain because composition notifies through `webhooks.service` from three places and the forms outbound router takes it too.
 */
export function mountWebhookRoutes(
  app: Hono,
  options: { db: Database; secrets: WebhookDeps["secrets"] },
): ReturnType<typeof createWebhooksDomain> {
  const webhooks = createWebhooksDomain({
    storage: createWebhooksStorage(options.db),
    secrets: options.secrets,
  });
  registerWebhookOutboundRouter({
    webhooks: webhooks.service,
    subscribe: eventBus.subscribe,
  });
  app.route("/api/webhooks", webhooks.routes);
  return webhooks;
}
