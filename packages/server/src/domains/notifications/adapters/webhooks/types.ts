import type { CommsDeliveryEventType } from "../../delivery-events";

export interface NormalizedCommsWebhookEvent {
  provider: string;
  providerEventId: string;
  providerMessageId: string;
  eventType: CommsDeliveryEventType;
  occurredAt: Date;
  rawPayload: Record<string, unknown>;
}

export interface CommsWebhookParseInput {
  rawBody: string;
  headers: Record<string, string | undefined>;
  query?: Record<string, string | undefined>;
  /** Full public URL Twilio POSTed to (includes query string when present). */
  webhookUrl?: string;
}

/**
 * What a provider webhook parsed to.
 *
 * `events` is a **list** because one POST may carry several: SendGrid batches many per request, and a single-event
 * contract made each adapter's `parse` return `events[0]`, so N−1 events of a batch were dropped silently (SRV-CM-04).
 * An adapter states every event it found; the receiver applies all of them.
 */
export type CommsWebhookParseResult =
  | { kind: "events"; events: NormalizedCommsWebhookEvent[] }
  | { kind: "subscription_confirmation"; subscribeUrl: string }
  | null;

export function isCommsDeliveryWebhookEvent(
  result: CommsWebhookParseResult,
): result is { kind: "events"; events: NormalizedCommsWebhookEvent[] } {
  return result !== null && "kind" in result && result.kind === "events";
}

export interface CommsWebhookAdapter {
  readonly provider: string;
  parse(input: CommsWebhookParseInput): CommsWebhookParseResult | Promise<CommsWebhookParseResult>;
}
