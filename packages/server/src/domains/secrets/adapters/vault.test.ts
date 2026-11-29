import { afterEach, describe, expect, it, vi } from "vitest";
import { createVaultSecretStore } from "./vault";

const config = {
  addr: "http://vault.test:8200",
  token: "token",
  mount: "secret",
  pathPrefix: "noname",
};

function respondWith(status: number, body?: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(body === undefined ? null : JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("vault secret reads", () => {
  it("returns null only when the secret does not exist", async () => {
    respondWith(404);
    const store = createVaultSecretStore(config);

    expect(await store.getOrgSecret({ orgId: "o1", kind: "comms", provider: "resend" })).toBeNull();
  });

  it("fails closed on a permission error instead of pretending there is no secret", async () => {
    respondWith(403, { errors: ["permission denied"] });
    const store = createVaultSecretStore(config);

    await expect(
      store.getOrgSecret({ orgId: "o1", kind: "comms", provider: "resend" }),
    ).rejects.toMatchObject({ httpStatus: 503 });
  });

  it("fails closed on a server error", async () => {
    respondWith(500);
    const store = createVaultSecretStore(config);

    await expect(store.getPlatformSecret("openai_api_key")).rejects.toMatchObject({
      httpStatus: 503,
    });
  });

  it("fails closed when Vault is unreachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connect ECONNREFUSED");
      }),
    );
    const store = createVaultSecretStore(config);

    await expect(store.getPlatformSecret("openai_api_key")).rejects.toMatchObject({
      httpStatus: 503,
    });
  });

  it("returns the payload on success", async () => {
    respondWith(200, { data: { data: { apiKey: "sk-1" } } });
    const store = createVaultSecretStore(config);

    expect(await store.getPlatformSecret("openai_api_key")).toBe("sk-1");
  });

  it("fails closed on a malformed success body", async () => {
    respondWith(200, { unexpected: true });
    const store = createVaultSecretStore(config);

    await expect(store.getPlatformSecret("openai_api_key")).rejects.toMatchObject({
      httpStatus: 503,
    });
  });
});
