import type { Queue } from "bullmq";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { injectTraceCarrier } from "../../kernel/runtime/bullmq-trace";
import { eventBus } from "../../kernel/runtime/event-bus";
import type { SecretsService } from "../secrets/ports";
import type { NotificationsStorage } from "./adapters/postgres";
import type { Admission } from "./admission";
import type { ConsentPurpose } from "./contacts";
import type { CommsJobData, CommsLane } from "./delivery/queue";
import { laneForPurpose } from "./delivery/queue";
import { CommsEvents } from "./events";
import type { SendEmailInput, SendEmailResult } from "./ports";
import type { NotificationPreferences } from "./preferences";

export type CommsChannel = "email" | "sms" | "push" | "in_app";
/**
 * BullMQ refuses custom job ids containing `:` (version 5 raises "Custom Id cannot contain :"), and
 * an idempotency key or org id may contain one. Sanitise rather than fail: the id is an
 * optimisation on top of the delivery row's unique `(org_id, idempotency_key)`.
 */
export function commsJobId(orgId: string, idempotencyKey: string): string {
  return `comms_${orgId}_${idempotencyKey}`.replaceAll(":", "_");
}

/** Everything an enqueue needs. `admit` is optional so unit tests do not need Redis. */
type EnqueueDeps = {
  secrets: Pick<SecretsService, "resolveCommsCredentials">;
  storage: NotificationsStorage;
  queue: (lane: CommsLane) => Queue<CommsJobData>;
  admit?: Admission;
};

/**
 * Adds the job to the lane it belongs to, delayed when the tenant is over budget. A delayed job is
 * still a job that sends — dropping it because the tenant is busy would lose a receipt.
 */
/** Exported for the delivery relay: one queue-add implementation, so a replay behaves exactly like the inline path (SRV-CM-03). */
export async function enqueueSend(
  deps: EnqueueDeps,
  orgId: string,
  lane: CommsLane,
  deliveryId: string,
  idempotencyKey?: string,
) {
  const decision = deps.admit ? await deps.admit(orgId, lane) : { ok: true as const };
  const base = idempotencyKey ? { jobId: commsJobId(orgId, idempotencyKey) } : {};
  const options = decision.ok ? base : { ...base, delay: decision.retryAfterMs };
  const job = await deps
    .queue(lane)
    .add(
      "send",
      { deliveryId, orgId, ...injectTraceCarrier() },
      Object.keys(options).length > 0 ? options : undefined,
    );

  // The row was inserted before this call; recording the successful add closes the gap between the two steps (SRV-CM-03). A failure
  // here leaves the row unmarked on purpose — that is the signal the relay acts on, and a duplicate add is harmless because jobs are
  // keyed by delivery id. The boolean says whether THIS call confirmed it, which is what decides whether ENQUEUED is published.
  const confirmed = await deps.storage.markDeliveryQueued(deliveryId);

  return { job, confirmed };
}

export async function loadUserPreferences(
  storage: NotificationsStorage,
  orgId: string,
  userId: string,
): Promise<NotificationPreferences> {
  const row = await storage.getPreferences(orgId, userId);
  return row.preferences;
}

export async function queueRenderedSms(
  deps: EnqueueDeps,
  orgId: string,
  input: {
    to: string;
    body: string;
    userId?: string;
    trigger?: string;
    templateId?: string;
    idempotencyKey?: string;
    contactId?: string;
    purpose?: string;
  },
): Promise<SendEmailResult> {
  const { secrets, storage } = deps;

  if (input.idempotencyKey) {
    const existing = await storage.findDeliveryByIdempotency(orgId, input.idempotencyKey);
    if (existing) {
      return { deliveryId: existing.id, jobId: existing.id, duplicate: true };
    }
  }

  const credentials = await secrets.resolveCommsCredentials(orgId);
  if (credentials?.provider !== "twilio") {
    throw new ServiceUnavailableError("SMS requires Twilio comms credentials for org");
  }

  const deliveryId = crypto.randomUUID();
  await storage.insertDelivery({
    id: deliveryId,
    orgId,
    userId: input.userId ?? null,
    channel: "sms",
    provider: "twilio",
    toAddress: input.to,
    subject: null,
    status: "queued",
    trigger: input.trigger ?? null,
    templateId: input.templateId ?? null,
    idempotencyKey: input.idempotencyKey ?? null,
    contactId: input.contactId ?? null,
    purpose: input.purpose ?? null,
    bodyHtml: null,
    bodyText: input.body,
  });

  const { job, confirmed } = await enqueueSend(
    deps,
    orgId,
    laneForPurpose(input.purpose),
    deliveryId,
    input.idempotencyKey,
  );

  // Only the call that confirmed the queue add announces ENQUEUED: a relay replay re-enqueues without a second event (SRV-C-03).
  if (confirmed) {
    await eventBus.publish(CommsEvents.ENQUEUED, {
      orgId,
      deliveryId,
      channel: "sms",
      trigger: input.trigger,
      templateId: input.templateId,
    });
  }

  return { deliveryId, jobId: job.id ?? deliveryId };
}

