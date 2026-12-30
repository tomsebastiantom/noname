import {
  accessTokenFromRequest,
  canDraft,
  EDGE_ASSERTION_HEADER,
  EDIT_MODE_FORBIDDEN_ERROR,
  isEditModeUrl,
  isPlatformRole,
  isVerticalRole,
  primaryRoleFromKeys,
  roleKeysGrantedInOrg,
} from "@noname/auth";
import { fetchWithTimeout } from "@noname/http";
import { Hono } from "hono";
import { mintEdgeAssertion } from "../assertion";
import { parseToken, unauthenticatedResponse } from "../auth";
import { hmacHeaders } from "../hmac";
import { logLine, requestContextOf } from "../request-context";
import { EDGE_TOKEN_POLICY } from "../token-policy";
import type { EdgeContext, Env } from "../types";
import { classifyUpstreamFailure, upstreamUnavailableResponse } from "../upstream";
import { authFlowUpstreamTimeoutMs } from "./auth-flow-timeout";
import { forwardedCookieHeader } from "./cookie-forward";
import { refusesCrossSitePreviewMutation } from "./preview-exit-guard";
import {
  isCollabWsWithTicket,
  isWebSocketUpgrade,
  proxyWebSocketToOrigin,
} from "./proxy-websocket";
import {
  avatarUploadBodyDecision,
  forwardsCredential,
  isPublicRoute,
  isResolveSlugRoute,
  policyFor,
  prefersOptionalAuth,
} from "./route-manifest";
import { upstreamPathTimeoutMs } from "./upstream-path-budgets";

/** `/api/edge/schema/:siteId` — the schema response is permission-projected and needs the caller's token. */

import { DEFAULT_RETRY_POLICY, retryDelayMs, SINGLE_ATTEMPT_POLICY } from "@noname/retry";
import { resolveProxyOrg } from "./resolve-proxy-org";
import {
  shouldStripBodyOrg,
  stripOrgFromPublicJsonBody,
  stripOrgFromSearch,
} from "./strip-public-org";

/** The opaque browser session UUID the origin reads for span/error correlation (never authorization). */
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Upstream fetch with a small retry for idempotent reads.
 *
 * The dev API is restarted by `tsx watch` on every file save, and a GET that lands in that window fails with a
 * connection reset and surfaces as a 502 in the middle of a page load. Reads are safe to repeat; writes are not — so
 * only GET/HEAD retry, only on a thrown network error, and never on an HTTP response (a 500 from the origin is an
 * answer, not a transport failure).
 */
async function fetchUpstream(
  target: string,
  init: RequestInit,
  method: string,
  timeoutMs?: number,
): Promise<Response> {
  const retryable = method === "GET" || method === "HEAD";
  // Reads use the shared policy with a short base delay: the usual cause is the dev API restarting under a page load (SRV-EX-06).
  const policy = retryable ? { ...DEFAULT_RETRY_POLICY, delayMs: 150 } : SINGLE_ATTEMPT_POLICY;
  let lastError: unknown;
  for (let attempt = 1; attempt <= policy.attempts; attempt += 1) {
    try {
      return await fetchWithTimeout(target, init, timeoutMs);
    } catch (error) {
      lastError = error;
      if (!retryable || attempt === policy.attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs(policy, attempt + 1)));
    }
  }
  throw lastError;
}

function hasStreamTicket(url: URL): boolean {
  if (!url.searchParams.has("stream_ticket")) return false;
  return url.pathname === "/api/flags/stream" || url.pathname === "/api/notifications/stream";
}

function hasCollabTicket(url: URL): boolean {
  return isCollabWsWithTicket(url);
}

/**
 * Routes that accept a caller without a credential.
 *
 * Such a lane still validates a credential that *is* presented. Whether it also forwards that credential is a
 * separate fact, declared as `forwardCredential` in the manifest: the identity-assertion lanes (docs/2026-11-21/
 * RFC-EDGE-IDENTITY-ASSERTION.md) keep the origin's contract to the edge-signed identity and forward nothing, while
 * a capability lane the origin authorizes by the caller's own token must forward it (E-06).
 */
