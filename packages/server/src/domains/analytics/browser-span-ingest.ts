import {
  BROWSER_SPAN_ATTRIBUTE_KEYS,
  BROWSER_SPAN_ATTRIBUTE_KINDS,
  BROWSER_SPAN_ATTRIBUTE_PATTERNS,
  browserSpanIngestSchema,
  type BrowserSpanIngestRecord,
  type BrowserSpanKind,
} from "@noname/contracts";
import {
  spanExpiryFor,
  spanOutcome,
  storedSpanAttributes,
  type ObservabilitySpan,
} from "../../platform/tracing/observability-spans";

/** The service label the server stamps; a browser-supplied service is never read. */
export const BROWSER_SPAN_SERVICE = "noname-browser";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Browser clocks can drift; a span older than this or ahead of the server is not a real current span. */
const MAX_SPAN_AGE_MS = 7 * DAY_MS;
const MAX_SPAN_FUTURE_MS = 5 * 60 * 1000;

export class SpanIngestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpanIngestError";
  }
}

export type SanitizedBrowserSpan = BrowserSpanIngestRecord;

/**
 * Authoritative allowlist sanitizer for browser-supplied attributes.
 *
 * The browser SDK builds only these keys, but the server cannot trust that: a hand-crafted request
 * can carry a raw URL, query, token, header, body, cookie, exception/message text or any other
 * attribute. Keys outside the closed vocabulary, values outside each key's closed pattern and values
 * on the wrong span kind are dropped here, before the row is built. They are never stored and never
 * echoed. (The wire schema rejects malformed shapes; this step sanitizes the accepted shape.)
 */
export function sanitizeBrowserSpanAttributes(
  kind: BrowserSpanKind,
  raw: Record<string, string> | undefined,
): Record<string, string> {
  if (!raw) return {};
  const out: Record<string, string> = {};
  for (const key of BROWSER_SPAN_ATTRIBUTE_KEYS) {
    const value = raw[key];
    if (typeof value !== "string") continue;
    if (!BROWSER_SPAN_ATTRIBUTE_KINDS[key].includes(kind)) continue;
    if (!BROWSER_SPAN_ATTRIBUTE_PATTERNS[key].test(value)) continue;
    out[key] = value;
  }
  return out;
}

/**
 * Parse `POST /api/analytics/spans`.
 *
 * Strict: only `{ spans }` is accepted (no bare array, no browser org/user/service/release claims),
 * and any malformed span rejects the whole request rather than storing a partial/broken trace.
 * Attribute allowlisting is applied after the shape check and drops disallowed keys.
 */
export function parseSpanIngest(
  body: unknown,
  nowMs: number = Date.now(),
): { spans: SanitizedBrowserSpan[] } {
  const parsed = browserSpanIngestSchema.safeParse(body);
  if (!parsed.success) {
    throw new SpanIngestError("invalid span ingest payload");
  }
  const spans: SanitizedBrowserSpan[] = [];
  for (const span of parsed.data.spans) {
    if (
      span.startTimeMs < nowMs - MAX_SPAN_AGE_MS ||
      span.startTimeMs > nowMs + MAX_SPAN_FUTURE_MS
    ) {
      throw new SpanIngestError("span timestamp outside the accepted window");
    }
    spans.push({
      ...span,
      attributes: sanitizeBrowserSpanAttributes(span.kind, span.attributes),
    });
  }
  return { spans };
}

export interface BrowserSpanTrust {
  /** From the edge header / signed edge assertion, never from the payload. */
  orgId: string;
  /** Verified actor from the edge identity assertion; empty for an anonymous caller. */
  userId: string;
  release: string;
  environment: string;
  nowMs: number;
}

/**
 * Build the ClickHouse rows. Tenant, user, service, release, environment and the TTL anchor are
 * stamped from trusted server context; nothing browser-supplied is read except the already
 * sanitized span fields.
 */
export function browserSpansToStored(
  spans: readonly SanitizedBrowserSpan[],
  trust: BrowserSpanTrust,
): ObservabilitySpan[] {
  const userId = trust.userId.trim() || null;
  return spans.map((span) => {
    const attributes = storedSpanAttributes(
      sanitizeBrowserSpanAttributes(span.kind, span.attributes),
    );
    return {
      orgId: trust.orgId,
      traceId: span.traceId,
      spanId: span.spanId,
      parentSpanId: span.parentSpanId ?? null,
      service: BROWSER_SPAN_SERVICE,
      kind: span.kind,
      name: span.name,
      startTimeMs: span.startTimeMs,
      durationMs: span.durationMs,
      status: span.status,
      outcome: spanOutcome(span.status, attributes),
      // A browser fetch does not know its server route; page/action spans carry the app's page key.
      route: span.kind === "fetch" ? null : (attributes["page.key"] ?? null),
      sessionId: span.sessionId,
      userId,
      requestId: null,
      release: trust.release,
      environment: trust.environment,
      attributes,
      ingestedAtMs: trust.nowMs,
      expiresAtMs: spanExpiryFor(trust.nowMs),
    };
  });
}
