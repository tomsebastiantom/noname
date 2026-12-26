import {
  LLM_USAGE_DEFAULT_LIMIT,
  LLM_USAGE_MAX_LIMIT,
  type LlmProviderDto,
  type LlmProviderTestResult,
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
  llmOrgRouteTable,
  llmOrgUsageQuerySchema,
  llmPolicyScopeQuerySchema,
  llmProviderCreateInputSchema,
  llmProviderModelImportInputSchema,
  llmProviderModelPreviewInputSchema,
  llmProviderUpdateInputSchema,
} from "@noname/contracts";
import { type Context, Hono } from "hono";
import { ValidationError } from "../../../kernel/errors/domain-error";
import {
  type CursorCodec,
  lazyCursorCodecFromEnv,
  parsePageQuery,
  parsePageRequest,
} from "../../../kernel/http/pagination";
import { parseWire } from "../../../kernel/http/parsed-response";
import { created, notFound, ok } from "../../../kernel/http/respond";
import { assertActingOrg } from "../../../platform/acting-org";
import { parseBody, parseQuery } from "../../../platform/parse-body";
import type { StoreSlugResolver } from "../../../platform/site-id";
import { resolveRouteOrgId } from "../../../platform/site-id";
import { isUuidText } from "../ids";
import type { ProviderCredentialVerification } from "../ports";
import type { LlmService } from "../service";
import {
  assertLlmUsageCursorPosition,
  LLM_USAGE_CURSOR_KIND,
  type LlmUsageCursorPosition,
  llmUsageFingerprint,
  resolveUsagePeriod,
} from "../usage";
import { type LlmAuditSink, writeLlmAudit } from "./audit";
import { readOptionalJson } from "./body";
import { ORG_LLM_PERMISSIONS, requireOrgHuman, requireOrgLlmActor } from "./guards";
import { projectOrgUsagePage } from "./usage-projection";

export interface LlmOrgRouteDeps {
  service: LlmService;
  audit: LlmAuditSink;
  /**
   * Resolves the `:orgId` **store slug** to the org id. Production wires the tenant settings
   * service (the same resolver the legacy integrations routes use); **required** so a mount that
   * forgets it fails to compile rather than silently accepting raw org ids. Tests wire a slug map.
   */
  orgResolver: StoreSlugResolver;
  /** Shared cursor codec; absent resolves the env-configured codec lazily (only when a cursor is sent). */
  cursorCodec?: CursorCodec;
}

const ORG_PREFIX = "/:orgId/llm";

/**
 * Org-facing LLM API (`/api/integrations/:orgId/llm/...`, RFC-LLM §10/§11).
 *
 * `:orgId` is the org's **public store slug** (resolved through the tenant settings service in
 * production; `platform` maps to the platform org). Every handler resolves the org, joins it with
 * `assertActingOrg` (cross-org → 404, never a hint), then checks a human permission before touching
 * the service. Credentials/providers/models need `integrations:manage`; policy writes need an
 * agent-policy permission; usage has an `own` scope any member may read for themselves. Mutations
 * are audited with the human actor; responses are the redacted DTOs from `@noname/contracts`.
 *
 * Two projections keep platform internals off this surface (RFC §6.4/§10):
 * - platform provider rows are visible (BYOK may target them) but report `baseUrl: null`,
 *   `capabilities: {}` and `createdBy: null`; the endpoint test result redacts `baseUrl` too;
 * - usage redacts platform credential ids (rows → `credentialId: null`; summary buckets collapse
 *   under `"platform"`) and refuses a `credentialId` filter that is not an org BYOK credential.
 */
