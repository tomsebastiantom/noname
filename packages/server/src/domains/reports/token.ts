import { createHmac, timingSafeEqual } from "node:crypto";
import { noteSwallowed } from "../../platform/swallowed";

/**
 * Signed report download tokens (RFC-REPORTS-001 §7.3).
 *
 * Ours, not an R2 presigned URL: presign caps at 7 days, cannot be revoked, and cannot use a custom
 * domain. The token only identifies the export; the **row** stays the authority on every download
 * (deleted rows and expired links fail at the service, not at the signature).
 */

export interface ReportTokenPayload {
  orgId: string;
  exportId: string;
  exp: number;
}

export const REPORT_LINK_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function signingSecret(): string {
  return (
    process.env.REPORTS_LINK_SECRET ??
    process.env.AUTH_SECRET ??
    "dev-reports-link-secret-do-not-use-in-production"
  );
}

function sign(encoded: string): string {
  return createHmac("sha256", signingSecret()).update(encoded).digest("base64url");
}

export function signReportToken(
  payload: Omit<ReportTokenPayload, "exp">,
  now = Date.now(),
  ttlMs = REPORT_LINK_TTL_MS,
): { token: string; expiresAt: Date } {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: now + ttlMs })).toString("base64url");
  return { token: `${body}.${sign(body)}`, expiresAt: new Date(now + ttlMs) };
}

export function verifyReportToken(token: string, now = Date.now()): ReportTokenPayload | null {
  const [encoded, signature] = token.split(".");
  if (!encoded || !signature) return null;
  const expected = Buffer.from(sign(encoded));
  const provided = Buffer.from(signature);
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) return null;
  let payload: ReportTokenPayload;
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as ReportTokenPayload;
  } catch (cause) {
    noteSwallowed("reports.token", cause);
    return null;
  }
  if (typeof payload.orgId !== "string" || typeof payload.exportId !== "string") return null;
  if (typeof payload.exp !== "number" || payload.exp < now) return null;
  return payload;
}
