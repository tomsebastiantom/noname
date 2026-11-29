import { describe, expect, it } from "vitest";
import { AUTH_PROVIDER_CONTENT_TYPE, redactAuthProviderSecrets } from "./content";

function entry(type: string, data: Record<string, unknown>) {
  return { id: "doc-1", orgId: "org-1", type, data };
}

describe("redactAuthProviderSecrets", () => {
  it("removes clientSecret and privateKey but keeps display fields", () => {
    const redacted = redactAuthProviderSecrets(
      entry(AUTH_PROVIDER_CONTENT_TYPE, {
        name: "Google",
        providerKey: "google",
        enabled: true,
        clientId: "client-1",
        clientSecret: "shh",
        privateKey: "-----BEGIN PRIVATE KEY-----",
      }),
    );

    expect(redacted.data).toEqual({
      name: "Google",
      providerKey: "google",
      enabled: true,
      clientId: "client-1",
    });
  });

  it("leaves other content types untouched", () => {
    const original = entry("content", { clientSecret: "not-a-provider" });
    expect(redactAuthProviderSecrets(original)).toBe(original);
  });

  it("returns the same object when there is nothing to redact", () => {
    const original = entry(AUTH_PROVIDER_CONTENT_TYPE, { name: "GitHub", enabled: false });
    expect(redactAuthProviderSecrets(original)).toBe(original);
  });
});
