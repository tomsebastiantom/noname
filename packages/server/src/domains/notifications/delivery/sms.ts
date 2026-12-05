import { normalizePhone } from "../contacts";
import { renderChannelText, truncateSms } from "../email-template";
import type { SendEmailResult } from "../ports";
import { shouldDeliverNotification } from "../preferences";
import type { ChannelGate } from "./channel-gate";
import { type DeliveryDeps, type DeliveryPlan, skippedResult } from "./types";

/** SMS: one message, truncated at a word boundary; the body falls back to the email text. */
export async function deliverSms(
  deps: Pick<DeliveryDeps, "enqueueSms">,
  gate: ChannelGate,
  request: DeliveryPlan,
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
  if (!channels.includes("sms")) return null;
  if (!decision.ok) return skippedResult("sms", decision.reason);
  if (
    !shouldDeliverNotification({
      channel: "sms",
      category: template.category,
      trigger: input.trigger,
      preferences,
    })
  ) {
    return skippedResult("sms", "preference");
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
