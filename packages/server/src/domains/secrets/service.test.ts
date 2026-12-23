import { describe, expect, it, vi } from "vitest";
import type { TenantSettingsService } from "../../kernel/documents/ports";
import { defaultTenantSettings } from "../documents/services/tenant-defaults";
import type { SecretStorePort } from "./ports";
import { createSecretsService } from "./service";

/**
 * The LLM key resolution path (`resolveLlmApiKey`/`resolveLLMProvider`, its cache and the
 * `openai_api_key`/`anthropic_api_key` env entries) was removed in the LLM RFC: provider credentials
 * are Vault-only and owned by `domains/llm`. What remains here is the non-LLM secret surface.
 */

function mockStore(overrides: Partial<SecretStorePort> = {}): SecretStorePort {
  return {
    putOrgSecret: vi.fn(),
    getOrgSecret: vi.fn(async () => null),
    hasOrgSecret: vi.fn(async () => false),
    getPlatformSecret: vi.fn(async () => null),
    ...overrides,
  };
}

function mockTenantSettings(integrations: Record<string, unknown>): TenantSettingsService {
  return {
    get: vi.fn(async (orgId: string) => ({
      id: "ts-1",
      orgId,
      ...defaultTenantSettings(),
      integrations: integrations as never,
    })),
    upsert: vi.fn(),
    resolveStoreSlug: vi.fn(async () => "demo"),
  };
}

describe("createSecretsService (non-LLM secrets)", () => {
  it("exposes no LLM provider/key resolution API", () => {
    const service = createSecretsService({ store: mockStore() }) as unknown as Record<
      string,
      unknown
    >;
    expect(service.resolveLlmApiKey).toBeUndefined();
    expect(service.resolveLLMProvider).toBeUndefined();
  });

  it("resolves comms credentials from org Vault first, then platform", async () => {
    const getOrgSecret = vi.fn(async () => ({ apiKey: "re_org" }));
    const service = createSecretsService({
      store: mockStore({ getOrgSecret }),
      tenantSettings: mockTenantSettings({ comms: { emailProvider: "resend" } }),
    });
    const resolved = await service.resolveCommsCredentials("org-1");
    expect(resolved).toMatchObject({ provider: "resend", apiKey: "re_org" });
    expect(getOrgSecret).toHaveBeenCalledWith({
      orgId: "org-1",
      kind: "comms",
      provider: "resend",
    });
  });

  it("delegates org-secret store methods for every kind, including the legacy llm kind", async () => {
    const putOrgSecret = vi.fn();
    const hasOrgSecret = vi.fn(async () => true);
    const getOrgSecret = vi.fn(async () => ({ apiKey: "legacy" }));
    const service = createSecretsService({
      store: mockStore({ putOrgSecret, hasOrgSecret, getOrgSecret }),
    });

    await service.putOrgSecret({
      orgId: "org-1",
      kind: "llm",
      provider: "openai",
      payload: { apiKey: "sk-test", updatedBy: "user-1" },
      updatedBy: "user-1",
    });
    expect(putOrgSecret).toHaveBeenCalledWith({
      orgId: "org-1",
      kind: "llm",
      provider: "openai",
      payload: { apiKey: "sk-test", updatedBy: "user-1" },
      updatedBy: "user-1",
    });
    expect(await service.hasOrgSecret("org-1", "llm", "openai")).toBe(true);
    expect(await service.getOrgSecret("org-1", "llm", "openai")).toEqual({ apiKey: "legacy" });
  });
});
