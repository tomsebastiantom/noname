import { describe, expect, it } from "vitest";
import {
  buildGenericOAuthPayload,
  customProviderId,
  extractAuthProviderSecrets,
  parseAuthProviderDisplayData,
  parseAuthProviderEntryData,
  providerIdFromKey,
  redactAuthProviderOpPayload,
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

  it("refuses an un-migrated row, naming the command that migrates it (step 7)", async () => {
    // The fallback is deleted: reading the inline field silently is how the secret stays in the content column for ever.
    await expect(
      resolveAuthProviderSecret("org-1", { client_secret: "inline-only" }, store(null)),
    ).rejects.toThrow(/migrate-auth-provider-secrets\.mts/);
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

describe("auth-provider secret extraction (SRV-ID-04 step 3)", () => {
  const writer = () => {
    const calls: Array<Record<string, unknown>> = [];
    return {
      calls,
      store: {
        putOrgSecret: async (input: {
          orgId: string;
          kind: "auth_provider";
          provider: string;
          payload: Record<string, string>;
          updatedBy: string;
        }) => {
          calls.push(input);
        },
      },
    };
  };

  const entry = {
    name: "Acme",
    provider_key: "acme",
    enabled: true,
    client_id: "id-1",
    client_secret: "shhh",
    private_key: "KEY",
    authorization_endpoint: "https://acme/auth",
    token_endpoint: "https://acme/token",
    user_endpoint: "https://acme/user",
  };

  it("moves the credentials to the store and leaves only a secretRef", async () => {
    const { calls, store } = writer();
    const result = await extractAuthProviderSecrets("org-1", entry, store, "user-1");

    expect(result.moved).toBe(true);
    expect(calls).toEqual([
      {
        orgId: "org-1",
        kind: "auth_provider",
        provider: "acme",
        payload: { client_secret: "shhh", private_key: "KEY" },
        updatedBy: "user-1",
      },
    ]);
    // The row keeps every display and endpoint field; the secrets are gone, not blanked.
    expect(result.data).toMatchObject({
      name: "Acme",
      provider_key: "acme",
      client_id: "id-1",
      secretRef: "auth_provider/acme",
    });
    expect(result.data).not.toHaveProperty("client_secret");
    expect(result.data).not.toHaveProperty("private_key");
  });

  it("leaves a row with no secret untouched", async () => {
    const { calls, store } = writer();
    const bare = { ...entry } as Record<string, unknown>;
    delete bare.client_secret;
    delete bare.private_key;

    const result = await extractAuthProviderSecrets("org-1", bare, store, "user-1");

    expect(result.moved).toBe(false);
    expect(result.data).toBe(bare);
    expect(calls).toEqual([]);
  });
});

describe("auth-provider history scrub (SRV-ID-04 step 5)", () => {
  it("replaces a secret anywhere in the payload and keeps the key", () => {
    const { value, changed } = redactAuthProviderOpPayload({
      data: { client_secret: "shhh", name: "Acme" },
      before: { client_secret: "older" },
    });

    expect(changed).toBe(true);
    // The key survives: history still shows that a secret was set, which is the audit value.
    expect(value).toEqual({
      data: { client_secret: "<redacted: migrated to secret store>", name: "Acme" },
      before: { client_secret: "<redacted: migrated to secret store>" },
    });
  });

  it("returns the same object when there is nothing to redact", () => {
    const payload = { data: { name: "Acme", client_id: "id" } };
    const result = redactAuthProviderOpPayload(payload);

    expect(result.changed).toBe(false);
    expect(result.value).toBe(payload);
  });

  it("leaves empty values alone, because there is no secret to hide", () => {
    const result = redactAuthProviderOpPayload({ data: { client_secret: "" } });

    expect(result.changed).toBe(false);
  });
});

describe("entry parsing after the secret move (review findings)", () => {
  const base = {
    name: "Acme",
    provider_key: "acme",
    client_id: "id-1",
    authorization_endpoint: "https://acme/auth",
    token_endpoint: "https://acme/token",
    user_endpoint: "https://acme/user",
  };

  it("parses a row that carries only a secretRef — the final shape", () => {
    // This is the regression the round-trip found: the reader must not require a field the writer removed.
    const entry = parseAuthProviderEntryData({ ...base, secretRef: "auth_provider/acme" });
    expect(entry.clientId).toBe("id-1");
    // null, not "": one encoding of "no inline secret", so callers cannot test the wrong thing.
    expect(entry.clientSecret).toBeNull();
  });

  it("rejects a row with neither a secret nor a secretRef", () => {
    // Accepting it would turn a fail-safe (the provider drops out of the login list) into a fail-open (a dead button).
    expect(() => parseAuthProviderEntryData({ ...base })).toThrow(/client_secret or secretRef/);
  });

  it("still rejects a built-in provider carrying credentials", () => {
    expect(() =>
      parseAuthProviderEntryData({ ...base, provider_key: "google", client_secret: "s" }),
    ).toThrow(/Built-in providers/);
  });
});
