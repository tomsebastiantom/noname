import { PERMISSIONS } from "@noname/auth";
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { getOrgId } from "../../shared/org";
import { created, error, ok } from "../../shared/respond";
import { requireHumanPermission } from "../auth/guards";
import {
  PREVIEW_COOKIE,
  PREVIEW_SESSION_TTL_MS,
  type PreviewSessionPayload,
  signPreviewSession,
  verifyPreviewSession,
} from "./token";

/** The active preview session for this request, if the cookie is valid and unexpired. */
export function readPreviewSession(c: Context, now = Date.now()): PreviewSessionPayload | null {
  const raw = getCookie(c, PREVIEW_COOKIE);
  return raw ? verifyPreviewSession(raw, now) : null;
}

/**
 * Preview sessions, mounted at `/api/preview`.
 *
 * **Everything lives under `/api` on purpose.** In development the client (:5173) proxies only `/api/*` to the
 * edge, so a route at `/preview/enter` was not proxied at all — the enter link hit the SPA fallback and the
 * exit button could not clear the cookie. Production serves both from one origin, but a flow that only works
 * there is a flow nobody can test; `/api/preview/enter` behaves the same in both.
 */
export function createPreviewRoutes(): Hono {
  const routes = new Hono();

  /**
   * Mint **and activate** in one request. The caller is authorized by its bearer token (the admin UI),
   * and the response sets the preview cookie — so the credential that authorizes is the credential that
   * arrives. The previous shape returned an `enterUrl` for a plain navigation; that navigation can only
   * carry a cookie, and the admin's JWT lives in `sessionStorage` (mirrored to a `Domain=.localhost`
   * cookie Chrome drops for subdomains), so it arrived with no credential and got 401.
   */
  routes.post("/sessions", async (c) => {
    const actor = await requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (actor instanceof Response) return actor;
    const orgId = getOrgId(c);
    if (!orgId) return error(c, "org required", 400);
    const body = (await c.req.json().catch(() => null)) as { snapshotId?: unknown } | null;
    const snapshotId =
      typeof body?.snapshotId === "string" && body.snapshotId.trim()
        ? body.snapshotId.trim()
        : null;
    const { token, expiresAt } = signPreviewSession({ orgId, snapshotId });
    setCookie(c, PREVIEW_COOKIE, token, {
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      maxAge: Math.floor(PREVIEW_SESSION_TTL_MS / 1000),
    });
    return created(c, { active: true, expiresAt: expiresAt.toISOString() });
  });

  /**
   * Exit is deliberately **public**: it only deletes the caller's own preview cookie. The toolbar lives
   * on the storefront, where the editor's fetch carries no bearer header, and a CSRF that clears someone's
   * preview cookie accomplishes nothing an attacker can observe — it can read no data and grants nothing.
   * Requiring a session here bought no security and made the button unusable.
   */
  routes.post("/exit", async (c) => {
    deleteCookie(c, PREVIEW_COOKIE, { path: "/" });
    return ok(c, { active: false });
  });

  /** Read-only probe for diagnostics; the UI derives preview mode from the page response itself. */
  routes.get("/session", async (c) => {
    const session = readPreviewSession(c);
    if (!session) return ok(c, { active: false });
    return ok(c, {
      active: true,
      orgId: session.orgId,
      snapshotId: session.snapshotId,
      expiresAt: new Date(session.exp).toISOString(),
    });
  });

  return routes;
}
