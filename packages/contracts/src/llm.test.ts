import { describe, expect, it } from "vitest";
import { apiDeletedSchema } from "./envelope";
import {
  LLM_ERROR_CODES,
  LLM_MODEL_IMPORT_MAX,
  llmAlertThresholdsSchema,
  llmCredentialCreateInputSchema,
  llmCredentialGovernanceInputSchema,
  llmCredentialReasonInputSchema,
  llmCredentialRotateInputSchema,
  llmCredentialStatusActionSchema,
  llmCredentialTestInputSchema,
  llmCredentialUpdateInputSchema,
  llmErrorCodeSchema,
  llmModelAvailabilityInputSchema,
  llmModelAvailabilityPatchSchema,
  llmModelCreateInputSchema,
  llmModelRefSchema,
  llmOrgCredentialCreateInputSchema,
  llmOrgMemberPolicyInputSchema,
  llmOrgPolicyInputSchema,
  llmOrgRouteTable,
  llmOrgUsageQuerySchema,
  llmPath,
  llmPlatformCredentialGovernanceInputSchema,
  llmPlatformOrgPolicyInputSchema,
  llmPlatformPolicyInputSchema,
  llmPlatformRouteTable,
  llmPlatformUsageQuerySchema,
  llmProviderCreateInputSchema,
  llmProviderModelImportInputSchema,
  llmProviderUpdateInputSchema,
  llmUsagePageSchema,
} from "./llm";

const summary = {
  orgId: "org-1",
  period: "2026-12",
  total: { tokensIn: 0, tokensOut: 0, tokensTotal: 0, runs: 0 },
  byCredential: [],
  byUser: [],
  byModel: [],
  byFunding: [],
};

