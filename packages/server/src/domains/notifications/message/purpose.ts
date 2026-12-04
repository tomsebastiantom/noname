import type { ConsentPurpose } from "../contacts";
import type { NotificationCategory } from "../preferences";

/**
 * Template category → consent purpose (RFC-COMMS-001 §4.2). They are the same idea with different
 * names: a receipt is `transactional`, an invoice reminder is `service`, an offer is `marketing`.
 *
 * Shared by the two message paths so a category can never mean two purposes.
 */
export function purposeForCategory(category: NotificationCategory): ConsentPurpose {
  if (category === "marketing") return "marketing";
  if (category === "operational") return "service";
  return "transactional";
}
