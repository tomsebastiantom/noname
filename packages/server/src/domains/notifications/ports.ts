import type { CursorPage } from "@noname/contracts";
import type * as broadcastStore from "./broadcast-store";
import type * as digest from "./digest";
import type { NotificationListPageQuery } from "./pagination";
import type * as scheduled from "./scheduled";

/**
 * Repository port for notifications (B8 S8): the domain receives this from the composition root and
 * never sees a drizzle handle. The signatures are derived from the SQL modules they front so the two
 * cannot drift; the SQL row types stay with those modules.
 */
export interface NotificationsStore {
  scheduleSend(
    input: Parameters<typeof scheduled.scheduleSend>[1],
  ): ReturnType<typeof scheduled.scheduleSend>;
  cancelScheduled(orgId: string, cancellationKey: string): Promise<number>;
  listScheduled(
    orgId: string,
    page: NotificationListPageQuery,
  ): ReturnType<typeof scheduled.listScheduled>;
  listDueScheduled(now?: Date, limit?: number): ReturnType<typeof scheduled.listDueScheduled>;
  markScheduledProcessed(id: string): Promise<void>;
  appendDigestItem(
    input: Parameters<typeof digest.appendDigestItem>[1],
  ): ReturnType<typeof digest.appendDigestItem>;
  listDueDigestGroups(now?: Date, limit?: number): ReturnType<typeof digest.listDueDigestGroups>;
  markDigestFlushed(itemIds: string[]): Promise<void>;
  createBroadcast(
    input: Parameters<typeof broadcastStore.createBroadcast>[1],
  ): ReturnType<typeof broadcastStore.createBroadcast>;
  getBroadcast(orgId: string, id: string): ReturnType<typeof broadcastStore.getBroadcast>;
  claimBroadcastBatch(
    id: string,
    batchSize?: number,
  ): ReturnType<typeof broadcastStore.claimBroadcastBatch>;
  recordBroadcastProgress(
    id: string,
    delta: { sent: number; skipped: number; failed: number },
    options?: { done?: boolean; error?: string | null },
  ): ReturnType<typeof broadcastStore.recordBroadcastProgress>;
}

import type { CommsCredentials } from "../secrets/ports";
import type { CommsChannel, ConsentPurpose, ConsentState } from "./contacts";
import type {
  NotificationCategoryPrefs,
  NotificationChannelPrefs,
  NotificationPreferencesUpdate,
  NotificationTriggerPref,
} from "./preferences";
import type { CommsSkipReason } from "./skip-reasons";

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text?: string;
  userId?: string;
  trigger?: string;
  templateId?: string;
  idempotencyKey?: string;
  headers?: Record<string, string>;
  /** RFC-COMMS-001: who this is for, and why we are allowed to send it. */
  contactId?: string;
  purpose?: ConsentPurpose;
}

export interface SendTemplatedEmailInput {
  to?: string;
  templateId: string;
  variables?: Record<string, string>;
  userId?: string;
  locale?: string;
  trigger?: string;
  idempotencyKey?: string;
  contactId?: string;
  purpose?: ConsentPurpose;
}

export interface NotifyInput {
  trigger: string;
  to: string;
  phone?: string;
  variables?: Record<string, string>;
  userId?: string;
  locale?: string;
  /**
   * Stable identity of this send, unique per org. A fan-out caller must include the recipient
   * (and channel where the transport needs it) in the key; email delivery and the in-app inbox
   * both enforce it with a unique `(org_id, idempotency_key)` index.
   */
  idempotencyKey?: string;
  /**
   * Send on this channel only, overriding the trigger's routing (RFC-COMMS-005 §3 `send.channel`).
   *
   * The trigger map decides which channels a message normally uses; a workflow `send` step may name one explicitly, and
   * silently ignoring it would be the "parameter the runner drops" failure the workflow grammar exists to prevent.
   */
  channel?: CommsChannel;
  /** RFC-COMMS-003: send later instead of now. Exactly one of the two. */
  sendAt?: string;
  delayMs?: number;
  /** Cancels a scheduled send by business key, before it is processed. */
  cancellationKey?: string;
  /** RFC-COMMS-003b: append to a digest instead of sending now. */
  digestKey?: string;
  digestWindowMs?: number;
}

/**
 * The answer to one send.
 *
 * A discriminated union on `skipped`, because a skip **must** carry its reason: the old optional field let a
 * consumer read `{ skipped: true }` with nothing else, which is how a workflow run recorded "skipped, reason
 * unknown" (COMMS-005 §5.3). The reason vocabulary is `CommsSkipReason` — one union, shared with the contact log
 * through `contactEventReason`.
 *
 * **A deferred send has no `deliveryId`.** `comms_scheduled`'s row id is not a delivery id: the row is a queued send, and
 * only when it leaves (the scanner replays `notify`) does a delivery row — and therefore a provider callback — exist. The
 * old shape returned the scheduled row id as `deliveryId`, so a workflow `await` keyed on it parked on an id no callback
 * could ever match and only its timeout could resolve it.
 */
