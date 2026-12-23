import { describe, expect, it } from "vitest";
import { isLlmError } from "../errors";
import type { LlmFetch } from "../ports";
import {
  createLlmVaultFromEnv,
  createMemoryVault,
  createVaultSecretStore,
  credentialVaultPath,
  type LlmVaultConfig,
  orgCredentialVaultPath,
  platformCredentialVaultPath,
  vaultConfigFromEnv,
} from "./vault";

/**
 * Vault paths + KV v2 adapter (RFC §9): secrets are Vault-only; missing configuration and outages
 * are typed errors, never a silent null/env key; a missing path is null (caller raises the typed
 * "secret missing" error) while every other failure is `LLM_VAULT_UNAVAILABLE`.
 */

const CONFIG: LlmVaultConfig = {
  addr: "https://vault.example:8200",
  token: "test-token",
  mount: "secret",
  pathPrefix: "noname",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("credential Vault paths", () => {
  it("builds the platform and org paths (RFC §9)", () => {
    expect(platformCredentialVaultPath("noname", "cred-1")).toBe("noname/platform/llm/cred-1");
    expect(orgCredentialVaultPath("noname", "org-1", "cred-1")).toBe(
      "noname/orgs/org-1/llm/cred-1",
    );
    expect(
      credentialVaultPath({
        prefix: "noname",
        scope: "platform",
        orgId: null,
        credentialId: "cred-1",
      }),
    ).toBe("noname/platform/llm/cred-1");
    expect(
      credentialVaultPath({
        prefix: "custom",
        scope: "org",
        orgId: "org-1",
        credentialId: "cred-1",
      }),
    ).toBe("custom/orgs/org-1/llm/cred-1");
  });

  it("refuses an org-scoped credential without an orgId", () => {
    expect(() =>
      credentialVaultPath({ prefix: "noname", scope: "org", orgId: null, credentialId: "cred-1" }),
    ).toThrow(/orgId/);
  });

  it("reads bootstrap settings from env only (no provider key/base URL)", () => {
    expect(vaultConfigFromEnv({})).toBeNull();
    expect(vaultConfigFromEnv({ VAULT_ADDR: "https://v.example" })).toBeNull();
    expect(vaultConfigFromEnv({ VAULT_TOKEN: "t" })).toBeNull();
    expect(
      vaultConfigFromEnv({
        VAULT_ADDR: "https://v.example/",
        VAULT_TOKEN: " t ",
        VAULT_MOUNT: "kv",
        VAULT_PATH_PREFIX: "custom/",
      }),
    ).toEqual({ addr: "https://v.example", token: "t", mount: "kv", pathPrefix: "custom" });
    expect(vaultConfigFromEnv({ VAULT_ADDR: "https://v.example", VAULT_TOKEN: "t" })).toEqual({
      addr: "https://v.example",
      token: "t",
      mount: "secret",
      pathPrefix: "noname",
    });
  });
});

describe("KV v2 adapter: typed failures", () => {
  it("fails closed with LLM_VAULT_UNCONFIGURED when no config is present", async () => {
    for (const store of [createVaultSecretStore(null), createLlmVaultFromEnv({})]) {
      for (const call of [
        () => store.get("noname/platform/llm/cred-1"),
        () => store.put("noname/platform/llm/cred-1", { apiKey: "sk-x" }),
        () => store.retire("noname/platform/llm/cred-1"),
      ]) {
        try {
          await call();
          throw new Error("expected unconfigured failure");
        } catch (cause) {
          expect(isLlmError(cause)).toBe(true);
          if (isLlmError(cause)) {
            expect(cause.code).toBe("LLM_VAULT_UNCONFIGURED");
            expect(cause.httpStatus).toBe(503);
          }
        }
      }
    }
  });

  it("reads a secret from the KV v2 data endpoint with the token header", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetch: LlmFetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return jsonResponse({ data: { data: { apiKey: "  sk-secret-1234  " } } });
    };
    const store = createVaultSecretStore(CONFIG, { fetch });
    const secret = await store.get("noname/orgs/org-1/llm/cred-9");
    expect(secret).toEqual({ apiKey: "sk-secret-1234" });
    expect(calls[0]?.url).toBe(
      "https://vault.example:8200/v1/secret/data/noname/orgs/org-1/llm/cred-9",
    );
    expect(calls[0]?.init?.headers).toMatchObject({ "X-Vault-Token": "test-token" });
  });

  it("returns null for a missing path (404) and raises the typed secret-missing for a secret without apiKey", async () => {
    const missing = createVaultSecretStore(CONFIG, {
      fetch: async () => jsonResponse({ errors: [] }, 404),
    });
    expect(await missing.get("noname/platform/llm/cred-1")).toBeNull();

    const noKey = createVaultSecretStore(CONFIG, {
      fetch: async () => jsonResponse({ data: { data: { other: "x" } } }),
    });
    await expect(noKey.get("noname/platform/llm/cred-1")).rejects.toMatchObject({
      code: "LLM_CREDENTIAL_SECRET_MISSING",
    });
  });

  it.each([
    ["403 permission denied", async () => jsonResponse({ errors: ["permission denied"] }, 403)],
    ["500 server error", async () => jsonResponse({ errors: ["boom"] }, 500)],
    ["malformed body", async () => new Response("not json", { status: 200 })],
    ["unexpected envelope", async () => jsonResponse({ data: {} })],
  ])("maps %s to LLM_VAULT_UNAVAILABLE (503), never to an absent secret", async (_label, reply) => {
    const store = createVaultSecretStore(CONFIG, { fetch: reply });
    await expect(store.get("noname/platform/llm/cred-1")).rejects.toMatchObject({
      code: "LLM_VAULT_UNAVAILABLE",
      httpStatus: 503,
    });
  });

  it("maps an unreachable Vault to LLM_VAULT_UNAVAILABLE", async () => {
    const store = createVaultSecretStore(CONFIG, {
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    await expect(store.get("noname/platform/llm/cred-1")).rejects.toMatchObject({
      code: "LLM_VAULT_UNAVAILABLE",
      httpStatus: 503,
    });
    await expect(store.put("noname/platform/llm/cred-1", { apiKey: "sk-x" })).rejects.toMatchObject(
      {
        code: "LLM_VAULT_UNAVAILABLE",
      },
    );
  });

  it("puts a secret as a KV v2 `{ data }` payload and strips the token from failures", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const store = createVaultSecretStore(CONFIG, {
      fetch: async (input, init) => {
        calls.push({ url: String(input), init });
        return jsonResponse({ data: {} });
      },
    });
    await store.put("noname/platform/llm/cred-1", { apiKey: "sk-secret" });
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ data: { apiKey: "sk-secret" } });

    const failing = createVaultSecretStore(CONFIG, {
      fetch: async () => jsonResponse({ errors: ["denied"] }, 403),
    });
    try {
      await failing.put("noname/platform/llm/cred-1", { apiKey: "sk-secret-9999" });
      throw new Error("expected put to fail");
    } catch (cause) {
      expect(cause instanceof Error ? cause.message : "").not.toContain("test-token");
      expect(cause instanceof Error ? cause.message : "").not.toContain("sk-secret-9999");
    }
  });

  it("retires with DELETE and treats an already-absent path as retired", async () => {
    const methods: string[] = [];
    const store = createVaultSecretStore(CONFIG, {
      fetch: async (_input, init) => {
        methods.push(String(init?.method));
        return jsonResponse({}, 404);
      },
    });
    await store.retire("noname/platform/llm/cred-1");
    expect(methods).toEqual(["DELETE"]);

    const failing = createVaultSecretStore(CONFIG, {
      fetch: async () => jsonResponse({ errors: ["boom"] }, 500),
    });
    await expect(failing.retire("noname/platform/llm/cred-1")).rejects.toMatchObject({
      code: "LLM_VAULT_UNAVAILABLE",
    });
  });

  it("encodes each path segment in the URL", async () => {
    let url = "";
    const store = createVaultSecretStore(CONFIG, {
      fetch: async (input) => {
        url = String(input);
        return jsonResponse({ data: { data: { apiKey: "k" } } });
      },
    });
    await store.get("noname/orgs/org with space/llm/cred-1");
    expect(url).toContain("/data/noname/orgs/org%20with%20space/llm/cred-1");
  });
});

describe("in-memory vault double", () => {
  it("gets, overwrites, retires and returns snapshots", async () => {
    const vault = createMemoryVault();
    await vault.put("noname/platform/llm/cred-1", { apiKey: "first" });
    const read = await vault.get("noname/platform/llm/cred-1");
    expect(read).toEqual({ apiKey: "first" });
    read!.apiKey = "mutated";
    expect(await vault.get("noname/platform/llm/cred-1")).toEqual({ apiKey: "first" });

    await vault.put("noname/platform/llm/cred-1", { apiKey: "second" });
    expect(await vault.get("noname/platform/llm/cred-1")).toEqual({ apiKey: "second" });
    await vault.retire("noname/platform/llm/cred-1");
    expect(await vault.get("noname/platform/llm/cred-1")).toBeNull();
    // Retiring again is idempotent.
    await vault.retire("noname/platform/llm/cred-1");
  });

  it("can be seeded for tests", async () => {
    const vault = createMemoryVault({
      "noname/platform/llm/cred-1": { apiKey: "sk-seeded" },
    });
    expect(await vault.get("noname/platform/llm/cred-1")).toEqual({ apiKey: "sk-seeded" });
  });
});
