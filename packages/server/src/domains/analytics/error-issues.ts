import { createHash } from "node:crypto";

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi;
const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const LONG_HEX = /[0-9a-f]{16,}/gi;
const NUMBER = /\d+(?:\.\d+)?/g;
const STACK_LOCATION = /:\d+(?::\d+)?\)?$/;

function textField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function metaRecord(meta: Record<string, unknown> | undefined): Record<string, unknown> {
  return meta ?? {};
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
      .map((segment) => {
        if (!segment) return segment;
        if (/^\d+$/.test(segment) || /^[0-9a-f]{8,}$/i.test(segment)) return ":id";
        return segment;
      })
      .join("/")
      .slice(0, 200);
  } catch {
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
  } catch {
    return null;
  }
}

export function normalizeErrorMessage(message: unknown): string {
  const firstLine = textField(message).split(/\r?\n/)[0]?.trim() ?? "";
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
  const lines = textField(stack).split(/\r?\n/);
  const frame =
    lines.find((line) => /^\s*at\s/.test(line)) ?? lines.find((line) => line.length > 0) ?? "";
  return frame.trim().replace(STACK_LOCATION, "").replace(NUMBER, "<n>").slice(0, 240);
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
  const type = textField(record.type) || "error";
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
  if (!record.message && !record.stack && !record.url) return record;
  const identity = frontendErrorIdentity(record);
  const url = sanitizeErrorUrl(record.url);
  return {
    ...record,
    ...(url ? { url } : { url: null }),
    issueFingerprint: identity.issueFingerprint,
    errorRoute: identity.route,
  };
}

/** Display title: message, or a route-aware fallback. Never includes a URL query string. */
export function errorIssueTitle(meta: Record<string, unknown> | undefined): string {
  const record = metaRecord(meta);
  const message = textField(record.message);
  if (message) return message.slice(0, 160);
  const route = textField(record.errorRoute);
  return route ? `Error on ${route}` : "Unknown error";
}
