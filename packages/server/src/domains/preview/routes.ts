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
    return created(c, {
      token,
      enterUrl: `/api/preview/enter?token=${encodeURIComponent(token)}`,
      expiresAt: expiresAt.toISOString(),
    });
  });

  /**
   * The storefront-side entry: sets the cookie and redirects to the page the editor came from. The token
   * stays in the URL only for that one hop.
   */
  routes.get("/enter", async (c) => {
    const token = c.req.query("token") ?? "";
    const payload = verifyPreviewSession(token);
    if (!payload) return c.text("This preview link is invalid or has expired.", 400);
    setCookie(c, PREVIEW_COOKIE, token, {
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      maxAge: Math.floor(PREVIEW_SESSION_TTL_MS / 1000),
    });
    return c.redirect("/", 302);
  });

  routes.post("/exit", async (c) => {
    deleteCookie(c, PREVIEW_COOKIE, { path: "/" });
    return c.redirect("/", 302);
  });

  /** A read-only probe the toolbar uses to decide whether it should render. */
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
