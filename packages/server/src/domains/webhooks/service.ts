import { randomBytes } from "node:crypto";
import { PATIENT_RETRY_POLICY, toBullmqRetry } from "@noname/retry";
import type { Queue } from "bullmq";
import { ConflictError, NotFoundError, ValidationError } from "../../kernel/errors/domain-error";
import { type CursorCodec, pageFromRows } from "../../kernel/http/pagination";
import { injectTraceCarrier } from "../../kernel/runtime/bullmq-trace";
import type { SecretsService } from "../secrets/ports";
import type { WebhooksStorage } from "./adapters/postgres";
import { toOutboundDeliveryDTO, toSubscriptionDTO } from "./adapters/postgres";
import { buildOutboundWebhookBody } from "./envelope";
import {
  assertWebhookCursorPosition,
  WEBHOOK_DELIVERIES_CURSOR_KIND,
  WEBHOOK_SUBSCRIPTIONS_CURSOR_KIND,
  webhookCursorCodec,
  webhookListFingerprint,
} from "./pagination";
import type { WebhookOutboundJobData, WebhooksService } from "./ports";

export function createWebhooksService(deps: {
  storage: WebhooksStorage;
  outboundQueue: Queue<WebhookOutboundJobData>;
  secrets: Pick<SecretsService, "putOrgSecret" | "hasOrgSecret">;
  /** Shared opaque cursor codec; absent, the lazy env-configured codec is resolved when a cursor is emitted. */
  cursorCodec?: CursorCodec;
}): WebhooksService {
  const { storage, outboundQueue, secrets } = deps;

  async function subscriptionDto(
    orgId: string,
    row: Awaited<ReturnType<WebhooksStorage["findSubscription"]>>,
  ) {
    if (!row) throw new NotFoundError("Webhook subscription", orgId);
    const hasSigningSecret = await secrets.hasOrgSecret(orgId, "webhooks", row.id);
    return toSubscriptionDTO(row, hasSigningSecret);
  }

  return {
    async listSubscriptions(orgId, pageRequest) {
      const position =
        pageRequest.position === null
          ? null
          : assertWebhookCursorPosition(pageRequest.position);
      const rows = await storage.listSubscriptions(orgId, {
        limit: pageRequest.limit,
        position,
      });
      // The store returns at most `limit + 1`; only resolve cursor keys when a continuation exists.
      const page =
        rows.length <= pageRequest.limit
          ? { items: rows, nextCursor: null }
          : pageFromRows(
              rows,
              pageRequest.limit,
              (row) => [row.cursorCreatedAt, row.id] as const,
              {
                codec: deps.cursorCodec ?? webhookCursorCodec(),
                kind: WEBHOOK_SUBSCRIPTIONS_CURSOR_KIND,
                fingerprint: webhookListFingerprint(),
              },
            );
      return {
        items: await Promise.all(
          page.items.map(async ({ cursorCreatedAt: _cursor, ...row }) =>
            toSubscriptionDTO(row, await secrets.hasOrgSecret(orgId, "webhooks", row.id)),
          ),
        ),
        nextCursor: page.nextCursor,
      };
    },

    async upsertSubscription(orgId, subscriptionId, input, _actorId) {
      const url = input.url.trim();
      if (!url.startsWith("https://")) {
        throw new ValidationError("url", "Webhook URL must use HTTPS");
      }

      const eventTypes = input.eventTypes.map((value) => value.trim()).filter(Boolean);
      if (eventTypes.length === 0) {
        throw new ValidationError("eventTypes", "At least one event type is required");
      }

      const signingSecret = input.signingSecret?.trim() || randomBytes(32).toString("base64url");

      if (subscriptionId) {
        const existing = await storage.findSubscription(orgId, subscriptionId);
        if (!existing) {
          throw new NotFoundError("Webhook subscription", subscriptionId ?? orgId);
        }

        const row = await storage.updateSubscription(orgId, subscriptionId, {
          url,
          eventTypes,
          enabled: input.enabled ?? existing.enabled,
          description: input.description ?? existing.description,
        });

        if (input.signingSecret?.trim()) {
          await secrets.putOrgSecret({
            orgId,
            kind: "webhooks",
            provider: row.id,
            payload: { signingSecret },
            updatedBy: _actorId,
          });
        }

        return subscriptionDto(orgId, row);
      }

      const id = crypto.randomUUID();
      const row = await storage.insertSubscription({
        id,
        orgId,
        url,
        eventTypes,
        enabled: input.enabled ?? true,
        description: input.description ?? null,
      });

      await secrets.putOrgSecret({
        orgId,
        kind: "webhooks",
        provider: row.id,
        payload: { signingSecret },
        updatedBy: _actorId,
      });

      return subscriptionDto(orgId, row);
    },

    async deleteSubscription(orgId, subscriptionId) {
      const existing = await storage.findSubscription(orgId, subscriptionId);
      if (!existing) {
        throw new NotFoundError("Webhook subscription", subscriptionId ?? orgId);
      }
      await storage.deleteSubscription(orgId, subscriptionId);
    },

    async deliverOutbound(orgId, eventType, payload, eventId) {
      const resolvedEventId = eventId ?? crypto.randomUUID();
      const subscriptions = await storage.listEnabledSubscriptions(orgId, eventType);
      const deliveryIds: string[] = [];

      for (const sub of subscriptions) {
        const deliveryId = crypto.randomUUID();
        const body = buildOutboundWebhookBody(eventType, resolvedEventId, payload);

        const inserted = await storage.insertOutboundDelivery({
          id: deliveryId,
          orgId,
          subscriptionId: sub.id,
          eventType,
          eventId: resolvedEventId,
          payload,
          status: "queued",
        });

        // Already recorded for this subscription — another process handled the same event. Do not
        // enqueue a second POST: the customer must receive one delivery per occurrence.
        if (!inserted) continue;

        await outboundQueue.add(
          "deliver",
          {
            deliveryId,
            orgId,
            subscriptionId: sub.id,
            ...injectTraceCarrier(),
            url: sub.url,
            eventType,
            eventId: resolvedEventId,
            body,
          },
          // Delivery is retried patiently and slowly: a webhook that failed once is usually a receiver restarting, not a permanent fault.
          { ...toBullmqRetry({ ...PATIENT_RETRY_POLICY, delayMs: 5_000 }) },
        );

        deliveryIds.push(deliveryId);
      }

      return { deliveryIds };
    },

    async listOutboundDeliveries(orgId, pageRequest) {
      const position =
        pageRequest.position === null
          ? null
          : assertWebhookCursorPosition(pageRequest.position);
      const rows = await storage.listOutboundDeliveries(orgId, {
        limit: pageRequest.limit,
        position,
      });
      const page =
        rows.length <= pageRequest.limit
          ? { items: rows, nextCursor: null }
          : pageFromRows(
              rows,
              pageRequest.limit,
              (row) => [row.cursorCreatedAt, row.id] as const,
              {
                codec: deps.cursorCodec ?? webhookCursorCodec(),
                kind: WEBHOOK_DELIVERIES_CURSOR_KIND,
                fingerprint: webhookListFingerprint(),
              },
            );
      return {
        items: page.items.map(({ cursorCreatedAt: _cursor, ...row }) =>
          toOutboundDeliveryDTO(row),
        ),
        nextCursor: page.nextCursor,
      };
    },

    countFailedOutboundDeliveries(orgId) {
      return storage.countFailedOutboundDeliveries(orgId);
    },

    countFailingSubscriptions(orgId) {
      return storage.countFailingSubscriptions(orgId);
    },

    async retryOutboundDelivery(orgId, deliveryId) {
      const row = await storage.findOutboundDeliveryForOrg(orgId, deliveryId);
      if (!row) {
        throw new NotFoundError("Outbound delivery", deliveryId);
      }
      if (row.status !== "failed") {
        throw new ConflictError(`Outbound delivery is not failed: ${row.status}`);
      }

      const subscription = await storage.findSubscription(orgId, row.subscriptionId);
      if (!subscription) {
        throw new NotFoundError("Webhook subscription", row.subscriptionId);
      }
      if (!subscription.enabled) {
        throw new ConflictError("Webhook subscription is disabled");
      }

      const body = buildOutboundWebhookBody(row.eventType, row.eventId, row.payload);

      await storage.updateOutboundDelivery(deliveryId, {
        status: "queued",
        attemptCount: 0,
        error: null,
        lastStatusCode: null,
        deliveredAt: null,
      });

      const job = await outboundQueue.add(
        "deliver",
        {
          deliveryId: row.id,
          orgId,
          subscriptionId: row.subscriptionId,
          ...injectTraceCarrier(),
          url: subscription.url,
          eventType: row.eventType,
          eventId: row.eventId,
          body,
        },
        {
          attempts: 5,
          backoff: { type: "exponential", delay: 5000 },
        },
      );

      return { deliveryId: row.id, jobId: job.id ?? row.id };
    },
  };
}