export type SendEmailResult =
  | {
      skipped?: false;
      scheduled?: false;
      deliveryId: string;
      jobId: string;
      duplicate?: boolean;
      /** RFC-COMMS-003b: the message was appended to a digest rather than sent. */
      buffered?: boolean;
    }
  | {
      skipped?: false;
      /** The message was deferred into `comms_scheduled`; it has no delivery id until it leaves. */
      scheduled: true;
      jobId: string;
      duplicate?: boolean;
    }
  | {
      skipped: true;
      /** Why nothing was sent — the gate's word, the policy refusal, or the transport fact. */
      reason: CommsSkipReason;
      /** The channel whose decision produced the skip; absent only when no channel was selected at all. */
      channel?: CommsChannel;
      deliveryId?: string;
      jobId?: string;
      duplicate?: boolean;
    };

export interface CommsDeliveryDTO {
  id: string;
  orgId: string;
  userId: string | null;
  channel: string;
  provider: string;
  toAddress: string;
  subject: string | null;
  status: string;
  providerMessageId: string | null;
  error: string | null;
  trigger: string | null;
  templateId: string | null;
  idempotencyKey: string | null;
  attemptCount: number;
  contactId: string | null;
  purpose: string | null;
  sandbox: boolean;
  createdAt: Date;
  sentAt: Date | null;
  events?: CommsDeliveryEventDTO[];
}

export interface CommsDeliveryEventDTO {
  id: string;
  deliveryId: string;
  eventType: string;
  occurredAt: Date;
}

export interface ListDeliveriesQuery {
  status?: string;
  includeEvents?: boolean;
}

export type {
  NotificationCategory,
  NotificationCategoryPrefs,
  NotificationChannelPrefs,
  NotificationPreferences,
  NotificationTriggerPref,
} from "./preferences";

export interface NotificationPreferencesDTO {
  channels: NotificationChannelPrefs;
  categories: NotificationCategoryPrefs;
  triggers?: Record<string, NotificationTriggerPref>;
  /** IANA zone from the contact; null until the person sets it. */
  timezone?: string | null;
}

export interface CommsInboxItemDTO {
  id: string;
  orgId: string;
  userId: string;
  title: string;
  body: string;
  trigger: string | null;
  metadata: Record<string, unknown>;
  readAt: Date | null;
  createdAt: Date;
}

export interface ListInboxQuery {
  unreadOnly?: boolean;
}

/** RFC-COMMS-001 §4.6 — the People page row. */
export interface CommsContactDTO {
  id: string;
  userId: string | null;
  email: string | null;
  phone: string | null;
  locale: string;
  marketingConsent: ConsentState;
  emailSuppressed: boolean;
  phoneSuppressed: boolean;
  createdAt: Date;
}

/** The gate's answer, in the shape the operator needs: allowed, or why not. */
export interface ContactDecisionDTO {
  ok: boolean;
  reason: string | null;
  channel: string;
  purpose: string;
}

/** Observe-mode rollout report (RFC-COMMS-001 §6.5): what enforce would have blocked. */
export interface GateObserveReportDTO {
  mode: "observe" | "enforce";
  since: string;
  wouldSkip: Array<{ reason: string; count: number }>;
}

/** RFC-COMMS-004 §3 — "message everyone in this audience". */
export interface BroadcastInput {
  audienceKey: string;
  trigger: string;
  variables?: Record<string, string>;
  limit?: number;
}

export interface BroadcastResultDTO {
  broadcastId: string;
  recipients: number;
  sent: number;
  skipped: number;
  failed: number;
  /** `done` for a synchronous broadcast; `queued` when a worker will finish it. */
  status: "done" | "queued";
}

export interface BroadcastStatusDTO {
  id: string;
  status: string;
  total: number;
  sent: number;
  skipped: number;
  failed: number;
  error: string | null;
}

export interface EmailSenderPort {
  send(
    credentials: CommsCredentials,
    input: SendEmailInput & { from?: string; headers?: Record<string, string> },
  ): Promise<{ provider: string; messageId: string }>;
}

