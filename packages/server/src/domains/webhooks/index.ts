import type { ErrorObservationSink } from "../../kernel/errors/error-observation";
import type { EventSubscriber } from "../../kernel/runtime/event-bus";
import type { SecretsService } from "../secrets/ports";
import type { WebhooksStorage } from "./adapters/postgres";
import { createWebhooksRoutes } from "./http/routes/inbound";
import { registerWebhookOutboundRouter } from "./outbound-router";
import { startWebhookOutboundWorker } from "./outbound-worker";
import { getWebhookOutboundQueue } from "./queue";
import { createWebhooksService } from "./service";

export { WebhookEvents } from "./events";
export { registerWebhookOutboundRouter, WebhookPlatformEventTypes } from "./outbound-router";
export type { WebhookOutboundDeliveryDTO, WebhookSubscriptionDTO, WebhooksService } from "./ports";
export { createWebhooksService } from "./service";

export interface WebhooksDomainDeps {
  /** The event bus. Required: a webhooks domain that cannot subscribe would silently never deliver (SRV-C-02). */
  subscribe: EventSubscriber;
  /** Built by the composition root (`bootstrap.ts`). */
  storage: WebhooksStorage;
  secrets: Pick<SecretsService, "putOrgSecret" | "hasOrgSecret" | "getOrgSecret">;
  service?: ReturnType<typeof createWebhooksService>;
  workerErrorSink?: ErrorObservationSink | null;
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
    errorSink: deps.workerErrorSink ?? null,
  });
  // Registered here, beside the service it forwards: one call site per registration, and the router can never be handed a different service (SRV-C-02).
  registerWebhookOutboundRouter({ webhooks: service, subscribe: deps.subscribe });

  const routes = createWebhooksRoutes(service);

  return {
    service,
    storage,
    routes,
    outboundWorker,
    outboundQueue,
  };
}
