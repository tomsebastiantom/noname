/**
 * Whether an inbound comms webhook must carry a verified signature.
 *
 * In production an unset verification key must reject the request, not accept it: a provider adapter
 * that silently parses unsigned events lets anyone forge bounces, complaints and suppressions.
 * Local development and tests may opt out explicitly with `COMMS_ALLOW_UNVERIFIED_WEBHOOKS=true`;
 * that escape hatch must never be set in production.
 */
export function mustVerifyWebhooks(): boolean {
  if (process.env.COMMS_ALLOW_UNVERIFIED_WEBHOOKS === "true") return false;
  return process.env.NODE_ENV === "production";
}
