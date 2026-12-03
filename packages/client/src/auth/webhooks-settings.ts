import {
  webhookOutboundDeliveriesSchema,
  webhookRetryResultSchema,
  webhookSubscriptionSchema,
  webhookSubscriptionsSchema,
  webhooksPath,
  webhooksRouteTable,
} from "@noname/contracts";
import { apiFetchDataParsed, apiFetchVoid } from "../lib/api";

/** The shapes live in `@noname/contracts` now; these names stay for the components that imported them (CON-01). */
export type WebhookSubscriptionRow = import("zod").infer<typeof webhookSubscriptionSchema>;
export type WebhookOutboundDeliveryRow = import("zod").infer<
  typeof import("@noname/contracts").webhookOutboundDeliverySchema
>;

export async function loadWebhookSubscriptions(): Promise<WebhookSubscriptionRow[]> {
  // Parsed through the contract; the `?? []` fallback went with the cast.
  return apiFetchDataParsed(webhooksRouteTable.subscriptions.path, webhookSubscriptionsSchema);
}

export async function createWebhookSubscription(input: {
  url: string;
  eventTypes: string[];
  enabled?: boolean;
  description?: string;
  signingSecret?: string;
}): Promise<WebhookSubscriptionRow> {
  return apiFetchDataParsed(
    webhooksPath(webhooksRouteTable.createSubscription),
    webhookSubscriptionSchema,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
}

export async function updateWebhookSubscription(
  subscriptionId: string,
  input: {
    url: string;
    eventTypes: string[];
    enabled?: boolean;
    description?: string;
    signingSecret?: string;
  },
): Promise<WebhookSubscriptionRow> {
  return apiFetchDataParsed(
    webhooksPath(webhooksRouteTable.subscription, { subscriptionId }),
    webhookSubscriptionSchema,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
}

export async function deleteWebhookSubscription(subscriptionId: string): Promise<void> {
  await apiFetchVoid(webhooksPath(webhooksRouteTable.deleteSubscription, { subscriptionId }), {
    method: "DELETE",
  });
}

export async function loadWebhookOutboundDeliveries(
  limit = 50,
): Promise<WebhookOutboundDeliveryRow[]> {
  return apiFetchDataParsed(
    webhooksPath(webhooksRouteTable.outboundDeliveries, {}, { limit }),
    webhookOutboundDeliveriesSchema,
  );
}

export async function retryWebhookOutboundDelivery(
  deliveryId: string,
): Promise<{ deliveryId: string; jobId: string }> {
  return apiFetchDataParsed(
    webhooksPath(webhooksRouteTable.retryDelivery, { deliveryId }),
    webhookRetryResultSchema,
    { method: "POST" },
  );
}
