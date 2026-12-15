import {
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

export async function loadCommsDeliveries(query?: {
  status?: string;
  limit?: number;
  includeEvents?: boolean;
}): Promise<CommsDeliveryRow[]> {
  const params = new URLSearchParams();
  if (query?.status) params.set("status", query.status);
  if (query?.limit) params.set("limit", String(query.limit));
  if (query?.includeEvents) params.set("includeEvents", "true");

  const qs = params.toString();
  return apiFetchDataParsed(
    `${notificationRoutes.deliveries}${qs ? `?${qs}` : ""}`,
    notificationRouteTable.deliveries.response,
  );
}

/** Queued sends waiting for their delivery time (admin integrations permission). */
export async function loadScheduledSends(): Promise<NotificationScheduledDto[]> {
  return apiFetchDataParsed(
    notificationRouteTable.scheduled.path,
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

export async function loadCommsInbox(query?: {
  unreadOnly?: boolean;
  limit?: number;
}): Promise<CommsInboxItem[]> {
  const params = new URLSearchParams();
  if (query?.unreadOnly) params.set("unreadOnly", "true");
  if (query?.limit) params.set("limit", String(query.limit));

  const qs = params.toString();
  return apiFetchDataParsed(
    `${notificationRoutes.inbox}${qs ? `?${qs}` : ""}`,
    notificationRouteTable.inbox.response,
  );
}

export async function markCommsInboxRead(itemId: string): Promise<CommsInboxItem> {
  return apiFetchDataParsed(
    notificationRoutes.markInboxRead(itemId),
    notificationRouteTable.markInboxRead.response,
    { method: "POST" },
  );
}

/** RFC-COMMS-001 §4.6 — the People page row. */
export type CommsContactRow = NotificationContactDto;

export async function loadCommsContacts(query?: { limit?: number }): Promise<CommsContactRow[]> {
  const params = new URLSearchParams();
  if (query?.limit) params.set("limit", String(query.limit));
  const qs = params.toString();
  return apiFetchDataParsed(
    `${notificationRoutes.contacts}${qs ? `?${qs}` : ""}`,
    notificationRouteTable.contacts.response,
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
