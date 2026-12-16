import { z } from "zod";
import { cursorPageSchema, pageQueryFields } from "./pagination";

/** A subscription as the wire carries it (CON-01): `hasSigningSecret`, never the secret. */
export const webhookSubscriptionSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  url: z.string(),
  eventTypes: z.array(z.string()),
  enabled: z.boolean(),
  description: z.string().nullable(),
  consecutiveFailures: z.number().int().nonnegative(),
  hasSigningSecret: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/** One cursor page of subscriptions, newest first (`createdAt DESC, id DESC`). */
export const webhookSubscriptionsPageSchema = cursorPageSchema(webhookSubscriptionSchema);
export const webhookSubscriptionListQuerySchema = z.strictObject(
  pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
);

/** One outbound delivery attempt record. */
export const webhookOutboundDeliverySchema = z.object({
  id: z.string(),
  orgId: z.string(),
  subscriptionId: z.string(),
  eventType: z.string(),
  eventId: z.string(),
  status: z.string(),
  attemptCount: z.number().int().nonnegative(),
  lastStatusCode: z.number().int().nullable(),
  error: z.string().nullable(),
  createdAt: z.string(),
  deliveredAt: z.string().nullable(),
});

/** One cursor page of outbound deliveries, newest first (`createdAt DESC, id DESC`). */
export const webhookOutboundDeliveriesPageSchema = cursorPageSchema(
  webhookOutboundDeliverySchema,
);
export const webhookOutboundDeliveryListQuerySchema = z.strictObject(
  pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
);

/** What a retry answers. */
export const webhookRetryResultSchema = z.object({ deliveryId: z.string(), jobId: z.string() });

export const webhooksRouteTable = {
  subscriptions: {
    method: "GET",
    path: "/api/webhooks/subscriptions",
    query: webhookSubscriptionListQuerySchema,
    response: webhookSubscriptionsPageSchema,
  },
  createSubscription: { method: "POST", path: "/api/webhooks/subscriptions" },
  subscription: { method: "PUT", path: "/api/webhooks/subscriptions/:subscriptionId" },
  deleteSubscription: { method: "DELETE", path: "/api/webhooks/subscriptions/:subscriptionId" },
  outboundDeliveries: {
    method: "GET",
    path: "/api/webhooks/outbound/deliveries",
    query: webhookOutboundDeliveryListQuerySchema,
    response: webhookOutboundDeliveriesPageSchema,
  },
  retryDelivery: {
    method: "POST",
    path: "/api/webhooks/outbound/deliveries/:deliveryId/retry",
  },
} as const;

/** Build a path from the table, encoding every parameter and appending a query when given. */
export function webhooksPath(
  route: { path: string },
  params: Record<string, string> = {},
  query?: Record<string, string | number>,
): string {
  const filled = Object.entries(params).reduce(
    (path, [name, value]) => path.replace(`:${name}`, encodeURIComponent(value)),
    route.path,
  );
  if (!query) return filled;
  // Hand-built: this package compiles without DOM lib types, and the contract must not depend on them.
  const search = Object.entries(query)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
    .join("&");
  return search ? `${filled}?${search}` : filled;
}
