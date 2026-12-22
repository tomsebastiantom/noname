import { z } from "zod";
import { cursorPageSchema } from "./pagination";

/**
 * AR-AA-NOTIFY: the trigger key for "review this agent run's drafts". It is runtime vocabulary (the
 * server emits it, the preference form toggles it), so it lives in the shared contract rather than in
 * the test-only fixtures package. The fixture constant of the same name is guarded against drift.
 */
export const AGENT_REVIEW_REQUESTED_TRIGGER = "agent-review-requested";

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

/** One cursor page of inbox items, newest first (`createdAt DESC, id DESC`). */
export const notificationInboxPageSchema = cursorPageSchema(notificationInboxItemDtoSchema);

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

/** One cursor page of delivery rows, newest first (`createdAt DESC, id DESC`). */
export const notificationDeliveriesPageSchema = cursorPageSchema(notificationDeliveryDtoSchema);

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

/** One cursor page of people rows, newest first (`createdAt DESC, id DESC`). */
export const notificationContactsPageSchema = cursorPageSchema(notificationContactDtoSchema);

export type NotificationContactDto = z.infer<typeof notificationContactDtoSchema>;

/** What enforce mode would have blocked (observe-mode rollout report). */
export const notificationObserveReportDtoSchema = z.object({
  mode: z.enum(["observe", "enforce"]),
  since: z.string(),
  wouldSkip: z.array(z.object({ reason: z.string(), count: z.number().int().nonnegative() })),
});

export type NotificationObserveReportDto = z.infer<typeof notificationObserveReportDtoSchema>;

/** Why a channel/purpose pair is or is not allowed for a contact. */
export const notificationContactDecisionDtoSchema = z.object({
  ok: z.boolean(),
  reason: z.string().nullable(),
  channel: z.enum(["email", "sms", "push", "in_app"]),
  purpose: z.enum(["transactional", "service", "marketing"]),
});

export type NotificationContactDecisionDto = z.infer<typeof notificationContactDecisionDtoSchema>;

/** A consent change or deletion: the affected contact. */
export const notificationContactMutationDtoSchema = z.object({
  ok: z.literal(true),
  contactId: z.string(),
});

/** A registered push device. */
export const notificationDeviceDtoSchema = z.object({
  id: z.string(),
  // The route validates exactly these three; the wire says so too.
  platform: z.enum(["ios", "android", "web"]),
  token: z.string(),
});

export type NotificationDeviceDto = z.infer<typeof notificationDeviceDtoSchema>;

export const notificationOkDtoSchema = z.object({ ok: z.literal(true) });

/** A queued send: when it fires and what it carries. */
export const notificationScheduledDtoSchema = z.object({
  id: z.string(),
  deliverAt: z.string(),
  // The payload is the message being sent; its shape belongs to the template, not to transport.
  payload: z.unknown(),
});

/** One cursor page of queued sends, soonest first (`deliverAt ASC, id ASC`). */
export const notificationScheduledPageSchema = cursorPageSchema(notificationScheduledDtoSchema);
export type NotificationScheduledDto = z.infer<typeof notificationScheduledDtoSchema>;

export const notificationCancelledDtoSchema = z.object({
  cancelled: z.number().int().nonnegative(),
});

export const notificationBroadcastResultDtoSchema = z.object({
  broadcastId: z.string(),
  recipients: z.number().int().nonnegative(),
  sent: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  // Synchronous completion, or a worker will finish it.
  status: z.enum(["done", "queued"]),
});

export type NotificationBroadcastResultDto = z.infer<typeof notificationBroadcastResultDtoSchema>;

export const notificationUnreadDtoSchema = z.object({ unread: z.number().int().nonnegative() });
export const notificationMarkedDtoSchema = z.object({ marked: z.number().int().nonnegative() });

/** The push stream ticket (same shape as the flags stream ticket, declared here because this route owns it). */
export const notificationStreamTicketDtoSchema = z.object({
  ticket: z.string().min(1),
  expiresIn: z.number().int().positive(),
});

export const notificationRemovedDtoSchema = z.object({ removed: z.literal(true) });

/** Progress of a queued broadcast. `status` is the broadcast store's own closed vocabulary. */
export const notificationBroadcastStatusDtoSchema = z.object({
  id: z.string(),
  status: z.enum(["queued", "running", "done", "failed"]),
  total: z.number().int().nonnegative(),
  sent: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  // Why it failed; omitting it stripped the operator's only diagnostic (the same trap as the retry ack).
  error: z.string().nullable(),
});

export type NotificationBroadcastStatusDto = z.infer<typeof notificationBroadcastStatusDtoSchema>;

/** A provider webhook's acknowledgement: what was received and whether it matched a delivery. */
export const notificationWebhookAckDtoSchema = z.object({
  received: z.boolean(),
  matched: z.boolean(),
  duplicate: z.boolean().optional(),
  subscribed: z.boolean().optional(),
});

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
    response: notificationInboxPageSchema,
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
    response: notificationDeliveriesPageSchema,
  },
  contacts: {
    method: "GET",
    path: "/api/notifications/contacts",
    response: notificationContactsPageSchema,
  },
  observeReport: {
    method: "GET",
    path: "/api/notifications/contacts/observe-report",
    response: notificationObserveReportDtoSchema,
  },
  contactDecision: {
    method: "GET",
    path: "/api/notifications/contacts/:id/decision",
    response: notificationContactDecisionDtoSchema,
  },
  withdrawMarketingConsent: {
    method: "POST",
    path: "/api/notifications/contacts/:id/withdraw-marketing",
    response: notificationContactMutationDtoSchema,
  },
  deleteContact: {
    method: "DELETE",
    path: "/api/notifications/contacts/:id",
    response: notificationContactMutationDtoSchema,
  },
  registerDevice: {
    method: "POST",
    path: "/api/notifications/devices",
    response: notificationDeviceDtoSchema,
  },
  rememberContactTimeZone: {
    method: "POST",
    path: "/api/notifications/contact/timezone",
    response: notificationOkDtoSchema,
  },
  scheduled: {
    method: "GET",
    path: "/api/notifications/scheduled",
    response: notificationScheduledPageSchema,
  },
  cancelScheduled: {
    method: "POST",
    path: "/api/notifications/scheduled/:key/cancel",
    response: notificationCancelledDtoSchema,
  },
  broadcast: {
    method: "POST",
    path: "/api/notifications/broadcast",
    response: notificationBroadcastResultDtoSchema,
  },
  unreadCount: {
    method: "GET",
    path: "/api/notifications/inbox/unread-count",
    response: notificationUnreadDtoSchema,
  },
  markAllRead: {
    method: "POST",
    path: "/api/notifications/inbox/read-all",
    response: notificationMarkedDtoSchema,
  },
  streamTicket: {
    method: "POST",
    path: "/api/notifications/stream/ticket",
    response: notificationStreamTicketDtoSchema,
  },
  removeDevice: {
    method: "DELETE",
    path: "/api/notifications/devices/:id",
    response: notificationRemovedDtoSchema,
  },
  broadcastStatus: {
    method: "GET",
    path: "/api/notifications/broadcasts/:id",
    response: notificationBroadcastStatusDtoSchema,
  },
  providerWebhook: {
    method: "POST",
    path: "/api/notifications/webhooks/:provider",
    response: notificationWebhookAckDtoSchema,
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

/** SSE stream opened by `EventSource`; its ticket is minted by `notificationRouteTable.streamTicket`. */
export const notificationStreamPath = "/api/notifications/stream";
