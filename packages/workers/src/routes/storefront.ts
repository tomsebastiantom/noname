import { type EdgeSchemaResponse, edgeSchemaResponseSchema } from "@noname/contracts";
import { fetchWithTimeout } from "@noname/http";
import { storeSlugFromHost } from "@noname/shared";
import { Hono } from "hono";
import { readCachedData, readEnvelopeData } from "../boundary";
import { botSchemaCacheKey, getCached, setCache } from "../cache";
import { storefrontCsp } from "../csp";
import { hmacHeaders } from "../hmac";
import { logLine, type RequestContext, requestContextOf } from "../request-context";
import { resolveSite } from "../resolve-slug";
import type { Env } from "../types";
import {
  classifyUpstreamFailure,
  contractViolation,
  type UpstreamFailure,
  upstreamUnavailableResponse,
} from "../upstream";
import { extractSeoFromLayout, isBotUserAgent, renderBotHtml, renderBotStream } from "./bot-ssr";
import { findRedirect, redirectResponse } from "./redirects";

const INDEX_HTML_KEY = "_assets/index.html";
const SCHEMA_TIMEOUT_MS = 4_000;
const BOT_SCHEMA_CACHE_TTL = 300;

/**
 * Namespaces that are not tenant public storefront content and therefore stay reachable while a
 * tenant is not publicly ready: authentication, signup (platform surface), the account pages and
 * the platform admin shell. `/api` and `/_assets` are handled before this point.
 *
 * Public form pages (`/f/...`) are deliberately **not** exempt: per D14 they are public site
 * content, so a not-ready tenant answers a real 404 for them like any other public path (the edge's
 * `form_page` template is gated the same way).
 */
const READINESS_EXEMPT_PREFIXES = ["/login", "/signup", "/auth", "/admin", "/account"] as const;

function isReadinessExemptPath(pathname: string): boolean {
  return READINESS_EXEMPT_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

type StorefrontSchema =
  | { kind: "ok"; payload: EdgeSchemaResponse }
  | { kind: "missing" }
  | { kind: "unavailable"; failure: UpstreamFailure };

async function fetchStorefrontSchema(
  context: RequestContext,
  env: Env,
  siteId: string,
  pathname: string,
): Promise<StorefrontSchema> {
  // Readiness note: this bot schema cache has a bounded `BOT_SCHEMA_CACHE_TTL` (5 min). A completed
  // schema is cached only after the origin's edge gate let it through; a 404 is never cached, so a
  // tenant that becomes ready is served on the next bot request. A tenant that turns not-ready can
  // have a cached schema served for at most that TTL; the human path re-checks readiness per request
  // (and a positive slug resolution is also bounded by `SLUG_CACHE_TTL`).
  // Hashed, normalized key: no request text in the key space (WRK-03).
  const cacheKey = await botSchemaCacheKey(siteId, pathname);
  try {
    // A cache entry written by an older deploy is validated like any other input; invalid means "miss", not "trust".
    const cached = readCachedData(
      edgeSchemaResponseSchema,
      await getCached<unknown>(env, cacheKey),
    );
    if (cached !== null) return { kind: "ok", payload: cached };
  } catch {
    // cache miss — fetch origin
  }

  const resolution = await resolveSite(env, siteId);
  if (resolution.kind === "unavailable") return resolution;
  if (resolution.kind === "missing") return { kind: "missing" };
  const orgId = resolution.orgId;

  // Bot HTML is intentionally anonymous and shared-cache-safe. Only resolve the published default.
  const signed = await hmacHeaders(orgId, "", "", env);
  const qs = new URLSearchParams({ url: pathname });
  try {
    const res = await fetchWithTimeout(
      `${env.API_ORIGIN}/api/edge/schema/${encodeURIComponent(siteId)}?${qs}`,
      { headers: signed },
      SCHEMA_TIMEOUT_MS,
    );
    if (!res.ok) {
      if (res.status === 404) return { kind: "missing" };
      logLine(context, {
        level: "warn",
        message: "bot schema upstream failure",
        error: String(res.status),
      });
      return {
        kind: "unavailable",
        failure: {
          code: "origin_unavailable",
          retryAfterSeconds: 15,
          detail: `HTTP ${res.status}`,
        },
      };
    }

    const read = readEnvelopeData(edgeSchemaResponseSchema, await res.json());
    if (read.kind === "missing") return { kind: "missing" };
    if (read.kind === "invalid") {
      logLine(context, {
        level: "warn",
        message: "bot schema contract violation",
        error: read.detail,
      });
      return { kind: "unavailable", failure: contractViolation(read.detail) };
    }
    const data = read.data;
    // Fire and forget: the bot page should not wait for a KV write.
    void setCache(env, cacheKey, data, BOT_SCHEMA_CACHE_TTL);
    return { kind: "ok", payload: data };
  } catch (err) {
    logLine(context, {
      level: "warn",
      message: "bot schema fetch timeout/fail",
      error: err instanceof Error ? err.message : String(err),
    });
    return { kind: "unavailable", failure: classifyUpstreamFailure(err) };
  }
}

async function serveIndexHtml(env: Env, pathname: string): Promise<Response | null> {
  const object = await env.R2.get(INDEX_HTML_KEY);
  if (!object) return null;

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "public, max-age=60");
  // A published form page may be embedded on the tenant's own site; everything else (admin, login) stays unframeable.
  const isFormPage = pathname === "/f" || pathname.startsWith("/f/");
  headers.set(
    "Content-Security-Policy",
    storefrontCsp({
      issuer: env.ZITADEL_ISSUER,
      ...(isFormPage ? { frameAncestors: ["'self'"] } : {}),
    }),
  );

  return new Response(object.body, { headers });
}

