/**
 * The delivery lifecycle, as a function (SRV-CM-02).
 *
 * Delivery status was a bare `text` column written from ten sites, nine of them unguarded — so a late `undelivered`
 * callback could overwrite a successful delivery, and a retry could reset a `delivered` row to `queued`. Providers
 * (Twilio, SES/SNS) deliver callbacks **unordered**, so "last writer wins" is not a rare race: it is the normal case.
 *
 * The status names and the legal transitions live here; nothing outside this module should name a status literal.
 */
export const DELIVERY_STATUSES = [
  "queued",
  "sending",
  "sent",
  "delivered",
  "bounced",
  "complained",
  "failed",
  "cancelled",
] as const;

export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/** The statuses the admin overview counts as a delivery that needs attention. */
export const FAILED_DELIVERY_STATUSES = ["failed", "bounced", "complained"] as const;

/** Terminal states: no provider event moves a delivery out of them. */
const TERMINAL: ReadonlySet<DeliveryStatus> = new Set([
  "delivered",
  "bounced",
  "complained",
  "cancelled",
]);

/**
 * The next status for a provider event, or `null` when the event must be ignored.
 *
 * `null` is the important return: an out-of-order callback is not an error to log, it is an event whose time has passed.
 */
export function nextDeliveryStatus(
  current: DeliveryStatus,
  event: "sent" | "delivered" | "bounced" | "complained" | "failed" | "cancel",
): DeliveryStatus | null {
  if (TERMINAL.has(current)) return null;

  switch (event) {
    case "sent":
      // `sending` and `queued` become `sent`; a `sent` row stays `sent` (idempotent provider retries).
      return current === "sent" ? null : "sent";
    case "delivered":
      return "delivered";
    case "bounced":
      return "bounced";
    case "complained":
      return "complained";
    case "failed":
      // A delivery that already reached the provider as `sent` may still fail later; a queued one failing is normal.
      return "failed";
    case "cancel":
      return current === "queued" ? "cancelled" : null;
  }
}

/** Whether the status is a terminal one. */
export function isTerminalDeliveryStatus(status: DeliveryStatus): boolean {
  return TERMINAL.has(status);
}

export function isDeliveryStatus(value: unknown): value is DeliveryStatus {
  return typeof value === "string" && (DELIVERY_STATUSES as readonly string[]).includes(value);
}
