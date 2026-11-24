/**
 * Suppression rules (RFC-COMMS-001 §4.3).
 *
 * Suppression means "never again, any purpose". Consent withdrawal is a different thing: it means
 * "not this purpose" and is re-grantable. Conflating the two is how a business keeps mailing someone
 * who reported it as spam.
 */

import type { CommsChannel, SuppressionReason } from "./contacts";

/** Delivery-event types that are terminal for the address. `failed` is not: it is retried. */
export function suppressionReasonForEvent(eventType: string): SuppressionReason | null {
  if (eventType === "bounced") return "hard_bounce";
  if (eventType === "complained") return "complaint";
  return null;
}

/**
 * A delivery channel mapped to the channel a suppression is stored against.
 * SMS and email suppress the address; in-app has no address to suppress.
 */
export function suppressionChannelFor(deliveryChannel: string): CommsChannel | null {
  if (deliveryChannel === "email") return "email";
  if (deliveryChannel === "sms") return "sms";
  if (deliveryChannel === "push" || deliveryChannel === "in_app") return deliveryChannel;
  return null;
}

/** Reasons a human may lift; the rest are permanent by policy. */
export function canLiftSuppression(reason: SuppressionReason): boolean {
  return reason === "hard_bounce" || reason === "manual";
}
