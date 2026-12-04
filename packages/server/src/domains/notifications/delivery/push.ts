import { supportsPushPlatform } from "../adapters/push";
import { PUSH_MAX_BODY_CHARS, truncatePushText } from "../adapters/push/ports";
import { renderChannelText } from "../email-template";
import type { SendEmailResult } from "../ports";
import { shouldDeliverNotification } from "../preferences";
import type { ChannelGate } from "./channel-gate";
import type { DeliveryDeps, DeliveryRequest } from "./types";

/**
 * Push (RFC-COMMS-002 §6): one delivery per device. A platform without a transport is skipped and
 * recorded, rather than written as a delivery that can only fail.
 */
export async function deliverPush(
  deps: Pick<DeliveryDeps, "storage" | "contacts" | "enqueuePush">,
  gate: ChannelGate,
  request: DeliveryRequest,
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
  for (const device of devices) {
    if (!allowed) break;
    const decision = await gate.applyMode(
      "push",
      await gate.decide("push", device.token),
      device.token,
    );
    if (!decision.ok) continue;

    if (!supportsPushPlatform(device.platform)) {
      await contacts.recordContactEvent({
        orgId,
        contactId: contact.id,
        type: "skipped",
        reason: `push:no_provider:${device.platform}`,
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
  return last;
}
