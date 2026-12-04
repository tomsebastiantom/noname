import { normalizePhone } from "../contacts";
import { renderChannelText, truncateSms } from "../email-template";
import type { SendEmailResult } from "../ports";
import { shouldDeliverNotification } from "../preferences";
import type { ChannelGate } from "./channel-gate";
import type { DeliveryDeps, DeliveryRequest } from "./types";

/** SMS: one message, truncated at a word boundary; the body falls back to the email text. */
export async function deliverSms(
  deps: Pick<DeliveryDeps, "enqueueSms">,
  gate: ChannelGate,
  request: DeliveryRequest,
): Promise<SendEmailResult | null> {
  const {
    orgId,
    input,
    template,
    templateId,
    rendered,
    vars,
    channels,
    preferences,
    contact,
    purpose,
  } = request;

  const phone = input.phone ?? input.variables?.phone;
  const decision = await gate.applyMode(
    "sms",
    await gate.decide("sms", phone),
    contact?.phone ?? normalizePhone(phone),
  );
  if (!channels.includes("sms") || !decision.ok) return null;
  if (
    !shouldDeliverNotification({
      channel: "sms",
      category: template.category,
      trigger: input.trigger,
      preferences,
    })
  ) {
    return null;
  }

  const smsKey = input.idempotencyKey ? `${input.idempotencyKey}:sms` : undefined;
  const content = template.channels?.sms;
  return deps.enqueueSms(orgId, {
    to: decision.to,
    body: content
      ? truncateSms(renderChannelText(content.body, vars))
      : (rendered.text ?? rendered.subject),
    userId: input.userId,
    trigger: input.trigger,
    templateId,
    idempotencyKey: smsKey,
    contactId: contact?.id,
    purpose,
  });
}
