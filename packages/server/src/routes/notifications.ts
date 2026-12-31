import type { Hono } from "hono";
import { createNotificationsDomain } from "../domains/notifications";
import { createNotificationsStorage } from "../domains/notifications/adapters/postgres";
import type { NotificationsStore } from "../domains/notifications/ports";

type NotificationsDeps = Parameters<typeof createNotificationsDomain>[0];

/**
 * Composes and mounts the notifications domain. Extracted from `bootstrap.ts` (SRV-C-01).
 *
 * The audience closure is passed in rather than built here: `audiences` is created later in composition, and the closure only runs on a broadcast request, so the
 * caller supplies a function that reads the domain when it is needed. That is the late binding, stated as a parameter instead of hidden in a block of wiring.
 */
export function mountNotificationRoutes(
  app: Hono,
  options: {
    db: Parameters<typeof createNotificationsStorage>[0];
    store: NotificationsStore;
    secrets: NotificationsDeps["secrets"];
    content: NotificationsDeps["content"];
    tenantSettings: NotificationsDeps["tenantSettings"];
    listAudienceMembers: NotificationsDeps["listAudienceMembers"];
    workerErrorSink?: NotificationsDeps["workerErrorSink"];
  },
): ReturnType<typeof createNotificationsDomain> {
  const notifications = createNotificationsDomain({
    store: options.store,
    storage: createNotificationsStorage(options.db),
    secrets: options.secrets,
    content: options.content,
    tenantSettings: options.tenantSettings,
    listAudienceMembers: options.listAudienceMembers,
    workerErrorSink: options.workerErrorSink ?? null,
  });
  app.route("/api/notifications", notifications.routes);
  return notifications;
}
