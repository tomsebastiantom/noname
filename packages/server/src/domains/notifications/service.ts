import type { CursorPage } from "@noname/contracts";
import type { Queue } from "bullmq";
import type { ContentDocumentService, TenantSettingsService } from "../../kernel/documents/ports";
import { type CursorCodec, pageFromRows } from "../../kernel/http/pagination";
import type { SecretsService } from "../secrets/ports";
import type { NotificationsStorage } from "./adapters/postgres";
import type { Admission } from "./admission";
import { createBroadcastModule } from "./broadcast/service";
import type { CommsContactStorage } from "./contacts";
import { createDeliveryModule } from "./delivery/fan-out";
import type { CommsJobData, CommsLane } from "./delivery/queue";
import { createDeliveryRecordsModule } from "./delivery/records";
import type { FatigueCap } from "./fatigue";
import type { CommsGate } from "./gate";
import { createNotifyModule, type DigestPort, type SchedulePort } from "./message/notify";
import { createTemplatedEmailModule } from "./message/templated-email";
import { queueRenderedPush, queueRenderedSms } from "./outbound";
import {
  assertNotificationCursorPosition,
  NOTIFICATION_SCHEDULED_CURSOR_KIND,
  type NotificationListPageQuery,
  notificationCursorCodec,
  notificationScheduledFingerprint,
} from "./pagination";
import { createPeopleModule } from "./people/service";
import type { BroadcastStore, NotificationsService } from "./ports";
import { unsubscribeByToken as applyUnsubscribeByToken } from "./unsubscribe";

/**
 * The notifications **facade** (SRV-CM-05 step 2, the shape the recorded decision asks for).
 *
 * Every method is one line or one delegate: the policy has a home beside its concern —
 * `message/notify.ts` (what is sent), `delivery/` (where it goes, the attempts, the retries, the
 * records), `people/service.ts` (who may receive it), `broadcast/` and `template/`. This file only
 * composes them, so the public surface the router and the 22 responders use does not move.
 *
 * Not to be confused with `delivery/`: nothing here decides anything.
 */
export interface NotificationsServiceDeps {
  secrets: Pick<SecretsService, "resolveCommsCredentials">;
  storage: NotificationsStorage;
  queue: (lane: CommsLane) => Queue<CommsJobData>;
  content: Pick<ContentDocumentService, "findById" | "listEntriesPage" | "resolve">;
  tenantSettings?: Pick<TenantSettingsService, "get">;
  /** RFC-COMMS-001 §4.1 — absent means the gate is off (feature flag until backfill lands). */
  contacts?: CommsContactStorage;
  /** RFC-COMMS-001 §4.4 — the single choke point. */
  gate?: CommsGate;
  /** RFC-COMMS-001 §5.2 — per-tenant fairness; absent in unit tests. */
  admit?: Admission;
  /** RFC-COMMS-003 §4 — scheduling; absent means `sendAt`/`delayMs` are unsupported. */
  schedule?: SchedulePort;
  /** RFC-COMMS-003b — digest buffering; absent means `digestKey` is unsupported. */
  digest?: DigestPort;
  /** RFC-COMMS-004 §6.3 — per-person daily cap; absent means no cap. */
  fatigue?: FatigueCap;
  /** RFC-COMMS-004 §3 — the reverse index from an audience to the people to message. */
  listAudienceMembers?: (orgId: string, audienceKey: string, limit: number) => Promise<string[]>;
  /** RFC-COMMS-004 §3 — persistence for broadcasts too large to finish in one request. */
  broadcasts?: BroadcastStore;
  /** The clock, injected for tests of quiet hours and delays; production omits it. */
  now?: () => Date;
  enqueueBroadcast?: (id: string, orgId: string) => Promise<void>;
  /** Shared opaque-cursor codec; tests inject a fixed key, production resolves env lazily. */
  cursorCodec?: CursorCodec;
}