export interface NotificationsService {
  enqueueEmail(orgId: string, input: SendEmailInput): Promise<SendEmailResult>;
  enqueueTemplatedEmail(orgId: string, input: SendTemplatedEmailInput): Promise<SendEmailResult>;
  notify(orgId: string, input: NotifyInput): Promise<SendEmailResult>;
  listDeliveries(
    orgId: string,
    query: ListDeliveriesQuery,
    page: NotificationListPageQuery,
  ): Promise<CursorPage<CommsDeliveryDTO>>;
  /** Exact count of deliveries that failed, bounced or were complained about (admin overview attention). */
  countFailedDeliveries(orgId: string): Promise<number>;
  retryDelivery(orgId: string, deliveryId: string): Promise<SendEmailResult>;
  handleProviderWebhook(
    provider: string,
    rawBody: string,
    headers: Record<string, string | undefined>,
    options?: { webhookUrl?: string },
  ): Promise<{
    received: boolean;
    matched: boolean;
    duplicate?: boolean;
    subscribed?: boolean;
  }>;
  handleResendWebhook(
    rawBody: string,
    headers: Record<string, string | undefined>,
  ): Promise<{ received: boolean; matched: boolean; duplicate?: boolean }>;
  listInbox(
    orgId: string,
    userId: string,
    query: ListInboxQuery,
    page: NotificationListPageQuery,
  ): Promise<CursorPage<CommsInboxItemDTO>>;
  markInboxRead(orgId: string, userId: string, itemId: string): Promise<CommsInboxItemDTO | null>;
  listContacts(
    orgId: string,
    page: NotificationListPageQuery,
  ): Promise<CursorPage<CommsContactDTO>>;
  explainContact(
    orgId: string,
    contactId: string,
    query: { channel: CommsChannel; purpose: ConsentPurpose },
  ): Promise<ContactDecisionDTO>;
  observeReport(orgId: string): Promise<GateObserveReportDTO>;
  /** RFC-COMMS-002 §4 — device registration for push. */
  registerDevice(
    orgId: string,
    userId: string,
    input: { platform: "ios" | "android" | "web"; token: string },
  ): Promise<{ id: string; platform: string; token: string }>;
  removeDevice(orgId: string, userId: string, deviceId: string): Promise<boolean>;
  /** RFC-COMMS-003: cancels a scheduled send by business key; zero means nothing was queued. */
  cancelScheduled(orgId: string, cancellationKey: string): Promise<number>;
  listScheduled(
    orgId: string,
    page: NotificationListPageQuery,
  ): Promise<CursorPage<{ id: string; deliverAt: string; payload: unknown }>>;
  /** RFC-COMMS-004 §3 — "message everyone in this audience". */
  broadcast(orgId: string, input: BroadcastInput): Promise<BroadcastResultDTO>;
  /** RFC-COMMS-004 §3: progress of a queued broadcast, or null when it is not one of ours. */
  getBroadcastStatus(orgId: string, id: string): Promise<BroadcastStatusDTO | null>;
  /** Processes one batch; the worker calls it until `done`. */
  runBroadcastBatch(
    id: string,
    batchSize?: number,
  ): Promise<{ done: boolean; sent: number; skipped: number; failed: number } | null>;
  /** RFC 8058 one-click unsubscribe; no session, the token is the credential. */
  unsubscribeByToken(token: string): Promise<{
    outcome: "done" | "invalid" | "unknown";
    email: string | null;
  }>;
  /** Guest timezone capture at checkout — no account, publishable key only. */
  rememberContactTimeZone(
    orgId: string,
    input: { email: string; timezone: string },
  ): Promise<{ ok: true }>;
  countUnreadInbox(orgId: string, userId: string): Promise<number>;
  markAllInboxRead(orgId: string, userId: string): Promise<number>;
  withdrawMarketingConsent(
    orgId: string,
    contactId: string,
  ): Promise<{ ok: true; contactId: string }>;
  deleteContact(orgId: string, contactId: string): Promise<{ ok: true; contactId: string }>;
  getPreferences(orgId: string, userId: string): Promise<NotificationPreferencesDTO>;
  updatePreferences(
    orgId: string,
    userId: string,
    patch: NotificationPreferencesUpdate,
  ): Promise<NotificationPreferencesDTO>;
}

/**
 * Broadcast persistence, as the service receives it and as `broadcast/service.ts` consumes it — declared once so the two cannot drift (the
 * first extraction restated it, and `record`'s optionality differed between copies).
 */
export interface BroadcastStore {
  create(input: {
    orgId: string;
    audienceKey: string;
    trigger: string;
    variables: Record<string, string>;
    recipients: string[];
  }): Promise<{ id: string }>;
  get(
    orgId: string,
    id: string,
  ): Promise<{
    id: string;
    status: string;
    total: number;
    sent: number;
    skipped: number;
    failed: number;
    error: string | null;
  } | null>;
  claim(
    id: string,
    batchSize: number,
  ): Promise<{
    recipients: string[];
    done: boolean;
    orgId: string;
    trigger: string;
    variables: Record<string, string>;
  } | null>;
  record(
    id: string,
    delta: { sent: number; skipped: number; failed: number },
    options?: { done?: boolean; error?: string | null },
  ): Promise<void>;
}
