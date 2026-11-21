import {
  accessTokenFromRequest,
  canDraft,
  EDIT_MODE_FORBIDDEN_ERROR,
  fetchWithTimeout,
  isEditModeUrl,
} from "@noname/auth";
import { Hono } from "hono";
import { tryParseJwt, validateJwt } from "../auth";
import { hmacHeaders } from "../hmac";
import type { Env } from "../types";
import {
  isCollabWsWithTicket,
  isWebSocketUpgrade,
  proxyWebSocketToOrigin,
} from "./proxy-websocket";
import { routeIsPublic } from "./public-routes";

/** `/api/edge/schema/:siteId` — the schema response is permission-projected and needs the caller's token. */
const EDGE_SCHEMA_PATH = /^\/api\/edge\/schema\/[^/]+$/;

import { resolveProxyOrgId } from "./resolve-proxy-org";
import {
  shouldStripBodyOrg,
  stripOrgFromPublicJsonBody,
  stripOrgFromSearch,
} from "./strip-public-org";

function isResolveSlugPath(pathname: string): boolean {
  return /^\/api\/tenants\/resolve\/[^/]+$/.test(pathname);
}

function hasStreamTicket(url: URL): boolean {
  if (!url.searchParams.has("stream_ticket")) return false;
  return url.pathname === "/api/flags/stream" || url.pathname === "/api/notifications/stream";
}

function hasCollabTicket(url: URL): boolean {
  return isCollabWsWithTicket(url);
}

/**
 * Identity contract for a proxied route. Three distinct modes were previously collapsed into one boolean
 * (`optionalAuth` plus an inline regex exception), which is how the schema route ended up forwarding a token
 * while being classified as "optional auth" — two different promises in one variable.
 *
 * - `optional-forwarded` — a credential may be absent; when present the origin **must** see it. The schema
 *   response is projected from the caller's verified permissions (docs/2026-11-16/PERMISSION-PROJECTION-RFC.md),
 *   and the edge's HMAC identity carries only the primary role, so the origin re-verifies the token itself.
 *   Same origin the token was always destined for: the browser sent it to the edge, the edge forwards it to
 *   the API — no third party sees it.
 * - `optional-hmac` — a credential may be absent; when present the edge verifies it and signs the identity,
 *   but the token is **never** forwarded. This is the checkout lane: the origin must treat the call as
 *   anonymous-or-attributed by HMAC only, and forwarding would silently make an anonymous checkout user-scoped.
 * - `required` — the edge authenticates, then forwards the credential unchanged.
 */
type ProxyIdentity = "optional-forwarded" | "optional-hmac" | "required";

function proxyIdentity(method: string, pathname: string): ProxyIdentity {
  if (method === "GET" && EDGE_SCHEMA_PATH.test(pathname)) return "optional-forwarded";
  if (method === "POST" && pathname.toLowerCase() === "/api/capabilities/commerce.checkout") {
    return "optional-hmac";
  }
  return "required";
}

function forwardsSessionId(method: string, pathname: string): boolean {
  return (
    (method === "GET" && /^\/api\/edge\/schema\/[^/]+$/.test(pathname)) ||
    (method === "POST" && pathname === "/api/edge/experience/rendered")
  );
}

function stripAccessToken(search: string): string {
  if (!search) return search;
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  params.delete("access_token");
  const next = params.toString();
  return next ? `?${next}` : "";
}

/**
 * General anonymous lane: any request bearing a publishable key skips the
 * edge JWT requirement — no per-domain path config, ever again. The server
 * verifies key↔org binding per call (`requirePublicActor`); garbage keys
 * get a server 401. Replaces the removed cart-specific public patterns.
 */
function hasPublishableKey(req: Request): boolean {
  return Boolean(req.headers.get("x-publishable-key")?.trim());
}

async function resolveJwt(
  req: Request,
  env: Env,
): Promise<Awaited<ReturnType<typeof tryParseJwt>> | Response> {
  const existing = await tryParseJwt(req, env);
  if (existing) return existing;
  return validateJwt(req, env);
}

