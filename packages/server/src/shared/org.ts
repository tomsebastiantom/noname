import { createHmac, timingSafeEqual } from "node:crypto";
import type { EdgeAssertionClaims } from "@noname/auth";
import type { Context, MiddlewareHandler } from "hono";
import {
  ASSERTED_IDENTITY_KEY,
  EDGE_ASSERTION_HEADER,
  edgeAssertionConfigFromEnv,
  verifyAssertionHeader,
} from "../domains/auth/edge-assertion";

export const ORG_ID_KEY = "orgId";
export const USER_ID_KEY = "userId";
export const ROLE_KEY = "role";

const NANGO_WEBHOOK_PATHS = new Set([
  "/api/integrations/nango/incoming",
  "/api/integrations/nango/webhook",
]);

declare module "hono" {
  interface ContextVariableMap {
    orgId: string;
    userId: string;
    role: string;
    assertedIdentity?: EdgeAssertionClaims;
  }
}

const secret = process.env.WORKER_SERVER_SECRET || "";

function workerSecret(): string {
  return process.env.WORKER_SERVER_SECRET || secret;
}

function verifyHmac(orgId: string, userId: string, role: string, providedHmac: string): boolean {
  const configuredSecret = workerSecret();
  if (!configuredSecret) return false;
  const payload = `${orgId}:${userId}:${role}`;
  const expected = createHmac("sha256", configuredSecret).update(payload).digest("base64");
  try {
    return timingSafeEqual(Buffer.from(expected), Buffer.from(providedHmac));
  } catch {
    return false;
  }
}

export const orgMiddleware: MiddlewareHandler = async (c, next) => {
  // These public service callbacks validate Nango's own HMAC in their route handlers.
  //
  // `/ready` and `/metrics` bypass this for the same reason `/health` does: an orchestrator's
  // readiness probe and a metrics scraper run inside the network and cannot produce the edge's HMAC,
  // so requiring it would leave a replica permanently reported unready. Both are read-only and expose
  // only operational state; the edge does not route them, so they are not publicly reachable.
  if (
    c.req.path === "/health" ||
    c.req.path === "/ready" ||
    c.req.path === "/metrics" ||
    (c.req.method === "POST" && NANGO_WEBHOOK_PATHS.has(c.req.path))
  ) {
    await next();
    return;
  }

  const orgId = c.req.header("x-org-id") || "";
  const userId = c.req.header("x-user-id") || "";
  const role = c.req.header("x-role") || "";
  const hmac = c.req.header("x-auth-hmac") || "";
  const configuredSecret = workerSecret();

  if (hmac) {
    if (!verifyHmac(orgId, userId, role, hmac)) {
      return c.json({ error: "Invalid auth signature" }, 401);
    }
  } else if (configuredSecret) {
    return c.json({ error: "Request must come through edge worker" }, 401);
  } else if (process.env.NODE_ENV === "production") {
    // Fail closed: without the shared secret, `x-org-id` / `x-user-id` / `x-role` are unauthenticated
    // caller input, so a production deployment must never trust them. Local dev and tests keep working.
    return c.json({ error: "WORKER_SERVER_SECRET is not configured" }, 503);
  }

  /**
   * Stage 2 identity assertion (docs/2026-11-21/RFC-EDGE-IDENTITY-ASSERTION.md).
   *
   * Present → it must verify, and it must agree with the org the request claims. Absent → the HMAC identity above
   * is the whole contract, which is what a rolling deploy and local dev rely on. A present-but-invalid assertion
   * is never downgraded to the HMAC path: that would be a downgrade attack, not a fallback.
   */
  const assertion = c.req.header(EDGE_ASSERTION_HEADER);
  if (assertion) {
    const config = edgeAssertionConfigFromEnv();
    if (!config) {
      return c.json({ error: "Identity assertion is not configured" }, 401);
    }
    const verified = await verifyAssertionHeader(assertion, config);
    if (!verified.ok) {
      return c.json({ error: "Invalid identity assertion", reason: verified.reason }, 401);
    }
    if (verified.claims.org && orgId && verified.claims.org !== orgId) {
      return c.json({ error: "Identity assertion is for a different organization" }, 401);
    }
    c.set(ASSERTED_IDENTITY_KEY, verified.claims);
  }

  c.set(ORG_ID_KEY, orgId);
  c.set(USER_ID_KEY, userId);
  c.set(ROLE_KEY, role);
  await next();
};

export function getOrgId(c: Context): string {
  return c.get(ORG_ID_KEY);
}

/** Prefer authenticated/proxied header; fall back to URL param (subdomain routing). */
export function resolveOrgId(c: Context, paramOrgId: string): string {
  return getOrgId(c) || paramOrgId;
}

export function getUserId(c: Context): string {
  return c.get(USER_ID_KEY);
}

export function getRole(c: Context): string {
  return c.get(ROLE_KEY);
}

/** Org from edge-signed x-org-id only — never from body or query. */
export function requireHeaderOrgId(c: Context): string | Response {
  const orgId = getOrgId(c);
  if (!orgId) {
    return c.json({ error: "org id required" }, 400);
  }
  return orgId;
}