export function createNotificationsService(deps: NotificationsServiceDeps): NotificationsService {
  const { storage, queue } = deps;
  const queueDeps = { secrets: deps.secrets, storage, queue, admit: deps.admit };

  const templated = createTemplatedEmailModule({
    secrets: deps.secrets,
    storage,
    queue,
    content: deps.content,
    ...(deps.tenantSettings ? { tenantSettings: deps.tenantSettings } : {}),
    ...(deps.contacts ? { contacts: deps.contacts } : {}),
    ...(deps.admit ? { admit: deps.admit } : {}),
  });

  const fanOut = createDeliveryModule({
    storage,
    ...(deps.contacts ? { contacts: deps.contacts } : {}),
    ...(deps.gate ? { gate: deps.gate } : {}),
    enqueueTemplatedEmail: templated.enqueueTemplatedEmail,
    enqueueSms: (orgId, input) => queueRenderedSms(queueDeps, orgId, input),
    enqueuePush: (orgId, input) => queueRenderedPush(queueDeps, orgId, input),
  });

  const notify = createNotifyModule({
    storage,
    ...(deps.now ? { now: deps.now } : {}),
    content: deps.content,
    ...(deps.tenantSettings ? { tenantSettings: deps.tenantSettings } : {}),
    ...(deps.contacts ? { contacts: deps.contacts } : {}),
    ...(deps.schedule ? { schedule: deps.schedule } : {}),
    ...(deps.digest ? { digest: deps.digest } : {}),
    ...(deps.fatigue ? { fatigue: deps.fatigue } : {}),
    deliver: fanOut.deliver,
  });

  const records = createDeliveryRecordsModule({
    storage,
    queue,
    ...(deps.cursorCodec ? { cursorCodec: deps.cursorCodec } : {}),
  });
  const people = createPeopleModule({
    storage,
    ...(deps.contacts ? { contacts: deps.contacts } : {}),
    ...(deps.tenantSettings ? { tenantSettings: deps.tenantSettings } : {}),
    ...(deps.gate ? { gate: deps.gate } : {}),
    ...(deps.cursorCodec ? { cursorCodec: deps.cursorCodec } : {}),
  });
  const broadcasts = createBroadcastModule({
    storage,
    notify: notify.notify,
    ...(deps.listAudienceMembers ? { listAudienceMembers: deps.listAudienceMembers } : {}),
    ...(deps.broadcasts ? { broadcasts: deps.broadcasts } : {}),
    ...(deps.enqueueBroadcast ? { enqueueBroadcast: deps.enqueueBroadcast } : {}),
  });

  return {
    ...templated,
    ...notify,
    ...records,
    ...people,
    ...broadcasts,

    /** Operator actions for scheduled sends (RFC-COMMS-003 §4). */
    async cancelScheduled(orgId, cancellationKey) {
      if (!deps.schedule) return 0;
      return deps.schedule.cancel(orgId, cancellationKey);
    },

    async listScheduled(
      orgId,
      pageRequest: NotificationListPageQuery,
    ): Promise<CursorPage<{ id: string; deliverAt: string; payload: unknown }>> {
      if (!deps.schedule?.list) return { items: [], nextCursor: null };
      const position =
        pageRequest.position === null
          ? null
          : assertNotificationCursorPosition(pageRequest.position);
      const rows = await deps.schedule.list(orgId, { limit: pageRequest.limit, position });
      const project = (row: (typeof rows)[number]) => ({
        id: row.id,
        deliverAt: row.deliverAt.toISOString(),
        payload: row.payload,
      });
      if (rows.length <= pageRequest.limit) {
        return { items: rows.map(project), nextCursor: null };
      }
      const page = pageFromRows(
        rows,
        pageRequest.limit,
        (row) => [row.cursorDeliverAt, row.id] as const,
        {
          codec: deps.cursorCodec ?? notificationCursorCodec(),
          kind: NOTIFICATION_SCHEDULED_CURSOR_KIND,
          fingerprint: notificationScheduledFingerprint(),
        },
      );
      return { items: page.items.map(project), nextCursor: page.nextCursor };
    },

    /** RFC 8058: the public, login-free unsubscribe the email header points at. */
    unsubscribeByToken(token) {
      return applyUnsubscribeByToken(storage, token);
    },
  } satisfies NotificationsService;
}
