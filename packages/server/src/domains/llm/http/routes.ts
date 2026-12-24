import {
  llmCredentialReasonInputSchema,
  llmCredentialRotateInputSchema,
  llmCredentialTestInputSchema,
  llmCredentialUpdateInputSchema,
  llmModelAvailabilityPatchSchema,
  llmModelCreateInputSchema,
  llmModelListQuerySchema,
  llmOrgCredentialCreateInputSchema,
  llmOrgMemberPolicyInputSchema,
  llmOrgPolicyInputSchema,
  llmPolicyScopeQuerySchema,
  llmProviderCreateInputSchema,
  llmProviderUpdateInputSchema,
  llmTenantRouteTable,
  llmTenantUsageQuerySchema,
} from "@noname/contracts";
import { type Context, Hono } from "hono";
import type { TenantSettingsService } from "../../../kernel/documents/ports";
import { ValidationError } from "../../../kernel/errors/domain-error";
import { parseWire } from "../../../kernel/http/parsed-response";
import { created, notFound, ok } from "../../../kernel/http/respond";
import { assertActingOrg } from "../../../platform/acting-org";
import { parseBody, parseQuery } from "../../../platform/parse-body";
import { resolveRouteOrgId } from "../../../platform/site-id";
import type { LlmService } from "../service";
import { type LlmAuditSink, writeLlmAudit } from "./audit";
import { readOptionalJson } from "./body";
import { requireTenantHuman, requireTenantLlmActor, TENANT_LLM_PERMISSIONS } from "./guards";

export interface LlmTenantRouteDeps {
  service: LlmService;
  audit: LlmAuditSink;
  /** Resolves `:orgId` (store slug or raw org id); absent in tests means the segment is the org id. */
  tenantSettings?: TenantSettingsService;
}

const TENANT_PREFIX = "/:orgId/llm";

/**
 * Tenant LLM API (`/api/integrations/:orgId/llm/...`, RFC-LLM §10/§11).
 *
 * Every handler resolves the org, joins it with `assertActingOrg` (cross-tenant → 404, never a
 * hint), then checks a human permission before touching the service. Credentials/providers/models
 * need `integrations:manage`; policy writes need an agent-policy permission; usage has an `own`
 * scope any member may read for themselves. Mutations are audited with the human actor; responses
 * are the redacted DTOs from `@noname/contracts` (no secret, no Vault path, no platform credential
 * id). Service errors are `LlmError`s and map to their typed HTTP status in the app error handler.
 */