export async function queueRenderedEmail(
  deps: EnqueueDeps,
  orgId: string,
  input: SendEmailInput,
): Promise<SendEmailResult> {
  const { secrets, storage } = deps;

  if (input.idempotencyKey) {
    const existing = await storage.findDeliveryByIdempotency(orgId, input.idempotencyKey);
    if (existing) {
      return { deliveryId: existing.id, jobId: existing.id, duplicate: true };
    }
  }

  const credentials = await secrets.resolveCommsCredentials(orgId);
  const provider = credentials?.provider ?? "resend";

  const deliveryId = crypto.randomUUID();
  await storage.insertDelivery({
    id: deliveryId,
    orgId,
    userId: input.userId ?? null,
    channel: "email",
    provider,
    toAddress: input.to,
    subject: input.subject,
    status: "queued",
    trigger: input.trigger ?? null,
    templateId: input.templateId ?? null,
    idempotencyKey: input.idempotencyKey ?? null,
    contactId: input.contactId ?? null,
    purpose: input.purpose ?? null,
    headers: input.headers ?? null,
    bodyHtml: input.html,
    bodyText: input.text ?? null,
  });

  const { job, confirmed } = await enqueueSend(
    deps,
    orgId,
    laneForPurpose(input.purpose),
    deliveryId,
    input.idempotencyKey,
  );

  // Only the call that confirmed the queue add announces ENQUEUED: a relay replay re-enqueues without a second event (SRV-C-03).
  if (confirmed) {
    await eventBus.publish(CommsEvents.ENQUEUED, {
      orgId,
      deliveryId,
      channel: "email",
      trigger: input.trigger,
      templateId: input.templateId,
    });
  }

  return { deliveryId, jobId: job.id ?? deliveryId };
}

/**
 * Push (RFC-COMMS-002 §6): one delivery row per device. The payload travels in `body_text` as JSON
 * so the worker does not need to re-render, and so "what was sent to this device" is auditable.
 */
export async function queueRenderedPush(
  deps: EnqueueDeps,
  orgId: string,
  input: {
    token: string;
    platform: "ios" | "android" | "web";
    title: string;
    body: string;
    deepLink?: string;
    userId?: string;
    trigger?: string;
    templateId?: string;
    idempotencyKey?: string;
    contactId?: string;
    purpose?: ConsentPurpose;
  },
): Promise<SendEmailResult> {
  const { storage } = deps;
  // Per-device idempotency: the same trigger to the same device must not send twice.
  const deviceKey = input.idempotencyKey
    ? `${input.idempotencyKey}:push:${input.token}`
    : undefined;

  if (deviceKey) {
    const existing = await storage.findDeliveryByIdempotency(orgId, deviceKey);
    if (existing) {
      return { deliveryId: existing.id, jobId: existing.id, duplicate: true };
    }
  }

  const deliveryId = crypto.randomUUID();
  await storage.insertDelivery({
    id: deliveryId,
    orgId,
    userId: input.userId ?? null,
    channel: "push",
    // The platform is the provider: the worker picks the transport from it.
    provider: input.platform,
    toAddress: input.token,
    subject: input.title,
    status: "queued",
    trigger: input.trigger ?? null,
    templateId: input.templateId ?? null,
    idempotencyKey: deviceKey ?? null,
    contactId: input.contactId ?? null,
    purpose: input.purpose ?? null,
    bodyHtml: null,
    bodyText: JSON.stringify({
      title: input.title,
      body: input.body,
      ...(input.deepLink ? { deepLink: input.deepLink } : {}),
    }),
  });

  const { job, confirmed } = await enqueueSend(
    deps,
    orgId,
    laneForPurpose(input.purpose),
    deliveryId,
    deviceKey,
  );

  // Only the call that confirmed the queue add announces ENQUEUED: a relay replay re-enqueues without a second event (SRV-C-03).
  if (confirmed) {
    await eventBus.publish(CommsEvents.ENQUEUED, {
      orgId,
      deliveryId,
      channel: "push",
      trigger: input.trigger,
      templateId: input.templateId,
    });
  }

  return { deliveryId, jobId: job.id ?? deliveryId };
}
