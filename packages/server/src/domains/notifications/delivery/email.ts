import { normalizeEmail } from "../contacts";
import type { SendEmailResult } from "../ports";
import { shouldDeliverNotification } from "../preferences";
import type { ChannelGate } from "./channel-gate";
import { type DeliveryDeps, type DeliveryPlan, skippedResult } from "./types";

/**
 * Email through the service's templated path, so marketing compliance and the per-person preference
 * re-check stay in one place (`enqueueTemplatedEmail`).
 */
export async function deliverEmail(
  deps: Pick<DeliveryDeps, "enqueueTemplatedEmail">,
  gate: ChannelGate,
  request: DeliveryPlan,
): Promise<SendEmailResult | null> {
  const { orgId, input, template, templateId, channels, preferences, contact, purpose } = request;

  const decision = await gate.applyMode(
    "email",
    await gate.decide("email", input.to),
    contact?.email ?? normalizeEmail(input.to),
  );
  if (!channels.includes("email")) return null;
  if (!decision.ok) return skippedResult("email", decision.reason);
  if (
    !shouldDeliverNotification({
      channel: "email",
      category: template.category,
      trigger: input.trigger,
      preferences,
    })
  ) {
    return skippedResult("email", "preference");
  }

  return deps.enqueueTemplatedEmail(orgId, {
    to: decision.to,
    templateId,
    variables: input.variables,
    userId: input.userId,
    locale: input.locale,
    trigger: input.trigger,
    idempotencyKey: input.idempotencyKey,
    contactId: contact?.id,
    purpose,
  });
}
