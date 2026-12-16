import {
  type CursorPage,
  webhookOutboundDeliveriesPageSchema,
  webhookRetryResultSchema,
  webhookSubscriptionSchema,
  webhookSubscriptionsPageSchema,
  webhooksPath,
  webhooksRouteTable,
} from "@noname/contracts";
import { apiFetchDataParsed, apiFetchVoid } from "../lib/api";
import { buildPageUrl } from "../lib/pagination";

/** The shapes live in `@noname/contracts` now; these names stay for the components that imported them (CON-01). */
export type WebhookSubscriptionRow = import("zod").infer<typeof webhookSubscriptionSchema>;
export type WebhookOutboundDeliveryRow = import("zod").infer<
  typeof import("@noname/contracts").webhookOutboundDeliverySchema
>;

export async function loadWebhookSubscriptions(
  query: { limit?: number; cursor?: string | null; signal?: AbortSignal } = {},
): Promise<CursorPage<WebhookSubscriptionRow>> {
  // Parsed through the contract; the `?? []` fallback went with the cast.
  return apiFetchDataParsed(
    buildPageUrl(
      webhooksRouteTable.subscriptions.path,
      { limit: query.limit, cursor: query.cursor },
      {},
    ),
    webhookSubscriptionsPageSchema,
    query.signal ? { signal: query.signal } : {},
  );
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
  query: { limit?: number; cursor?: string | null; signal?: AbortSignal } = {},
): Promise<CursorPage<WebhookOutboundDeliveryRow>> {
  return apiFetchDataParsed(
    buildPageUrl(
      webhooksRouteTable.outboundDeliveries.path,
      { limit: query.limit, cursor: query.cursor },
      {},
    ),
    webhookOutboundDeliveriesPageSchema,
    query.signal ? { signal: query.signal } : {},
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