describe("LLM HTTP contracts", () => {
  it("pins the org and platform route tables (paths + methods)", () => {
    expect(llmOrgRouteTable.credentials).toMatchObject({
      method: "GET",
      path: "/api/integrations/:orgId/llm/credentials",
    });
    expect(llmOrgRouteTable.testCredential).toMatchObject({
      method: "POST",
      path: "/api/integrations/:orgId/llm/credentials/:credentialId/test",
    });
    expect(llmOrgRouteTable.refreshCredentialModels).toMatchObject({
      method: "POST",
      path: "/api/integrations/:orgId/llm/credentials/:credentialId/models:refresh",
    });
    expect(llmOrgRouteTable.refreshCredentialModelsStatus).toMatchObject({
      method: "GET",
      path: "/api/integrations/:orgId/llm/credentials/:credentialId/models:refresh",
    });
    expect(llmOrgRouteTable.previewProviderModels).toMatchObject({
      method: "POST",
      path: "/api/integrations/:orgId/llm/providers/:providerId/models:preview",
    });
    expect(llmOrgRouteTable.importProviderModels).toMatchObject({
      method: "POST",
      path: "/api/integrations/:orgId/llm/providers/:providerId/models:import",
    });
    expect(llmOrgRouteTable.updatePolicy).toMatchObject({
      method: "PATCH",
      path: "/api/integrations/:orgId/llm/policy",
    });
    expect(llmOrgRouteTable.effectivePolicy).toMatchObject({
      method: "GET",
      path: "/api/integrations/:orgId/llm/effective-policy",
    });
    expect(llmOrgRouteTable.usage).toMatchObject({
      method: "GET",
      path: "/api/integrations/:orgId/llm/usage",
      response: llmUsagePageSchema,
    });

    expect(llmPlatformRouteTable.updatePolicy).toMatchObject({
      method: "PUT",
      path: "/api/platform/llm/policy",
    });
    expect(llmPlatformRouteTable.setOrgPolicy).toMatchObject({
      method: "PUT",
      path: "/api/platform/llm/orgs/:orgId/policy",
    });
    expect(llmPlatformRouteTable.deleteOrgPolicy).toMatchObject({
      method: "DELETE",
      path: "/api/platform/llm/orgs/:orgId/policy",
      response: apiDeletedSchema,
    });
    expect(llmPlatformRouteTable.orgEffectivePolicy).toMatchObject({
      method: "GET",
      path: "/api/platform/llm/orgs/:orgId/effective-policy",
    });
    expect(llmPlatformRouteTable.usage).toMatchObject({
      method: "GET",
      path: "/api/platform/llm/usage",
      response: llmUsagePageSchema,
    });
  });

  it("bounds the D-039 fetched model import to a unique non-empty list", () => {
    expect(
      llmProviderModelImportInputSchema.safeParse({
        models: [
          { modelId: "gpt-a", displayName: "GPT A" },
          { modelId: "gpt-b", displayName: null },
        ],
      }).success,
    ).toBe(true);
    expect(llmProviderModelImportInputSchema.safeParse({ models: [] }).success).toBe(false);
    expect(
      llmProviderModelImportInputSchema.safeParse({
        models: [{ modelId: "dup" }, { modelId: "dup" }],
      }).success,
    ).toBe(false);
    expect(
      llmProviderModelImportInputSchema.safeParse({
        models: Array.from({ length: LLM_MODEL_IMPORT_MAX + 1 }, (_, index) => ({
          modelId: `model-${index}`,
        })),
      }).success,
    ).toBe(false);
    // Foreign fields are rejected, not stripped.
    expect(
      llmProviderModelImportInputSchema.safeParse({
        models: [{ modelId: "gpt-a", source: "manual" }],
      }).success,
    ).toBe(false);
  });

  it("keeps the org credential create wire BYOK-only and strict", () => {
    const body = {
      providerId: "prov-1",
      label: "Org key",
      apiKey: "sk-org-secret",
    };
    expect(llmOrgCredentialCreateInputSchema.safeParse(body).success).toBe(true);
    // Platform governance fields are rejected at the wire boundary, not silently dropped.
    for (const forbidden of [
      { funding: "platform" },
      { funding: "tenant" },
      { trial: true },
      { expiresAt: "2030-01-01T00:00:00.000Z" },
      { status: "disabled" },
    ]) {
      expect(
        llmOrgCredentialCreateInputSchema.safeParse({ ...body, ...forbidden }).success,
        JSON.stringify(forbidden),
      ).toBe(false);
    }
    expect(llmOrgCredentialCreateInputSchema.safeParse({ ...body, apiKey: "short" }).success).toBe(
      false,
    );
  });

  it("rejects platform governance fields on org-facing patches instead of stripping them", () => {
    // Credential PATCH: governance fields belong to the platform governance/status routes.
    for (const forbidden of [
      { funding: "platform" },
      { trial: true },
      { expiresAt: "2030-01-01T00:00:00.000Z" },
      { status: "disabled" },
    ]) {
      expect(
        llmCredentialUpdateInputSchema.safeParse({ label: "x", ...forbidden }).success,
        JSON.stringify(forbidden),
      ).toBe(false);
    }
    expect(llmCredentialUpdateInputSchema.safeParse({ label: "x" }).success).toBe(true);
    expect(
      llmCredentialUpdateInputSchema.safeParse({ limits: { monthlyTokens: 10, hardCaps: 1 } })
        .success,
    ).toBe(false);

    // Org policy PATCH: platform-only override/limit fields are rejected.
    for (const forbidden of [
      { hardCaps: { monthlyTokens: 1 } },
      { fundingOverride: "platform" },
      { trialEnd: "2030-01-01T00:00:00.000Z" },
      { credentialIds: ["cred-1"] },
      { enabled: false },
      { reason: "nope" },
    ]) {
      expect(
        llmOrgPolicyInputSchema.safeParse({ ...forbidden }).success,
        JSON.stringify(forbidden),
      ).toBe(false);
    }
    // Nested strictness: a foreign key inside limits or a scoped policy is refused too.
    expect(llmOrgPolicyInputSchema.safeParse({ limits: { hardCaps: 5 } }).success).toBe(false);
    expect(
      llmOrgPolicyInputSchema.safeParse({ agentTypeOverrides: { "site-builder": { hardCaps: 5 } } })
        .success,
    ).toBe(false);
    expect(
      llmOrgPolicyInputSchema.safeParse({
        limits: { monthlyTokens: 10 },
        agentTypeOverrides: { "site-builder": { limits: { runTokens: 5 } }, legacy: null },
        defaultCredentialPerProvider: { "prov-1": "cred-1", "prov-2": null },
      }).success,
    ).toBe(true);

    // Member policy PUT: platform governance fields are rejected.
    for (const forbidden of [
      { funding: "platform" },
      { hardCaps: { monthlyTokens: 1 } },
      { trialEnd: "2030-01-01T00:00:00.000Z" },
      { credentialIds: ["cred-1"] },
    ]) {
      expect(
        llmOrgMemberPolicyInputSchema.safeParse({ ...forbidden }).success,
        JSON.stringify(forbidden),
      ).toBe(false);
    }
    expect(llmOrgMemberPolicyInputSchema.safeParse({ limits: { runTokens: 10 } }).success).toBe(
      true,
    );
  });

  it("splits platform governance (funding/trial/expiry/reason) from the status action", () => {
    expect(
      llmPlatformCredentialGovernanceInputSchema.safeParse({
        funding: "platform",
        trial: true,
        expiresAt: "2030-01-01T00:00:00.000Z",
        disabledReason: null,
      }).success,
    ).toBe(true);
    // Derived from the service governance input with status omitted and strict: status → 400,
    // unknown fields → 400.
    expect(
      llmPlatformCredentialGovernanceInputSchema.safeParse({ status: "disabled" }).success,
    ).toBe(false);
    expect(
      llmPlatformCredentialGovernanceInputSchema.safeParse({ trial: true, extra: 1 }).success,
    ).toBe(false);
    // Platform policy / override inputs are strict as well (a typo is a 400, not a silent strip).
    expect(llmPlatformPolicyInputSchema.safeParse({ hardCaps: { monthlyTokens: 1 } }).success).toBe(
      true,
    );
    expect(
      llmPlatformPolicyInputSchema.safeParse({ hardCaps: { monthlyTokens: 1, bogus: 2 } }).success,
    ).toBe(false);
    expect(llmPlatformPolicyInputSchema.safeParse({ notAField: true }).success).toBe(false);
    expect(llmPlatformOrgPolicyInputSchema.safeParse({ notAField: true }).success).toBe(false);
    expect(
      llmPlatformOrgPolicyInputSchema.safeParse({
        userLimits: { "user-1": { monthlyTokens: 10 }, "user-2": null },
      }).success,
    ).toBe(true);
  });

  it("accepts slashed model ids in the availability patch and query", () => {
    expect(
      llmModelAvailabilityPatchSchema.safeParse({
        providerId: "prov-openrouter",
        modelId: "openai/gpt-4o",
        available: false,
      }).success,
    ).toBe(true);
  });

  it("rejects unknown keys on every remaining create/action input schema", () => {
    const cases = {
      providerCreate: {
        schema: llmProviderCreateInputSchema,
        valid: { name: "P", kind: "anthropic", baseUrl: null },
      },
      providerUpdate: { schema: llmProviderUpdateInputSchema, valid: { name: "P" } },
      modelCreate: {
        schema: llmModelCreateInputSchema,
        valid: { providerId: "prov-1", modelId: "m" },
      },
      modelAvailability: { schema: llmModelAvailabilityInputSchema, valid: { available: true } },
      modelAvailabilityPatch: {
        schema: llmModelAvailabilityPatchSchema,
        valid: { providerId: "prov-1", modelId: "m", available: true },
      },
      credentialCreate: {
        schema: llmCredentialCreateInputSchema,
        valid: { providerId: "prov-1", label: "k", apiKey: "sk-12345678" },
      },
      credentialRotate: {
        schema: llmCredentialRotateInputSchema,
        valid: { apiKey: "sk-12345678" },
      },
      credentialTest: { schema: llmCredentialTestInputSchema, valid: {} },
      credentialReason: { schema: llmCredentialReasonInputSchema, valid: { reason: "why" } },
      credentialStatus: {
        schema: llmCredentialStatusActionSchema,
        valid: { status: "disabled", reason: null },
      },
      credentialGovernance: {
        schema: llmCredentialGovernanceInputSchema,
        valid: { status: "disabled", funding: "platform", trial: false },
      },
      modelRef: { schema: llmModelRefSchema, valid: { providerId: "prov-1", modelId: "m" } },
      alertThresholds: {
        schema: llmAlertThresholdsSchema,
        valid: { monthlyTokensPercent: 80 },
      },
    } as const;
    for (const [name, entry] of Object.entries(cases)) {
      expect(entry.schema.safeParse(entry.valid).success, `${name} valid`).toBe(true);
      expect(
        entry.schema.safeParse({ ...entry.valid, unknownField: true }).success,
        `${name} rejects unknown key`,
      ).toBe(false);
    }
  });

  it("bounds the usage cursor queries and page envelope", () => {
    expect(llmOrgUsageQuerySchema.safeParse({}).data).toEqual({ limit: 50 });
    expect(llmOrgUsageQuerySchema.safeParse({ scope: "own" }).data).toEqual({
      scope: "own",
      limit: 50,
    });
    expect(llmOrgUsageQuerySchema.safeParse({ scope: "all" }).success).toBe(false);
    expect(llmOrgUsageQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    // A valid larger limit is capped at the endpoint maximum (200), not rejected.
    expect(llmOrgUsageQuerySchema.safeParse({ limit: "500" }).data).toEqual({ limit: 200 });
    expect(llmOrgUsageQuerySchema.safeParse({ limit: "25", cursor: "opaque-token" }).data).toEqual({
      limit: 25,
      cursor: "opaque-token",
    });
    // Strict: stale pagination knobs and unknown filters are refused.
    expect(llmOrgUsageQuerySchema.safeParse({ offset: "5" }).success).toBe(false);
    expect(llmOrgUsageQuerySchema.safeParse({ notAFilter: "x" }).success).toBe(false);

    expect(llmPlatformUsageQuerySchema.safeParse({}).success).toBe(false);
    expect(llmPlatformUsageQuerySchema.safeParse({ orgId: "org-1" }).data).toEqual({
      orgId: "org-1",
      limit: 50,
    });

    expect(llmUsagePageSchema.safeParse({ items: [], nextCursor: null, summary }).success).toBe(
      true,
    );
    expect(llmUsagePageSchema.safeParse({ items: [], summary }).success).toBe(false);
    expect(
      llmUsagePageSchema.safeParse({ items: [], nextCursor: null, summary, rows: [] }).success,
    ).toBe(false);
  });

  it("builds paths from the table, encoding parameters and leaving action segments intact", () => {
    expect(
      llmPath(llmOrgRouteTable.credential, {
        orgId: "org/one",
        credentialId: "cred-1",
      }),
    ).toBe("/api/integrations/org%2Fone/llm/credentials/cred-1");
    expect(
      llmPath(llmOrgRouteTable.refreshCredentialModels, {
        orgId: "org-1",
        credentialId: "cred-1",
      }),
    ).toBe("/api/integrations/org-1/llm/credentials/cred-1/models:refresh");
    expect(llmPath(llmPlatformRouteTable.deleteOrgPolicy, { orgId: "org-1" })).toBe(
      "/api/platform/llm/orgs/org-1/policy",
    );
  });

  it("declares a closed, unique error-code vocabulary and a deleted envelope", () => {
    expect(new Set(LLM_ERROR_CODES).size).toBe(LLM_ERROR_CODES.length);
    for (const code of LLM_ERROR_CODES) {
      expect(llmErrorCodeSchema.safeParse(code).success).toBe(true);
    }
    expect(llmErrorCodeSchema.safeParse("LLM_NOT_A_CODE").success).toBe(false);
    expect(apiDeletedSchema.safeParse({ deleted: true }).success).toBe(true);
    expect(apiDeletedSchema.safeParse({ deleted: false }).success).toBe(false);
  });
});