export function createStorefrontRoutes() {
  const routes = new Hono<{ Bindings: Env }>();

  routes.get("*", async (c) => {
    const url = new URL(c.req.url);
    const pathname = url.pathname;

    // The embed script is served from the site origin (RFC-FORM-003 §5.1) so a tenant pastes one same-origin tag.
    if (pathname === "/embed.js") {
      const object = await c.env.R2.get("_assets/embed.js");
      if (!object) return c.notFound();
      return new Response(object.body, {
        headers: {
          "Content-Type": "text/javascript; charset=utf-8",
          "Cache-Control": "public, max-age=300",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    if (
      pathname.startsWith("/_assets/") ||
      pathname.startsWith("/api/") ||
      pathname === "/health"
    ) {
      return c.notFound();
    }

    if (pathname === "/favicon.ico" || pathname === "/robots.txt") {
      c.header("Cache-Control", "public, max-age=86400");
      return c.notFound();
    }

    const host = c.req.header("x-forwarded-host") ?? c.req.header("host") ?? "";
    const siteId = storeSlugFromHost(host);
    if (!siteId) {
      return c.text(
        "Use {slug}.localhost — e.g. yogastore.localhost (deploy client bundle to R2)",
        404,
      );
    }

    const userAgent = c.req.header("User-Agent");

    // Public HTML readiness gate: a tenant that is not ready (or has no explicit site default) answers
    // a real 404 for humans and crawlers instead of serving the SPA shell. The exempt namespaces stay
    // reachable so login, admin, account and the form embed keep working. `resolveSite` never caches
    // a non-servable answer, so a tenant that becomes ready is served on the next request.
    if (!isReadinessExemptPath(pathname)) {
      const resolution = await resolveSite(c.env, siteId);
      if (resolution.kind === "unavailable") {
        return upstreamUnavailableResponse(
          resolution.failure,
          "Storefront temporarily unavailable",
        );
      }
      if (resolution.kind === "missing" || !resolution.servable) {
        return c.text("No storefront at this address", 404);
      }
    }

    // F4 D7: a published redirect answers before the storefront/schema fallback, so an old path never resolves to a
    // page that happens to share it. Bot and human both get the 301/308 — a crawler is exactly who needs it — and a
    // failed lookup returns null here, which keeps today's behaviour rather than turning a stale map into a 5xx.
    const redirect = await findRedirect(c.env, siteId, pathname, requestContextOf(c));
    if (redirect) return redirectResponse(redirect);

    if (isBotUserAgent(userAgent)) {
      const fetched = await fetchStorefrontSchema(requestContextOf(c), c.env, siteId, pathname);
      if (fetched.kind === "unavailable") {
        // A crawler must not index a soft-404 shell because the API restarted.
        return upstreamUnavailableResponse(fetched.failure, "Storefront temporarily unavailable");
      }
      if (fetched.kind === "missing") {
        return c.text("No storefront at this address", 404);
      }
      // Missing-locale fallback/canonicalization. The schema API is JSON, so the real HTTP redirect is
      // assembled here for crawlers; the SPA honors the same `redirect` field before rendering.
      if (fetched.payload.redirect) {
        const target = new URL(fetched.payload.redirect.to, url.origin);
        if (!target.search) target.search = url.search;
        return redirectResponse({
          to: `${target.pathname}${target.search}${target.hash}`,
          status: fetched.payload.redirect.status,
        });
      }
      const layout = fetched.payload.layout ?? null;
      const seo = extractSeoFromLayout(layout);
      try {
        const stream = await renderBotStream(seo, siteId);
        return new Response(stream, {
          headers: {
            "Content-Type": "text/html; charset=UTF-8",
            "Cache-Control": "public, max-age=300",
            Vary: "User-Agent",
          },
        });
      } catch (error) {
        logLine(requestContextOf(c), {
          level: "warn",
          message: "React bot render failed",
          error: error instanceof Error ? error.message : String(error),
        });
        return c.html(renderBotHtml(seo, siteId));
      }
    }

    const shell = await serveIndexHtml(c.env, pathname);
    if (!shell) {
      return c.text(
        "Storefront bundle not deployed. Run: pnpm deploy:client-r2 (see docs/2026-08-06/STOREFRONT-PROD-I1-I2-RUNBOOK.md)",
        503,
      );
    }
    return shell;
  });

  return routes;
}
