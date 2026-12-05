import { supportsPushPlatform } from "../adapters/push";
import { PUSH_MAX_BODY_CHARS, truncatePushText } from "../adapters/push/ports";
import { renderChannelText } from "../email-template";
import type { SendEmailResult } from "../ports";
import { shouldDeliverNotification } from "../preferences";
import { type CommsSkipReason, contactEventReason } from "../skip-reasons";
import type { ChannelGate } from "./channel-gate";
import { type DeliveryDeps, type DeliveryPlan, skippedResult } from "./types";

/**
 * Push (RFC-COMMS-002 §6): one delivery per device. A platform without a transport is skipped and
 * recorded, rather than written as a delivery that can only fail.
 */
export async function deliverPush(
  deps: Pick<DeliveryDeps, "storage" | "contacts" | "enqueuePush">,
  gate: ChannelGate,
  request: DeliveryPlan,
): Promise<SendEmailResult | null> {
  const { orgId, input, template, templateId, rendered, vars, channels, preferences, contact } =
    request;
  const userId = input.userId;
  const contacts = deps.contacts;
  if (!channels.includes("push") || !userId || !contact || !contacts) return null;

  const devices = await deps.storage.listDeviceTokens(orgId, userId);
  const allowed = shouldDeliverNotification({
    channel: "push",
    category: template.category,
    trigger: input.trigger,
    preferences,
  });

  let last: SendEmailResult | null = null;
  // The first refusal is the one that explains the channel: a preference opt-out outranks a per-device gate reason, and
  // a device without a transport is a skip too (it used to be recorded only on the contact, so `notify()` said nothing).
  let reason: CommsSkipReason | null = allowed ? null : "preference";
  for (const device of devices) {
    if (!allowed) break;
    const decision = await gate.applyMode(
      "push",
      await gate.decide("push", device.token),
      device.token,
    );
    if (!decision.ok) {
      reason ??= decision.reason;
      continue;
    }

    if (!supportsPushPlatform(device.platform)) {
      reason ??= "no_provider";
      await contacts.recordContactEvent({
        orgId,
        contactId: contact.id,
        type: "skipped",
        // The platform is part of the operator's answer, and the union types it (`no_provider:<platform>`). The run's
        // reason stays the channel-level fact; the contact row carries which device platform had no transport.
        reason: contactEventReason("push", `no_provider:${device.platform}`),
      });
      continue;
    }

    const content = template.channels?.push;
    last = await deps.enqueuePush(orgId, {
      token: decision.to,
      platform: device.platform,
      title: content ? renderChannelText(content.title, vars) : rendered.subject,
      body: content
        ? renderChannelText(content.body, vars)
        : truncatePushText(rendered.text ?? rendered.subject, PUSH_MAX_BODY_CHARS),
      ...(content?.deepLink ? { deepLink: content.deepLink } : {}),
      userId,
      trigger: input.trigger,
      templateId,
      idempotencyKey: input.idempotencyKey,
      contactId: contact.id,
      purpose: request.purpose,
    });
  }
  if (last) return last;
  // Requested, with a recipient, but nothing went out: say why ("no_device" is the truthful answer when there is no
  // registered device at all, which the run's timeline should not read as a policy refusal).
  return skippedResult("push", reason ?? (devices.length === 0 ? "no_device" : "preference"));
}
