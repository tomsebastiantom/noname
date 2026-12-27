import {
  LLM_USAGE_DEFAULT_LIMIT,
  LLM_USAGE_MAX_LIMIT,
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
  llmPlatformCredentialSetupInputSchema,
  llmPlatformOrgPolicyInputSchema,
  llmPlatformPolicyInputSchema,
  llmPlatformProviderSetupInputSchema,
  llmPlatformProviderSetupPreviewInputSchema,
  llmPlatformRouteTable,
  llmPlatformUsageQuerySchema,
  llmPolicyScopeQuerySchema,
  llmProviderCreateInputSchema,
  llmProviderUpdateInputSchema,
  type LlmSetupVerificationMode,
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
import { getOrgId } from "../../../platform/org";
import { parseBody, parseQuery } from "../../../platform/parse-body";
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
import { type LlmAuditEvent, type LlmAuditSink, writeLlmAudit } from "./audit";
import { readOptionalJson } from "./body";
import { requireLlmOperator } from "./guards";

export interface LlmPlatformRouteDeps {
  service: LlmService;
  audit: LlmAuditSink;
  /**
   * Tenant-directory existence check for `:orgId` segments and the usage `orgId`: true only for a
   * **selectable** org — known, `status:"active"`, `provisioningState:"ready"`, not excluded, not
   * the platform org (the directory's selectability rule). Unknown/deleted/suspended/offboarding/
   * not-ready/excluded/platform-org ids answer 404 with no write and no audit row. Required: a
   * wiring that forgets it fails to compile instead of accepting any id.
   */
  orgExists: (orgId: string) => Promise<boolean>;
  /** Shared cursor codec; absent resolves the env-configured codec lazily (only when a cursor is sent). */
  cursorCodec?: CursorCodec;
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
 *
 * Every per-org route validates the org against the tenant directory (`orgExists`) before reading
 * or writing: unknown/deleted/suspended/offboarding/not-ready/excluded/platform-org ids are a 404
 * with no write and no audit row (the directory's selectability rule). Platform usage keeps full
 * fidelity (real credential ids, including BYOK) — that is also the platform's
 * audited visibility into a tenant's BYOK spend (RFC §4/§8). A direct platform-side BYOK
 * list/rotate/disable support surface is deferred for phase 1 (see docs/progress/L2.md).
 */
export function createLlmPlatformRoutes(deps: LlmPlatformRouteDeps): Hono {
  const { service, audit } = deps;
  const routes = new Hono();
  const codec = (): CursorCodec => deps.cursorCodec ?? lazyCursorCodecFromEnv();

  /** 404 unless the target org is selectable in the tenant directory. */
  async function requireKnownOrg(c: Context, orgId: string): Promise<Response | null> {
    if (await deps.orgExists(orgId)) return null;
    return notFound(c);
  }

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

  /**
   * L120: an explicit `verification:"skip"` never calls onVerification, so the route audits it
   * truthfully as unverified. A required setup keeps the endpoint outcome (and omits it when no
   * callback fired, as before). Both created events also record the requested `verificationMode`
   * so an operator skip is distinguishable from a required save whose provider profile is `none`.
   */
  function setupAuditVerification(
    mode: LlmSetupVerificationMode,
    observed: ProviderCredentialVerification | undefined,
  ): ProviderCredentialVerification | undefined {
    return mode === "skip" ? { credentialVerified: false, verificationMethod: "none" } : observed;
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
  // Guided platform provider setup (L116): draft-key preview + atomic commit
  // -------------------------------------------------------------------------

  routes.post("/provider-setups:preview", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const body = parseBody(
      llmPlatformProviderSetupPreviewInputSchema.safeParse(await c.req.json()),
      "llm provider setup preview",
    );
    // Read-only discovery: the draft key is sent to the provider endpoint and never stored. Audit
    // parity with the tenant preview: a draft key left the server, so record the outcome (never the
    // key or base URL).
    const preview = await service.previewPlatformProviderSetup({ body });
    await auditOperator(c, operator, {
      action: "platform.llm.provider_setup.previewed",
      ...("providerId" in body
        ? {
            subjectType: "llm.provider",
            subjectId: body.providerId,
            metadata: {
              providerId: body.providerId,
              modelCount: preview.models.length,
              credentialVerified: preview.credentialVerified,
              verificationMethod: preview.verificationMethod,
            },
          }
        : {
            subjectType: "llm.provider_setup",
            subjectId: "draft",
            metadata: {
              draftProviderName: body.provider.name,
              draftProviderKind: body.provider.kind,
              modelCount: preview.models.length,
              credentialVerified: preview.credentialVerified,
              verificationMethod: preview.verificationMethod,
            },
          }),
    });
    return ok(
      c,
      parseWire(
        llmPlatformRouteTable.previewProviderSetup.response,
        preview,
        "llm provider setup preview",
      ),
    );
  });

  routes.post("/provider-setups", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const body = parseBody(
      llmPlatformProviderSetupInputSchema.safeParse(await c.req.json()),
      "llm provider setup",
    );
    let verification: ProviderCredentialVerification | undefined;
    const setup = await service.createPlatformProviderSetup({
      body,
      actorId: operator.userId,
      onVerification: (result) => {
        verification = result;
      },
    });
    const auditVerification = setupAuditVerification(body.verification, verification);
    // Exactly one event, after the storage transaction committed. Never emitted before commit.
    await auditOperator(c, operator, {
      action: "platform.llm.provider_setup.created",
      subjectType: "llm.provider_setup",
      subjectId: setup.provider.id,
      metadata: {
        providerId: setup.provider.id,
        credentialId: setup.credential.id,
        modelIds: setup.models.map((model) => model.modelId),
        modelCount: setup.models.length,
        verificationMode: body.verification,
        ...(auditVerification
          ? {
              credentialVerified: auditVerification.credentialVerified,
              verificationMethod: auditVerification.verificationMethod,
            }
          : {}),
      },
    });
    return created(
      c,
      parseWire(llmPlatformRouteTable.createProviderSetup.response, setup, "llm provider setup"),
    );
  });

  // -------------------------------------------------------------------------
  // Guided existing-provider credential setup (L119): Add key with selected models
  // -------------------------------------------------------------------------

  routes.post("/credential-setups", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const body = parseBody(
      llmPlatformCredentialSetupInputSchema.safeParse(await c.req.json()),
      "llm credential setup",
    );
    let verification: ProviderCredentialVerification | undefined;
    const setup = await service.createPlatformCredentialSetup({
      body,
      actorId: operator.userId,
      onVerification: (result) => {
        verification = result;
      },
    });
    const auditVerification = setupAuditVerification(body.verification, verification);
    // Exactly one event, after the credential + model transaction committed. Never before commit.
    await auditOperator(c, operator, {
      action: "platform.llm.credential_setup.created",
      subjectType: "llm.credential_setup",
      subjectId: setup.credential.id,
      metadata: {
        providerId: setup.credential.providerId,
        credentialId: setup.credential.id,
        modelIds: setup.models.map((model) => model.modelId),
        modelCount: setup.models.length,
        verificationMode: body.verification,
        ...(auditVerification
          ? {
              credentialVerified: auditVerification.credentialVerified,
              verificationMethod: auditVerification.verificationMethod,
            }
          : {}),
      },
    });
    return created(
      c,
      parseWire(
        llmPlatformRouteTable.createCredentialSetup.response,
        setup,
        "llm credential setup",
      ),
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
    let verification: ProviderCredentialVerification | undefined;
    const credential = await service.createCredential({
      scope: "platform",
      orgId: null,
      body,
      actorId: operator.userId,
      onVerification: (result) => {
        verification = result;
      },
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
    let verification: ProviderCredentialVerification | undefined;
    const credential = await service.rotateCredential({
      scope: "platform",
      orgId: null,
      credentialId: c.req.param("credentialId"),
      body,
      actorId: operator.userId,
      onVerification: (result) => {
        verification = result;
      },
    });
    await auditOperator(c, operator, {
      action: "platform.llm.credential.rotated",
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
        credentialVerified: result.credentialVerified,
        verificationMethod: result.verificationMethod,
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
    const result = await service.requestModelRefresh({
      scope: "platform",
      orgId: null,
      credentialId,
      actorId: operator.userId,
      actorType: "service",
      auditOrgId: getOrgId(c),
    });
    await auditOperator(c, operator, {
      action: "platform.llm.credential.models_refresh_requested",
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
        llmPlatformRouteTable.refreshCredentialModels.response,
        result.attempt,
        "llm model refresh",
      ),
      202,
    );
  });

  routes.get("/credentials/:credentialId/models:refresh", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const credentialId = c.req.param("credentialId");
    const attempt = await service.getModelRefreshAttempt({
      scope: "platform",
      orgId: null,
      credentialId,
    });
    if (!attempt) return notFound(c, "No model refresh attempt exists yet");
    return ok(
      c,
      parseWire(
        llmPlatformRouteTable.refreshCredentialModelsStatus.response,
        attempt,
        "llm model refresh attempt",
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
    const orgId = c.req.param("orgId");
    const unknown = await requireKnownOrg(c, orgId);
    if (unknown) return unknown;
    const policy = await service.getPlatformOrgPolicy(orgId);
    return ok(
      c,
      parseWire(llmPlatformRouteTable.orgPolicy.response, { policy }, "llm org override"),
    );
  });

  routes.put("/orgs/:orgId/policy", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const orgId = c.req.param("orgId");
    const unknown = await requireKnownOrg(c, orgId);
    if (unknown) return unknown;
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
    const unknown = await requireKnownOrg(c, orgId);
    if (unknown) return unknown;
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
    const orgId = c.req.param("orgId");
    const unknown = await requireKnownOrg(c, orgId);
    if (unknown) return unknown;
    const query = parseQuery(
      llmPolicyScopeQuerySchema.safeParse(c.req.query()),
      "llm effective policy query",
    );
    // Effective-limit preview for a tenant: platform routing stays internal (`defaultCredentialId`
    // is always null on the platform path in the DTO), so this never reveals a platform credential.
    const policy = await service.getEffectivePolicy({
      orgId,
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
  // Usage (per org; the platform console names the org; full fidelity — real credential ids)
  // -------------------------------------------------------------------------

  routes.get("/usage", async (c) => {
    const operator = await requireLlmOperator(c);
    if (operator instanceof Response) return operator;
    const parsed = llmPlatformUsageQuerySchema.safeParse(c.req.query());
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
    // Usage filters name Postgres uuid columns: a non-UUID filter is a 400 (never a 22P02 → 500).
    // The value is not echoed. (The adapter enforces the same rule for direct service callers.)
    for (const field of ["credentialId", "providerId"] as const) {
      const value = query[field];
      if (value !== undefined && !isUuidText(value)) {
        throw new ValidationError(field, `${field} must be a UUID`);
      }
    }
    const unknown = await requireKnownOrg(c, query.orgId);
    if (unknown) return unknown;

    const from = query.from ? new Date(query.from) : undefined;
    const to = query.to ? new Date(query.to) : undefined;
    // ONE clock instant + ONE effective month per request, part of the filters and the cursor
    // binding: a cursor minted in month M is refused in M+1 instead of re-scoping, and page +
    // summary always describe the same month.
    const current = service.now();
    const effectivePeriod = resolveUsagePeriod({ period: query.period, from, to }, current);
    const filters = {
      orgId: query.orgId,
      ...(effectivePeriod ? { period: effectivePeriod } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(query.userId ? { userId: query.userId } : {}),
      ...(query.credentialId ? { credentialId: query.credentialId } : {}),
      ...(query.providerId ? { providerId: query.providerId } : {}),
      ...(query.funding ? { funding: query.funding } : {}),
      ...(query.model ? { model: query.model } : {}),
    };
    const fingerprint = llmUsageFingerprint({
      orgId: query.orgId,
      ...(effectivePeriod ? { period: effectivePeriod } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(query.userId ? { userId: query.userId } : {}),
      ...(query.credentialId ? { credentialId: query.credentialId } : {}),
      ...(query.providerId ? { providerId: query.providerId } : {}),
      ...(query.funding ? { funding: query.funding } : {}),
      ...(query.model ? { model: query.model } : {}),
    });
    let limit = query.limit;
    let position: LlmUsageCursorPosition | null = null;
    if (query.cursor !== undefined) {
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
    return ok(
      c,
      parseWire(
        llmPlatformRouteTable.usage.response,
        { items: page.items, nextCursor: page.nextCursor, summary },
        "llm usage",
      ),
    );
  });

  return routes;
}
