import { PERMISSIONS } from "@noname/auth";
import {
  type AgentPolicy,
  agentPoliciesUpdateSchema,
  tenantSettingsRouteTable,
} from "@noname/contracts";
import { checkGeneralLocaleSettingsWrite, resolveConfiguredSiteLocales } from "@noname/documents";
import type { Hono } from "hono";
import type { TenantAuthConfig } from "../../../../kernel/documents/ports";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { error, ok } from "../../../../kernel/http/respond";
import { getOrgId, getUserId } from "../../../../platform/org";
import { denyUnless } from "../../../auth/http/middleware";
import type { DocumentsRouteDeps } from "../../deps";
import { mergeAuthConfig, normalizeAuthConfig } from "../../tenant/auth-config";

type StoredAgentPolicies = NonNullable<
  Awaited<ReturnType<DocumentsRouteDeps["service"]["tenantSettings"]["get"]>>["agentPolicies"]
>;

/**
 * Merge per-agent policies without losing what the caller did not mention (F4 D5).
 *
 * The shape is a map of maps, so a one-level spread would replace a whole agent's entry: an operator saving
 * `{ analyst: { actionsPerRun: 2 } }` from a partial panel would drop that agent's other fields, and a panel that renders one
 * type would drop every other type. Merging both levels is the only shape where "save what I changed" is true.
 */
export function mergeAgentPolicies(
  current: StoredAgentPolicies | null,
  incoming: Record<string, AgentPolicy | null> | undefined,
): StoredAgentPolicies | null {
  if (!incoming) return current ?? null;
  const merged: Record<string, Record<string, unknown>> = { ...(current ?? {}) };
  for (const [agentType, entry] of Object.entries(incoming)) {
    if (entry === null) {
      delete merged[agentType];
      continue;
    }
    merged[agentType] = { ...(merged[agentType] ?? {}), ...entry };
  }
  return merged as StoredAgentPolicies;
}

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
      missingLocalePolicy?: string;
      seo?: Record<string, unknown>;
      integrations?: Record<string, unknown>;
      branding?: {
        displayName?: string | null;
        brandSubtitle?: string | null;
        logoUrl?: string | null;
        footerText?: string | null;
      };
      /**
       * Per-agent-type action ceilings (F4 D5), keyed by catalogue type. Merged per agent type and per field, like
       * `branding`: a panel that edits one agent sends one entry, and absent fields fall back rather than resetting
       * the ceiling.
       *
       * A `null` entry removes that type's override (it falls back to the default ceiling) and leaves every other type
       * alone — the shape the console's Clear override command sends. It is part of the body type, not only of the
       * merge helper: the type was the "contract of record" the client was written against, and omitting `null` is how
       * the clear became a silent no-op (DEF-L37-1).
       */
      agentPolicies?: Record<string, AgentPolicy | null>;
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
          /** Per-store sign-in failure wording, keyed by the code the client classifies. */
          errors?: Record<string, string | null>;
        };
      };
    }>();
    // Validate the per-agent action ceilings before merging/writing: a rejected write leaves stored
    // settings untouched and answers 400 instead of persisting a value that breaks the response contract.
    let incomingAgentPolicies = body.agentPolicies;
    if (incomingAgentPolicies !== undefined) {
      const parsed = agentPoliciesUpdateSchema.safeParse(incomingAgentPolicies);
      if (!parsed.success) {
        return error(c, "Invalid agentPolicies payload", 400, "validation_error");
      }
      incomingAgentPolicies = parsed.data;
    }
    const current = await (tenantSettings.getFresh ?? tenantSettings.get)(orgId);
    // The configured view: an unset default stays `null` so a general settings write can never
    // "change" or initialize it (locales/default are owned by the locale endpoints).
    const currentLocales = resolveConfiguredSiteLocales(current);
    const localeCheck = checkGeneralLocaleSettingsWrite(currentLocales, {
      locales: body.locales,
      defaultLocale: body.defaultLocale,
      missingLocalePolicy: body.missingLocalePolicy,
    });
    if (!localeCheck.ok) return error(c, localeCheck.message, 400, localeCheck.code);
    const incomingMissingPolicy = localeCheck.missingLocalePolicy;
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

    // The old `integrations.llm` block was deleted with the legacy LLM surface: provider/key
    // settings live in the `llm` domain and its own API, never in this document (no shim).
    if (body.integrations !== undefined) {
      const integrations: unknown = body.integrations;
      if (!integrations || typeof integrations !== "object" || Array.isArray(integrations)) {
        return error(c, "integrations must be an object", 400, "validation_error");
      }
      if ("llm" in integrations) {
        return error(
          c,
          "integrations.llm was removed; manage LLM providers and keys through /api/integrations/:orgId/llm",
          400,
          "llm_settings_moved",
        );
      }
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
      // Locales/default are owned by the dedicated endpoints and are deliberately omitted here:
      // the store preserves them, so a stale general-settings read cannot revert a locale edit.
      ...(incomingMissingPolicy !== undefined
        ? { missingLocalePolicy: incomingMissingPolicy }
        : {}),
      ...(body.seo !== undefined ? { seo: body.seo as never } : {}),
      ...(body.integrations !== undefined ? { integrations: body.integrations as never } : {}),
      branding: body.branding ? { ...current.branding, ...body.branding } : current.branding,
      // Two levels of merge (F4 D5): an agent type's entry merges over the stored one, so a panel editing `analyst`
      // cannot erase `ops`. A `null` entry clears one type. Only `actionsPerRun` remains; token/rate/concurrency
      // limits are owned by the `llm` policy (the old `agentBudget`/`agentRuntimePolicy` authority was deleted).
      agentPolicies: mergeAgentPolicies(current.agentPolicies ?? null, incomingAgentPolicies),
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
