import {
  llmCredentialCreateInputSchema,
  llmCredentialReasonInputSchema,
  llmCredentialRotateInputSchema,
  llmCredentialStatusActionSchema,
  llmCredentialTestInputSchema,
  llmCredentialUpdateInputSchema,
  llmModelAvailabilityPatchSchema,
  llmModelCreateInputSchema,
  llmModelListQuerySchema,
  llmPlatformCredentialGovernanceInputSchema,
  llmPlatformOrgPolicyInputSchema,
  llmPlatformPolicyInputSchema,
  llmPlatformRouteTable,
  llmPlatformUsageQuerySchema,
  llmPolicyScopeQuerySchema,
  llmProviderCreateInputSchema,
  llmProviderUpdateInputSchema,
} from "@noname/contracts";
import { type Context, Hono } from "hono";
import { parseWire } from "../../../kernel/http/parsed-response";
import { created, ok } from "../../../kernel/http/respond";
import { getOrgId } from "../../../platform/org";
import { parseBody, parseQuery } from "../../../platform/parse-body";
import type { LlmService } from "../service";
import { type LlmAuditEvent, type LlmAuditSink, writeLlmAudit } from "./audit";
import { readOptionalJson } from "./body";
import { requireLlmOperator } from "./guards";

export interface LlmPlatformRouteDeps {
  service: LlmService;
  audit: LlmAuditSink;
}

/**
 * Platform LLM API (`/api/platform/llm`, RFC-LLM §10/§11).
 *
 * Every handler first runs `requireLlmOperator` — `requirePlatformOperator` (platform org +
 * `platform_operator` role) and then `platform:llm_manage`, a platform-only permission no tenant
 * role may hold. Mutations are audited into the platform org with the acting operator as a service
 * actor; tenant orgs are addressed by opaque `:orgId` segments for per-org overrides and usage.
 * Responses are the redacted DTOs from `@noname/contracts`; secrets and Vault paths never cross
 * the wire.
 */
