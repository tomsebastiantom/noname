import type { CommsProviderName } from "@noname/contracts";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { Worker } from "bullmq";
import { NotFoundError } from "../../kernel/errors/domain-error";
import { BULLMQ_QUEUES } from "../../platform/bullmq-queues";
import { registerBullmqWorker } from "../../platform/bullmq-workers";
import { eventBus } from "../../platform/event-bus";
import { getRedisConnection } from "../../platform/redis";
import { workerConcurrency, workersEnabled } from "../../platform/worker-runtime";
import type { SecretsService } from "../secrets/ports";
import type { NotificationsStorage } from "./adapters/postgres";
import type { Breaker } from "./breaker";
import { deliverMailingAttempt, deliverPushAttempt } from "./delivery/attempt";
import { attemptFromJob, beginAttempt, needsRetryReset } from "./delivery/attempts";
import {
  COMMS_LOCK_DURATION_MS,
  type CommsJobData,
  type CommsLane,
  queueNameFor,
} from "./delivery/queue";
import { CommsEvents } from "./events";

const tracer = trace.getTracer("notifications-worker");

/**
 * The BullMQ adapter for the comms lanes (SRV-CM-05 step 2): consume the job, delegate the attempt,
 * record what the attempt answered.
 *
 * The delivery *policy* is elsewhere: attempt accounting is `delivery/attempts.ts`, and which
 * transport carries the row — the push platform, the failover chain, a device that is gone — is
 * `delivery/attempt.ts`. What stays here is the recording half: the guarded transition and the event
 * it gates. Push and email/SMS record separately because their terminal states differ (a dead device
 * is final), and the two sites are pinned: `delivery-status-literals.test.ts` requires the guarded
 * transition with explicit expected states and `event-publishers.test.ts` freezes the publish surface
 * per file.
 */
export function startCommsWorker(
  deps: {
    storage: NotificationsStorage;
    secrets: Pick<SecretsService, "resolveCommsCredentials">;
    /** Primary → failover order for the tenant (RFC-COMMS-001 §5.4). Absent = single provider. */
    resolveChain?: (orgId: string) => Promise<CommsProviderName[]>;
    breaker?: Breaker;
  },
  lane: CommsLane,
): Worker<CommsJobData> | null {
  if (!workersEnabled()) return null;

  const worker = new Worker<CommsJobData>(
    queueNameFor(lane),
    async (job) => {
      // The job carries an id, not a body (§5.3): everything we send is read from the delivery row.
      const { deliveryId, orgId } = job.data;
      const attempt = attemptFromJob(job);

      await beginAttempt(deps.storage, deliveryId, attempt);

      await tracer.startActiveSpan("notifications.send", async (span) => {
        span.setAttribute("notifications.org_id", orgId);
        span.setAttribute("notifications.delivery_id", deliveryId);
        span.setAttribute("notifications.attempt", attempt.count);
        span.setAttribute("notifications.lane", lane);

        try {
          const row = await deps.storage.findDelivery(orgId, deliveryId);
          if (!row) {
            throw new NotFoundError("Delivery", deliveryId);
          }
          // A retry is a transition, not an assignment: the row must still be `failed` for it to apply.
          if (needsRetryReset(row)) {
            await deps.storage.transitionDeliveryStatus({
              orgId,
              id: deliveryId,
              expected: "failed",
              next: "queued",
              patch: { error: null, attemptCount: 0 },
            });
          }

          if (row.channel === "push") {
            const outcome = await deliverPushAttempt({ storage: deps.storage }, orgId, row);

            if (outcome.kind === "unregistered") {
              const transitioned = await deps.storage.transitionDeliveryStatus({
                orgId,
                id: deliveryId,
                expected: ["queued", "sending"],
                next: "failed",
                patch: { error: "device unregistered" },
              });
              if (transitioned)
                await eventBus.publish(CommsEvents.FAILED, {
                  orgId,
                  deliveryId,
                  error: "device unregistered",
                });
              return;
            }

            const transitioned = await deps.storage.transitionDeliveryStatus({
              orgId,
              id: deliveryId,
              expected: ["queued", "sending"],
              next: "sent",
              patch: {
                provider: outcome.provider,
                providerMessageId: outcome.messageId,
                sentAt: new Date(),
                error: null,
              },
            });
            if (transitioned)
              await eventBus.publish(CommsEvents.SENT, {
                orgId,
                deliveryId,
                provider: outcome.provider,
                messageId: outcome.messageId,
              });
            return;
          }

          const sent = await deliverMailingAttempt(
            {
              secrets: deps.secrets,
              ...(deps.resolveChain ? { resolveChain: deps.resolveChain } : {}),
              ...(deps.breaker ? { breaker: deps.breaker } : {}),
              onProvider: (provider) => span.setAttribute("notifications.provider", provider),
            },
            orgId,
            row,
          );

          const transitioned = await deps.storage.transitionDeliveryStatus({
            orgId,
            id: deliveryId,
            expected: ["queued", "sending"],
            next: "sent",
            // The row records the provider that actually delivered, not the one we hoped for.
            patch: {
              provider: sent.provider,
              providerMessageId: sent.messageId,
              sentAt: new Date(),
              error: null,
            },
          });
          if (transitioned)
            await eventBus.publish(CommsEvents.SENT, {
              orgId,
              deliveryId,
              provider: sent.provider,
              messageId: sent.messageId,
            });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);

          if (attempt.isFinal) {
            const transitioned = await deps.storage.transitionDeliveryStatus({
              orgId,
              id: deliveryId,
              expected: ["queued", "sending", "sent"],
              next: "failed",
              patch: { error: message },
            });
            if (transitioned)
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
      // Longer than a provider call's 15 s deadline, so an abort always happens before BullMQ declares a stall and
      // re-runs the job — the duplicate-send path (SRV-CM-06).
      lockDuration: COMMS_LOCK_DURATION_MS,
      stalledInterval: COMMS_LOCK_DURATION_MS / 2,
      removeOnComplete: { count: 500 },
      removeOnFail: { count: 200 },
    },
  );

  registerBullmqWorker(worker);
  return worker;
}

/** Kept for the queue-depth collector: both lanes are comms queues. */
export const COMMS_QUEUE_NAMES = [BULLMQ_QUEUES.COMMS_TX, BULLMQ_QUEUES.COMMS_BULK] as const;