function acceptsAnonymousCaller(method: string, pathname: string): boolean {
  return prefersOptionalAuth(method, pathname);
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

async function resolveJwt(req: Request, env: Env): Promise<EdgeContext | Response> {
  // One parse per request: the old path parsed the token twice (optional probe, then validate).
  const outcome = await parseToken(req, env);
  return outcome.kind === "ok" ? outcome.context : unauthenticatedResponse(req, env, outcome);
}

/**
 * The role keys this request may assert: the platform roles and declared vertical roles the verified
 * token granted **for the acting org** (D-005), never a grant from another organization.
 *
 * Both are facts about the caller taken from the verified payload — never permissions. The origin
 * unions the vertical keys through the vertical manifests it registered
 * (`permissionsForAssertedRoles`), so a vertical surface survives the assertion boundary
 * exactly as it survives the token path: `commerce:operator` in the token becomes
 * `commerce:orders_view` at the origin instead of being dropped here.
 *
 * Service-role keys (`platform_operator`, `eval_reader`) are deliberately never asserted: the origin
 * resolves service grants server-side (D-004), so an asserted service key would be a second authority.
 * One `roles` claim on the wire, because "which role keys does this caller hold here" is one fact.
 */
function rolesForActingOrg(jwt: EdgeContext | null, actingOrgId: string) {
  const granted = roleKeysGrantedInOrg(jwt?.roleGrants ?? [], actingOrgId);
  const platformRoles = granted.filter(isPlatformRole);
  const verticalRoles = granted.filter(isVerticalRole);
  return {
    platformRoles,
    assertedKeys: [...new Set<string>([...platformRoles, ...verticalRoles])],
  };
}

export function createApiProxyRoutes() {
  const routes = new Hono<{ Bindings: Env }>();

  routes.all("/*", async (c) => {
    try {
      const incoming = new URL(c.req.url);
      const pathname = incoming.pathname;
      const optionalAuth = acceptsAnonymousCaller(c.req.method, pathname);
      const search = optionalAuth
        ? stripAccessToken(stripOrgFromSearch(pathname, incoming.search))
        : stripOrgFromSearch(pathname, incoming.search);
      const isPublic = isPublicRoute(c.req.method, pathname);
      // The exit endpoint is public by design (it only clears the caller's own preview cookie); a
      // cross-site POST to it is refused here, where the public origin is known.
      if (refusesCrossSitePreviewMutation(c.req.method, pathname, c.req.header("sec-fetch-site"))) {
        return c.json({ error: "Cross-site preview request refused" }, 403);
      }
      const webSocketUpgrade = isWebSocketUpgrade(c.req.header("upgrade"));
      const streamTicketBypass = hasStreamTicket(incoming);
      const collabTicketBypass = hasCollabTicket(incoming);
      const flagsTicketBypass = streamTicketBypass;
      const publishableKeyBypass = hasPublishableKey(c.req.raw);
      const editMode = isEditModeUrl(incoming);
      const apiOrigin = c.env.API_ORIGIN;
      const target = `${apiOrigin}${pathname}${search}`;

      let jwt: Extract<Awaited<ReturnType<typeof parseToken>>, { kind: "ok" }>["context"] | null =
        null;

      /**
       * `GET /api/tenants/resolve/:slug` is a **public tenant lookup**: the login page calls it before it has any
       * credential, and its whole purpose is to discover the org. Running it through the authenticated branch made
       * the edge try to resolve a JWT that cannot exist yet and fail the request outright (observed: 500, while the
       * proxy's own failure path returns 502 — so the throw was before the fetch).
       */
      const publicLookup = isResolveSlugRoute(pathname);

      if (editMode) {
        const auth = await resolveJwt(c.req.raw, c.env);
        if (auth instanceof Response) return auth;
        jwt = auth;
      } else if (optionalAuth && accessTokenFromRequest(c.req.raw, EDGE_TOKEN_POLICY)) {
        // Public schemas and publishable-key checkout remain anonymous, but a
        // presented credential must validate before its identity is HMAC-signed.
        // SDK ingest is the exception: its batch carries whatever token the tab has,
        // so an expired one falls back to anonymous instead of dropping the events.
        const outcome = await parseToken(c.req.raw, c.env);
        if (outcome.kind !== "ok") {
          if (policyFor(c.req.method, pathname)?.anonymousOnInvalidCredential !== true) {
            return unauthenticatedResponse(c.req.raw, c.env, outcome);
          }
        } else {
          jwt = outcome.context;
        }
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
      const resolution = await resolveProxyOrg(
        c.env,
        pathname,
        host,
        jwt?.orgId,
        c.req.header("x-org-id") ?? undefined,
      );

      if (resolution.kind === "unavailable") {
        // An origin outage is not a missing tenant, and not a 400.
        return new Response(
          JSON.stringify({
            error: "Origin unavailable while resolving tenant",
            code: "origin_unavailable",
          }),
          {
            status: 503,
            headers: {
              // Omitted when retrying cannot help (contract violation): no fake hint for a crawler to obey.
              ...(resolution.retryAfterSeconds === undefined
                ? {}
                : { "Retry-After": String(resolution.retryAfterSeconds) }),
              "Cache-Control": "no-store",
              "Content-Type": "application/json",
            },
          },
        );
      }

      if (resolution.kind === "missing" && !isResolveSlugRoute(pathname)) {
        if (streamTicketBypass || collabTicketBypass || flagsTicketBypass || publishableKeyBypass) {
          return c.json({ error: "Invalid ticket, key, or org id required" }, 401);
        }
        return c.json({ error: "org id required (JWT, URL path, or Host)" }, 400);
      }

      if (resolution.kind === "missing") {
        // resolve-slug path with no org — do not sign an empty org as valid.
        return c.json({ error: "org id required (JWT, URL path, or Host)" }, 404);
      }

      const orgId = resolution.orgId;

      const { platformRoles, assertedKeys } = rolesForActingOrg(jwt, orgId);

      /**
       * A token whose home org is known and differs from the acting org may not act here without a
       * grant in the acting org. Host/path still wins over the token home so shared storefronts and
       * multi-domain flows keep working, but a private (non-public) request on an org the token holds
       * no grant for fails closed here instead of being forwarded with an unfiltered role set. A token
       * with no provable home (some service/agent tokens omit the org claim) is not cross-org by
       * definition: its grants are still filtered to the acting org, and the origin's grant resolver
       * decides whether it is authorized. Public lanes (including optional-auth writes such as
       * checkout) are never refused here: the origin is their authority, and an anonymous caller
       * can already reach them. The role filter and assertion still apply.
       */
      const tokenHomeOrg = jwt?.orgId?.trim() ?? "";
      const crossOrg = Boolean(jwt) && tokenHomeOrg !== "" && tokenHomeOrg !== orgId;
      if (jwt && crossOrg && assertedKeys.length === 0 && !isPublic) {
        return c.json({ error: "Forbidden" }, 403);
      }

      if (editMode && !canDraft(platformRoles)) {
        return c.json({ error: EDIT_MODE_FORBIDDEN_ERROR }, 403);
      }

      const actingRole = jwt ? primaryRoleFromKeys(platformRoles) : "";
      const signed = await hmacHeaders(orgId, jwt?.userId ?? "", actingRole, c.env);

      // Stage 2: a per-request assertion the origin can verify with a public key, so it never needs the
      // caller's token to know who they are. Only the edge may mint it: the forwarded identity is built from
      // `signed` and this value alone, never by copying the inbound request's headers.
      const assertion = await mintEdgeAssertion(c.env, {
        orgId,
        userId: jwt?.userId ?? "",
        roles: assertedKeys,
        sessionId: c.req.header("x-session-id") ?? null,
      });

      if (webSocketUpgrade) {
        const wsIdentity = assertion ? { ...signed, [EDGE_ASSERTION_HEADER]: assertion } : signed;
        return proxyWebSocketToOrigin(target, c.req.raw.headers, wsIdentity);
      }

      const headers = new Headers();
      for (const [key, value] of Object.entries(signed)) {
        headers.set(key, value);
      }
      if (assertion) headers.set(EDGE_ASSERTION_HEADER, assertion);
      /**
       * Only the cookies the origin reads (see `cookie-forward.ts`). The origin owns cookie-backed data
       * features — the preview session — and verifies that token itself; without forwarding it the API
       * never sees `nn_preview`, `previewMode` stays null and the storefront renders live content with no
       * bar. Everything else stays at the edge, which already authenticated via HMAC/assertion.
       */
      const forwardedCookie = forwardedCookieHeader(c.req.header("Cookie"));
      if (forwardedCookie) headers.set("Cookie", forwardedCookie);
      const contentType = c.req.header("Content-Type");
      if (contentType) headers.set("Content-Type", contentType);
      const traceparent = c.req.header("traceparent");
      if (traceparent) headers.set("traceparent", traceparent);
      const tracestate = c.req.header("tracestate");
      if (tracestate) headers.set("tracestate", tracestate);
      const sessionId = c.req.header("x-session-id");
      // Opaque correlation (never authorization): a validated UUID session reaches every origin
      // handler so server spans and the error boundary can attach session.id to the same session
      // the browser trace/SDK already uses. Arbitrary header text is dropped, not forwarded.
      if (sessionId && SESSION_ID_RE.test(sessionId)) {
        headers.set("x-session-id", sessionId);
      }
      // The origin verifies whatever credential it authorizes by (`verifiedTokenPayload` -> JWKS): actor-authenticated
      // capabilities need the caller's own token. That is why the manifest, not this function, decides forwarding
      // (`forwardsCredential`): an assertion-only lane keeps the bearer at the edge because the edge-signed assertion
      // is the origin's identity contract there, while a credential-neutral lane — every capability route, plus the
      // checkout lane that accepts a guest's publishable key *or* the owner's token — forwards what the caller
      // presented, so the origin is the only authority for a signed-in capability call (E-06).
      const forwardsToken = forwardsCredential(c.req.method, pathname);
      if (forwardsToken) {
        const authorization = c.req.header("Authorization");
        if (authorization) {
          headers.set("Authorization", authorization);
        } else {
          const token = accessTokenFromRequest(c.req.raw, EDGE_TOKEN_POLICY);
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
      // MCP: the origin checks the full public origin and needs the transport's protocol version; the proxy
      // rebuilds headers, so all three would otherwise be dropped.
      const protocolVersion = c.req.header("mcp-protocol-version");
      if (protocolVersion) headers.set("mcp-protocol-version", protocolVersion);
      const forwardedHost = c.req.header("x-forwarded-host") ?? c.req.header("host");
      if (forwardedHost) headers.set("x-forwarded-host", forwardedHost);
      headers.set("x-forwarded-proto", new URL(c.req.url).protocol.replace(":", ""));
      /**
       * Client address for anonymous rate limiting (forms submit, etc.).
       *
       * Not trusted as identity — the origin only hashes it into a rate-limit bucket. The value is taken from the
       * platform source header (Cloudflare sets `cf-connecting-ip`; the local dev server sets `x-real-ip`) and written
       * under a name the origin reads, so a client-supplied `x-client-address` is never copied through.
       */
      const clientAddress =
        c.req.header("cf-connecting-ip") ??
        c.req.header("x-real-ip") ??
        c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
      if (clientAddress) headers.set("x-client-address", clientAddress);

      /**
       * The avatar upload's declared length (L60). The origin caps the body stream itself; the edge adds the cheap half:
       * refuse an oversized declared upload before a byte is forwarded, and pass a sane declared length on so the
       * origin's header guard is not dead code on this path.
       */
      const avatarUpload = avatarUploadBodyDecision(
        c.req.method,
        pathname,
        c.req.header("Content-Length"),
      );
      if (avatarUpload.kind === "too_large") {
        return c.json(
          { error: "Avatar images are limited to 5 MB.", code: "AVATAR_TOO_LARGE" },
          413,
        );
      }
      if (avatarUpload.kind === "declared") {
        headers.set("Content-Length", String(avatarUpload.declaredBytes));
      }

      /**
       * Viewer timezone for quiet hours (RFC-COMMS-003). Taken from Cloudflare's request metadata,
       * never from the client — the same rule as x-client-address. It is a scheduling hint, not
       * identity, and the origin validates it against the IANA list before storing it.
       */
      const timezone = (c.req.raw as { cf?: { timezone?: string } }).cf?.timezone;
      if (timezone) headers.set("x-timezone", timezone);

      const init: RequestInit = {
        method: c.req.method,
        headers,
        // A redirect from the API belongs to the **browser**, not to the proxy. Without this, `fetch`
        // follows a 302 on the API origin (e.g. `/api/preview/enter` → `/`) and the caller receives the
        // API's page-level 404 instead of the redirect that sets a cookie.
        redirect: "manual",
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

      const policy = policyFor(c.req.method, pathname);
      // Auth flows wait on the IdP; agent apply/publish (D-028) and synchronous LLM provider probes
      // (D-044) each have their own bounded path budget. Everything else keeps the generic default;
      // the async LLM refresh POST is deliberately generic.
      const timeoutMs = policy?.authFlow
        ? authFlowUpstreamTimeoutMs(c.env)
        : upstreamPathTimeoutMs(c.req.method, pathname, c.env);
      const response = await fetchUpstream(target, init, c.req.method, timeoutMs);
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    } catch (error) {
      // An unreachable or misbehaving origin must degrade into a gateway error.
      // An escaped throw here previously killed the `wrangler dev` worker process.
      logLine(requestContextOf(c), {
        level: "error",
        message: "upstream request failed",
        error: error instanceof Error ? error.message : String(error),
      });
      // One strategy for every route: 503 with a Retry-After, never a bare 502 with no recovery hint.
      return upstreamUnavailableResponse(classifyUpstreamFailure(error), "Upstream unavailable");
    }
  });

  return routes;
}