export function createLlmPlatformRoutes(deps: LlmPlatformRouteDeps): Hono {
  const { service, audit } = deps;
  const routes = new Hono();

  /** Audit one committed platform mutation in the platform org (where the operator acts). */
  async function auditOperator(
    c: Context,
    operator: { userId: string },
    event: Omit<LlmAuditEvent, "orgId" | "actorType" | "actorId">,
  ): Promise<void> {
    await writeLlmAudit(audit, {
      orgId: getOrgId(c),
      actorType: "service",
      actorId: operator.userId,
      ...event,
    });
  }

  // -------------------------------------------------------------------------
  // Providers (list/create/update; retirement is `status: "disabled"`, never delete)
  // -------------------------------------------------------------------------

  routes.get("/providers", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const providers = await service.listProviders({ scope: "platform", orgId: null });
    return ok(
      c,
      parseWire(llmPlatformRouteTable.providers.response, { providers }, "llm providers"),
    );
  });

  routes.post("/providers", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const body = parseBody(
      llmProviderCreateInputSchema.safeParse(await c.req.json()),
      "llm provider",
    );
    const provider = await service.createProvider({
      scope: "platform",
      orgId: null,
      body,
      actorId: operator.userId,
    });
    await auditOperator(c, operator, {
      action: "platform.llm.provider.created",
      subjectType: "llm.provider",
      subjectId: provider.id,
      metadata: { providerId: provider.id, name: provider.name, kind: provider.kind },
    });
    return created(
      c,
      parseWire(llmPlatformRouteTable.createProvider.response, provider, "llm provider"),
    );
  });

  routes.patch("/providers/:providerId", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const body = parseBody(
      llmProviderUpdateInputSchema.safeParse(await c.req.json()),
      "llm provider",
    );
    const provider = await service.updateProvider({
      providerId: c.req.param("providerId"),
      scope: "platform",
      orgId: null,
      body,
      actorId: operator.userId,
    });
    await auditOperator(c, operator, {
      action: "platform.llm.provider.updated",
      subjectType: "llm.provider",
      subjectId: provider.id,
      metadata: { providerId: provider.id, changed: Object.keys(body).sort() },
    });
    return ok(
      c,
      parseWire(llmPlatformRouteTable.updateProvider.response, provider, "llm provider"),
    );
  });

  // -------------------------------------------------------------------------
  // Platform credentials (create/update/governance/status/rotate/revoke/test/refresh)
  // -------------------------------------------------------------------------

  routes.get("/credentials", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const credentials = await service.listCredentials({ scope: "platform", orgId: null });
    return ok(
      c,
      parseWire(llmPlatformRouteTable.credentials.response, { credentials }, "llm credentials"),
    );
  });

  routes.get("/credentials/:credentialId", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const credential = await service.getCredential({
      scope: "platform",
      orgId: null,
      credentialId: c.req.param("credentialId"),
    });
    return ok(
      c,
      parseWire(llmPlatformRouteTable.credential.response, credential, "llm credential"),
    );
  });

  routes.post("/credentials", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const body = parseBody(
      llmCredentialCreateInputSchema.safeParse(await c.req.json()),
      "llm credential",
    );
    const credential = await service.createCredential({
      scope: "platform",
      orgId: null,
      body,
      actorId: operator.userId,
    });
    await auditOperator(c, operator, {
      action: "platform.llm.credential.created",
      subjectType: "llm.credential",
      subjectId: credential.id,
      metadata: {
        credentialId: credential.id,
        providerId: credential.providerId,
        label: credential.label,
        funding: credential.funding,
        trial: credential.trial,
        last4: credential.last4,
      },
    });
    return created(
      c,
      parseWire(llmPlatformRouteTable.createCredential.response, credential, "llm credential"),
    );
  });

  routes.patch("/credentials/:credentialId", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const body = parseBody(
      llmCredentialUpdateInputSchema.safeParse(await c.req.json()),
      "llm credential",
    );
    const credential = await service.updateCredential({
      scope: "platform",
      orgId: null,
      credentialId: c.req.param("credentialId"),
      body,
      actorId: operator.userId,
    });
    await auditOperator(c, operator, {
      action: "platform.llm.credential.updated",
      subjectType: "llm.credential",
      subjectId: credential.id,
      metadata: { credentialId: credential.id, changed: Object.keys(body).sort() },
    });
    return ok(
      c,
      parseWire(llmPlatformRouteTable.updateCredential.response, credential, "llm credential"),
    );
  });

  routes.patch("/credentials/:credentialId/governance", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const body = parseBody(
      llmPlatformCredentialGovernanceInputSchema.safeParse(await c.req.json()),
      "llm credential governance",
    );
    const credential = await service.updateCredentialGovernance({
      scope: "platform",
      orgId: null,
      credentialId: c.req.param("credentialId"),
      body,
      actorId: operator.userId,
    });
    await auditOperator(c, operator, {
      action: "platform.llm.credential.governance_updated",
      subjectType: "llm.credential",
      subjectId: credential.id,
      metadata: {
        credentialId: credential.id,
        changed: Object.keys(body).sort(),
        funding: credential.funding,
        trial: credential.trial,
        expiresAt: credential.expiresAt,
      },
    });
    return ok(
      c,
      parseWire(
        llmPlatformRouteTable.updateCredentialGovernance.response,
        credential,
        "llm credential",
      ),
    );
  });

  routes.post("/credentials/:credentialId/status", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const body = parseBody(
      llmCredentialStatusActionSchema.safeParse(await c.req.json()),
      "llm credential status",
    );
    const credential = await service.setCredentialStatus({
      scope: "platform",
      orgId: null,
      credentialId: c.req.param("credentialId"),
      status: body.status,
      reason: body.reason ?? null,
      actorId: operator.userId,
    });
    await auditOperator(c, operator, {
      action: "platform.llm.credential.status_changed",
      subjectType: "llm.credential",
      subjectId: credential.id,
      metadata: { credentialId: credential.id, status: credential.status },
      ...(body.reason ? { reason: body.reason } : {}),
    });
    return ok(
      c,
      parseWire(llmPlatformRouteTable.setCredentialStatus.response, credential, "llm credential"),
    );
  });

  routes.post("/credentials/:credentialId/rotate", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const body = parseBody(
      llmCredentialRotateInputSchema.safeParse(await c.req.json()),
      "llm credential rotation",
    );
    const credential = await service.rotateCredential({
      scope: "platform",
      orgId: null,
      credentialId: c.req.param("credentialId"),
      body,
      actorId: operator.userId,
    });
    await auditOperator(c, operator, {
      action: "platform.llm.credential.rotated",
      subjectType: "llm.credential",
      subjectId: credential.id,
      metadata: { credentialId: credential.id, last4: credential.last4 },
    });
    return ok(
      c,
      parseWire(llmPlatformRouteTable.rotateCredential.response, credential, "llm credential"),
    );
  });

  routes.post("/credentials/:credentialId/revoke", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const body = parseBody(
      llmCredentialReasonInputSchema.safeParse(await readOptionalJson(c)),
      "llm credential revoke",
    );
    const credential = await service.revokeCredential({
      scope: "platform",
      orgId: null,
      credentialId: c.req.param("credentialId"),
      reason: body.reason ?? null,
      actorId: operator.userId,
    });
    await auditOperator(c, operator, {
      action: "platform.llm.credential.revoked",
      subjectType: "llm.credential",
      subjectId: credential.id,
      metadata: { credentialId: credential.id },
      ...(body.reason ? { reason: body.reason } : {}),
    });
    return ok(
      c,
      parseWire(llmPlatformRouteTable.revokeCredential.response, credential, "llm credential"),
    );
  });

  routes.post("/credentials/:credentialId/test", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const parsed = llmCredentialTestInputSchema.safeParse(await readOptionalJson(c));
    const body = parseBody(parsed, "llm credential test");
    const credentialId = c.req.param("credentialId");
    const result = await service.testCredential({
      scope: "platform",
      orgId: null,
      credentialId,
      body,
    });
    await auditOperator(c, operator, {
      action: "platform.llm.credential.tested",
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
      parseWire(llmPlatformRouteTable.testCredential.response, result, "llm credential test"),
    );
  });

  routes.post("/credentials/:credentialId/models:refresh", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const credentialId = c.req.param("credentialId");
    const result = await service.refreshModels({
      scope: "platform",
      orgId: null,
      credentialId,
    });
    await auditOperator(c, operator, {
      action: "platform.llm.credential.models_refreshed",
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
      parseWire(
        llmPlatformRouteTable.refreshCredentialModels.response,
        result,
        "llm model refresh",
      ),
    );
  });

  // -------------------------------------------------------------------------
  // Models (platform catalogue)
  // -------------------------------------------------------------------------

  routes.get("/models", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const query = parseQuery(llmModelListQuerySchema.safeParse(c.req.query()), "llm models query");
    const models = await service.listModels({
      scope: "platform",
      orgId: null,
      ...(query.providerId ? { providerId: query.providerId } : {}),
    });
    return ok(c, parseWire(llmPlatformRouteTable.models.response, { models }, "llm models"));
  });

  routes.post("/models", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const body = parseBody(llmModelCreateInputSchema.safeParse(await c.req.json()), "llm model");
    const model = await service.addManualModel({ scope: "platform", orgId: null, body });
    await auditOperator(c, operator, {
      action: "platform.llm.model.added",
      subjectType: "llm.model",
      subjectId: model.id,
      metadata: { providerId: model.providerId, modelId: model.modelId, source: model.source },
    });
    return created(c, parseWire(llmPlatformRouteTable.addModel.response, model, "llm model"));
  });

  routes.patch("/models/availability", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const body = parseBody(
      llmModelAvailabilityPatchSchema.safeParse(await c.req.json()),
      "llm model availability",
    );
    const model = await service.setModelAvailability({
      scope: "platform",
      orgId: null,
      providerId: body.providerId,
      modelId: body.modelId,
      body: { available: body.available },
    });
    await auditOperator(c, operator, {
      action: "platform.llm.model.availability_updated",
      subjectType: "llm.model",
      subjectId: model.id,
      metadata: {
        providerId: model.providerId,
        modelId: model.modelId,
        available: model.available,
      },
    });
    return ok(
      c,
      parseWire(llmPlatformRouteTable.setModelAvailability.response, model, "llm model"),
    );
  });

  // -------------------------------------------------------------------------
  // Platform policy (defaults + hard caps) and per-org overrides
  // -------------------------------------------------------------------------

  routes.get("/policy", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const policy = await service.getPlatformPolicy();
    return ok(c, parseWire(llmPlatformRouteTable.policy.response, policy, "llm platform policy"));
  });

  routes.put("/policy", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const body = parseBody(
      llmPlatformPolicyInputSchema.safeParse(await c.req.json()),
      "llm platform policy",
    );
    // Merge semantics (L1): PUT here replaces only the fields supplied; omitted fields keep their
    // stored value and an explicit null clears. The contract documents this on the input schema.
    const policy = await service.setPlatformPolicy({ body, actorId: operator.userId });
    await auditOperator(c, operator, {
      action: "platform.llm.policy.updated",
      subjectType: "llm.platform_policy",
      subjectId: "platform",
      metadata: { changed: Object.keys(body).sort() },
    });
    return ok(
      c,
      parseWire(llmPlatformRouteTable.updatePolicy.response, policy, "llm platform policy"),
    );
  });

  routes.get("/orgs/:orgId/policy", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const policy = await service.getPlatformOrgPolicy(c.req.param("orgId"));
    return ok(
      c,
      parseWire(llmPlatformRouteTable.orgPolicy.response, { policy }, "llm org override"),
    );
  });

  routes.put("/orgs/:orgId/policy", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const orgId = c.req.param("orgId");
    const body = parseBody(
      llmPlatformOrgPolicyInputSchema.safeParse(await c.req.json()),
      "llm org override",
    );
    const policy = await service.setPlatformOrgPolicy({ orgId, body, actorId: operator.userId });
    await auditOperator(c, operator, {
      action: "platform.llm.org_policy.updated",
      subjectType: "llm.org_override",
      subjectId: orgId,
      metadata: {
        targetOrgId: orgId,
        changed: Object.keys(body).sort(),
        trialEnd: policy.trialEnd,
        expiresAt: policy.expiresAt,
      },
      ...(body.reason ? { reason: body.reason } : {}),
    });
    return ok(
      c,
      parseWire(llmPlatformRouteTable.setOrgPolicy.response, policy, "llm org override"),
    );
  });

  routes.delete("/orgs/:orgId/policy", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const orgId = c.req.param("orgId");
    await service.deletePlatformOrgPolicy(orgId);
    await auditOperator(c, operator, {
      action: "platform.llm.org_policy.deleted",
      subjectType: "llm.org_override",
      subjectId: orgId,
      metadata: { targetOrgId: orgId },
    });
    return ok(
      c,
      parseWire(
        llmPlatformRouteTable.deleteOrgPolicy.response,
        { deleted: true },
        "llm org override",
      ),
    );
  });

  routes.get("/orgs/:orgId/effective-policy", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const query = parseQuery(
      llmPolicyScopeQuerySchema.safeParse(c.req.query()),
      "llm effective policy query",
    );
    // Effective-limit preview for a tenant: platform routing stays internal (`defaultCredentialId`
    // is always null on the platform path in the DTO), so this never reveals a platform credential.
    const policy = await service.getEffectivePolicy({
      orgId: c.req.param("orgId"),
      userId: query.userId ?? null,
      agentType: query.agentType ?? null,
      channel: query.channel ?? null,
    });
    return ok(
      c,
      parseWire(llmPlatformRouteTable.orgEffectivePolicy.response, policy, "llm effective policy"),
    );
  });

  // -------------------------------------------------------------------------
  // Usage (per tenant; the platform console names the org)
  // -------------------------------------------------------------------------

  routes.get("/usage", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const query = parseQuery(
      llmPlatformUsageQuerySchema.safeParse(c.req.query()),
      "llm usage query",
    );
    const limit = query.limit ?? 500;
    const filters = {
      orgId: query.orgId,
      ...(query.period ? { period: query.period } : {}),
      ...(query.from ? { from: new Date(query.from) } : {}),
      ...(query.to ? { to: new Date(query.to) } : {}),
      ...(query.userId ? { userId: query.userId } : {}),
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
      parseWire(llmPlatformRouteTable.usage.response, { summary, rows, limit }, "llm usage"),
    );
  });

  return routes;
}
