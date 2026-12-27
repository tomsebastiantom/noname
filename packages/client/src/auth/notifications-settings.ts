import {
  type CursorPage,
  type NotificationContactDto,
  type NotificationDeliveryDto,
  type NotificationDeliveryEventDto,
  type NotificationInboxItemDto,
  type NotificationObserveReportDto,
  type NotificationPreferencesDto as NotificationPreferences,
  type NotificationRetryResultDto,
  type NotificationScheduledDto,
  notificationRoutes,
  notificationRouteTable,
} from "@noname/contracts";
import { apiFetchDataParsed, apiFetchVoid } from "../lib/api";
import { buildPageUrl } from "../lib/pagination";

export type {
  NotificationCategoryPrefsDto as NotificationCategoryPrefs,
  NotificationChannelPrefsDto as NotificationChannelPrefs,
  NotificationPreferencesDto as NotificationPreferences,
  NotificationTriggerPrefDto as NotificationTriggerPref,
} from "@noname/contracts";

export async function loadNotificationPreferences(): Promise<NotificationPreferences> {
  // Parsed, not cast: a renamed channel used to become "off" silently (CON-01).
  const body = await apiFetchDataParsed(
    notificationRoutes.preferences,
    notificationRouteTable.getPreferences.response,
  );
  return body;
}

export async function saveNotificationPreferences(
  patch: Partial<NotificationPreferences>,
): Promise<NotificationPreferences> {
  const body = await apiFetchDataParsed(
    notificationRoutes.preferences,
    notificationRouteTable.updatePreferences.response,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    },
  );
  return body;
}

export type CommsDeliveryEventRow = NotificationDeliveryEventDto;

export type CommsDeliveryRow = NotificationDeliveryDto;

export type CommsDeliveriesPage = CursorPage<CommsDeliveryRow>;

export async function loadCommsDeliveries(
  query: {
    status?: string;
    limit?: number;
    cursor?: string | null;
    includeEvents?: boolean;
    signal?: AbortSignal;
  } = {},
): Promise<CommsDeliveriesPage> {
  const url = buildPageUrl(
    notificationRoutes.deliveries,
    { limit: query.limit, cursor: query.cursor },
    { status: query.status, includeEvents: query.includeEvents ? "true" : undefined },
  );
  return apiFetchDataParsed(
    url,
    notificationRouteTable.deliveries.response,
    query.signal ? { signal: query.signal } : {},
  );
}

export type NotificationScheduledPage = CursorPage<NotificationScheduledDto>;

/** Queued sends waiting for their delivery time (admin integrations permission). */
export async function loadScheduledSends(
  query: { limit?: number; cursor?: string | null } = {},
): Promise<NotificationScheduledPage> {
  return apiFetchDataParsed(
    buildPageUrl(notificationRouteTable.scheduled.path, {
      limit: query.limit,
      cursor: query.cursor,
    }),
    notificationRouteTable.scheduled.response,
  );
}

export async function retryCommsDelivery(deliveryId: string): Promise<NotificationRetryResultDto> {
  return apiFetchDataParsed(
    notificationRoutes.retryDelivery(deliveryId),
    notificationRouteTable.retryDelivery.response,
    { method: "POST" },
  );
}

export type CommsInboxItem = NotificationInboxItemDto;

export type CommsInboxPage = CursorPage<CommsInboxItem>;

export async function loadCommsInbox(
  query: {
    unreadOnly?: boolean;
    limit?: number;
    cursor?: string | null;
    signal?: AbortSignal;
  } = {},
): Promise<CommsInboxPage> {
  const url = buildPageUrl(
    notificationRoutes.inbox,
    { limit: query.limit, cursor: query.cursor },
    { unreadOnly: query.unreadOnly ? "true" : undefined },
  );
  return apiFetchDataParsed(
    url,
    notificationRouteTable.inbox.response,
    query.signal ? { signal: query.signal } : {},
  );
}

export async function markCommsInboxRead(itemId: string): Promise<CommsInboxItem> {
  return apiFetchDataParsed(
    notificationRoutes.markInboxRead(itemId),
    notificationRouteTable.markInboxRead.response,
    { method: "POST" },
  );
}

export async function loadCommsInboxUnreadCount(): Promise<number> {
  const body = await apiFetchDataParsed(
    notificationRouteTable.unreadCount.path,
    notificationRouteTable.unreadCount.response,
  );
  return body.unread;
}

export async function markAllCommsInboxRead(): Promise<void> {
  await apiFetchDataParsed(
    notificationRouteTable.markAllRead.path,
    notificationRouteTable.markAllRead.response,
    { method: "POST" },
  );
}

/** RFC-COMMS-001 §4.6 — the People page row. */
export type CommsContactRow = NotificationContactDto;

export type CommsContactsPage = CursorPage<CommsContactRow>;

export async function loadCommsContacts(
  query: { limit?: number; cursor?: string | null; signal?: AbortSignal } = {},
): Promise<CommsContactsPage> {
  return apiFetchDataParsed(
    buildPageUrl(notificationRoutes.contacts, { limit: query.limit, cursor: query.cursor }),
    notificationRouteTable.contacts.response,
    query.signal ? { signal: query.signal } : {},
  );
}

export type CommsObserveReport = NotificationObserveReportDto;

export async function loadCommsObserveReport(): Promise<CommsObserveReport> {
  const body = await apiFetchDataParsed(
    notificationRoutes.observeReport,
    notificationRouteTable.observeReport.response,
  );
  // `apiFetchDataParsed` returns the payload itself.
  return body;
}

export async function withdrawCommsConsent(contactId: string): Promise<void> {
  await apiFetchVoid(
    notificationRouteTable.withdrawMarketingConsent.path.replace(
      ":id",
      encodeURIComponent(contactId),
    ),
    { method: "POST" },
  );
}

export async function deleteCommsContact(contactId: string): Promise<void> {
  await apiFetchVoid(
    notificationRouteTable.deleteContact.path.replace(":id", encodeURIComponent(contactId)),
    { method: "DELETE" },
  );
}

export type CommsContactDecision = import("@noname/contracts").NotificationContactDecisionDto;

export async function explainCommsContact(input: {
  contactId: string;
  channel: string;
  purpose: string;
}): Promise<CommsContactDecision> {
  const params = new URLSearchParams({ channel: input.channel, purpose: input.purpose });
  return apiFetchDataParsed(
    `${notificationRouteTable.contactDecision.path.replace(":id", encodeURIComponent(input.contactId))}?${params.toString()}`,
    notificationRouteTable.contactDecision.response,
  );
}