export function createLlmTenantRoutes(deps: LlmTenantRouteDeps): Hono {
  const { service, audit } = deps;
  const routes = new Hono();

  /** Resolve the target org from the segment (slug or id) and refuse a cross-tenant caller. */
  async function routeOrg(c: Context): Promise<{ orgId: string } | Response> {
    const segment = c.req.param("orgId");
    const orgId = segment ? await resolveRouteOrgId(deps.tenantSettings, segment) : null;
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    return { orgId };
  }

  // -------------------------------------------------------------------------
  // Providers (org-scoped writes; platform providers are visible read-only)
  // -------------------------------------------------------------------------

  routes.get(`${TENANT_PREFIX}/providers`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const providers = await service.listProviders({ scope: "org", orgId: target.orgId });
    return ok(c, parseWire(llmTenantRouteTable.providers.response, { providers }, "llm providers"));
  });

  routes.post(`${TENANT_PREFIX}/providers`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const body = parseBody(
      llmProviderCreateInputSchema.safeParse(await c.req.json()),
      "llm provider",
    );
    const provider = await service.createProvider({
      scope: "org",
      orgId: target.orgId,
      body,
      actorId: auth.userId,
    });
    await writeLlmAudit(audit, {
      orgId: target.orgId,
      action: "llm.provider.created",
      actorType: "user",
      actorId: auth.userId,
      subjectType: "llm.provider",
      subjectId: provider.id,
      metadata: { providerId: provider.id, name: provider.name, kind: provider.kind },
    });
    return created(
      c,
      parseWire(llmTenantRouteTable.createProvider.response, provider, "llm provider"),
    );
  });

  routes.patch(`${TENANT_PREFIX}/providers/:providerId`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const body = parseBody(
      llmProviderUpdateInputSchema.safeParse(await c.req.json()),
      "llm provider",
    );
    const provider = await service.updateProvider({
      providerId: c.req.param("providerId"),
      scope: "org",
      orgId: target.orgId,
      body,
      actorId: auth.userId,
    });
    await writeLlmAudit(audit, {
      orgId: target.orgId,
      action: "llm.provider.updated",
      actorType: "user",
      actorId: auth.userId,
      subjectType: "llm.provider",
      subjectId: provider.id,
      metadata: { providerId: provider.id, changed: Object.keys(body).sort() },
    });
    return ok(c, parseWire(llmTenantRouteTable.updateProvider.response, provider, "llm provider"));
  });

  // -------------------------------------------------------------------------
  // Credentials (BYOK only; platform governance fields are rejected at the wire)
  // -------------------------------------------------------------------------

  routes.get(`${TENANT_PREFIX}/credentials`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const credentials = await service.listCredentials({ scope: "org", orgId: target.orgId });
    return ok(
      c,
      parseWire(llmTenantRouteTable.credentials.response, { credentials }, "llm credentials"),
    );
  });

  routes.get(`${TENANT_PREFIX}/credentials/:credentialId`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const credential = await service.getCredential({
      scope: "org",
      orgId: target.orgId,
      credentialId: c.req.param("credentialId"),
    });
    return ok(c, parseWire(llmTenantRouteTable.credential.response, credential, "llm credential"));
  });

  routes.post(`${TENANT_PREFIX}/credentials`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    // Strict BYOK wire schema (L1 review finding 2): funding/trial/expiresAt cannot be self-declared.
    const body = parseBody(
      llmOrgCredentialCreateInputSchema.safeParse(await c.req.json()),
      "llm credential",
    );
    const credential = await service.createCredential({
      scope: "org",
      orgId: target.orgId,
      body,
      actorId: auth.userId,
    });
    await writeLlmAudit(audit, {
      orgId: target.orgId,
      action: "llm.credential.created",
      actorType: "user",
      actorId: auth.userId,
      subjectType: "llm.credential",
      subjectId: credential.id,
      metadata: {
        credentialId: credential.id,
        providerId: credential.providerId,
        label: credential.label,
        funding: credential.funding,
        last4: credential.last4,
      },
    });
    return created(
      c,
      parseWire(llmTenantRouteTable.createCredential.response, credential, "llm credential"),
    );
  });

  routes.patch(`${TENANT_PREFIX}/credentials/:credentialId`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const body = parseBody(
      llmCredentialUpdateInputSchema.safeParse(await c.req.json()),
      "llm credential",
    );
    const credential = await service.updateCredential({
      scope: "org",
      orgId: target.orgId,
      credentialId: c.req.param("credentialId"),
      body,
      actorId: auth.userId,
    });
    await writeLlmAudit(audit, {
      orgId: target.orgId,
      action: "llm.credential.updated",
      actorType: "user",
      actorId: auth.userId,
      subjectType: "llm.credential",
      subjectId: credential.id,
      metadata: { credentialId: credential.id, changed: Object.keys(body).sort() },
    });
    return ok(
      c,
      parseWire(llmTenantRouteTable.updateCredential.response, credential, "llm credential"),
    );
  });

  routes.post(`${TENANT_PREFIX}/credentials/:credentialId/rotate`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const body = parseBody(
      llmCredentialRotateInputSchema.safeParse(await c.req.json()),
      "llm credential rotation",
    );
    const credential = await service.rotateCredential({
      scope: "org",
      orgId: target.orgId,
      credentialId: c.req.param("credentialId"),
      body,
      actorId: auth.userId,
    });
    await writeLlmAudit(audit, {
      orgId: target.orgId,
      action: "llm.credential.rotated",
      actorType: "user",
      actorId: auth.userId,
      subjectType: "llm.credential",
      subjectId: credential.id,
      metadata: { credentialId: credential.id, last4: credential.last4 },
    });
    return ok(
      c,
      parseWire(llmTenantRouteTable.rotateCredential.response, credential, "llm credential"),
    );
  });

  routes.post(`${TENANT_PREFIX}/credentials/:credentialId/disable`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const body = parseBody(
      llmCredentialReasonInputSchema.safeParse(await readOptionalJson(c)),
      "llm credential disable",
    );
    const credential = await service.setCredentialStatus({
      scope: "org",
      orgId: target.orgId,
      credentialId: c.req.param("credentialId"),
      status: "disabled",
      reason: body.reason ?? null,
      actorId: auth.userId,
    });
    await writeLlmAudit(audit, {
      orgId: target.orgId,
      action: "llm.credential.disabled",
      actorType: "user",
      actorId: auth.userId,
      subjectType: "llm.credential",
      subjectId: credential.id,
      metadata: { credentialId: credential.id },
      ...(body.reason ? { reason: body.reason } : {}),
    });
    return ok(
      c,
      parseWire(llmTenantRouteTable.disableCredential.response, credential, "llm credential"),
    );
  });

  routes.post(`${TENANT_PREFIX}/credentials/:credentialId/enable`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const credential = await service.setCredentialStatus({
      scope: "org",
      orgId: target.orgId,
      credentialId: c.req.param("credentialId"),
      status: "active",
      actorId: auth.userId,
    });
    await writeLlmAudit(audit, {
      orgId: target.orgId,
      action: "llm.credential.enabled",
      actorType: "user",
      actorId: auth.userId,
      subjectType: "llm.credential",
      subjectId: credential.id,
      metadata: { credentialId: credential.id },
    });
    return ok(
      c,
      parseWire(llmTenantRouteTable.enableCredential.response, credential, "llm credential"),
    );
  });

  routes.post(`${TENANT_PREFIX}/credentials/:credentialId/revoke`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const body = parseBody(
      llmCredentialReasonInputSchema.safeParse(await readOptionalJson(c)),
      "llm credential revoke",
    );
    const credential = await service.revokeCredential({
      scope: "org",
      orgId: target.orgId,
      credentialId: c.req.param("credentialId"),
      reason: body.reason ?? null,
      actorId: auth.userId,
    });
    await writeLlmAudit(audit, {
      orgId: target.orgId,
      action: "llm.credential.revoked",
      actorType: "user",
      actorId: auth.userId,
      subjectType: "llm.credential",
      subjectId: credential.id,
      metadata: { credentialId: credential.id },
      ...(body.reason ? { reason: body.reason } : {}),
    });
    return ok(
      c,
      parseWire(llmTenantRouteTable.revokeCredential.response, credential, "llm credential"),
    );
  });

  routes.post(`${TENANT_PREFIX}/credentials/:credentialId/test`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const parsed = llmCredentialTestInputSchema.safeParse(await readOptionalJson(c));
    const body = parseBody(parsed, "llm credential test");
    const credentialId = c.req.param("credentialId");
    const result = await service.testCredential({
      scope: "org",
      orgId: target.orgId,
      credentialId,
      body,
    });
    await writeLlmAudit(audit, {
      orgId: target.orgId,
      action: "llm.credential.tested",
      actorType: "user",
      actorId: auth.userId,
      subjectType: "llm.credential",
      subjectId: credentialId,
      metadata: {
        credentialId,
        providerId: result.providerId,
        modelCount: result.models.length,
        draftKey: body.apiKey !== undefined,
      },
    });
    return ok(
      c,
      parseWire(llmTenantRouteTable.testCredential.response, result, "llm credential test"),
    );
  });

  routes.post(`${TENANT_PREFIX}/credentials/:credentialId/models:refresh`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const credentialId = c.req.param("credentialId");
    const result = await service.refreshModels({
      scope: "org",
      orgId: target.orgId,
      credentialId,
    });
    await writeLlmAudit(audit, {
      orgId: target.orgId,
      action: "llm.credential.models_refreshed",
      actorType: "user",
      actorId: auth.userId,
      subjectType: "llm.credential",
      subjectId: credentialId,
      metadata: {
        credentialId,
        providerId: result.providerId,
        fetched: result.fetched,
        markedUnavailable: result.markedUnavailable,
      },
    });
    return ok(
      c,
      parseWire(llmTenantRouteTable.refreshCredentialModels.response, result, "llm model refresh"),
    );
  });

  // -------------------------------------------------------------------------
  // Models (catalogue writes require an org-owned provider; L1 enforces ownership)
  // -------------------------------------------------------------------------

  routes.get(`${TENANT_PREFIX}/models`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const query = parseQuery(llmModelListQuerySchema.safeParse(c.req.query()), "llm models query");
    const models = await service.listModels({
      scope: "org",
      orgId: target.orgId,
      ...(query.providerId ? { providerId: query.providerId } : {}),
    });
    return ok(c, parseWire(llmTenantRouteTable.models.response, { models }, "llm models"));
  });

  routes.post(`${TENANT_PREFIX}/models`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const body = parseBody(llmModelCreateInputSchema.safeParse(await c.req.json()), "llm model");
    const model = await service.addManualModel({ scope: "org", orgId: target.orgId, body });
    await writeLlmAudit(audit, {
      orgId: target.orgId,
      action: "llm.model.added",
      actorType: "user",
      actorId: auth.userId,
      subjectType: "llm.model",
      subjectId: model.id,
      metadata: { providerId: model.providerId, modelId: model.modelId, source: model.source },
    });
    return created(c, parseWire(llmTenantRouteTable.addModel.response, model, "llm model"));
  });

  routes.patch(`${TENANT_PREFIX}/models/availability`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const body = parseBody(
      llmModelAvailabilityPatchSchema.safeParse(await c.req.json()),
      "llm model availability",
    );
    const model = await service.setModelAvailability({
      scope: "org",
      orgId: target.orgId,
      providerId: body.providerId,
      modelId: body.modelId,
      body: { available: body.available },
    });
    await writeLlmAudit(audit, {
      orgId: target.orgId,
      action: "llm.model.availability_updated",
      actorType: "user",
      actorId: auth.userId,
      subjectType: "llm.model",
      subjectId: model.id,
      metadata: {
        providerId: model.providerId,
        modelId: model.modelId,
        available: model.available,
      },
    });
    return ok(c, parseWire(llmTenantRouteTable.setModelAvailability.response, model, "llm model"));
  });

  // -------------------------------------------------------------------------
  // Policy: org defaults/limits/overrides, per-member policy, effective policy
  // -------------------------------------------------------------------------

  routes.get(`${TENANT_PREFIX}/policy`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.readPolicy);
    if (auth instanceof Response) return auth;
    const policy = await service.getOrgPolicy(target.orgId);
    return ok(c, parseWire(llmTenantRouteTable.policy.response, policy, "llm org policy"));
  });

  routes.patch(`${TENANT_PREFIX}/policy`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.writePolicy);
    if (auth instanceof Response) return auth;
    const body = parseBody(llmOrgPolicyInputSchema.safeParse(await c.req.json()), "llm org policy");
    const policy = await service.setOrgPolicy({
      orgId: target.orgId,
      body,
      actorId: auth.userId,
    });
    await writeLlmAudit(audit, {
      orgId: target.orgId,
      action: "llm.policy.updated",
      actorType: "user",
      actorId: auth.userId,
      subjectType: "llm.org_policy",
      subjectId: target.orgId,
      metadata: { changed: Object.keys(body).sort() },
    });
    return ok(c, parseWire(llmTenantRouteTable.updatePolicy.response, policy, "llm org policy"));
  });

  routes.get(`${TENANT_PREFIX}/members/:userId/policy`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.readPolicy);
    if (auth instanceof Response) return auth;
    const policy = await service.getOrgMemberPolicy(target.orgId, c.req.param("userId"));
    return ok(
      c,
      parseWire(llmTenantRouteTable.memberPolicy.response, { policy }, "llm member policy"),
    );
  });

  routes.put(`${TENANT_PREFIX}/members/:userId/policy`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.writePolicy);
    if (auth instanceof Response) return auth;
    const userId = c.req.param("userId");
    const body = parseBody(
      llmOrgMemberPolicyInputSchema.safeParse(await c.req.json()),
      "llm member policy",
    );
    // Merge semantics (L1): omitted fields keep the stored value, `null` clears, supplied replaces.
    const policy = await service.setOrgMemberPolicy({
      orgId: target.orgId,
      userId,
      body,
      actorId: auth.userId,
    });
    await writeLlmAudit(audit, {
      orgId: target.orgId,
      action: "llm.member_policy.updated",
      actorType: "user",
      actorId: auth.userId,
      subjectType: "llm.member_policy",
      subjectId: `${target.orgId}:${userId}`,
      metadata: { userId, changed: Object.keys(body).sort() },
    });
    return ok(
      c,
      parseWire(llmTenantRouteTable.setMemberPolicy.response, policy, "llm member policy"),
    );
  });

  routes.get(`${TENANT_PREFIX}/effective-policy`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.readPolicy);
    if (auth instanceof Response) return auth;
    const query = parseQuery(
      llmPolicyScopeQuerySchema.safeParse(c.req.query()),
      "llm effective policy query",
    );
    // No implicit user: management may preview org-level (no member layer) or a named member.
    const policy = await service.getEffectivePolicy({
      orgId: target.orgId,
      userId: query.userId ?? null,
      agentType: query.agentType ?? null,
      channel: query.channel ?? null,
    });
    return ok(
      c,
      parseWire(llmTenantRouteTable.effectivePolicy.response, policy, "llm effective policy"),
    );
  });

  // -------------------------------------------------------------------------
  // Composer eligibility (actor-scoped) and usage (own / org)
  // -------------------------------------------------------------------------

  routes.get(`${TENANT_PREFIX}/composer-eligibility`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.composer);
    if (auth instanceof Response) return auth;
    const query = parseQuery(
      llmPolicyScopeQuerySchema.safeParse(c.req.query()),
      "llm composer eligibility query",
    );
    // The actor's own eligibility by default. Naming another member is a management preview, not
    // something a plain agent creator may do.
    let userId = auth.userId;
    if (query.userId && query.userId !== auth.userId) {
      if (!auth.hasAny(TENANT_LLM_PERMISSIONS.readPolicy)) {
        return c.json({ error: "Forbidden" }, 403);
      }
      userId = query.userId;
    }
    const eligibility = await service.getComposerEligibility({
      orgId: target.orgId,
      userId,
      agentType: query.agentType ?? null,
      channel: query.channel ?? null,
    });
    return ok(
      c,
      parseWire(
        llmTenantRouteTable.composerEligibility.response,
        eligibility,
        "llm composer eligibility",
      ),
    );
  });

  routes.get(`${TENANT_PREFIX}/usage`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const query = parseQuery(llmTenantUsageQuerySchema.safeParse(c.req.query()), "llm usage query");
    const scope = query.scope ?? "own";
    let userId: string | undefined;
    if (scope === "own") {
      const auth = await requireTenantHuman(c);
      if (auth instanceof Response) return auth;
      // Own scope is the acting user only; asking for another member is a refusal, not a silent
      // narrowing (the caller should use scope=org, which needs a management permission).
      if (query.userId && query.userId !== auth.userId) {
        throw new ValidationError("userId", "own usage scope is limited to the acting user");
      }
      userId = auth.userId;
    } else {
      const auth = await requireTenantLlmActor(c, TENANT_LLM_PERMISSIONS.readPolicy);
      if (auth instanceof Response) return auth;
      userId = query.userId;
    }
    const limit = query.limit ?? 500;
    const filters = {
      orgId: target.orgId,
      ...(query.period ? { period: query.period } : {}),
      ...(query.from ? { from: new Date(query.from) } : {}),
      ...(query.to ? { to: new Date(query.to) } : {}),
      ...(userId ? { userId } : {}),
      ...(query.credentialId ? { credentialId: query.credentialId } : {}),
      ...(query.providerId ? { providerId: query.providerId } : {}),
      ...(query.funding ? { funding: query.funding } : {}),
      ...(query.model ? { model: query.model } : {}),
    };
    const [summary, rows] = await Promise.all([
      service.getUsageSummary(filters),
      service.listUsage({ ...filters, limit }),
    ]);
    return ok(
      c,
      parseWire(llmTenantRouteTable.usage.response, { summary, rows, limit }, "llm usage"),
    );
  });

  return routes;
}
