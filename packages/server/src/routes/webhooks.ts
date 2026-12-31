import type { Hono } from "hono";
import { createWebhooksDomain } from "../domains/webhooks";
import { createWebhooksStorage } from "../domains/webhooks/adapters/postgres";
import type { Database } from "../drizzle";

type WebhookDeps = Parameters<typeof createWebhooksDomain>[0];

/**
 * Composes, wires and mounts the webhooks domain: construction, the outbound router that turns domain events into deliveries, and the `/api/webhooks` mount.
 * Returns the domain because composition notifies through `webhooks.service` from three places and the forms outbound router takes it too.
 */
export function mountWebhookRoutes(
  app: Hono,
  options: {
    db: Database;
    secrets: WebhookDeps["secrets"];
    workerErrorSink?: WebhookDeps["workerErrorSink"];
  },
  /** The event bus: the domain factory owns its own registration (SRV-C-02). */
  subscribe: WebhookDeps["subscribe"],
): ReturnType<typeof createWebhooksDomain> {
  const webhooks = createWebhooksDomain({
    subscribe,
    storage: createWebhooksStorage(options.db),
    secrets: options.secrets,
    workerErrorSink: options.workerErrorSink ?? null,
  });
  app.route("/api/webhooks", webhooks.routes);
  return webhooks;
}
