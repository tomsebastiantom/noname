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
 * Admin-side minting. The permission is the same one that guards editing drafts: previewing
 * unpublished content is an editor capability, and this route is what turns it into a short-lived
 * cookie on the storefront host.
 */
export function createPreviewApiRoutes(): Hono {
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
      enterUrl: `/preview/enter?token=${encodeURIComponent(token)}`,
      expiresAt: expiresAt.toISOString(),
    });
  });

  return routes;
}

/**
 * The storefront-side entry and exit. `/preview/enter?token=…` sets the cookie and redirects to the
 * page the editor came from; the token stays in the URL only for that one hop.
 */
export function createPreviewEntryRoutes(): Hono {
  const routes = new Hono();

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
