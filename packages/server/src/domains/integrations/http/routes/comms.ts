import { PERMISSIONS } from "@noname/auth";
import {
  commsProviderSchema,
  commsTestEmailInputSchema,
  commsTestEmailResultSchema,
} from "@noname/contracts";
import type { Hono } from "hono";
import { z } from "zod";
import type { TenantSettingsService } from "../../../../kernel/documents/ports";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { notFound, ok } from "../../../../kernel/http/respond";
import { assertActingOrg } from "../../../../platform/acting-org";
import { parseBody } from "../../../../platform/parse-body";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import { requireHumanPermission } from "../../../auth/http/middleware";
import type { IntegrationsService } from "../../ports";

const commsUpdateSchema = z.object({
  emailProvider: commsProviderSchema,
  apiKey: z.string().optional(),
  fromEmail: z.string().email().optional(),
  fromName: z.string().optional(),
  mailgunDomain: z.string().trim().min(1).optional(),
});

export interface IntegrationsCommsRouteDeps {
  service: IntegrationsService;
  tenantSettings?: TenantSettingsService;
}

export function registerIntegrationsCommsRoutes(
  routes: Hono,
  deps: IntegrationsCommsRouteDeps,
): void {
  const { service, tenantSettings } = deps;

  routes.get("/:orgId/comms", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    return ok(c, await service.getCommsConfig(orgId));
  });

  routes.put("/:orgId/comms", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;

    const body = parseBody(commsUpdateSchema.safeParse(await c.req.json()), "comms integration");
    return ok(c, await service.updateCommsConfig(orgId, auth.userId, body));
  });

  routes.post("/:orgId/comms/test-email", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;

    const body = parseBody(
      commsTestEmailInputSchema.safeParse(await c.req.json()),
      "comms test email",
    );
    return ok(
      c,
      parseWire(
        commsTestEmailResultSchema,
        await service.sendTestEmail(orgId, body.recipient),
        "comms test email",
      ),
    );
  });
}
