import type { ContentDocumentService, TenantSettingsService } from "../../kernel/documents/ports";
import type { ErrorObservationSink } from "../../kernel/errors/error-observation";
import type { CursorCodec } from "../../kernel/http/pagination";
import { injectTraceCarrier } from "../../kernel/runtime/bullmq-trace";
import type { SecretsService } from "../secrets/ports";
import type { NotificationsStorage } from "./adapters/postgres";
import { createAdmission } from "./admission";
import { redisBreakerStore, redisCounter } from "./admission-redis";
import { createBreaker } from "./breaker";
import { getCommsBroadcastQueue } from "./broadcast-queue";
import { startCommsBroadcastWorker } from "./broadcast-worker";
import { getCommsQueue } from "./delivery/queue";
import { createCommsDeliveryRelay } from "./delivery-relay";
import { createFatigueCap } from "./fatigue";
import { createCommsGate } from "./gate";
import { createNotificationsRoutes } from "./http/api";
import type { NotificationsStore } from "./ports";
import { createNotificationsService } from "./service";
import { startCommsWorker } from "./worker";

export { digestVariables } from "./digest";
export { CommsEvents } from "./events";
export type {
  CommsDeliveryDTO,
  NotificationPreferencesDTO,
  NotificationsService,
  NotificationsStore,
  NotifyInput,
  SendEmailInput,
  SendTemplatedEmailInput,
} from "./ports";
export { createNotificationsService } from "./service";
export { parseTransitionNotify } from "./transition-notify";

export interface NotificationsDomainDeps {
  /** Repository port, built in `adapters/postgres-store.ts` by the composition root. */
  store: NotificationsStore;
  /** Built by the composition root (`bootstrap.ts`). */
  storage: NotificationsStorage;
  secrets: Pick<SecretsService, "resolveCommsCredentials"> &
    Partial<Pick<SecretsService, "resolveCommsProviderChain">>;
  content: Pick<ContentDocumentService, "findById" | "listEntriesPage" | "resolve">;
  tenantSettings?: Pick<TenantSettingsService, "get">;
  /** RFC-COMMS-004: the audience → recipients reverse index, injected by the composition root. */
  listAudienceMembers?: (orgId: string, audienceKey: string, limit: number) => Promise<string[]>;
  service?: ReturnType<typeof createNotificationsService>;
  cursorCodec?: CursorCodec;
  workerErrorSink?: ErrorObservationSink | null;
}

export function createNotificationsDomain(deps: NotificationsDomainDeps) {
  const storage = deps.storage;
  // RFC-COMMS-001 §5.1: two lanes, two pools. A broadcast cannot starve a receipt.
  const queue = (lane: "tx" | "bulk") => getCommsQueue(lane);
  // RFC-COMMS-001: the gate is enabled with the contact store; `COMMS_TEST_MODE=1` redirects every
  // send to the tenant allowlist so staging and the E2E suite cannot reach a real inbox.
  const gate = createCommsGate({
    storage,
    testMode: () => process.env.COMMS_TEST_MODE === "1",
  });
  // RFC-COMMS-001 §5.2: fairness per tenant, in Redis, outside the worker (BullMQ's rate limit is
  // per worker, which cannot keep one tenant from consuming the platform).
  const admit = createAdmission({ counter: redisCounter });
  // RFC-COMMS-004 §6.3: protects a person from one busy tenant.
  const fatigue = createFatigueCap({ counter: redisCounter });
  // RFC-COMMS-003 §4: a send that must happen later is a row, not a delayed job.
  const schedule = {
    schedule: (input: Parameters<NotificationsStore["scheduleSend"]>[0]) =>
      deps.store.scheduleSend(input),
    cancel: (orgId: string, cancellationKey: string) =>
      deps.store.cancelScheduled(orgId, cancellationKey),
    list: (orgId: string, page: Parameters<typeof deps.store.listScheduled>[1]) =>
      deps.store.listScheduled(orgId, page),
  };
  // RFC-COMMS-003b: a digest item is a row; the flush groups rows whose window closed.
  const digest = {
    append: (input: Parameters<NotificationsStore["appendDigestItem"]>[0]) =>
      deps.store.appendDigestItem(input),
  };
  // RFC-COMMS-004 §3: broadcasts bigger than one request become rows plus a worker job.
  const broadcasts = {
    create: (input: Parameters<NotificationsStore["createBroadcast"]>[0]) =>
      deps.store.createBroadcast(input),
    get: (orgId: string, id: string) => deps.store.getBroadcast(orgId, id),
    claim: (id: string, batchSize: number) => deps.store.claimBroadcastBatch(id, batchSize),
    record: (
      id: string,
      delta: { sent: number; skipped: number; failed: number },
      options?: { done?: boolean; error?: string | null },
    ) => deps.store.recordBroadcastProgress(id, delta, options),
  };
  const broadcastQueue = getCommsBroadcastQueue();
  const enqueueBroadcast = async (id: string, orgId: string) => {
    await broadcastQueue.add(
      "broadcast",
      { broadcastId: id, orgId, ...injectTraceCarrier() },
      { jobId: `broadcast_${id}` },
    );
  };
  // RFC-COMMS-001 §5.4: a dead provider costs one failed attempt per tenant, not one per message.
  const breaker = createBreaker({ store: redisBreakerStore });
  const resolveChain = deps.secrets.resolveCommsProviderChain
    ? (orgId: string) => deps.secrets.resolveCommsProviderChain!(orgId)
    : undefined;
  const service =
    deps.service ??
    createNotificationsService({
      secrets: deps.secrets,
      storage,
      queue,
      content: deps.content,
      tenantSettings: deps.tenantSettings,
      contacts: storage,
      gate,
      admit,
      fatigue,
      schedule,
      digest,
      broadcasts,
      enqueueBroadcast,
      listAudienceMembers: deps.listAudienceMembers,
      ...(deps.cursorCodec ? { cursorCodec: deps.cursorCodec } : {}),
    });
  const workers = [
    startCommsWorker(
      {
        storage,
        secrets: deps.secrets,
        resolveChain,
        breaker,
        errorSink: deps.workerErrorSink ?? null,
      },
      "tx",
    ),
    startCommsWorker(
      {
        storage,
        secrets: deps.secrets,
        resolveChain,
        breaker,
        errorSink: deps.workerErrorSink ?? null,
      },
      "bulk",
    ),
    startCommsBroadcastWorker({
      runBatch: service.runBroadcastBatch.bind(service),
      errorSink: deps.workerErrorSink ?? null,
    }),
  ].filter((worker) => worker !== null);
  const routes = createNotificationsRoutes(service, {
    tenantSettings: deps.tenantSettings,
    ...(deps.cursorCodec ? { cursorCodec: deps.cursorCodec } : {}),
  });

  // Built here because this domain owns the storage and the queue the relay needs (SRV-CM-03).
  const deliveryRelay = createCommsDeliveryRelay({ storage, secrets: deps.secrets, queue });

  return { service, storage, routes, workers, queue, deliveryRelay };
}
