import { PERMISSIONS } from "@noname/auth";
import type { Hono } from "hono";
import { z } from "zod";
import { assertActingOrg } from "../../../../platform/acting-org";
import { parseBody } from "../../../../platform/parse-body";
import { notFound, ok } from "../../../../platform/respond";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import { noteSwallowed } from "../../../../platform/swallowed";
import { requireHumanPermission } from "../../../auth/http/middleware";
import type { TenantSettingsService } from "../../../documents/ports";
import { integrationIdSchema } from "../../integration-id";
import type { IntegrationOAuthPort, IntegrationsService } from "../../ports";

const sessionSchema = z.object({
  integrationId: integrationIdSchema,
});

export interface IntegrationsNangoRouteDeps {
  service: IntegrationsService;
  tenantSettings?: TenantSettingsService;
  oauth?: IntegrationOAuthPort | null;
}

export function registerIntegrationsNangoRoutes(
  routes: Hono,
  deps: IntegrationsNangoRouteDeps,
): void {
  const { service, tenantSettings, oauth } = deps;

  routes.get("/:orgId/nango/connections", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    return ok(c, await service.getOAuthConnections(orgId));
  });

  routes.post("/:orgId/nango/session", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireHumanPermission(c, PERMISSIONS.INTEGRATIONS_MANAGE);
    if (auth instanceof Response) return auth;

    const body = parseBody(sessionSchema.safeParse(await c.req.json()), "nango session");
    const session = await service.createOAuthConnectSession(
      orgId,
      auth.userId,
      undefined,
      body.integrationId,
    );
    return ok(c, session);
  });

  /**
   * Nango-forwarded provider events (provider → Nango → us). Verified by
   * Nango's forwarding signature; org resolved from the connection, never
   * from payload claims. Distinct from `/nango/webhook` (Nango lifecycle).
   */
  routes.post("/nango/incoming", async (c) => {
    if (!oauth?.isConfigured()) {
      return c.json({ error: "OAuth integrations not configured" }, 503);
    }

    const rawBody = await c.req.text();
    const headers = Object.fromEntries(c.req.raw.headers.entries()) as Record<
      string,
      string | undefined
    >;

    if (!oauth.verifyWebhook(rawBody, headers)) {
      return c.json({ error: "Invalid webhook signature" }, 401);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody) as unknown;
    } catch (cause) {
      noteSwallowed("integrations.nango-provider-webhook", cause);
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    await service.handleProviderWebhook(payload);
    return ok(c, { received: true });
  });

  routes.post("/nango/webhook", async (c) => {
    if (!oauth?.isConfigured()) {
      return c.json({ error: "OAuth integrations not configured" }, 503);
    }

    const rawBody = await c.req.text();
    const headers = Object.fromEntries(c.req.raw.headers.entries()) as Record<
      string,
      string | undefined
    >;

    if (!oauth.verifyWebhook(rawBody, headers)) {
      return c.json({ error: "Invalid webhook signature" }, 401);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody) as unknown;
    } catch (cause) {
      noteSwallowed("integrations.nango-oauth-webhook", cause);
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    await service.handleOAuthWebhook(payload);
    return ok(c, { received: true });
  });
}