export function createApiProxyRoutes() {
  const routes = new Hono<{ Bindings: Env }>();

  routes.all("/*", async (c) => {
    try {
      const incoming = new URL(c.req.url);
      const pathname = incoming.pathname;
      const identity = proxyIdentity(c.req.method, pathname);
      const optionalAuth = identity !== "required";
      const search = optionalAuth
        ? stripAccessToken(stripOrgFromSearch(pathname, incoming.search))
        : stripOrgFromSearch(pathname, incoming.search);
      const isPublic = routeIsPublic(c.req.method, pathname);
      const webSocketUpgrade = isWebSocketUpgrade(c.req.header("upgrade"));
      const streamTicketBypass = hasStreamTicket(incoming);
      const collabTicketBypass = hasCollabTicket(incoming);
      const flagsTicketBypass = streamTicketBypass;
      const publishableKeyBypass = hasPublishableKey(c.req.raw);
      const editMode = isEditModeUrl(incoming);
      const apiOrigin = c.env.API_ORIGIN;
      const target = `${apiOrigin}${pathname}${search}`;

      let jwt: Awaited<ReturnType<typeof tryParseJwt>> = null;

      /**
       * `GET /api/tenants/resolve/:slug` is a **public tenant lookup**: the login page calls it before it has any
       * credential, and its whole purpose is to discover the org. Running it through the authenticated branch made
       * the edge try to resolve a JWT that cannot exist yet and fail the request outright (observed: 500, while the
       * proxy's own failure path returns 502 — so the throw was before the fetch).
       */
      const publicLookup = isResolveSlugPath(pathname);

      if (editMode) {
        const auth = await resolveJwt(c.req.raw, c.env);
        if (auth instanceof Response) return auth;
        jwt = auth;
        if (!jwt || !canDraft(jwt.roles ?? [])) {
          return c.json({ error: EDIT_MODE_FORBIDDEN_ERROR }, 403);
        }
      } else if (optionalAuth && accessTokenFromRequest(c.req.raw)) {
        // Public schemas and publishable-key checkout remain anonymous, but a
        // presented credential must validate before its identity is HMAC-signed.
        const auth = await tryParseJwt(c.req.raw, c.env);
        if (!auth) return c.json({ error: "Unauthorized — invalid optional credential" }, 401);
        jwt = auth;
      } else if (
        !publicLookup &&
        !isPublic &&
        !streamTicketBypass &&
        !collabTicketBypass &&
        !flagsTicketBypass &&
        !publishableKeyBypass
      ) {
        const auth = await resolveJwt(c.req.raw, c.env);
        if (auth instanceof Response) return auth;
        jwt = auth;
      }

      const host = c.req.header("x-forwarded-host") ?? c.req.header("host") ?? "";
      const orgId = await resolveProxyOrgId(
        c.env,
        pathname,
        host,
        jwt?.orgId,
        c.req.header("x-org-id") ?? undefined,
      );

      if (!orgId && !isResolveSlugPath(pathname)) {
        if (streamTicketBypass || collabTicketBypass || flagsTicketBypass || publishableKeyBypass) {
          return c.json({ error: "Invalid ticket, key, or org id required" }, 401);
        }
        return c.json({ error: "org id required (JWT, URL path, or Host)" }, 400);
      }

      if (!orgId) {
        // resolve-slug path with no org — preserve null, do not sign empty org as valid
        return c.json({ error: "org id required (JWT, URL path, or Host)" }, 400);
      }

      const signed = await hmacHeaders(orgId, jwt?.userId ?? "", jwt?.role ?? "", c.env);

      if (webSocketUpgrade) {
        return proxyWebSocketToOrigin(target, c.req.raw.headers, signed);
      }

      const headers = new Headers();
      for (const [key, value] of Object.entries(signed)) {
        headers.set(key, value);
      }
      const contentType = c.req.header("Content-Type");
      if (contentType) headers.set("Content-Type", contentType);
      const traceparent = c.req.header("traceparent");
      if (traceparent) headers.set("traceparent", traceparent);
      const tracestate = c.req.header("tracestate");
      if (tracestate) headers.set("tracestate", tracestate);
      const sessionId = c.req.header("x-session-id");
      if (sessionId && forwardsSessionId(c.req.method, pathname)) {
        headers.set("x-session-id", sessionId);
      }
      // The origin verifies whatever credential it uses (`verifiedTokenPayload` -> JWKS), and actor-authenticated
      // capabilities (every commerce.orders.* call) need the caller's own token, so it is forwarded on public
      // routes too. Only the HMAC-only lane skips it: there the edge-signed identity pair is the entire contract.
      const forwardsToken = identity !== "optional-hmac";
      if (forwardsToken) {
        const authorization = c.req.header("Authorization");
        if (authorization) {
          headers.set("Authorization", authorization);
        } else {
          const token = accessTokenFromRequest(c.req.raw);
          if (token) headers.set("Authorization", `Bearer ${token}`);
        }
      }
      const publishableKey = c.req.header("x-publishable-key");
      if (publishableKey) {
        headers.set("x-publishable-key", publishableKey);
      }
      const webhookSignature = c.req.header("x-webhook-signature");
      if (webhookSignature) headers.set("x-webhook-signature", webhookSignature);
      const stripeSignature = c.req.header("stripe-signature");
      if (stripeSignature) headers.set("stripe-signature", stripeSignature);
      const nangoSignature = c.req.header("x-nango-hmac-sha256");
      if (nangoSignature) headers.set("x-nango-hmac-sha256", nangoSignature);
      const idempotencyKey = c.req.header("idempotency-key");
      if (idempotencyKey) headers.set("idempotency-key", idempotencyKey);

      const init: RequestInit = {
        method: c.req.method,
        headers,
      };
      if (c.req.method !== "GET" && c.req.method !== "HEAD") {
        const stripOrg = shouldStripBodyOrg(pathname, c.req.method);
        const contentType = c.req.header("Content-Type") ?? "";
        const gzipReplay =
          pathname === "/api/analytics/replay" && contentType.includes("application/gzip");
        if (stripOrg && !gzipReplay) {
          let body = await c.req.raw.clone().text();
          body = stripOrgFromPublicJsonBody(pathname, body);
          init.body = body;
        } else {
          init.body = c.req.raw.body;
        }
      }

      const response = await fetchWithTimeout(target, init);
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    } catch (error) {
      // An unreachable or misbehaving origin must degrade into a gateway error.
      // An escaped throw here previously killed the `wrangler dev` worker process.
      console.error("[proxy] upstream request failed", error);
      return c.json({ error: "Upstream unavailable" }, 502);
    }
  });

  return routes;
}
