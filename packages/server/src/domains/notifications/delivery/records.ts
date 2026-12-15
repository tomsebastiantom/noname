import type { Queue } from "bullmq";
import { ConflictError, NotFoundError } from "../../../kernel/errors/domain-error";
import { injectTraceCarrier } from "../../../kernel/runtime/bullmq-trace";
import type { NotificationsStorage } from "../adapters/postgres";
import { toDeliveryDTO, toDeliveryEventDTO } from "../adapters/postgres";
import { FAILED_DELIVERY_STATUSES } from "../delivery-state";
import { createInboxProjection } from "../inbox-projection";
import type {
  CommsDeliveryDTO,
  CommsInboxItemDTO,
  ListDeliveriesQuery,
  ListInboxQuery,
  SendEmailResult,
} from "../ports";
import { handleProviderWebhook, handleResendWebhook } from "./provider-webhooks";
import type { CommsJobData, CommsLane } from "./queue";
import { laneForPurpose } from "./queue";

/**
 * Operations on one delivery **record** (SRV-CM-05 step 2): read the ledger, retry a row, ingest a
 * provider webhook, and the inbox read model over the same rows.
 *
 * They belong beside `delivery/` rather than on the send pipeline because each of them is a question
 * about a row that already exists — sending is over by the time any of these run. The inbox four
 * stay a projection (see `inbox-projection.ts`); this module only hands them their storage.
 */
export type DeliveryRecordsDeps = {
  storage: NotificationsStorage;
  /** The lane is chosen by purpose, never by the caller. */
  queue: (lane: CommsLane) => Queue<CommsJobData>;
};

export function createDeliveryRecordsModule(deps: DeliveryRecordsDeps) {
  const { storage, queue } = deps;
  const inbox = createInboxProjection({ storage });

  return {
    async listDeliveries(orgId: string, query?: ListDeliveriesQuery): Promise<CommsDeliveryDTO[]> {
      const rows = await storage.listDeliveries(orgId, query);
      if (!query?.includeEvents) {
        return rows.map((row) => toDeliveryDTO(row));
      }

      const deliveryIds = rows.map((row) => row.id);
      const eventRows = await storage.listDeliveryEventsForDeliveries(deliveryIds);
      const eventsByDelivery = new Map<string, ReturnType<typeof toDeliveryEventDTO>[]>();
      for (const eventRow of eventRows) {
        const dto = toDeliveryEventDTO(eventRow);
        const list = eventsByDelivery.get(eventRow.deliveryId) ?? [];
        list.push(dto);
        eventsByDelivery.set(eventRow.deliveryId, list);
      }

      return rows.map((row) => toDeliveryDTO(row, eventsByDelivery.get(row.id) ?? []));
    },

    countFailedDeliveries(orgId: string): Promise<number> {
      return storage.countDeliveries(orgId, FAILED_DELIVERY_STATUSES);
    },

    async handleProviderWebhook(
      provider: string,
      rawBody: string,
      headers: Record<string, string | undefined>,
      options?: { webhookUrl?: string },
    ) {
      return handleProviderWebhook(storage, provider, rawBody, headers, options);
    },

    async handleResendWebhook(rawBody: string, headers: Record<string, string | undefined>) {
      return handleResendWebhook(storage, rawBody, headers);
    },

    async retryDelivery(orgId: string, deliveryId: string): Promise<SendEmailResult> {
      const row = await storage.findDelivery(orgId, deliveryId);
      if (!row) {
        throw new NotFoundError("Delivery", deliveryId);
      }
      if (row.status !== "failed") {
        throw new ConflictError(`Delivery is not failed: ${row.status}`);
      }
      if (row.channel === "sms") {
        if (!row.bodyText) {
          throw new ConflictError("SMS delivery has no stored body to retry");
        }
      } else if (!row.bodyHtml || !row.subject) {
        throw new ConflictError("Delivery has no stored content to retry");
      }

      // One step, not a pair: the row update used to happen before the enqueue, so a crash in between left
      // a "queued" delivery that no worker would ever pick up. The job id makes a double click a no-op while
      // the job is pending, and the worker owns the row transition when it starts (`delivery/attempts.ts`).
      const job = await queue(laneForPurpose(row.purpose)).add(
        "send",
        { deliveryId: row.id, orgId, ...injectTraceCarrier() },
        { jobId: `retry:${row.id}`, removeOnComplete: true, removeOnFail: true },
      );

      return { deliveryId: row.id, jobId: job.id ?? row.id };
    },

    // The inbox is a read model over deliveries; it lives in its own module (SRV-CM-05).
    listInbox(orgId: string, userId: string, query?: ListInboxQuery): Promise<CommsInboxItemDTO[]> {
      return inbox.list(orgId, userId, query);
    },

    markInboxRead(orgId: string, userId: string, itemId: string) {
      return inbox.markRead(orgId, userId, itemId);
    },

    countUnreadInbox(orgId: string, userId: string) {
      return inbox.countUnread(orgId, userId);
    },

    markAllInboxRead(orgId: string, userId: string) {
      return inbox.markAllRead(orgId, userId);
    },
  };
}
