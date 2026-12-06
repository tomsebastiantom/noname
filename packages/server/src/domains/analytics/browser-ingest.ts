import type { TrackEventInput } from "./ports";

const RESERVED_ATTRIBUTION_KEYS = new Set([
  "audiencekey",
  "audiencedefinitionversion",
  "definitionversion",
  "rulekey",
  "ruleid",
  "ruleversion",
  "bindingid",
  "bindingversion",
  "decisionid",
  "pagekey",
  "locale",
  "contexthash",
  "context_hash",
]);

/**
 * Human identity is resolved server-side from the verified request actor (the edge sets `x-user-id` from the valid JWT), so a
 * browser-supplied identity is dropped at ingest rather than stored.
 *
 * This covers `userId`/`user` as well as email/name: the replay console stitches a session's actor from `meta.userId`, so leaving
 * the client's value in place would let any anonymous tab label its sessions as a real ZITADEL user and have the console render
 * that person's name and email. The verified actor is the only identity the events may carry (see `enrichEventMeta`).
 */
const CLIENT_SUPPLIED_IDENTITY_KEYS = new Set(["useremail", "username", "userid", "user"]);

function isReservedAttributionKey(key: string): boolean {
  const normalized = key.replaceAll("_", "").toLowerCase();
  return (
    CLIENT_SUPPLIED_IDENTITY_KEYS.has(normalized) ||
    RESERVED_ATTRIBUTION_KEYS.has(normalized) ||
    normalized.startsWith("audience") ||
    normalized.startsWith("rule") ||
    normalized.startsWith("binding") ||
    normalized.startsWith("decision")
  );
}

/** Remove server-owned attribution claims, including claims nested in client metadata. */
export function stripClientAttribution<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripClientAttribution(item)) as T;
  }
  if (value && typeof value === "object") {
    const sanitized: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (!isReservedAttributionKey(key)) {
        sanitized[key] = stripClientAttribution(item);
      }
    }
    return sanitized as T;
  }
  return value;
}

/** Keep only documented frontend event fields; attribution dimensions are server-only. */
export function sanitizeFrontendEvent(event: TrackEventInput): TrackEventInput {
  const candidate =
    event && typeof event === "object" ? (event as unknown as Record<string, unknown>) : {};
  const sanitized: TrackEventInput = {
    eventType: typeof candidate.eventType === "string" ? candidate.eventType : "",
    sessionId: typeof candidate.sessionId === "string" ? candidate.sessionId : "",
    meta:
      candidate.meta && typeof candidate.meta === "object" && !Array.isArray(candidate.meta)
        ? stripClientAttribution(candidate.meta as Record<string, unknown>)
        : {},
  };
  return sanitized;
}

/**
 * Stamp the **verified** actor onto the event's metadata.
 *
 * The edge asserts `x-user-id` from a validated JWT; that is the only identity an event may carry. The client's `meta.userId`
 * / `meta.user` were the previous fallback and are now stripped by `stripClientAttribution` (an unauthenticated tab could name
 * any user, and the replay console renders that person's name/email). An event with no asserted actor is anonymous, which is
 * the truthful answer.
 */
export function enrichEventMeta(
  headerUserId: string,
  meta: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const base = stripClientAttribution(meta ?? {});
  return headerUserId ? { ...base, userId: headerUserId } : base;
}

/** Normalize browser-sdk payloads: batch array, `{ events }`, or single event. */
export function parseTrackIngest(body: unknown): { events: TrackEventInput[] } {
  if (Array.isArray(body)) {
    return { events: body as TrackEventInput[] };
  }
  if (body && typeof body === "object") {
    const record = body as { events?: TrackEventInput[] };
    if (Array.isArray(record.events)) {
      return { events: record.events };
    }
    return { events: [body as TrackEventInput] };
  }
  return { events: [] };
}

export function parseErrorIngest(body: unknown): { reports: Record<string, unknown>[] } {
  if (Array.isArray(body)) {
    return { reports: body as Record<string, unknown>[] };
  }
  if (body && typeof body === "object") {
    const record = body as {
      reports?: Record<string, unknown>[];
      report?: Record<string, unknown>;
    };
    if (Array.isArray(record.reports)) {
      return { reports: record.reports };
    }
    if (record.report) {
      return { reports: [record.report] };
    }
    return { reports: [body as Record<string, unknown>] };
  }
  return { reports: [] };
}
