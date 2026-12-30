import { createHash } from "node:crypto";
import { noteSwallowed } from "../../platform/swallowed";

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi;
const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const LONG_HEX = /[0-9a-f]{16,}/gi;
const NUMBER = /\d+(?:\.\d+)?/g;
const STACK_LOCATION = /:\d+(?::\d+)?(\s*\)?)$/;
const ABSOLUTE_URL = /\bhttps?:\/\/[^\s"'`<>]+/gi;
const RELATIVE_QUERY = /(\/[^\s"'`<>?#]*)\?[^\s"'`<>]*/g;
const RELATIVE_HASH = /(\/[^\s"'`<>?#]*)#[^\s"'`<>]*/g;
const JWT = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SENSITIVE_KEY =
  /^(?:access[_-]?token|refresh[_-]?token|id[_-]?token|token|api[_-]?key|password|passwd|secret|authorization|cookie|set[_-]?cookie)$/i;
const SENSITIVE_ASSIGNMENT =
  /["']?\b(access[_-]?token|refresh[_-]?token|id[_-]?token|token|api[_-]?key|password|passwd|secret|authorization|cookie|set[_-]?cookie)\b["']?(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&}]+)/gi;
const FRAMEWORK_FRAME =
  /node_modules|\/vendor(?:[.-]|\.js)|vendor-|polyfills?|react-dom|scheduler|webpack|browser-sdk|noname\.js|chrome-extension:|moz-extension:|safari-extension:|^\s*at\s+(?:Array\.|Object\.|Promise\.)/i;

function textField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function metaRecord(meta: Record<string, unknown> | undefined): Record<string, unknown> {
  return meta ?? {};
}

function dynamicRouteSegment(segment: string): boolean {
  if (/^\d+$/.test(segment)) return true;
  if (UUID_SEGMENT.test(segment) || /^[0-9a-f]{8,}$/i.test(segment)) return true;
  if (/^[0-9A-HJKMNP-TV-Z]{26}$/i.test(segment)) return true;
  // Opaque tokens normally mix letter case, digits and have no separators; versioned static routes
  // such as "checkout-v2" or "onboarding-step-3" must stay distinct.
  if (/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)[A-Za-z0-9_-]{12,}$/.test(segment)) return true;
  return /^(?=.*[a-z])(?=.*\d)[a-z0-9]{12,}$/.test(segment);
}

/**
 * Route names are issue identity, so volatile segments must not split one error into many issues.
 * Query strings are deliberately discarded: they are not route identity and may carry credentials.
 */
export function errorRouteFromUrl(raw: unknown): string | null {
  const value = textField(raw);
  if (!value) return null;
  try {
    const pathname = new URL(value, "http://error.invalid").pathname || "/";
    return pathname
      .split("/")
      .map((segment) => (!segment ? segment : dynamicRouteSegment(segment) ? ":id" : segment))
      .join("/")
      .slice(0, 200);
  } catch (error) {
    noteSwallowed("analytics.error-issues#error-route", error);
    return null;
  }
}

/** A URL safe to retain and show: origin/path only, never userinfo, query or fragment. */
export function sanitizeErrorUrl(raw: unknown): string | null {
  const value = textField(raw);
  if (!value) return null;
  try {
    const parsed = new URL(value, "http://error.invalid");
    // Relative errors must stay paths; an absolute URL may keep its host for operator diagnosis.
    return value.startsWith("/") ? parsed.pathname : `${parsed.origin}${parsed.pathname}`;
  } catch (error) {
    noteSwallowed("analytics.error-issues#sanitize-url", error);
    return null;
  }
}

/**
 * Scrub credentials/PII from free-form error evidence without destroying debugging value.
 * URLs lose query/fragment/userinfo; tokens, email addresses and sensitive key=value pairs are masked.
 */
export function sanitizeErrorText(raw: unknown, maxLength = 8000): string {
  const value = textField(raw);
  if (!value) return "";
  return value
    .replace(ABSOLUTE_URL, (match) => sanitizeErrorUrl(match) ?? match)
    .replace(RELATIVE_QUERY, "$1")
    .replace(RELATIVE_HASH, "$1")
    .replace(JWT, "<token>")
    .replace(BEARER, "Bearer <token>")
    .replace(SENSITIVE_ASSIGNMENT, "$1$2<redacted>")
    .replace(EMAIL, "<email>")
    .slice(0, maxLength);
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return sanitizeErrorText(value);
  if (value === null || typeof value !== "object") return value;
  if (depth >= 4) return "[truncated]";
  if (Array.isArray(value)) {
    return value.slice(0, 100).map((item) => sanitizeValue(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value).slice(0, 100)) {
    out[key] = SENSITIVE_KEY.test(key) ? "<redacted>" : sanitizeValue(item, depth + 1);
  }
  return out;
}

function sanitizeRecord(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    out[key] = SENSITIVE_KEY.test(key) ? "<redacted>" : sanitizeValue(value);
  }
  return out;
}

export function normalizeErrorMessage(message: unknown): string {
  const firstLine = sanitizeErrorText(message, 1000).split(/\r?\n/)[0]?.trim() ?? "";
  return firstLine
    .replace(UUID, "<uuid>")
    .replace(EMAIL, "<email>")
    .replace(LONG_HEX, "<hex>")
    .replace(NUMBER, "<n>")
    .replace(/\s+/g, " ")
    .slice(0, 500);
}

/** Top application frame only; line/column numbers are not part of the issue identity. */
export function topErrorFrame(stack: unknown): string {
  const lines = sanitizeErrorText(stack, 8000).split(/\r?\n/);
  const atLines = lines.filter((line) => /^\s*at\s/.test(line));
  const frame =
    atLines.find((line) => !FRAMEWORK_FRAME.test(line)) ??
    atLines[0] ??
    lines.find((line) => line.length > 0) ??
    "";
  return frame.trim().replace(STACK_LOCATION, "$1").replace(NUMBER, "<n>").slice(0, 240);
}

export type FrontendErrorIdentity = {
  type: string;
  route: string | null;
  normalizedMessage: string;
  topFrame: string;
  issueFingerprint: string;
};

export function frontendErrorIdentity(
  meta: Record<string, unknown> | undefined,
): FrontendErrorIdentity {
  const record = metaRecord(meta);
  const type = sanitizeErrorText(record.type, 64) || "error";
  const route = errorRouteFromUrl(record.url);
  const normalizedMessage = normalizeErrorMessage(record.message) || "(no message)";
  const topFrame = topErrorFrame(record.stack);
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([type, route, normalizedMessage, topFrame]))
    .digest("hex");
  return {
    type,
    route,
    normalizedMessage,
    topFrame,
    issueFingerprint: fingerprint,
  };
}

/** Server-owned issue identity stamped on a frontend error report before storage. */
export function enrichFrontendErrorMeta(
  meta: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const record = metaRecord(meta);
  // Sanitize the whole report (message, stack, breadcrumbs, tags and any nested data) first, then
  // recompute identity from the sanitized values. This always overwrites client-supplied identity
  // fields, including when the display fields are empty.
  const sanitized = sanitizeRecord(record);
  sanitized.message = sanitizeErrorText(record.message, 1000);
  sanitized.stack = sanitizeErrorText(record.stack, 8000);
  const url = sanitizeErrorUrl(record.url);
  sanitized.url = url;
  const identity = frontendErrorIdentity({ ...sanitized, url });
  return {
    ...sanitized,
    type: identity.type,
    issueFingerprint: identity.issueFingerprint,
    errorRoute: identity.route,
  };
}

/** Display title: sanitized message, or a route-aware fallback. Never includes a URL query string. */
export function errorIssueTitle(meta: Record<string, unknown> | undefined): string {
  const record = metaRecord(meta);
  const message = sanitizeErrorText(record.message, 500).split(/\r?\n/)[0]?.trim() ?? "";
  if (message) return message.slice(0, 160);
  const route = sanitizeErrorText(record.errorRoute, 200);
  return route ? `Error on ${route}` : "Unknown error";
}
