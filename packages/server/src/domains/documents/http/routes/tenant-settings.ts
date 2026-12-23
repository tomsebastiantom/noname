import { PERMISSIONS } from "@noname/auth";
import {
  type AgentRuntimeOverrides,
  type AgentRuntimePolicy,
  agentPoliciesUpdateSchema,
  agentRuntimePolicyUpdateSchema,
  missingLocalePolicySchema,
  tenantSettingsRouteTable,
} from "@noname/contracts";
import {
  canonicalLocaleTag,
  type MissingLocalePolicy,
  parseLocaleList,
  resolveSiteLocaleConfig,
} from "@noname/documents";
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
 * `{ analyst: { runsPerMinute: 2 } }` from a partial panel would drop that agent's budget, and a panel that renders one
 * type would drop every other type. Merging both levels is the only shape where "save what I changed" is true.
 */
export function mergeAgentPolicies(
  current: StoredAgentPolicies | null,
  incoming:
    | Record<
        string,
        {
          runCeiling?: number;
          monthlyBudget?: number;
          actionsPerRun?: number;
          runsPerMinute?: number;
          maxConcurrentRuns?: number;
          burst?: number;
          allowedModels?: string[];
          allowedProviders?: string[];
        } | null
      >
    | undefined,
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

/**
 * Merge the AR-F1 runtime policy: root fields merge like `agentBudget`, and the optional per-channel map merges
 * per channel and per field (a `null` channel entry clears it) so a channel edit never erases another channel or
 * the org's root limits.
 */
export function mergeAgentRuntimePolicy(
  current: AgentRuntimePolicy | null | undefined,
  incoming:
    | (AgentRuntimeOverrides & {
        channels?: Record<string, AgentRuntimeOverrides | null>;
      })
    | null
    | undefined,
): AgentRuntimePolicy | null {
  if (incoming === undefined) return current ?? null;
  if (incoming === null) return null;
  const { channels: incomingChannels, ...fields } = incoming;
  const merged: AgentRuntimePolicy = { ...(current ?? {}), ...fields };
  if (incomingChannels) {
    const channels: Record<string, AgentRuntimeOverrides> = { ...(current?.channels ?? {}) };
    for (const [channel, entry] of Object.entries(incomingChannels)) {
      if (entry === null) {
        delete channels[channel];
        continue;
      }
      channels[channel] = { ...(channels[channel] ?? {}), ...entry };
    }
    if (Object.keys(channels).length > 0) merged.channels = channels;
    else delete merged.channels;
  }
  return merged;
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
      /**
       * Per-agent-type caps (F4 D5), keyed by catalogue type. Merged per agent type and per field, like `branding`:
       * a panel that edits one agent sends one entry, and absent fields fall back rather than resetting the ceiling.
       *
       * A `null` entry removes that type's override (it falls back to the org policy) and leaves every other type
       * alone — the shape the console's Clear override command sends. It is part of the body type, not only of the
       * merge helper: the type was the "contract of record" the client was written against, and omitting `null` is how
       * the clear became a silent no-op (DEF-L37-1).
       */
      agentPolicies?: Record<
        string,
        {
          runCeiling?: number;
          monthlyBudget?: number;
          actionsPerRun?: number;
          runsPerMinute?: number;
          maxConcurrentRuns?: number;
          burst?: number;
          allowedModels?: string[];
          allowedProviders?: string[];
        } | null
      >;
      /** AR-F1 org runtime limits; `null` clears the policy, omitted preserves it. */
      agentRuntimePolicy?:
        | (AgentRuntimeOverrides & {
            channels?: Record<string, AgentRuntimeOverrides | null>;
          })
        | null;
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
    // Validate the AR-F1 fields before merging/writing: a rejected write leaves stored settings
    // untouched and answers 400 instead of persisting a value that breaks the response contract.
    let incomingAgentPolicies = body.agentPolicies;
    if (incomingAgentPolicies !== undefined) {
      const parsed = agentPoliciesUpdateSchema.safeParse(incomingAgentPolicies);
      if (!parsed.success) {
        return error(c, "Invalid agentPolicies payload", 400, "validation_error");
      }
      incomingAgentPolicies = parsed.data;
    }
    let incomingAgentRuntimePolicy = body.agentRuntimePolicy;
    if (incomingAgentRuntimePolicy !== undefined) {
      const parsed = agentRuntimePolicyUpdateSchema
        .nullable()
        .safeParse(incomingAgentRuntimePolicy);
      if (!parsed.success) {
        return error(c, "Invalid agentRuntimePolicy payload", 400, "validation_error");
      }
      incomingAgentRuntimePolicy = parsed.data;
    }
    const current = await (tenantSettings.getFresh ?? tenantSettings.get)(orgId);
    const currentLocales = resolveSiteLocaleConfig(current);
    let incomingMissingPolicy: MissingLocalePolicy | undefined;
    if (body.missingLocalePolicy !== undefined) {
      const parsedPolicy = missingLocalePolicySchema.safeParse(body.missingLocalePolicy);
      if (!parsedPolicy.success) {
        return error(c, "Invalid missingLocalePolicy", 400, "validation_error");
      }
      incomingMissingPolicy = parsedPolicy.data;
    }
    if (body.defaultLocale !== undefined) {
      const requestedDefault = canonicalLocaleTag(body.defaultLocale);
      if (!requestedDefault) {
        return error(c, "Invalid defaultLocale", 400, "validation_error");
      }
      if (requestedDefault !== currentLocales.defaultLocale) {
        return error(
          c,
          "Changing the default locale requires the guided migration endpoint",
          400,
          "default_locale_requires_migration",
        );
      }
    }
    if (body.locales !== undefined) {
      const parsedLocales = parseLocaleList(body.locales);
      if (parsedLocales.invalid.length > 0) {
        return error(
          c,
          `Invalid locale(s): ${parsedLocales.invalid.map((value) => `'${value}'`).join(", ")}`,
          400,
          "validation_error",
        );
      }
      if (JSON.stringify(parsedLocales.locales) !== JSON.stringify(currentLocales.locales)) {
        return error(
          c,
          "Enabled locales are managed by the locale settings endpoint, not the general settings write",
          400,
          "locales_require_locale_endpoint",
        );
      }
    }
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
      // Locales and default are validated above and written through their dedicated endpoints. An
      // unrelated settings write carries the current values forward, never a second writer.
      locales: currentLocales.locales,
      defaultLocale: currentLocales.defaultLocale,
      ...(incomingMissingPolicy !== undefined
        ? { missingLocalePolicy: incomingMissingPolicy }
        : {}),
      seo: (body.seo ?? current.seo) as never,
      integrations: (body.integrations ?? current.integrations) as never,
      extensions: current.extensions,
      branding: body.branding ? { ...current.branding, ...body.branding } : current.branding,
      // Merged field by field, like branding: the editor may send only what it changed.
      agentBudget: body.agentBudget
        ? { ...(current.agentBudget ?? {}), ...body.agentBudget }
        : (current.agentBudget ?? null),
      // Two levels of merge (F4 D5): an agent type's entry merges over the stored one, so a panel editing `analyst`
      // cannot erase `ops`, and editing `runsPerMinute` cannot erase `monthlyBudget`. A `null` entry clears one type.
      agentPolicies: mergeAgentPolicies(current.agentPolicies ?? null, incomingAgentPolicies),
      // AR-F1: root + per-channel runtime policy merge field by field; omitted preserves, null clears.
      agentRuntimePolicy: mergeAgentRuntimePolicy(
        current.agentRuntimePolicy,
        incomingAgentRuntimePolicy,
      ),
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
