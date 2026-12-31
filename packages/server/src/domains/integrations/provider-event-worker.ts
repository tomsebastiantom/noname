import { Worker } from "bullmq";
import type { DomainEventName } from "../../domain-events";
import type { ErrorObservationSink } from "../../kernel/errors/error-observation";
import { BULLMQ_QUEUES } from "../../kernel/runtime/bullmq-queues";
import { createTracedWorker } from "../../kernel/runtime/bullmq-workers";
import { eventBus } from "../../kernel/runtime/event-bus";
import { getRedisConnection } from "../../kernel/runtime/redis";
import { logInfo } from "../../platform/logger";
import { workerConcurrency, workersEnabled } from "../../platform/worker-runtime";
import type { StateMachineRuntime } from "../runtime/ports";
import type { ProviderEventJob } from "./provider-event-queue";
import type { ProviderEventReceiptStore } from "./provider-event-receipts";
import {
  createProviderEventRegistry,
  createStateMachineEventMapping,
  type NormalizedProviderEvent,
  PROVIDER_EVENT_NORMALIZED,
  type ProviderEventMapping,
  type ProviderForwardedEvent,
} from "./provider-events";

export interface ProviderEventWorkerDeps {
  runtime?: Pick<StateMachineRuntime, "transition" | "getInstance" | "replayPersistedTransition">;
  mappings?: ProviderEventMapping[];
  /** The cart's identity and paid state, from the composition root's manifest (VER-04); required, so a missing value cannot silently stop the projection. */
  cart: { stateMachine: string; paidState: string };
  receipts?: ProviderEventReceiptStore;
  errorSink?: ErrorObservationSink | null;
}

export function startProviderEventWorker(
  deps: ProviderEventWorkerDeps,
): Worker<ProviderEventJob> | null {
  if (!workersEnabled()) return null;
  const registry = createProviderEventRegistry([
    createStateMachineEventMapping(),
    ...(deps.mappings ?? []),
  ]);
  const worker = createTracedWorker<ProviderEventJob>(
    BULLMQ_QUEUES.PROVIDER_EVENTS,
    async (job) => processProviderEventJob(job.data.event, deps, registry),
    {
      connection: getRedisConnection(),
      concurrency: workerConcurrency("PROVIDER_EVENT_WORKER_CONCURRENCY", 8),
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 500 },
    },
    deps.errorSink ?? null,
  );

  return worker;
}

/**
 * The provider's own words for "this checkout was paid", extracted where the raw payload still exists. Returns null for
 * any other event or a payload that does not carry the session facts, so a consumer only ever sees a complete announcement.
 */
function checkoutPaidAnnouncement(event: ProviderForwardedEvent): {
  orgId: string;
  checkoutId: string;
  provider: string;
  amountMinor: number;
  currency: string;
  paidAt: string;
} | null {
  if (event.eventType !== "checkout.session.completed") return null;
  const data = event.payload.data;
  const object =
    data && typeof data === "object" && "object" in data
      ? (data as { object?: unknown }).object
      : event.payload;
  if (!object || typeof object !== "object") return null;
  const record = object as Record<string, unknown>;
  const checkoutId = typeof record.id === "string" ? record.id : null;
  const amountMinor = typeof record.amount_total === "number" ? record.amount_total : null;
  const currency = typeof record.currency === "string" ? record.currency : null;
  if (!checkoutId || amountMinor === null || !currency) return null;
  return {
    orgId: event.orgId,
    checkoutId,
    provider: "stripe",
    amountMinor,
    currency,
    paidAt: event.occurredAt ?? new Date().toISOString(),
  };
}

export async function processProviderEventJob(
  event: ProviderForwardedEvent,
  deps: ProviderEventWorkerDeps,
  registry = createProviderEventRegistry([
    createStateMachineEventMapping(),
    ...(deps.mappings ?? []),
  ]),
): Promise<void> {
  try {
    // A retried job whose receipt is already completed has been announced once; announcing again would double every downstream effect (SRV-C-03).
    if (deps.receipts && (await deps.receipts.status(event)) === "completed") return;

    await eventBus.publish("provider.event.received", event);
    // A hosted checkout that completes announces the one fact every consumer of money needs, independent of whether the
    // event also drives a cart aggregate. Forms binds `commerce.checkout.paid` (its settlement subscriber); the name is the
    // contract, so it is spelled here rather than importing the forms domain into integrations.
    const checkoutPaid = checkoutPaidAnnouncement(event);
    if (checkoutPaid) {
      await eventBus.publish("commerce.checkout.paid" as DomainEventName, checkoutPaid);
    }
    const normalized = registry.normalize(event);
    if (!normalized) {
      /**
       * No mapping names an aggregate instance for this event, so there is no instance to transition — a paid **form**
       * checkout is exactly this case: its session carries the submission id as the provider's own reference, not as a
       * cart. The money announcement above is the whole effect and has already reached its subscribers (forms settles
       * from it), so this is a deliberate, logged no-op: the receipt completes below, and a retry of the job reads
       * `completed` and publishes nothing a second time.
       */
      logInfo("provider.event.no_aggregate", {
        integrationId: event.integrationId,
        connectionId: event.connectionId,
        eventType: event.eventType,
        providerEventId: event.providerEventId,
        checkoutId: checkoutPaid?.checkoutId,
      });
    } else {
      await eventBus.publish(PROVIDER_EVENT_NORMALIZED, normalized);
      if (normalized.aggregateInstanceId && deps.runtime) {
        try {
          await deps.runtime.transition(
            normalized.orgId,
            normalized.aggregateInstanceId,
            normalized.event,
            normalized.params,
          );
        } catch (cause) {
          const recovered = await recoverPersistedPaidCartProjection(
            normalized,
            deps.runtime,
            deps.cart,
          );
          if (!recovered) throw cause;
        }
      }
    }
    if (deps.receipts) await deps.receipts.complete(event);
  } catch (cause) {
    if (deps.receipts) {
      await deps.receipts.fail(
        event,
        cause instanceof Error ? cause.message : "Provider event failed",
      );
    }
    throw cause;
  }
}

/**
 * Recover a post-persistence hook failure without attempting the final aggregate transition again.
 * This is deliberately limited to a correlated paid cart; generic provider events are not replayed.
 */
export async function recoverPersistedPaidCartProjection(
  normalized: NormalizedProviderEvent,
  runtime: Pick<StateMachineRuntime, "getInstance" | "replayPersistedTransition">,
  cart: { stateMachine: string; paidState: string },
): Promise<boolean> {
  if (
    normalized.event !== "PAYMENT_SUCCEEDED" ||
    !normalized.aggregateInstanceId ||
    !runtime.replayPersistedTransition
  ) {
    return false;
  }

  const paymentRef = readString(normalized.params.paymentRef);
  if (!paymentRef) return false;

  const instance = await runtime.getInstance(normalized.orgId, normalized.aggregateInstanceId);
  if (
    !instance ||
    instance.stateMachine !== cart.stateMachine ||
    instance.currentState !== cart.paidState ||
    instance.context.paymentRef !== paymentRef
  ) {
    return false;
  }

  return runtime.replayPersistedTransition(
    normalized.orgId,
    instance.id,
    normalized.event,
    { paymentRef },
    "paid",
    "awaiting_payment",
  );
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
