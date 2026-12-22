import { broadcast, userTopic } from "../../../platform/sse-manager";
import { toInboxItemDTO } from "../adapters/postgres";
import { renderChannelText } from "../email-template";
import type { SendEmailResult } from "../ports";
import { shouldDeliverNotification } from "../preferences";
import type { ChannelGate } from "./channel-gate";
import { type DeliveryDeps, type DeliveryPlan, skippedResult } from "./types";

/**
 * In-app: the delivery row *is* the inbox item, and the live event goes to that person's topic only.
 * It used to be an org-wide broadcast carrying a `userId`, which an anonymous storefront stream also
 * received.
 */
export async function deliverInApp(
  deps: Pick<DeliveryDeps, "storage">,
  gate: ChannelGate,
  request: DeliveryPlan,
): Promise<SendEmailResult | null> {
  const { orgId, input, template, templateId, rendered, vars, channels, preferences } = request;

  const decision = await gate.applyMode(
    "in_app",
    await gate.decide("in_app", input.userId),
    input.userId ?? null,
  );
  const userId = input.userId;
  if (!channels.includes("in_app")) return null;
  // Selected but nobody to deliver to. The old `null` was indistinguishable from "not selected", so the run recorded
  // `not_reported` for a real decision; `push` already names `no_device`, so in-app names its own transport fact.
  if (!userId) return skippedResult("in_app", "no_recipient");
  if (!decision.ok) return skippedResult("in_app", decision.reason);
  if (
    !shouldDeliverNotification({
      channel: "in_app",
      category: template.category,
      trigger: input.trigger,
      preferences,
    })
  ) {
    return skippedResult("in_app", "preference");
  }

  const itemId = crypto.randomUUID();
  const content = template.channels?.in_app;
  const { row: item, duplicate } = await deps.storage.insertInboxItem({
    id: itemId,
    orgId,
    userId,
    title: content ? renderChannelText(content.title, vars) : rendered.subject,
    body: content ? renderChannelText(content.body, vars) : (rendered.text ?? rendered.subject),
    trigger: input.trigger,
    idempotencyKey: input.idempotencyKey ?? null,
    metadata: {
      templateId,
      variables: input.variables ?? {},
      ...(content?.deepLink ? { deepLink: content.deepLink } : {}),
    },
  });

  if (!duplicate) {
    broadcast(userTopic(orgId, userId), {
      type: "comms.inbox",
      userId,
      item: toInboxItemDTO(item),
    });
  }
  return {
    deliveryId: item.id,
    jobId: item.id,
    ...(duplicate ? { duplicate: true } : {}),
  };
}
