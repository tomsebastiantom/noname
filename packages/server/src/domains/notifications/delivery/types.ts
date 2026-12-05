import type { CommsGateMode } from "../../../kernel/documents/ports";
import type { NotificationsStorage } from "../adapters/postgres";
import type { CommsChannel, CommsContact, CommsContactStorage, ConsentPurpose } from "../contacts";
import type { LoadedNotificationEmail, renderNotificationEmail } from "../email-template";
import type { CommsGate } from "../gate";
import type { queueRenderedPush, queueRenderedSms } from "../outbound";
import type { NotifyInput, SendEmailResult, SendTemplatedEmailInput } from "../ports";
import type { NotificationPreferences } from "../preferences";
import type { CommsSkipReason } from "../skip-reasons";

/** The rendered email; the SMS and push fallbacks reuse its subject and text. */
export type RenderedEmail = Awaited<ReturnType<typeof renderNotificationEmail>>;

/**
 * Everything `notify()` has already resolved before any channel is chosen: the template, the
 * preferences, the contact and the gate mode. The fan-out below only decides which channels to hand
 * the message to, and records what each one did (SRV-CM-05 step 1).
 */
export interface DeliveryPlan {
  orgId: string;
  input: NotifyInput;
  templateId: string;
  template: LoadedNotificationEmail;
  rendered: RenderedEmail;
  vars: Record<string, string>;
  /** The channels the trigger asked for; the gate is still consulted for all four, so a skip is recorded. */
  channels: readonly CommsChannel[];
  preferences: NotificationPreferences;
  contact: CommsContact | null;
  purpose: ConsentPurpose;
  gateMode: CommsGateMode;
}

export type EnqueueTemplatedEmail = (
  orgId: string,
  input: SendTemplatedEmailInput,
) => Promise<SendEmailResult>;

/** The payload shapes are taken from the enqueue functions so the module cannot drift from them. */
export type EnqueueSms = (
  orgId: string,
  input: Parameters<typeof queueRenderedSms>[2],
) => Promise<SendEmailResult>;

export type EnqueuePush = (
  orgId: string,
  input: Parameters<typeof queueRenderedPush>[2],
) => Promise<SendEmailResult>;

export interface DeliveryDeps {
  /** The inbox row is the in-app delivery record; the device list is where push fans out. */
  storage: Pick<NotificationsStorage, "insertInboxItem" | "listDeviceTokens">;
  /** The contact event log: "why didn't Jane get it?" is answered by these rows. */
  contacts?: Pick<CommsContactStorage, "recordContactEvent">;
  /** RFC-COMMS-001 §4.4 — absent means the gate is off. */
  gate?: CommsGate;
  /** Email keeps going through the service's templated path, where marketing compliance lives. */
  enqueueTemplatedEmail: EnqueueTemplatedEmail;
  enqueueSms: EnqueueSms;
  enqueuePush: EnqueuePush;
}

/**
 * A channel that was selected but refused, as a **value** rather than `null`.
 *
 * `null` used to mean both "this channel was not asked for" and "this channel was blocked", so `notify()` could only
 * answer `skipped: true` and the consumer had to go and read the contact-event log to learn why (COMMS-005 §5.3). The
 * reason comes from the one vocabulary (`CommsSkipReason`), prefixed by the channel on the contact log through
 * `contactEventReason`.
 */
export function skippedResult(channel: CommsChannel, reason: CommsSkipReason): SendEmailResult {
  return { deliveryId: "", jobId: "", skipped: true, reason, channel };
}
