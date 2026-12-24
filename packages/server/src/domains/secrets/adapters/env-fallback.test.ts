import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEnvFallbackSecretStore } from "./env-fallback";

describe("createEnvFallbackSecretStore", () => {
  const env = process.env;

  beforeEach(() => {
    process.env = { ...env };
  });

  afterEach(() => {
    process.env = env;
  });

  it("returns null for org secrets", async () => {
    const store = createEnvFallbackSecretStore();
    const secret = await store.getOrgSecret({ orgId: "o1", kind: "comms", provider: "resend" });
    expect(secret).toBeNull();
  });

  it("never reads LLM keys (openai_api_key/anthropic_api_key) from env", async () => {
    process.env.OPENAI_API_KEY = "sk-env-openai";
    process.env.ANTHROPIC_API_KEY = "sk-env-anthropic";
    const store = createEnvFallbackSecretStore();
    expect(await store.getPlatformSecret("openai_api_key")).toBeNull();
    expect(await store.getPlatformSecret("anthropic_api_key")).toBeNull();
  });

  it("still reads the comms platform key from env (LLM-only scope)", async () => {
    process.env.RESEND_API_KEY = "re_env";
    const store = createEnvFallbackSecretStore();
    expect(await store.getPlatformSecret("resend_api_key")).toBe("re_env");
  });

  it("rejects putOrgSecret", async () => {
    const store = createEnvFallbackSecretStore();
    await expect(
      store.putOrgSecret({
        orgId: "o1",
        kind: "comms",
        provider: "resend",
        payload: { apiKey: "x" },
        updatedBy: "u1",
      }),
    ).rejects.toThrow(/Vault not configured/);
  });
});