export function createLlmOrgRoutes(deps: LlmOrgRouteDeps): Hono {
  const { service, audit } = deps;
  const routes = new Hono();
  const codec = (): CursorCodec => deps.cursorCodec ?? lazyCursorCodecFromEnv();

  /** Resolve the target org from the segment (store slug) and refuse a cross-org caller. */
  async function routeOrg(c: Context): Promise<{ orgId: string } | Response> {
    const segment = c.req.param("orgId");
    const orgId = segment ? await resolveRouteOrgId(deps.orgResolver, segment) : null;
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    return { orgId };
  }

  /** Platform provider internals stay internal: no base URL, capabilities or creator id. */
  function projectOrgProvider(provider: LlmProviderDto): LlmProviderDto {
    if (provider.scope !== "platform") return provider;
    return { ...provider, baseUrl: null, capabilities: {}, createdBy: null };
  }

  // -------------------------------------------------------------------------
  // Providers (org-scoped writes; platform providers are visible read-only)
  // -------------------------------------------------------------------------

  routes.get(`${ORG_PREFIX}/providers`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const providers = (await service.listProviders({ scope: "org", orgId: target.orgId })).map(
      projectOrgProvider,
    );
    return ok(c, parseWire(llmOrgRouteTable.providers.response, { providers }, "llm providers"));
  });

  routes.post(`${ORG_PREFIX}/providers`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials);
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
      parseWire(llmOrgRouteTable.createProvider.response, provider, "llm provider"),
    );
  });

  routes.patch(`${ORG_PREFIX}/providers/:providerId`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials);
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
    return ok(c, parseWire(llmOrgRouteTable.updateProvider.response, provider, "llm provider"));
  });

  // -------------------------------------------------------------------------
  // Credentials (BYOK only; platform governance fields are rejected at the wire)
  // -------------------------------------------------------------------------

  routes.get(`${ORG_PREFIX}/credentials`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const credentials = await service.listCredentials({ scope: "org", orgId: target.orgId });
    return ok(
      c,
      parseWire(llmOrgRouteTable.credentials.response, { credentials }, "llm credentials"),
    );
  });

  routes.get(`${ORG_PREFIX}/credentials/:credentialId`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const credential = await service.getCredential({
      scope: "org",
      orgId: target.orgId,
      credentialId: c.req.param("credentialId"),
    });
    return ok(c, parseWire(llmOrgRouteTable.credential.response, credential, "llm credential"));
  });

  routes.post(`${ORG_PREFIX}/credentials`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    // Strict BYOK wire schema (L1 review finding 2): funding/trial/expiresAt cannot be self-declared.
    const body = parseBody(
      llmOrgCredentialCreateInputSchema.safeParse(await c.req.json()),
      "llm credential",
    );
    let verification: ProviderCredentialVerification | undefined;
    const credential = await service.createCredential({
      scope: "org",
      orgId: target.orgId,
      body,
      actorId: auth.userId,
      onVerification: (result) => {
        verification = result;
      },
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
        ...(verification
          ? {
              credentialVerified: verification.credentialVerified,
              verificationMethod: verification.verificationMethod,
            }
          : {}),
      },
    });
    return created(
      c,
      parseWire(llmOrgRouteTable.createCredential.response, credential, "llm credential"),
    );
  });

  routes.patch(`${ORG_PREFIX}/credentials/:credentialId`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    // Strict update schema: funding/trial/expiresAt/status (platform governance) are a 400 here.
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
      parseWire(llmOrgRouteTable.updateCredential.response, credential, "llm credential"),
    );
  });

  routes.post(`${ORG_PREFIX}/credentials/:credentialId/rotate`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const body = parseBody(
      llmCredentialRotateInputSchema.safeParse(await c.req.json()),
      "llm credential rotation",
    );
    let verification: ProviderCredentialVerification | undefined;
    const credential = await service.rotateCredential({
      scope: "org",
      orgId: target.orgId,
      credentialId: c.req.param("credentialId"),
      body,
      actorId: auth.userId,
      onVerification: (result) => {
        verification = result;
      },
    });
    await writeLlmAudit(audit, {
      orgId: target.orgId,
      action: "llm.credential.rotated",
      actorType: "user",
      actorId: auth.userId,
      subjectType: "llm.credential",
      subjectId: credential.id,
      metadata: {
        credentialId: credential.id,
        last4: credential.last4,
        ...(verification
          ? {
              credentialVerified: verification.credentialVerified,
              verificationMethod: verification.verificationMethod,
            }
          : {}),
      },
    });
    return ok(
      c,
      parseWire(llmOrgRouteTable.rotateCredential.response, credential, "llm credential"),
    );
  });

  routes.post(`${ORG_PREFIX}/credentials/:credentialId/disable`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials);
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
      parseWire(llmOrgRouteTable.disableCredential.response, credential, "llm credential"),
    );
  });

  routes.post(`${ORG_PREFIX}/credentials/:credentialId/enable`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials);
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
      parseWire(llmOrgRouteTable.enableCredential.response, credential, "llm credential"),
    );
  });

  routes.post(`${ORG_PREFIX}/credentials/:credentialId/revoke`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials);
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
      parseWire(llmOrgRouteTable.revokeCredential.response, credential, "llm credential"),
    );
  });

  routes.post(`${ORG_PREFIX}/credentials/:credentialId/test`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials);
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
    // A platform provider's base URL is a platform internal (it may be an http/private proxy):
    // the org sees the test outcome and models, never the endpoint.
    const providers = await service.listProviders({ scope: "org", orgId: target.orgId });
    const provider = providers.find((entry) => entry.id === result.providerId);
    const projected: LlmProviderTestResult =
      provider?.scope === "platform" ? { ...result, baseUrl: null } : result;
    await writeLlmAudit(audit, {
      orgId: target.orgId,
      action: "llm.credential.tested",
      actorType: "user",
      actorId: auth.userId,
      subjectType: "llm.credential",
      subjectId: credentialId,
      metadata: {
        credentialId,
        providerId: projected.providerId,
        modelCount: projected.models.length,
        draftKey: body.apiKey !== undefined,
        credentialVerified: projected.credentialVerified,
        verificationMethod: projected.verificationMethod,
      },
    });
    return ok(
      c,
      parseWire(llmOrgRouteTable.testCredential.response, projected, "llm credential test"),
    );
  });

  routes.post(`${ORG_PREFIX}/providers/:providerId/models:preview`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const body = parseBody(
      llmProviderModelPreviewInputSchema.safeParse(await readOptionalJson(c)),
      "llm provider model preview",
    );
    const providerId = c.req.param("providerId");
    const result = await service.previewProviderModels({
      orgId: target.orgId,
      providerId,
      body,
    });
    // The service already projects a platform provider's base URL to null for an org caller; no
    // credential or model row is written by a preview.
    await writeLlmAudit(audit, {
      orgId: target.orgId,
      action: "llm.provider.models_previewed",
      actorType: "user",
      actorId: auth.userId,
      subjectType: "llm.provider",
      subjectId: providerId,
      metadata: {
        providerId,
        modelCount: result.models.length,
        credentialVerified: result.credentialVerified,
        verificationMethod: result.verificationMethod,
      },
    });
    return ok(
      c,
      parseWire(
        llmOrgRouteTable.previewProviderModels.response,
        result,
        "llm provider model preview",
      ),
    );
  });

  routes.post(`${ORG_PREFIX}/providers/:providerId/models:import`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const body = parseBody(
      llmProviderModelImportInputSchema.safeParse(await c.req.json()),
      "llm provider model import",
    );
    const providerId = c.req.param("providerId");
    const models = await service.importFetchedModels({
      scope: "org",
      orgId: target.orgId,
      providerId,
      body,
    });
    await writeLlmAudit(audit, {
      orgId: target.orgId,
      action: "llm.provider.models_imported",
      actorType: "user",
      actorId: auth.userId,
      subjectType: "llm.provider",
      subjectId: providerId,
      metadata: {
        providerId,
        requested: body.models.length,
        modelIds: body.models.map((entry) => entry.modelId).slice(0, 20),
      },
    });
    return ok(
      c,
      parseWire(llmOrgRouteTable.importProviderModels.response, { models }, "llm models"),
    );
  });

  routes.post(`${ORG_PREFIX}/credentials/:credentialId/models:refresh`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const credentialId = c.req.param("credentialId");
    const result = await service.requestModelRefresh({
      scope: "org",
      orgId: target.orgId,
      credentialId,
      actorId: auth.userId,
      actorType: "user",
      auditOrgId: target.orgId,
    });
    await writeLlmAudit(audit, {
      orgId: target.orgId,
      action: "llm.credential.models_refresh_requested",
      actorType: "user",
      actorId: auth.userId,
      subjectType: "llm.credential",
      subjectId: credentialId,
      metadata: {
        credentialId,
        providerId: result.attempt.providerId,
        enqueued: result.enqueued,
        attemptStatus: result.attempt.status,
      },
    });
    return ok(
      c,
      parseWire(
        llmOrgRouteTable.refreshCredentialModels.response,
        result.attempt,
        "llm model refresh",
      ),
      202,
    );
  });

  routes.get(`${ORG_PREFIX}/credentials/:credentialId/models:refresh`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const credentialId = c.req.param("credentialId");
    const attempt = await service.getModelRefreshAttempt({
      scope: "org",
      orgId: target.orgId,
      credentialId,
    });
    if (!attempt) return notFound(c, "No model refresh attempt exists yet");
    return ok(
      c,
      parseWire(
        llmOrgRouteTable.refreshCredentialModelsStatus.response,
        attempt,
        "llm model refresh attempt",
      ),
    );
  });

  // -------------------------------------------------------------------------
  // Models (catalogue writes require an org-owned provider; L1 enforces ownership)
  // -------------------------------------------------------------------------

  routes.get(`${ORG_PREFIX}/models`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials);
    if (auth instanceof Response) return auth;
    const query = parseQuery(llmModelListQuerySchema.safeParse(c.req.query()), "llm models query");
    const models = await service.listModels({
      scope: "org",
      orgId: target.orgId,
      ...(query.providerId ? { providerId: query.providerId } : {}),
    });
    return ok(c, parseWire(llmOrgRouteTable.models.response, { models }, "llm models"));
  });

  routes.post(`${ORG_PREFIX}/models`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials);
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
    return created(c, parseWire(llmOrgRouteTable.addModel.response, model, "llm model"));
  });

  routes.patch(`${ORG_PREFIX}/models/availability`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials);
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
    return ok(c, parseWire(llmOrgRouteTable.setModelAvailability.response, model, "llm model"));
  });

  // -------------------------------------------------------------------------
  // Policy: org defaults/limits/overrides, per-member policy, effective policy
  // -------------------------------------------------------------------------

  routes.get(`${ORG_PREFIX}/policy`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.readPolicy);
    if (auth instanceof Response) return auth;
    const policy = await service.getOrgPolicy(target.orgId);
    return ok(c, parseWire(llmOrgRouteTable.policy.response, policy, "llm org policy"));
  });

  routes.patch(`${ORG_PREFIX}/policy`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.writePolicy);
    if (auth instanceof Response) return auth;
    // Strict org schema: platform governance fields (hardCaps/fundingOverride/trialEnd/
    // credentialIds/...) are a 400 here, never silently stripped.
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
    return ok(c, parseWire(llmOrgRouteTable.updatePolicy.response, policy, "llm org policy"));
  });

  routes.get(`${ORG_PREFIX}/members/:userId/policy`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.readPolicy);
    if (auth instanceof Response) return auth;
    const policy = await service.getOrgMemberPolicy(target.orgId, c.req.param("userId"));
    return ok(
      c,
      parseWire(llmOrgRouteTable.memberPolicy.response, { policy }, "llm member policy"),
    );
  });

  routes.put(`${ORG_PREFIX}/members/:userId/policy`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.writePolicy);
    if (auth instanceof Response) return auth;
    const userId = c.req.param("userId");
    const body = parseBody(
      llmOrgMemberPolicyInputSchema.safeParse(await c.req.json()),
      "llm member policy",
    );
    // Merge semantics (L1): omitted fields keep the stored value, `null` clears, supplied arrays
    // replace, and `limits` merges field-by-field.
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
    return ok(c, parseWire(llmOrgRouteTable.setMemberPolicy.response, policy, "llm member policy"));
  });

  routes.get(`${ORG_PREFIX}/effective-policy`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.readPolicy);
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
      parseWire(llmOrgRouteTable.effectivePolicy.response, policy, "llm effective policy"),
    );
  });

  // -------------------------------------------------------------------------
  // Composer eligibility (actor-scoped) and usage (own / org)
  // -------------------------------------------------------------------------

  routes.get(`${ORG_PREFIX}/composer-eligibility`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.composer);
    if (auth instanceof Response) return auth;
    const query = parseQuery(
      llmPolicyScopeQuerySchema.safeParse(c.req.query()),
      "llm composer eligibility query",
    );
    // The actor's own eligibility by default. Naming another member is a management preview, not
    // something a plain agent creator may do.
    let userId = auth.userId;
    if (query.userId && query.userId !== auth.userId) {
      if (!auth.hasAny(ORG_LLM_PERMISSIONS.readPolicy)) {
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
        llmOrgRouteTable.composerEligibility.response,
        eligibility,
        "llm composer eligibility",
      ),
    );
  });

  routes.get(`${ORG_PREFIX}/usage`, async (c) => {
    const target = await routeOrg(c);
    if (target instanceof Response) return target;
    const parsed = llmOrgUsageQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      // Limit/cursor shape failures keep the shared named errors (`INVALID_PAGE_LIMIT` /
      // `INVALID_CURSOR`); filter failures are ordinary validation errors.
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, {
          defaultLimit: LLM_USAGE_DEFAULT_LIMIT,
          maxLimit: LLM_USAGE_MAX_LIMIT,
        });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "llm usage query",
        issue?.message ?? "Invalid llm usage query",
      );
    }
    const query = parsed.data;
    const scope = query.scope ?? "own";
    let userId: string | undefined;
    if (scope === "own") {
      const auth = await requireOrgHuman(c);
      if (auth instanceof Response) return auth;
      // Own scope is the acting user only; asking for another member is a refusal, not a silent
      // narrowing (the caller should use scope=org, which needs a management permission).
      if (query.userId && query.userId !== auth.userId) {
        throw new ValidationError("userId", "own usage scope is limited to the acting user");
      }
      userId = auth.userId;
    } else {
      const auth = await requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.readPolicy);
      if (auth instanceof Response) return auth;
      userId = query.userId;
    }

    // The org's own BYOK credential ids: the only credential ids this surface may show, name in a
    // filter, or keep in the summary. Every platform credential id is opaque here.
    const credentials = await service.listCredentials({ scope: "org", orgId: target.orgId });
    const byokCredentialIds = new Set(credentials.map((credential) => credential.id));
    // `credentialId`/`providerId` name Postgres uuid columns: a non-UUID filter is a 400, never a
    // 22P02 → 500 (and the BYOK set contains real ids only). Never echo the supplied value: a
    // platform credential id must not be confirmable here.
    if (query.providerId && !isUuidText(query.providerId)) {
      throw new ValidationError("providerId", "providerId must be a UUID");
    }
    if (
      query.credentialId &&
      (!isUuidText(query.credentialId) || !byokCredentialIds.has(query.credentialId))
    ) {
      throw new ValidationError(
        "credentialId",
        "credentialId must name one of this organization's own BYOK credentials",
      );
    }

    const from = query.from ? new Date(query.from) : undefined;
    const to = query.to ? new Date(query.to) : undefined;
    // Resolve ONE clock instant and ONE effective month for this request. The period is then part
    // of the filters, the cursor fingerprint, the page read and the summary — a cursor minted in
    // month M is refused in M+1 (`INVALID_CURSOR`) instead of silently re-scoping to the new month,
    // and page + summary always describe the same month.
    const current = service.now();
    const effectivePeriod = resolveUsagePeriod({ period: query.period, from, to }, current);
    const filters = {
      orgId: target.orgId,
      ...(effectivePeriod ? { period: effectivePeriod } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(userId ? { userId } : {}),
      ...(query.credentialId ? { credentialId: query.credentialId } : {}),
      ...(query.providerId ? { providerId: query.providerId } : {}),
      ...(query.funding ? { funding: query.funding } : {}),
      ...(query.model ? { model: query.model } : {}),
    };
    const fingerprint = llmUsageFingerprint({
      orgId: target.orgId,
      scope,
      ...(effectivePeriod ? { period: effectivePeriod } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(userId ? { userId } : {}),
      ...(query.credentialId ? { credentialId: query.credentialId } : {}),
      ...(query.providerId ? { providerId: query.providerId } : {}),
      ...(query.funding ? { funding: query.funding } : {}),
      ...(query.model ? { model: query.model } : {}),
    });

    let limit = query.limit;
    let position: LlmUsageCursorPosition | null = null;
    if (query.cursor !== undefined) {
      // Decode only when a cursor is sent: first/final pages need no cursor key material.
      const request = parsePageRequest<LlmUsageCursorPosition>(c, {
        codec: codec(),
        kind: LLM_USAGE_CURSOR_KIND,
        fingerprint,
        defaultLimit: LLM_USAGE_DEFAULT_LIMIT,
        maxLimit: LLM_USAGE_MAX_LIMIT,
      });
      limit = request.limit;
      position = request.position === null ? null : assertLlmUsageCursorPosition(request.position);
    }
    const [page, summary] = await Promise.all([
      service.listUsagePage(
        { ...filters, now: current },
        { limit, position },
        { codec: codec(), fingerprint },
      ),
      service.getUsageSummary({ ...filters, now: current }),
    ]);
    const projected = projectOrgUsagePage(
      { items: page.items, nextCursor: page.nextCursor, summary },
      byokCredentialIds,
    );
    return ok(c, parseWire(llmOrgRouteTable.usage.response, projected, "llm usage"));
  });

  return routes;
}
