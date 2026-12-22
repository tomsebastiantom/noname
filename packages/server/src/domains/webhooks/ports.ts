export interface WebhookSubscriptionDTO {
  id: string;
  orgId: string;
  url: string;
  eventTypes: string[];
  enabled: boolean;
  description: string | null;
  consecutiveFailures: number;
  hasSigningSecret: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpsertWebhookSubscriptionInput {
  url: string;
  eventTypes: string[];
  enabled?: boolean;
  description?: string;
  signingSecret?: string;
}

export interface WebhookOutboundDeliveryDTO {
  id: string;
  orgId: string;
  subscriptionId: string;
  eventType: string;
  eventId: string;
  status: string;
  attemptCount: number;
  lastStatusCode: number | null;
  error: string | null;
  createdAt: Date;
  deliveredAt: Date | null;
}

export interface WebhooksService {
  listSubscriptions(
    orgId: string,
    page: WebhookListPageRequest,
  ): Promise<CursorPage<WebhookSubscriptionDTO>>;
  upsertSubscription(
    orgId: string,
    subscriptionId: string | null,
    input: UpsertWebhookSubscriptionInput,
    actorId: string,
  ): Promise<WebhookSubscriptionDTO>;
  deleteSubscription(orgId: string, subscriptionId: string): Promise<void>;
  deliverOutbound(
    orgId: string,
    eventType: string,
    payload: Record<string, unknown>,
    eventId?: string,
  ): Promise<{ deliveryIds: string[] }>;
  listOutboundDeliveries(
    orgId: string,
    page: WebhookListPageRequest,
  ): Promise<CursorPage<WebhookOutboundDeliveryDTO>>;
  /** Exact failed outbound-delivery count for one org. */
  countFailedOutboundDeliveries(orgId: string): Promise<number>;
  /** Exact count of subscriptions with at least one failure in a row. */
  countFailingSubscriptions(orgId: string): Promise<number>;
  retryOutboundDelivery(
    orgId: string,
    deliveryId: string,
  ): Promise<{ deliveryId: string; jobId: string }>;
}

export interface WebhookOutboundJobData {
  deliveryId: string;
  orgId: string;
  subscriptionId: string;
  url: string;
  eventType: string;
  eventId: string;
  body: string;
}

import type { CursorPage } from "@noname/contracts";
import type { WebhookListPageRequest } from "./pagination";
