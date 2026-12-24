import { describe, expect, it } from "vitest";
import {
  LLM_ERROR_CODES,
  llmDeletedSchema,
  llmErrorCodeSchema,
  llmModelAvailabilityPatchSchema,
  llmOrgCredentialCreateInputSchema,
  llmPath,
  llmPlatformCredentialGovernanceInputSchema,
  llmPlatformRouteTable,
  llmPlatformUsageQuerySchema,
  llmTenantRouteTable,
  llmTenantUsageQuerySchema,
  llmUsageResultSchema,
} from "./llm";

describe("LLM HTTP contracts", () => {
  it("pins the tenant and platform route tables (paths + methods)", () => {
    expect(llmTenantRouteTable.credentials).toMatchObject({
      method: "GET",
      path: "/api/integrations/:orgId/llm/credentials",
    });
    expect(llmTenantRouteTable.testCredential).toMatchObject({
      method: "POST",
      path: "/api/integrations/:orgId/llm/credentials/:credentialId/test",
    });
    expect(llmTenantRouteTable.refreshCredentialModels).toMatchObject({
      method: "POST",
      path: "/api/integrations/:orgId/llm/credentials/:credentialId/models:refresh",
    });
    expect(llmTenantRouteTable.updatePolicy).toMatchObject({
      method: "PATCH",
      path: "/api/integrations/:orgId/llm/policy",
    });
    expect(llmTenantRouteTable.effectivePolicy).toMatchObject({
      method: "GET",
      path: "/api/integrations/:orgId/llm/effective-policy",
    });
    expect(llmTenantRouteTable.usage).toMatchObject({
      method: "GET",
      path: "/api/integrations/:orgId/llm/usage",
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
    });
    expect(llmPlatformRouteTable.orgEffectivePolicy).toMatchObject({
      method: "GET",
      path: "/api/platform/llm/orgs/:orgId/effective-policy",
    });
    expect(llmPlatformRouteTable.usage).toMatchObject({
      method: "GET",
      path: "/api/platform/llm/usage",
    });
  });

  it("keeps the tenant credential create wire BYOK-only and strict", () => {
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

  it("splits platform governance (funding/trial/expiry/reason) from the status action", () => {
    expect(
      llmPlatformCredentialGovernanceInputSchema.safeParse({
        funding: "platform",
        trial: true,
        expiresAt: "2030-01-01T00:00:00.000Z",
        disabledReason: null,
      }).success,
    ).toBe(true);
    // Status transitions go through the dedicated status action route, not governance.
    expect(
      llmPlatformCredentialGovernanceInputSchema.safeParse({ status: "disabled" }).success,
    ).toBe(false);
    expect(
      llmPlatformCredentialGovernanceInputSchema.safeParse({ trial: true, extra: 1 }).success,
    ).toBe(false);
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

  it("bounds the usage queries and result envelope", () => {
    expect(llmTenantUsageQuerySchema.safeParse({}).data).toEqual({});
    expect(llmTenantUsageQuerySchema.safeParse({ scope: "own" }).data).toEqual({ scope: "own" });
    expect(llmTenantUsageQuerySchema.safeParse({ scope: "all" }).success).toBe(false);
    expect(llmTenantUsageQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(llmTenantUsageQuerySchema.safeParse({ limit: "501" }).success).toBe(false);
    expect(llmTenantUsageQuerySchema.safeParse({ limit: "250" }).data).toEqual({ limit: 250 });

    expect(llmPlatformUsageQuerySchema.safeParse({}).success).toBe(false);
    expect(llmPlatformUsageQuerySchema.safeParse({ orgId: "org-1" }).success).toBe(true);

    const summary = {
      orgId: "org-1",
      period: "2026-12",
      total: { tokensIn: 0, tokensOut: 0, tokensTotal: 0, runs: 0 },
      byCredential: [],
      byUser: [],
      byModel: [],
      byFunding: [],
    };
    expect(llmUsageResultSchema.safeParse({ summary, rows: [], limit: 500 }).success).toBe(true);
    expect(llmUsageResultSchema.safeParse({ summary, rows: [], limit: 501 }).success).toBe(false);
  });

  it("builds paths from the table, encoding parameters and leaving action segments intact", () => {
    expect(
      llmPath(llmTenantRouteTable.credential, {
        orgId: "org/one",
        credentialId: "cred-1",
      }),
    ).toBe("/api/integrations/org%2Fone/llm/credentials/cred-1");
    expect(
      llmPath(llmTenantRouteTable.refreshCredentialModels, {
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
    expect(llmDeletedSchema.safeParse({ deleted: true }).success).toBe(true);
    expect(llmDeletedSchema.safeParse({ deleted: false }).success).toBe(false);
  });
});
