import { PERMISSIONS } from "@noname/auth";
import type { Hono } from "hono";
import { z } from "zod";
import type { TenantSettingsService } from "../../../../kernel/documents/ports";
import { notFound, ok } from "../../../../kernel/http/respond";
import { assertActingOrg } from "../../../../platform/acting-org";
import { parseBody } from "../../../../platform/parse-body";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import { requireHumanPermission } from "../../../auth/http/middleware";
import type { IntegrationsService } from "../../ports";

const llmUpdateSchema = z.object({
  provider: z.enum(["openai", "anthropic"]),
  apiKey: z.string().optional(),
  allowPlatformFallback: z.boolean().optional(),
});

export interface IntegrationsRouteDeps {
  service: IntegrationsService;
  tenantSettings?: TenantSettingsService;
}

export function registerIntegrationsLlmRoutes(routes: Hono, deps: IntegrationsRouteDeps): void {
  const { service, tenantSettings } = deps;

  routes.get("/:orgId/llm", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    return ok(c, await service.getLlmConfig(orgId));
  });

  routes.put("/:orgId/llm", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;

    const body = parseBody(llmUpdateSchema.safeParse(await c.req.json()), "llm integration");
    return ok(c, await service.updateLlmConfig(orgId, auth.userId, body));
  });
}
