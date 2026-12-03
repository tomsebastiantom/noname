import { PERMISSIONS } from "@noname/auth";
import { tenantSettingsRouteTable } from "@noname/contracts";
import type { Hono } from "hono";
import type { TenantAuthConfig } from "../../../../kernel/documents/ports";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { denyUnless } from "../../../auth/http/middleware";
import { mergeAuthConfig, normalizeAuthConfig } from "../../tenant/auth-config";
import type { DocumentsRouteDeps } from "./deps";

export function registerTenantSettingsRoutes(routes: Hono, deps: DocumentsRouteDeps): void {
  const { tenantSettings } = deps.service;

  routes.get("/tenant_settings/default", async (c) => {
    const orgId = getOrgId(c);
    return ok(
      c,
      parseWire(
        tenantSettingsRouteTable.tenantSettings.response,
        await tenantSettings.get(orgId),
        "tenant settings",
      ),
    );
  });

  routes.put("/tenant_settings/default", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.AUTH_MANAGE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const body = await c.req.json<{
      slug?: string | null;
      locales?: string[];
      defaultLocale?: string;
      seo?: Record<string, unknown>;
      integrations?: Record<string, string | null>;
      branding?: {
        displayName?: string | null;
        brandSubtitle?: string | null;
        logoUrl?: string | null;
        footerText?: string | null;
      };
      agentBudget?: {
        runCeiling?: number;
        monthlyBudget?: number;
        warnAtPercent?: number;
        inflightOnExhaustion?: "stop" | "finish";
      };
      auth?: {
        providers?: string[];
        idpIds?: Record<string, string>;
        allowPassword?: boolean;
        providerLabels?: Record<string, string>;
        providerIconAssets?: Record<string, { documentId: string }>;
        login?: {
          layout?: "centered" | "split";
          title?: string | null;
          subtitle?: string | null;
        };
      };
    }>();
    const current = await tenantSettings.get(orgId);
    // Extensions are installs now; this document must not be a second writer.
    if ("extensions" in (body as Record<string, unknown>)) {
      return c.json(
        {
          error: "extensions are managed by POST /api/catalog/extensions/:name/enable|disable",
          code: "extensions_moved",
        },
        400,
      );
    }

    const upserted = await tenantSettings.upsert(orgId, {
      slug: "slug" in body ? body.slug! : current.slug,
      locales: body.locales ?? current.locales,
      defaultLocale: body.defaultLocale ?? current.defaultLocale,
      seo: (body.seo ?? current.seo) as never,
      integrations: (body.integrations ?? current.integrations) as never,
      extensions: current.extensions,
      branding: body.branding ? { ...current.branding, ...body.branding } : current.branding,
      // Merged field by field, like branding: the editor may send only what it changed.
      agentBudget: body.agentBudget
        ? { ...(current.agentBudget ?? {}), ...body.agentBudget }
        : (current.agentBudget ?? null),
      auth: body.auth
        ? mergeAuthConfig(normalizeAuthConfig(current.auth), body.auth as Partial<TenantAuthConfig>)
        : current.auth,
    });
    return ok(
      c,
      parseWire(
        tenantSettingsRouteTable.updateTenantSettings.response,
        upserted,
        "tenant settings",
      ),
    );
  });
}
