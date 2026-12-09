import { PERMISSIONS } from "@noname/auth";
import { tenantSettingsRouteTable } from "@noname/contracts";
import type { Hono } from "hono";
import type { TenantAuthConfig } from "../../../../kernel/documents/ports";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { error, ok } from "../../../../kernel/http/respond";
import { getOrgId, getUserId } from "../../../../platform/org";
import { denyUnless } from "../../../auth/http/middleware";
import type { DocumentsRouteDeps } from "../../deps";
import { mergeAuthConfig, normalizeAuthConfig } from "../../tenant/auth-config";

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

    /**
     * `slug` is the site's public identity, not an ordinary setting: changing it frees one hostname and
     * claims another, so it must be audited and purged from the edge's KV cache. That logic is one
     * service (`domains/tenant/site-domain.ts`); this route delegates **the whole write** to it — the
     * rest of the patch travels along — so there is one upsert, not a second write that restates the
     * slug, and the settings document cannot become a second, un-invalidated rename path.
     *
     * A null slug is refused rather than treated as "clear": releasing a hostname with no replacement
     * is the same stale-cache problem without a cache key to purge, and no caller performs it.
     */
    const patch = {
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
    };

    if ("slug" in body) {
      if (typeof body.slug !== "string" || body.slug.trim() === "") {
        // A coded refusal, not a generic 400: the slug is not an ordinary settings field, and clearing
        // it is not a settings write at all — releasing a hostname has no replacement to purge, and a
        // rename belongs to the site-domain service (audit + edge-cache purge + directory) below.
        return error(
          c,
          "Site slug must be a non-empty string; a site-domain change owns the slug (PUT /api/tenants/domain)",
          400,
          "slug_not_a_settings_field",
        );
      }
      const domain = deps.siteDomain;
      if (!domain) return error(c, "Site domain is not configured", 503);
      const slugDenied = await denyUnless(c, PERMISSIONS.TENANT_MANAGE);
      if (slugDenied) return slugDenied;
      const changed = await domain.change({
        orgId,
        actorOrgId: orgId,
        slug: body.slug,
        actorId: getUserId(c),
        actorType: "user",
        via: "tenant",
        patch,
      });
      return ok(
        c,
        parseWire(
          tenantSettingsRouteTable.updateTenantSettings.response,
          changed.settings,
          "tenant settings",
        ),
      );
    }

    const upserted = await tenantSettings.upsert(orgId, patch);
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
