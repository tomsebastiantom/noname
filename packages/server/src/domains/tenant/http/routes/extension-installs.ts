import { PERMISSIONS } from "@noname/auth";
import { extensionInstallsPageDtoSchema, extensionInstallsQuerySchema } from "@noname/contracts";
import type { Hono } from "hono";
import { ConflictError, ValidationError } from "../../../../kernel/errors/domain-error";
import { parsePageQuery, parsePageRequest } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { denyUnless } from "../../../auth/http/middleware";
import {
  assertExtensionInstallCursorPosition,
  EXTENSION_INSTALLS_CURSOR_KIND,
  type ExtensionInstallCursorPosition,
  type ExtensionInstallService,
  extensionInstallsFingerprint,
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
    const orgId = getOrgId(c);
    const parsed = extensionInstallsQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      if (issue?.path[0] === "limit" || issue?.path[0] === "cursor") {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 200 });
      }
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid extension installs query",
      );
    }
    const request = parsePageRequest<ExtensionInstallCursorPosition>(c, {
      codec: deps.installs.codec(),
      kind: EXTENSION_INSTALLS_CURSOR_KIND,
      fingerprint: extensionInstallsFingerprint(orgId),
      defaultLimit: 50,
      maxLimit: 200,
    });
    const page = await deps.installs.list(orgId, {
      limit: request.limit,
      position:
        request.position === null ? null : assertExtensionInstallCursorPosition(request.position),
    });
    return ok(
      c,
      parseWire(
        extensionInstallsPageDtoSchema,
        {
          items: page.items.map((row) => ({
            ...row,
            installedAt: row.installedAt.toISOString(),
            updatedAt: row.updatedAt.toISOString(),
          })),
          nextCursor: page.nextCursor,
        },
        "extension installs",
      ),
    );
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
