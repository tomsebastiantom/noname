import type { SecretsService } from "../secrets/ports";
import type { WebhooksStorage } from "./adapters/postgres";
import { createWebhooksRoutes } from "./http/routes/inbound";
import { startWebhookOutboundWorker } from "./outbound-worker";
import { getWebhookOutboundQueue } from "./queue";
import { createWebhooksService } from "./service";

export { WebhookEvents } from "./events";
export { registerWebhookOutboundRouter, WebhookPlatformEventTypes } from "./outbound-router";
export type { WebhookOutboundDeliveryDTO, WebhookSubscriptionDTO, WebhooksService } from "./ports";
export { createWebhooksService } from "./service";

export interface WebhooksDomainDeps {
  /** Built by the composition root (`bootstrap.ts`). */
  storage: WebhooksStorage;
  secrets: Pick<SecretsService, "putOrgSecret" | "hasOrgSecret" | "getOrgSecret">;
  service?: ReturnType<typeof createWebhooksService>;
}

export function createWebhooksDomain(deps: WebhooksDomainDeps) {
  const storage = deps.storage;
  const outboundQueue = getWebhookOutboundQueue();
  const service =
    deps.service ??
    createWebhooksService({
      storage,
      outboundQueue,
      secrets: deps.secrets,
    });
  const outboundWorker = startWebhookOutboundWorker({
    storage,
    secrets: deps.secrets,
  });
  const routes = createWebhooksRoutes(service);

  return {
    service,
    storage,
    routes,
    outboundWorker,
    outboundQueue,
  };
}
