import { z } from "zod";

/**
 * Browser span ingest (`POST /api/analytics/spans`).
 *
 * The browser SDK builds spans from a fixed, safe shape; this schema is the server's untrusted-input
 * boundary and admits only that shape. A span's identity, kind, name, status, timing and session are
 * closed (names equal kinds: `page_load`, `action`, `fetch`); arbitrary text never travels in the
 * name, and attribute keys are restricted to the allowlist the server sanitizer applies. The wire
 * still bounds the attribute bag before sanitizing so a hostile payload cannot make the sanitizer do
 * unbounded work; the server drops every key/value outside the allowlist (raw URLs, query/fragment,
 * tokens, headers, bodies, cookies, exception/message text).
 */
export const BROWSER_SPAN_KINDS = ["page_load", "action", "fetch"] as const;
export const BROWSER_SPAN_STATUSES = ["ok", "error"] as const;

export const BROWSER_SPAN_KIND = z.enum(BROWSER_SPAN_KINDS);
export const BROWSER_SPAN_STATUS = z.enum(BROWSER_SPAN_STATUSES);
/** Span names are exactly the closed kind vocabulary, not free text. */
export const BROWSER_SPAN_NAME = BROWSER_SPAN_KIND;

export type BrowserSpanKind = z.infer<typeof BROWSER_SPAN_KIND>;
export type BrowserSpanStatus = z.infer<typeof BROWSER_SPAN_STATUS>;

export const BROWSER_SPAN_MAX_PER_BATCH = 100;
export const BROWSER_SPAN_MAX_DURATION_MS = 10 * 60 * 1000;
/** Bounded so a hostile payload cannot force unbounded sanitizer work. */
export const BROWSER_SPAN_MAX_ATTRIBUTE_ENTRIES = 16;
export const BROWSER_SPAN_MAX_ATTRIBUTE_KEY_LENGTH = 64;
export const BROWSER_SPAN_MAX_ATTRIBUTE_VALUE_LENGTH = 256;

/** Valid, non-zero W3C trace/span ids (lowercase hex, as the SDK emits). */
export const TRACE_ID_RE = /^[0-9a-f]{32}$/;
export const SPAN_ID_RE = /^[0-9a-f]{16}$/;
export const BROWSER_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;

const traceIdSchema = z
  .string()
  .regex(TRACE_ID_RE, "must be a 32-character lowercase W3C trace id")
  .refine((value) => value !== "0".repeat(32), "trace id must not be all zeroes");

const spanIdSchema = z
  .string()
  .regex(SPAN_ID_RE, "must be a 16-character lowercase W3C span id")
  .refine((value) => value !== "0".repeat(16), "span id must not be all zeroes");

const attributesSchema = z
  .record(
    z.string().min(1).max(BROWSER_SPAN_MAX_ATTRIBUTE_KEY_LENGTH),
    z.string().max(BROWSER_SPAN_MAX_ATTRIBUTE_VALUE_LENGTH),
  )
  .refine(
    (value) => Object.keys(value).length <= BROWSER_SPAN_MAX_ATTRIBUTE_ENTRIES,
    `at most ${BROWSER_SPAN_MAX_ATTRIBUTE_ENTRIES} attributes are allowed`,
  );

/**
 * One browser span. No browser-supplied org/user/service/release/environment fields exist here:
 * the server stamps those from trusted context and rejects unknown top-level keys.
 */
export const browserSpanSchema = z
  .strictObject({
    traceId: traceIdSchema,
    spanId: spanIdSchema,
    parentSpanId: spanIdSchema.optional(),
    sessionId: z.string().regex(BROWSER_SESSION_ID_RE, "invalid session id"),
    kind: BROWSER_SPAN_KIND,
    name: BROWSER_SPAN_NAME,
    startTimeMs: z.number().int().finite().min(0).max(4_102_444_800_000),
    durationMs: z.number().int().finite().min(0).max(BROWSER_SPAN_MAX_DURATION_MS),
    status: BROWSER_SPAN_STATUS,
    attributes: attributesSchema.optional(),
  })
  .superRefine((span, ctx) => {
    if (span.name !== span.kind) {
      ctx.addIssue({
        code: "custom",
        path: ["name"],
        message: "span name must equal the closed kind vocabulary",
      });
    }
    if (span.parentSpanId !== undefined && span.parentSpanId === span.spanId) {
      ctx.addIssue({
        code: "custom",
        path: ["parentSpanId"],
        message: "a span cannot be its own parent",
      });
    }
  });

export type BrowserSpanIngestRecord = z.infer<typeof browserSpanSchema>;

/** The only accepted envelope is `{ spans: [...] }`; a bare array is rejected. */
export const browserSpanIngestSchema = z.strictObject({
  spans: z
    .array(browserSpanSchema)
    .min(1, "at least one span is required")
    .max(BROWSER_SPAN_MAX_PER_BATCH),
});

export type BrowserSpanIngestBody = z.infer<typeof browserSpanIngestSchema>;

/**
 * The complete closed attribute vocabulary for browser spans.
 *
 * Keys outside this list are dropped by the server sanitizer (not stored, not rejected: a hostile
 * value in a disallowed key never reaches storage). Values outside the key's pattern are dropped
 * too, so no raw URL, query, fragment, token, header/body/cookie or arbitrary text can be stored.
 */
export const BROWSER_SPAN_ATTRIBUTE_KEYS = [
  "action.name",
  "page.key",
  "http.method",
  "http.status_code",
] as const;

export type BrowserSpanAttributeKey = (typeof BROWSER_SPAN_ATTRIBUTE_KEYS)[number];

export const BROWSER_SPAN_ATTRIBUTE_PATTERNS: Readonly<Record<BrowserSpanAttributeKey, RegExp>> = {
  /** A bounded identifier (camelCase core action names included); never free text. */
  "action.name": /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/,
  /** An app route/page key, never a URL: no scheme, query, fragment, percent-escape or `..`. */
  "page.key": /^\/?[A-Za-z0-9][A-Za-z0-9_./-]{0,127}$/,
  "http.method": /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/,
  "http.status_code": /^[1-5][0-9]{2}$/,
};

/** Which kinds may carry a given attribute; anything else is dropped. */
export const BROWSER_SPAN_ATTRIBUTE_KINDS: Readonly<
  Record<BrowserSpanAttributeKey, readonly BrowserSpanKind[]>
> = {
  "action.name": ["action"],
  "page.key": ["page_load", "action", "fetch"],
  "http.method": ["fetch"],
  "http.status_code": ["fetch"],
};
