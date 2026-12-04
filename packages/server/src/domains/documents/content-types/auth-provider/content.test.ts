import { describe, expect, it } from "vitest";
import {
  buildGenericOAuthPayload,
  customProviderId,
  parseAuthProviderDisplayData,
  parseAuthProviderEntryData,
  providerIdFromKey,
  resolveAuthProviderSecret,
} from "./content";

describe("auth-provider-content", () => {
  it("parses custom auth_provider entry fields", () => {
    const entry = parseAuthProviderEntryData({
      name: "Okta Workforce",
      provider_key: "okta",
      client_id: "cid",
      client_secret: "sec",
      authorization_endpoint: "https://example.com/auth",
      token_endpoint: "https://example.com/token",
      user_endpoint: "https://example.com/userinfo",
      scopes: "openid, email",
      enabled: true,
    });

    expect(entry.providerKey).toBe("okta");
    expect(entry.scopes).toEqual(["openid", "email"]);
    expect(customProviderId(entry.providerKey)).toBe("custom:okta");
    expect(providerIdFromKey(entry.providerKey)).toBe("custom:okta");
  });

  it("parses built-in display rows without OAuth credentials", () => {
    const display = parseAuthProviderDisplayData({
      name: "Google Workspace",
      provider_key: "google",
      enabled: true,
      icon: { documentId: "icon-google" },
    });

    expect(display).toEqual({
      name: "Google Workspace",
      providerKey: "google",
      enabled: true,
    });
    expect(providerIdFromKey(display!.providerKey)).toBe("google");
  });

  it("rejects OAuth credentials on built-in CMS rows", () => {
    expect(() =>
      parseAuthProviderEntryData({
        name: "Google",
        provider_key: "google",
        client_id: "cid",
        client_secret: "sec",
        authorization_endpoint: "https://example.com/auth",
        token_endpoint: "https://example.com/token",
        user_endpoint: "https://example.com/userinfo",
      }),
    ).toThrow(/must not include OAuth credentials/i);
  });

  it("builds ZITADEL generic OAuth payload", () => {
    const payload = buildGenericOAuthPayload({
      name: "Okta",
      providerKey: "okta",
      clientId: "cid",
      clientSecret: "sec",
      authorizationEndpoint: "https://example.com/auth",
      tokenEndpoint: "https://example.com/token",
      userEndpoint: "https://example.com/userinfo",
      scopes: ["openid"],
      enabled: true,
    });

    expect(payload.authorizationEndpoint).toBe("https://example.com/auth");
    expect(payload.usePkce).toBe(true);
  });
});

describe("auth-provider secret resolution (SRV-ID-04 step 2)", () => {
  const store = (value: Record<string, string> | null) => ({
    getOrgSecret: async () => value,
  });

  it("prefers the store when the row carries a secretRef", async () => {
    const resolved = await resolveAuthProviderSecret(
      "org-1",
      { secretRef: "auth_provider/acme", client_secret: "inline-old" },
      store({ client_secret: "stored-new", private_key: "pk" }),
    );

    expect(resolved).toEqual({ clientSecret: "stored-new", privateKey: "pk", source: "store" });
  });

  it("falls back to the inline field for a row the migration has not reached", async () => {
    const resolved = await resolveAuthProviderSecret(
      "org-1",
      { client_secret: "inline-only" },
      store(null),
    );

    expect(resolved).toEqual({ clientSecret: "inline-only", privateKey: null, source: "inline" });
  });

  it("returns null when neither the store nor the row has a secret", async () => {
    // A placeholder here would be worse than null: the provider would reject it with an unreadable error.
    expect(await resolveAuthProviderSecret("org-1", {}, store(null))).toBeNull();
    expect(
      await resolveAuthProviderSecret("org-1", { secretRef: "auth_provider/acme" }, store(null)),
    ).toBeNull();
  });

  it("reads the Apple private key from the store as well", async () => {
    const resolved = await resolveAuthProviderSecret(
      "org-1",
      { secretRef: "auth_provider/apple" },
      store({ client_secret: "s", private_key: "KEY" }),
    );

    expect(resolved?.privateKey).toBe("KEY");
  });
});
