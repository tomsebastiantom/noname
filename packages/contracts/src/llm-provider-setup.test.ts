import { describe, expect, it } from "vitest";
import {
  LLM_MODEL_IMPORT_MAX,
  llmPlatformCredentialSetupInputSchema,
  llmPlatformCredentialSetupSchema,
  llmPlatformProviderSetupInputSchema,
  llmPlatformProviderSetupPreviewInputSchema,
  llmPlatformProviderSetupPreviewSchema,
  llmPlatformProviderSetupSchema,
  llmPlatformRouteTable,
} from "./llm";

const provider = {
  name: "Platform LiteLLM",
  kind: "openai_compatible" as const,
  baseUrl: "https://api.openai.com/v1",
};
const apiKey = "sk-provider-setup-123456";
const selectedModels = [{ modelId: "gpt-a", displayName: "GPT A" }, { modelId: "gpt-b" }];
const setup = {
  provider,
  credential: {
    label: "Primary key",
    apiKey,
    expiresAt: null,
    limits: { monthlyTokens: 1000 },
    defaultModel: { modelId: "gpt-a" },
    modelAllowlist: [{ modelId: "gpt-a" }, { modelId: "gpt-b" }],
  },
  models: selectedModels,
};

describe("L116 platform provider setup contracts", () => {
  it("pins the preview and atomic-commit routes in the platform table", () => {
    expect(llmPlatformRouteTable.previewProviderSetup).toMatchObject({
      method: "POST",
      path: "/api/platform/llm/provider-setups:preview",
      response: llmPlatformProviderSetupPreviewSchema,
    });
    expect(llmPlatformRouteTable.createProviderSetup).toMatchObject({
      method: "POST",
      path: "/api/platform/llm/provider-setups",
      response: llmPlatformProviderSetupSchema,
    });
    expect(llmPlatformRouteTable.createCredentialSetup).toMatchObject({
      method: "POST",
      path: "/api/platform/llm/credential-setups",
      response: llmPlatformCredentialSetupSchema,
    });
    // The existing resource action stays (Add key); the old per-row platform model routes are gone.
    expect(llmPlatformRouteTable.createCredential.path).toBe("/api/platform/llm/credentials");
    expect(llmPlatformRouteTable.manageProviderModels.path).toBe(
      "/api/platform/llm/providers/:providerId/models:manage",
    );
  });

  it("accepts either a draft provider or an existing providerId preview body, strictly", () => {
    expect(llmPlatformProviderSetupPreviewInputSchema.safeParse({ provider, apiKey }).success).toBe(
      true,
    );
    expect(
      llmPlatformProviderSetupPreviewInputSchema.safeParse({
        providerId: "prov-platform",
        apiKey,
      }).success,
    ).toBe(true);

    for (const invalid of [
      { provider, apiKey, providerId: "prov-platform" },
      { apiKey },
      { provider, apiKey, extra: true },
      { providerId: "prov-platform", apiKey, extra: true },
      { provider, apiKey: "short" },
      { providerId: "prov-platform", apiKey: "short" },
      { provider: { ...provider, extra: true }, apiKey },
    ]) {
      expect(
        llmPlatformProviderSetupPreviewInputSchema.safeParse(invalid).success,
        JSON.stringify(invalid),
      ).toBe(false);
    }
  });

  it("previews verification outcome, base URL and the model listing", () => {
    const parsed = llmPlatformProviderSetupPreviewSchema.parse({
      ok: true,
      credentialVerified: true,
      verificationMethod: "models-endpoint",
      baseUrl: "https://api.openai.com/v1",
      latencyMs: 12,
      models: [
        { modelId: "gpt-a", displayName: "GPT A" },
        { modelId: "gpt-b", displayName: null },
      ],
    });
    expect(parsed).toMatchObject({
      credentialVerified: true,
      verificationMethod: "models-endpoint",
      baseUrl: "https://api.openai.com/v1",
    });
    expect(
      llmPlatformProviderSetupPreviewSchema.safeParse({
        ...parsed,
        verificationMethod: "guessed",
      }).success,
    ).toBe(false);
  });

  it("accepts a bounded setup body with modelId-only credential refs and trims inputs", () => {
    const parsed = llmPlatformProviderSetupInputSchema.parse({
      provider: { ...provider, name: " Platform LiteLLM " },
      credential: {
        ...setup.credential,
        label: " Primary key ",
        apiKey: ` ${apiKey} `,
      },
      models: [{ modelId: " gpt-a ", displayName: " GPT A " }, { modelId: "gpt-b" }],
    });
    expect(parsed.provider.name).toBe("Platform LiteLLM");
    expect(parsed.credential.label).toBe("Primary key");
    expect(parsed.credential.apiKey).toBe(apiKey);
    expect(parsed.credential.defaultModel).toEqual({ modelId: "gpt-a" });
    expect(parsed.models).toEqual([
      { modelId: "gpt-a", displayName: "GPT A", source: "fetched" },
      { modelId: "gpt-b", source: "fetched" },
    ]);
  });

  it("defaults setup model source to fetched and accepts manual rows, rejecting other sources", () => {
    const parsed = llmPlatformProviderSetupInputSchema.parse({
      ...setup,
      models: [
        { modelId: "gpt-manual", displayName: "Manual GPT", source: "manual" },
        { modelId: "gpt-fetched", source: "fetched" },
        { modelId: "gpt-default" },
      ],
    });
    expect(parsed.models).toEqual([
      { modelId: "gpt-manual", displayName: "Manual GPT", source: "manual" },
      { modelId: "gpt-fetched", source: "fetched" },
      { modelId: "gpt-default", source: "fetched" },
    ]);
    for (const source of ["catalog", "", null, "MANUAL"]) {
      expect(
        llmPlatformProviderSetupInputSchema.safeParse({
          ...setup,
          models: [{ modelId: "gpt-a", source }],
        }).success,
        String(source),
      ).toBe(false);
    }
  });

  it("rejects duplicate/empty/oversized selected models and cross-provider refs", () => {
    const duplicate = llmPlatformProviderSetupInputSchema.safeParse({
      ...setup,
      models: [{ modelId: "gpt-a" }, { modelId: "gpt-a" }],
    });
    expect(duplicate.success).toBe(false);
    expect(llmPlatformProviderSetupInputSchema.safeParse({ ...setup, models: [] }).success).toBe(
      false,
    );
    const oversized = llmPlatformProviderSetupInputSchema.safeParse({
      ...setup,
      models: Array.from({ length: LLM_MODEL_IMPORT_MAX + 1 }, (_, index) => ({
        modelId: `model-${index}`,
      })),
    });
    expect(oversized.success).toBe(false);
    // A reference naming another provider must not be expressible: `{ providerId, modelId }` is
    // rejected by the strict modelId-only ref schema.
    expect(
      llmPlatformProviderSetupInputSchema.safeParse({
        ...setup,
        credential: {
          ...setup.credential,
          defaultModel: { providerId: "prov-other", modelId: "gpt-a" },
        },
      }).success,
    ).toBe(false);
    expect(
      llmPlatformProviderSetupInputSchema.safeParse({
        ...setup,
        credential: {
          ...setup.credential,
          modelAllowlist: [{ providerId: "prov-other", modelId: "gpt-a" }],
        },
      }).success,
    ).toBe(false);
    for (const invalid of [
      { ...setup, extra: true },
      { ...setup, credential: { ...setup.credential, extra: true } },
      { ...setup, credential: { ...setup.credential, apiKey: "short" } },
      { ...setup, credential: { ...setup.credential, defaultModel: { modelId: "" } } },
    ]) {
      expect(
        llmPlatformProviderSetupInputSchema.safeParse(invalid).success,
        JSON.stringify(invalid),
      ).toBe(false);
    }
  });

  it("rejects the setup response without the full provider/credential/model DTOs", () => {
    expect(
      llmPlatformProviderSetupSchema.safeParse({ provider, credential: {}, models: [] }).success,
    ).toBe(false);
    expect(llmPlatformProviderSetupSchema.safeParse({}).success).toBe(false);
  });

  it("accepts the existing-provider credential setup body with fetched/manual selected rows", () => {
    const parsed = llmPlatformCredentialSetupInputSchema.parse({
      providerId: " prov-platform ",
      credential: setup.credential,
      models: [
        { modelId: "gpt-a", displayName: "GPT A" },
        { modelId: "gpt-manual", displayName: "Manual GPT", source: "manual" },
      ],
    });
    expect(parsed.providerId).toBe("prov-platform");
    expect(parsed.credential.defaultModel).toEqual({ modelId: "gpt-a" });
    expect(parsed.models).toEqual([
      { modelId: "gpt-a", displayName: "GPT A", source: "fetched" },
      { modelId: "gpt-manual", displayName: "Manual GPT", source: "manual" },
    ]);
    for (const invalid of [
      { providerId: "prov-platform", credential: setup.credential, models: [] },
      {
        providerId: "prov-platform",
        credential: setup.credential,
        models: [{ modelId: "gpt-a" }, { modelId: "gpt-a" }],
      },
      {
        providerId: "prov-platform",
        credential: setup.credential,
        models: [{ modelId: "gpt-a", source: "catalog" }],
      },
      { credential: setup.credential, models: [{ modelId: "gpt-a" }] },
      {
        providerId: "prov-platform",
        credential: setup.credential,
        models: [{ modelId: "gpt-a" }],
        extra: true,
      },
      {
        providerId: "prov-platform",
        credential: {
          ...setup.credential,
          defaultModel: { providerId: "prov-other", modelId: "gpt-a" },
        },
        models: [{ modelId: "gpt-a" }],
      },
    ]) {
      expect(
        llmPlatformCredentialSetupInputSchema.safeParse(invalid).success,
        JSON.stringify(invalid),
      ).toBe(false);
    }
  });

  it("rejects the credential setup response without the full credential/model DTOs", () => {
    expect(llmPlatformCredentialSetupSchema.safeParse({ credential: {}, models: [] }).success).toBe(
      false,
    );
    expect(llmPlatformCredentialSetupSchema.safeParse({}).success).toBe(false);
  });

  it("defaults both guided setup verification modes to required and accepts only required/skip", () => {
    const credentialBody = {
      providerId: "prov-platform",
      credential: setup.credential,
      models: selectedModels,
    };
    expect(llmPlatformProviderSetupInputSchema.parse(setup).verification).toBe("required");
    expect(llmPlatformCredentialSetupInputSchema.parse(credentialBody).verification).toBe(
      "required",
    );
    for (const verification of ["required", "skip"] as const) {
      expect(
        llmPlatformProviderSetupInputSchema.parse({ ...setup, verification }).verification,
      ).toBe(verification);
      expect(
        llmPlatformCredentialSetupInputSchema.parse({ ...credentialBody, verification })
          .verification,
      ).toBe(verification);
    }
    for (const verification of ["optional", "manual", "SKIP", "", null, true, 0]) {
      expect(
        llmPlatformProviderSetupInputSchema.safeParse({ ...setup, verification }).success,
        JSON.stringify(verification),
      ).toBe(false);
      expect(
        llmPlatformCredentialSetupInputSchema.safeParse({ ...credentialBody, verification })
          .success,
        JSON.stringify(verification),
      ).toBe(false);
    }
  });
});
