/**
 * The provider's own event time, read once at ingress (VER-08).
 *
 * Stripe puts `created` on the **event** object, which Nango forwards as the payload; after unwrapping, a mapping only sees
 * `data.object` (the session or charge), whose own timestamp is a different instant. That is why every mapping used to
 * manufacture a time with `new Date()` — recording queue time as business time.
 *
 * Returns an ISO **string**, because the event is serialized into a BullMQ job: a `Date` would arrive as a string with its
 * type quietly wrong. Absent stays absent — the caller decides the fallback.
 */
export function readProviderEventTime(
  providerEvent: Record<string, unknown>,
  envelope?: Record<string, unknown>,
): string | undefined {
  // The provider's event object first (a Nango `forward` body); then the envelope, for a body that carries the time at its
  // own top level. Never the data object — that instant is the charge's or session's, not the event's.
  for (const source of envelope ? [providerEvent, envelope] : [providerEvent]) {
    const created = source.created;
    if (typeof created === "number" && Number.isFinite(created)) {
      return new Date(created * 1000).toISOString();
    }
    const iso = source.createdAt;
    if (typeof iso === "string") {
      const parsed = new Date(iso);
      if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
    }
  }
  return undefined;
}
