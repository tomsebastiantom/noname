import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Preview session token (RFC-REVIEW-LINK-OPTIONS / PREVIEW-IMPLEMENTATION-PLAN P1–P2).
 *
 * A signed, short-lived credential that switches one browser into the `preview` environment: it names
 * the org (and optionally the snapshot) but grants nothing on its own — the route that mints it already
 * required an editor permission, and every read still goes through the tenant boundary.
 */

export interface PreviewSessionPayload {
  orgId: string;
  snapshotId: string | null;
  exp: number;
}

export const PREVIEW_SESSION_TTL_MS = 60 * 60 * 1000;
export const PREVIEW_COOKIE = "nn_preview";

function secret(): string {
  return (
    process.env.PREVIEW_SESSION_SECRET ??
    process.env.AUTH_SECRET ??
    "dev-preview-session-secret-do-not-use-in-production"
  );
}

function sign(encoded: string): string {
  return createHmac("sha256", secret()).update(encoded).digest("base64url");
}

export function signPreviewSession(
  payload: { orgId: string; snapshotId?: string | null },
  now = Date.now(),
  ttlMs = PREVIEW_SESSION_TTL_MS,
): { token: string; expiresAt: Date } {
  const body = Buffer.from(
    JSON.stringify({
      orgId: payload.orgId,
      snapshotId: payload.snapshotId ?? null,
      exp: now + ttlMs,
    }),
  ).toString("base64url");
  return { token: `${body}.${sign(body)}`, expiresAt: new Date(now + ttlMs) };
}

export function verifyPreviewSession(
  token: string,
  now = Date.now(),
): PreviewSessionPayload | null {
  const [encoded, signature] = token.split(".");
  if (!encoded || !signature) return null;
  const expected = Buffer.from(sign(encoded));
  const provided = Buffer.from(signature);
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) return null;
  let payload: PreviewSessionPayload;
  try {
    payload = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as PreviewSessionPayload;
  } catch {
    return null;
  }
  if (typeof payload.orgId !== "string") return null;
  if (payload.snapshotId !== null && typeof payload.snapshotId !== "string") return null;
  if (typeof payload.exp !== "number" || payload.exp < now) return null;
  return payload;
}
