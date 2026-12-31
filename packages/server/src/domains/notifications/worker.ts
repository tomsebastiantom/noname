import type { CommsProviderName } from "@noname/contracts";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { Worker } from "bullmq";
import type { ErrorObservationSink } from "../../kernel/errors/error-observation";
import { NotFoundError } from "../../kernel/errors/domain-error";
import { BULLMQ_QUEUES } from "../../kernel/runtime/bullmq-queues";
import { createTracedWorker } from "../../kernel/runtime/bullmq-workers";
import { eventBus } from "../../kernel/runtime/event-bus";
import { getRedisConnection } from "../../kernel/runtime/redis";
import { workerConcurrency, workersEnabled } from "../../platform/worker-runtime";
import type { SecretsService } from "../secrets/ports";
import type { NotificationsStorage } from "./adapters/postgres";
import type { Breaker } from "./breaker";
import { deliverMailingAttempt, deliverPushAttempt } from "./delivery/attempt";
import { attemptFromJob, beginAttempt, needsRetryReset, resetForRetry } from "./delivery/attempts";
import {
  COMMS_LOCK_DURATION_MS,
  type CommsJobData,
  type CommsLane,
  queueNameFor,
} from "./delivery/queue";
import { recordDeviceGone, recordFailed, recordSent } from "./delivery/transitions";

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
    errorSink?: ErrorObservationSink | null;
  },
  lane: CommsLane,
): Worker<CommsJobData> | null {
  if (!workersEnabled()) return null;

  const worker = createTracedWorker<CommsJobData>(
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
            await resetForRetry({ storage: deps.storage }, orgId, deliveryId);
          }

          if (row.channel === "push") {
            const outcome = await deliverPushAttempt({ storage: deps.storage }, orgId, row);

            if (outcome.kind === "unregistered") {
              const _transitioned = await recordDeviceGone(
                { storage: deps.storage, eventBus },
                orgId,
                deliveryId,
              );
              return;
            }

            const _transitioned = await recordSent(
              { storage: deps.storage, eventBus },
              orgId,
              deliveryId,
              {
                provider: outcome.provider,
                messageId: outcome.messageId,
              },
            );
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

          const _transitioned = await recordSent(
            { storage: deps.storage, eventBus },
            orgId,
            deliveryId,
            {
              provider: sent.provider,
              messageId: sent.messageId,
            },
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);

          if (attempt.isFinal) {
            const _transitioned = await recordFailed(
              { storage: deps.storage, eventBus },
              orgId,
              deliveryId,
              message,
            );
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
    deps.errorSink ?? null,
  );

  return worker;
}

/** Kept for the queue-depth collector: both lanes are comms queues. */
export const COMMS_QUEUE_NAMES = [BULLMQ_QUEUES.COMMS_TX, BULLMQ_QUEUES.COMMS_BULK] as const;
