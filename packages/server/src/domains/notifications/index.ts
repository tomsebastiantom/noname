import type { Database } from "../../drizzle";
import type { ContentDocumentService, TenantSettingsService } from "../documents/ports";
import type { SecretsService } from "../secrets/ports";
import { createNotificationsStorage } from "./adapters/postgres";
import { createNotificationsRoutes } from "./api";
import { createCommsGate } from "./gate";
import { getEmailOutboundQueue } from "./queue";
import { createNotificationsService } from "./service";
import { startEmailOutboundWorker } from "./worker";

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
  secrets: Pick<SecretsService, "resolveCommsCredentials">;
  content: Pick<ContentDocumentService, "findById" | "findByType" | "resolve">;
  tenantSettings?: Pick<TenantSettingsService, "get">;
  service?: ReturnType<typeof createNotificationsService>;
}

export function createNotificationsDomain(deps: NotificationsDomainDeps) {
  const storage = createNotificationsStorage(deps.db);
  const queue = getEmailOutboundQueue();
  // RFC-COMMS-001: the gate is enabled with the contact store; `COMMS_TEST_MODE=1` redirects every
  // send to the tenant allowlist so staging and the E2E suite cannot reach a real inbox.
  const gate = createCommsGate({
    storage,
    testMode: () => process.env.COMMS_TEST_MODE === "1",
  });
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
    });
  const worker = startEmailOutboundWorker({
    storage,
    secrets: deps.secrets,
  });
  const routes = createNotificationsRoutes(service);

  return { service, storage, routes, worker, queue };
}
