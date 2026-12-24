import { PERMISSIONS } from "@noname/auth";
import {
  siteLocaleMigrationPreviewQuerySchema,
  siteLocaleMigrationRequestSchema,
  siteLocaleSettingsDtoSchema,
  siteLocaleSettingsUpdateSchema,
  tenantSettingsRouteTable,
} from "@noname/contracts";
import type { Hono } from "hono";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { error, ok } from "../../../../kernel/http/respond";
import { getOrgId, getUserId } from "../../../../platform/org";
import { denyUnless } from "../../../auth/http/middleware";
import type { DocumentsRouteDeps } from "../../deps";

/**
 * The tenant admin's locale registry and default-locale migration.
 *
 * The read/write validation and URL-impact preview live in one service shared with the platform
 * operator's tenant override; these routes only authenticate and parse the wire.
 */
export function registerOrgLocaleRoutes(routes: Hono, deps: DocumentsRouteDeps): void {
  const locales = deps.service.siteLocales;

  routes.get("/tenant_settings/locales", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.TENANT_MANAGE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    if (!orgId) return error(c, "org id required", 400);
    return ok(c, parseWire(siteLocaleSettingsDtoSchema, await locales.read(orgId), "site locales"));
  });

  routes.put("/tenant_settings/locales", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.TENANT_MANAGE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    if (!orgId) return error(c, "org id required", 400);
    const body = await c.req.json().catch(() => null);
    const parsed = siteLocaleSettingsUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return error(
        c,
        parsed.error.issues[0]?.message ?? "Invalid locale settings",
        400,
        "validation_error",
      );
    }
    return ok(
      c,
      parseWire(
        siteLocaleSettingsDtoSchema,
        await locales.update(orgId, parsed.data, {
          actorId: getUserId(c),
          actorType: "user",
          via: "tenant",
        }),
        "site locales",
      ),
    );
  });

  routes.get("/tenant_settings/default-locale/preview", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.TENANT_MANAGE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    if (!orgId) return error(c, "org id required", 400);
    const parsed = siteLocaleMigrationPreviewQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      return error(c, parsed.error.issues[0]?.message ?? "Invalid default locale", 400);
    }
    return ok(
      c,
      parseWire(
        tenantSettingsRouteTable.previewDefaultLocale.response,
        await locales.previewDefaultLocale(orgId, parsed.data.defaultLocale),
        "locale migration preview",
      ),
    );
  });

  routes.post("/tenant_settings/default-locale/migrate", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.TENANT_MANAGE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    if (!orgId) return error(c, "org id required", 400);
    const body = await c.req.json().catch(() => null);
    const parsed = siteLocaleMigrationRequestSchema.safeParse(body);
    if (!parsed.success) {
      return error(
        c,
        parsed.error.issues[0]?.message ?? "Invalid locale migration",
        400,
        "validation_error",
      );
    }
    return ok(
      c,
      parseWire(
        siteLocaleSettingsDtoSchema,
        await locales.migrateDefaultLocale(orgId, parsed.data),
        "site locales",
      ),
    );
  });
}
