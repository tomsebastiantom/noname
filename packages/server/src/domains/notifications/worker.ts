import type { CommsProviderName } from "@noname/contracts";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { Worker } from "bullmq";
import { NotFoundError, ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { BULLMQ_QUEUES } from "../../platform/bullmq-queues";
import { registerBullmqWorker } from "../../platform/bullmq-workers";
import { eventBus } from "../../platform/event-bus";
import { getRedisConnection } from "../../platform/redis";
import { noteSwallowed } from "../../platform/swallowed";
import { workerConcurrency, workersEnabled } from "../../platform/worker-runtime";
import type { CommsCredentials, SecretsService } from "../secrets/ports";
import { getEmailSender } from "./adapters/email";
import type { CommsDeliveryRow, NotificationsStorage } from "./adapters/postgres";
import { getPushSender } from "./adapters/push";
import type { Breaker } from "./breaker";
import {
  COMMS_LOCK_DURATION_MS,
  type CommsJobData,
  type CommsLane,
  queueNameFor,
} from "./delivery/queue";
import { isRetryableProviderError } from "./delivery/retry";
import { CommsEvents } from "./events";

const tracer = trace.getTracer("notifications-worker");

type SendResult = { provider: string; messageId: string };

/** The push payload is JSON in `body_text` (RFC-COMMS-002 §6); a malformed row sends an empty body. */
function parsePushPayload(raw: string | null): {
  title?: string;
  body?: string;
  deepLink?: string;
} {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as { title?: unknown; body?: unknown; deepLink?: unknown };
    return {
      ...(typeof parsed.title === "string" ? { title: parsed.title } : {}),
      ...(typeof parsed.body === "string" ? { body: parsed.body } : {}),
      ...(typeof parsed.deepLink === "string" ? { deepLink: parsed.deepLink } : {}),
    };
  } catch (cause) {
    noteSwallowed("notifications.worker-payload", cause);
    return {};
  }
}

/**
 * One attempt with one provider. Kept separate from the failover loop so the loop reads as policy
 * rather than as a nest of ifs: SMS has a single adapter, email picks by provider.
 */
async function sendOnce(credentials: CommsCredentials, row: CommsDeliveryRow): Promise<SendResult> {
  if (row.channel === "sms") {
    if (credentials.provider !== "twilio") {
      throw new ServiceUnavailableError("SMS delivery requires Twilio credentials");
    }
    const { getSmsSender } = await import("./adapters/sms");
    return getSmsSender("twilio").send(credentials, {
      to: row.toAddress,
      body: row.bodyText ?? "",
    });
  }

  return getEmailSender(credentials.provider).send(credentials, {
    to: row.toAddress,
    subject: row.subject ?? "",
    html: row.bodyHtml ?? "",
    text: row.bodyText ?? undefined,
    headers: row.headers ?? undefined,
  });
}

/**
 * One worker pool per lane (RFC-COMMS-001 §5.1). The bulk pool can be scaled down or paused while
 * transactional mail keeps moving; that is the whole point of not sharing a queue.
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
          // A retried delivery is still "failed" until the worker starts it; this is the transition the
          // retry path used to perform before enqueueing.
          if (row.status === "failed") {
            // A retry is a transition, not an assignment: the row must still be `failed` for it to apply.
            await deps.storage.transitionDeliveryStatus({
              orgId,
              id: deliveryId,
              expected: "failed",
              next: "queued",
              patch: { error: null, attemptCount: 0 },
            });
          }

          // Push does not use Vault comms credentials: the transport is chosen by platform and
          // configured from the environment (RFC-COMMS-002 §7). A dead device is terminal.
          if (row.channel === "push") {
            const payload = parsePushPayload(row.bodyText);
            const result = await getPushSender(row.provider).send({
              token: row.toAddress,
              title: payload.title ?? row.subject ?? "",
              body: payload.body ?? "",
              deepLink: payload.deepLink,
            });

            if (result.unregistered) {
              await deps.storage.deleteDeviceTokenByToken(orgId, row.toAddress);
              await deps.storage.addSuppression({
                orgId,
                channel: "push",
                address: row.toAddress,
                reason: "unregistered",
              });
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
                provider: result.provider,
                providerMessageId: result.messageId,
                sentAt: new Date(),
                error: null,
              },
            });
            if (transitioned)
              await eventBus.publish(CommsEvents.SENT, {
                orgId,
                deliveryId,
                provider: result.provider,
                messageId: result.messageId,
              });
            return;
          }

          const chain = (await deps.resolveChain?.(orgId)) ?? [];
          const candidates: Array<CommsProviderName | undefined> =
            chain.length > 0 ? chain : [undefined];

          let sent: SendResult | null = null;
          let lastError: unknown = null;

          for (const provider of candidates) {
            if (provider && (await deps.breaker?.isOpen(orgId, provider))) {
              // The breaker is open: this provider failed recently, go straight to the fallback.
              continue;
            }

            const credentials = await deps.secrets.resolveCommsCredentials(orgId, provider);
            if (!credentials) {
              lastError ??= new ServiceUnavailableError(
                `No comms credentials configured for org (${provider ?? "default"})`,
              );
              continue;
            }

            span.setAttribute("notifications.provider", credentials.provider);
            try {
              sent = await sendOnce(credentials, row);
              if (provider) await deps.breaker?.reset(orgId, provider);
              break;
            } catch (err) {
              lastError = err;
              if (isRetryableProviderError(err)) {
                // Retry the same message on the next provider, not just the next attempt.
                if (provider) await deps.breaker?.recordFailure(orgId, provider);
                continue;
              }
              // Permanent (a 4xx): a second provider would reject it the same way.
              throw err;
            }
          }

          if (!sent) {
            throw lastError ?? new ServiceUnavailableError("No provider could deliver the message");
          }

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
          const isFinalAttempt = attemptCount >= (job.opts.attempts ?? 1);

          if (isFinalAttempt) {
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
