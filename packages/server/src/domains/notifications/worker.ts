import { SpanStatusCode, trace } from "@opentelemetry/api";
import { Worker } from "bullmq";
import { BULLMQ_QUEUES } from "../../shared/bullmq-queues";
import { registerBullmqWorker } from "../../shared/bullmq-workers";
import { NotFoundError, ServiceUnavailableError } from "../../shared/domain-error";
import { eventBus } from "../../shared/event-bus";
import { getRedisConnection } from "../../shared/redis";
import { workerConcurrency, workersEnabled } from "../../shared/worker-runtime";
import type { SecretsService } from "../secrets/ports";
import { getEmailSender } from "./adapters/email";
import type { NotificationsStorage } from "./adapters/postgres";
import { CommsEvents } from "./events";
import { type CommsJobData, type CommsLane, queueNameFor } from "./queue";

const tracer = trace.getTracer("notifications-worker");

/**
 * One worker pool per lane (RFC-COMMS-001 §5.1). The bulk pool can be scaled down or paused while
 * transactional mail keeps moving; that is the whole point of not sharing a queue.
 */
export function startCommsWorker(
  deps: {
    storage: NotificationsStorage;
    secrets: Pick<SecretsService, "resolveCommsCredentials">;
  },
  lane: CommsLane,
): Worker<CommsJobData> | null {
  if (!workersEnabled()) return null;

  const worker = new Worker<CommsJobData>(
    queueNameFor(lane),
    async (job) => {
      // The job carries an id, not a body (§5.3): everything we send is read from the delivery row.
      const { deliveryId, orgId } = job.data;
      const attemptCount = job.attemptsMade + 1;

      await deps.storage.updateDelivery(deliveryId, { attemptCount });

      await tracer.startActiveSpan("notifications.send", async (span) => {
        span.setAttribute("notifications.org_id", orgId);
        span.setAttribute("notifications.delivery_id", deliveryId);
        span.setAttribute("notifications.attempt", attemptCount);
        span.setAttribute("notifications.lane", lane);

        try {
          const row = await deps.storage.findDelivery(orgId, deliveryId);
          if (!row) {
            throw new NotFoundError("Delivery", deliveryId);
          }

          const credentials = await deps.secrets.resolveCommsCredentials(orgId);
          if (!credentials) {
            throw new ServiceUnavailableError("No comms credentials configured for org");
          }

          if (row.channel === "sms") {
            if (credentials.provider !== "twilio") {
              throw new ServiceUnavailableError("SMS delivery requires Twilio credentials");
            }
            const { getSmsSender } = await import("./adapters/sms");
            const smsSender = getSmsSender("twilio");
            const result = await smsSender.send(credentials, {
              to: row.toAddress,
              body: row.bodyText ?? "",
            });
            await deps.storage.updateDelivery(deliveryId, {
              status: "sent",
              providerMessageId: result.messageId,
              sentAt: new Date(),
              error: null,
            });
            await eventBus.publish(CommsEvents.SENT, {
              orgId,
              deliveryId,
              provider: result.provider,
              messageId: result.messageId,
            });
            return;
          }

          const emailSender = getEmailSender(credentials.provider);
          const result = await emailSender.send(credentials, {
            to: row.toAddress,
            subject: row.subject ?? "",
            html: row.bodyHtml ?? "",
            text: row.bodyText ?? undefined,
            headers: row.headers ?? undefined,
          });

          await deps.storage.updateDelivery(deliveryId, {
            status: "sent",
            providerMessageId: result.messageId,
            sentAt: new Date(),
            error: null,
          });

          await eventBus.publish(CommsEvents.SENT, {
            orgId,
            deliveryId,
            provider: result.provider,
            messageId: result.messageId,
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const isFinalAttempt = attemptCount >= (job.opts.attempts ?? 1);

          if (isFinalAttempt) {
            await deps.storage.updateDelivery(deliveryId, {
              status: "failed",
              error: message,
            });
            await eventBus.publish(CommsEvents.FAILED, {
              orgId,
              deliveryId,
              error: message,
            });
          }

          span.recordException(err as Error);
          span.setStatus({ code: SpanStatusCode.ERROR });
          throw err;
        } finally {
          span.end();
        }
      });
    },
    {
      connection: getRedisConnection(),
      concurrency: workerConcurrency(
        lane === "tx" ? "COMMS_TX_WORKER_CONCURRENCY" : "COMMS_BULK_WORKER_CONCURRENCY",
        lane === "tx" ? 8 : 4,
      ),
      removeOnComplete: { count: 500 },
      removeOnFail: { count: 200 },
    },
  );

  registerBullmqWorker(worker);
  return worker;
}

/** Kept for the queue-depth collector: both lanes are comms queues. */
export const COMMS_QUEUE_NAMES = [BULLMQ_QUEUES.COMMS_TX, BULLMQ_QUEUES.COMMS_BULK] as const;
