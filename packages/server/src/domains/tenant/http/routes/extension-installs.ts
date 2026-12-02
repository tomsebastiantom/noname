import { PERMISSIONS } from "@noname/auth";
import type { Hono } from "hono";
import { ConflictError } from "../../../../kernel/errors/domain-error";
import { ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { denyUnless } from "../../../auth/http/middleware";
import {
  type ExtensionInstallService,
  UnknownExtensionError,
} from "../../extension-install-service";

/**
 * Extension install endpoints (EXT-04).
 *
 * Installs are an aggregate now: `GET` lists the rows, and enable/disable name the extension and the revision they
 * were computed from, so a stale writer gets a 409 instead of silently reverting someone else's change. The
 * settings document is no longer a writer of this state.
 */
export function registerExtensionInstallRoutes(
  routes: Hono,
  deps: { installs: ExtensionInstallService },
) {
  routes.get("/", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.AUTH_MANAGE);
    if (denied) return denied;
    return ok(c, { installs: await deps.installs.list(getOrgId(c)) });
  });

  for (const enabled of [true, false]) {
    routes.post(enabled ? "/:name/enable" : "/:name/disable", async (c) => {
      const denied = await denyUnless(c, PERMISSIONS.AUTH_MANAGE);
      if (denied) return denied;

      const body = (await c.req.json().catch(() => ({}))) as {
        expectedRevision?: unknown;
      };
      const expectedRevision =
        typeof body.expectedRevision === "number" && Number.isInteger(body.expectedRevision)
          ? body.expectedRevision
          : null;

      try {
        const install = await deps.installs.setEnabled({
          orgId: getOrgId(c),
          name: c.req.param("name"),
          enabled,
          expectedRevision,
          actor: c.get("userId") || null,
        });
        return ok(c, { install });
      } catch (cause) {
        if (cause instanceof UnknownExtensionError) {
          return c.json({ error: cause.message, code: "unknown_extension" }, 400);
        }
        if (cause instanceof ConflictError) {
          return c.json({ error: cause.message, code: "revision_conflict" }, 409);
        }
        throw cause instanceof Error ? cause : new Error(String(cause));
      }
    });
  }

  return { registerExtensionInstallRoutes };
}
