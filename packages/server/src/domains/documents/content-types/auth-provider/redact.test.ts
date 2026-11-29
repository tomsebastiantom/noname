import { describe, expect, it } from "vitest";
import { AUTH_PROVIDER_CONTENT_TYPE, redactAuthProviderSecrets } from "./content";

function entry(type: string, data: Record<string, unknown>) {
  return { id: "doc-1", orgId: "org-1", type, data };
}

describe("redactAuthProviderSecrets", () => {
  it("removes the persisted snake_case secret and keeps the rest", () => {
    const redacted = redactAuthProviderSecrets(
      entry(AUTH_PROVIDER_CONTENT_TYPE, {
        name: "Custom provider",
        provider_key: "custom",
        enabled: true,
        client_id: "client-1",
        client_secret: "SUPER-SECRET",
      }),
    );

    expect(redacted.data).toEqual({
      name: "Custom provider",
      provider_key: "custom",
      enabled: true,
      client_id: "client-1",
    });
  });

  it("also strips camelCase spellings defensively", () => {
    const redacted = redactAuthProviderSecrets(
      entry(AUTH_PROVIDER_CONTENT_TYPE, { clientSecret: "shh", privateKey: "key" }),
    );
    expect(redacted.data).toEqual({});
  });

  it("leaves other content types untouched", () => {
    const original = entry("content", { client_secret: "not-a-provider" });
    expect(redactAuthProviderSecrets(original)).toBe(original);
  });

  it("returns the same object when there is nothing to redact", () => {
    const original = entry(AUTH_PROVIDER_CONTENT_TYPE, {
      name: "GitHub",
      provider_key: "github",
      enabled: false,
    });
    expect(redactAuthProviderSecrets(original)).toBe(original);
  });
});
