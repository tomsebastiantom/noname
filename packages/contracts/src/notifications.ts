import { z } from "zod";

/**
 * Notification preferences, as the settings panel reads and writes them (CON-01).
 *
 * The client declared this shape itself and read it through `apiFetch<{ data?: … }>`; the server answered with its own
 * `NotificationPreferencesDTO`. The **response** now has one declaration and both sides parse it. The **request** body still lives
 * in the domain (`preferences.ts`), so a PUT and a GET are not yet checked against the same description — recorded, not implied.
 *
 * `triggers` and `timezone` are optional because a person who has never set them has no entry — not because they are unvalidated.
 */
export const notificationChannelPrefsDtoSchema = z.object({
  email: z.boolean(),
  sms: z.boolean(),
  push: z.boolean(),
  in_app: z.boolean(),
});

export const notificationCategoryPrefsDtoSchema = z.object({
  marketing: z.boolean(),
  operational: z.boolean(),
});

export const notificationTriggerPrefDtoSchema = z.object({ enabled: z.boolean() });

export const notificationPreferencesDtoSchema = z.object({
  channels: notificationChannelPrefsDtoSchema,
  categories: notificationCategoryPrefsDtoSchema,
  triggers: z.record(z.string(), notificationTriggerPrefDtoSchema).optional(),
  /** IANA zone; drives quiet hours. Null until the person sets one. */
  timezone: z.string().nullable().optional(),
});

export type NotificationChannelPrefsDto = z.infer<typeof notificationChannelPrefsDtoSchema>;
export type NotificationCategoryPrefsDto = z.infer<typeof notificationCategoryPrefsDtoSchema>;
export type NotificationTriggerPrefDto = z.infer<typeof notificationTriggerPrefDtoSchema>;
export type NotificationPreferencesDto = z.infer<typeof notificationPreferencesDtoSchema>;

/** One inbox item, as the account panel lists it. */
export const notificationInboxItemDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  userId: z.string(),
  title: z.string(),
  body: z.string(),
  trigger: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  readAt: z.string().nullable(),
  createdAt: z.string(),
});

export const notificationInboxItemsDtoSchema = z.array(notificationInboxItemDtoSchema);

export type NotificationInboxItemDto = z.infer<typeof notificationInboxItemDtoSchema>;

/** The retry result: a new delivery attempt was queued. */
export const notificationRetryResultDtoSchema = z.object({
  deliveryId: z.string(),
  jobId: z.string(),
  // The service may decline to send (suppressed, duplicate, scheduled, buffered). Declared so the client can tell "queued" from
  // "nothing to do"; without them zod would strip the fields and the UI would claim a send that never happened.
  skipped: z.boolean().optional(),
  duplicate: z.boolean().optional(),
  scheduled: z.boolean().optional(),
  buffered: z.boolean().optional(),
});

export type NotificationRetryResultDto = z.infer<typeof notificationRetryResultDtoSchema>;

/** One lifecycle event of a delivery (only present when the list asked for events). */
export const notificationDeliveryEventDtoSchema = z.object({
  id: z.string(),
  deliveryId: z.string(),
  eventType: z.string(),
  occurredAt: z.string(),
});

/** A delivery row as the outbox lists it; `events` is present only when `includeEvents` was requested. */
export const notificationDeliveryDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  userId: z.string().nullable(),
  channel: z.string(),
  provider: z.string(),
  toAddress: z.string(),
  subject: z.string().nullable(),
  status: z.string(),
  providerMessageId: z.string().nullable(),
  error: z.string().nullable(),
  trigger: z.string().nullable(),
  templateId: z.string().nullable(),
  idempotencyKey: z.string().nullable(),
  attemptCount: z.number().int().nonnegative(),
  contactId: z.string().nullable(),
  purpose: z.string().nullable(),
  sandbox: z.boolean(),
  createdAt: z.string(),
  sentAt: z.string().nullable(),
  events: z.array(notificationDeliveryEventDtoSchema).optional(),
});

export const notificationDeliveriesDtoSchema = z.array(notificationDeliveryDtoSchema);

export type NotificationDeliveryDto = z.infer<typeof notificationDeliveryDtoSchema>;
export type NotificationDeliveryEventDto = z.infer<typeof notificationDeliveryEventDtoSchema>;

/** The People page row. */
export const notificationContactDtoSchema = z.object({
  id: z.string(),
  userId: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  locale: z.string(),
  marketingConsent: z.enum(["granted", "withdrawn", "unknown"]),
  emailSuppressed: z.boolean(),
  phoneSuppressed: z.boolean(),
  createdAt: z.string(),
});

export const notificationContactsDtoSchema = z.array(notificationContactDtoSchema);

export type NotificationContactDto = z.infer<typeof notificationContactDtoSchema>;

/** What enforce mode would have blocked (observe-mode rollout report). */
export const notificationObserveReportDtoSchema = z.object({
  mode: z.enum(["observe", "enforce"]),
  since: z.string(),
  wouldSkip: z.array(z.object({ reason: z.string(), count: z.number().int().nonnegative() })),
});

export type NotificationObserveReportDto = z.infer<typeof notificationObserveReportDtoSchema>;
export const notificationRouteTable = {
  getPreferences: {
    method: "GET",
    path: "/api/notifications/preferences",
    response: notificationPreferencesDtoSchema,
  },
  updatePreferences: {
    method: "PUT",
    path: "/api/notifications/preferences",
    response: notificationPreferencesDtoSchema,
  },
  inbox: {
    method: "GET",
    path: "/api/notifications/inbox",
    response: notificationInboxItemsDtoSchema,
  },
  markInboxRead: {
    method: "POST",
    path: "/api/notifications/inbox/:id/read",
    response: notificationInboxItemDtoSchema,
  },
  retryDelivery: {
    method: "POST",
    path: "/api/notifications/deliveries/:id/retry",
    response: notificationRetryResultDtoSchema,
  },
  deliveries: {
    method: "GET",
    path: "/api/notifications/deliveries",
    response: notificationDeliveriesDtoSchema,
  },
  contacts: {
    method: "GET",
    path: "/api/notifications/contacts",
    response: notificationContactsDtoSchema,
  },
  observeReport: {
    method: "GET",
    path: "/api/notifications/contacts/observe-report",
    response: notificationObserveReportDtoSchema,
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;

/** Every path the table names, derived from it. */
export const notificationRoutes = {
  preferences: notificationRouteTable.getPreferences.path,
  inbox: notificationRouteTable.inbox.path,
  markInboxRead: (id: string) => `/api/notifications/inbox/${encodeURIComponent(id)}/read`,
  retryDelivery: (id: string) => `/api/notifications/deliveries/${encodeURIComponent(id)}/retry`,
  deliveries: notificationRouteTable.deliveries.path,
  contacts: notificationRouteTable.contacts.path,
  observeReport: notificationRouteTable.observeReport.path,
} as const;
