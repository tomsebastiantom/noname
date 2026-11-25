import type { Database } from "../../drizzle";
import type { ContentDocumentService, TenantSettingsService } from "../documents/ports";
import type { SecretsService } from "../secrets/ports";
import { createNotificationsStorage } from "./adapters/postgres";
import { createAdmission } from "./admission";
import { redisBreakerStore, redisCounter } from "./admission-redis";
import { createNotificationsRoutes } from "./api";
import { createBreaker } from "./breaker";
import { appendDigestItem } from "./digest";
import { createFatigueCap } from "./fatigue";
import { createCommsGate } from "./gate";
import { getCommsQueue } from "./queue";
import { cancelScheduled, listScheduled, scheduleSend } from "./scheduled";
import { createNotificationsService } from "./service";
import { startCommsWorker } from "./worker";

export { CommsEvents } from "./events";
export type {
  CommsDeliveryDTO,
  NotificationPreferencesDTO,
  NotificationsService,
  NotifyInput,
  SendEmailInput,
  SendTemplatedEmailInput,
} from "./ports";
export { createNotificationsService } from "./service";
export { parseTransitionNotify } from "./transition-notify";

export interface NotificationsDomainDeps {
  db: Database;
  secrets: Pick<SecretsService, "resolveCommsCredentials"> &
    Partial<Pick<SecretsService, "resolveCommsProviderChain">>;
  content: Pick<ContentDocumentService, "findById" | "findByType" | "resolve">;
  tenantSettings?: Pick<TenantSettingsService, "get">;
  /** RFC-COMMS-004: the audience → recipients reverse index, injected by the composition root. */
  listAudienceMembers?: (orgId: string, audienceKey: string, limit: number) => Promise<string[]>;
  service?: ReturnType<typeof createNotificationsService>;
}

export function createNotificationsDomain(deps: NotificationsDomainDeps) {
  const storage = createNotificationsStorage(deps.db);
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
    schedule: (input: Parameters<typeof scheduleSend>[1]) => scheduleSend(deps.db, input),
    cancel: (orgId: string, cancellationKey: string) =>
      cancelScheduled(deps.db, orgId, cancellationKey),
    list: (orgId: string) => listScheduled(deps.db, orgId),
  };
  // RFC-COMMS-003b: a digest item is a row; the flush groups rows whose window closed.
  const digest = {
    append: (input: Parameters<typeof appendDigestItem>[1]) => appendDigestItem(deps.db, input),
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
      listAudienceMembers: deps.listAudienceMembers,
    });
  const workers = [
    startCommsWorker({ storage, secrets: deps.secrets, resolveChain, breaker }, "tx"),
    startCommsWorker({ storage, secrets: deps.secrets, resolveChain, breaker }, "bulk"),
  ].filter((worker) => worker !== null);
  const routes = createNotificationsRoutes(service, { tenantSettings: deps.tenantSettings });

  return { service, storage, routes, workers, queue };
}
