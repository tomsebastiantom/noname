import { describe, expect, it, vi } from "vitest";
import { isLlmError } from "../errors";
import { resolveProviderVerificationProfile } from "../provider-verification";
import {
  createProviderEndpointClient,
  listProviderModels,
  type ProviderFetch,
  verifyProviderCredential,
} from "./provider-client";

/**
 * Endpoint client SSRF/redirect rules (review P1-7): every request uses `redirect: "manual"` and the
 * base URL is re-validated at fetch time, so a row written before the create/update rule (or a
 * redirect answer) can never send the server-side call to an internal address.
 */

function fetchReturning(response: Response) {
  return vi.fn(async () => response) as unknown as ProviderFetch;
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  return promise.then(
    () => undefined,
    (cause: unknown) => (isLlmError(cause) ? cause.code : String(cause)),
  );
}

describe("provider endpoint client", () => {
  it("lists models with redirect: manual and resolves the org gateway URL", async () => {
    const fetchImpl = fetchReturning(
      new Response(JSON.stringify({ data: [{ id: "gpt-a" }, { id: "gpt-b" }] }), { status: 200 }),
    );
    const listing = await listProviderModels(
      {
        providerId: "prov-org",
        providerScope: "org",
        kind: "openai_compatible",
        baseUrl: "https://api.example.com/v1",
        apiKey: "sk-test",
      },
      fetchImpl,
    );
    expect(listing.models.map((entry) => entry.modelId)).toEqual(["gpt-a", "gpt-b"]);
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://api.example.com/v1/models");
    expect(init).toMatchObject({ method: "GET", redirect: "manual" });
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer sk-test");
  });

  it("never follows a redirect: a 3xx answer is a typed endpoint failure", async () => {
    const fetchImpl = fetchReturning(
      new Response("", {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data" },
      }),
    );
    expect(
      await codeOf(
        listProviderModels(
          {
            providerId: "prov-org",
            providerScope: "org",
            kind: "openai_compatible",
            baseUrl: "https://api.example.com/v1",
            apiKey: "sk-test",
          },
          fetchImpl,
        ),
      ),
    ).toBe("LLM_PROVIDER_ENDPOINT_FAILED");
    // Only one request was made (the redirect was not followed).
    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
  });

  it("re-validates the base URL at fetch time (defense in depth for legacy rows)", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("{}", { status: 200 }),
    ) as unknown as ProviderFetch;
    for (const baseUrl of [
      "http://localhost:4000/v1",
      "https://127.0.0.1/v1",
      "https://[::1]/v1",
    ]) {
      expect(
        await codeOf(
          listProviderModels(
            {
              providerId: "prov-legacy",
              providerScope: "org",
              kind: "openai_compatible",
              baseUrl,
              apiKey: "sk-test",
            },
            fetchImpl,
          ),
        ),
        baseUrl,
      ).toBe("LLM_CREDENTIAL_INVALID");
    }
    // No request left the process for a rejected endpoint.
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("allows a platform-scoped self-hosted gateway (http/private) with manual redirects", async () => {
    const fetchImpl = fetchReturning(
      new Response(JSON.stringify({ data: [{ id: "local-model" }] }), { status: 200 }),
    );
    const listing = await listProviderModels(
      {
        providerId: "prov-selfhosted",
        providerScope: "platform",
        kind: "openai_compatible",
        baseUrl: "http://litellm.internal:4000/v1",
        apiKey: "sk-test",
      },
      fetchImpl,
    );
    expect(listing.models.map((entry) => entry.modelId)).toEqual(["local-model"]);
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(init.redirect).toBe("manual");
  });

  it("reports non-2xx, malformed JSON and unreachable endpoints as typed failures (never a silent empty list)", async () => {
    const input = {
      providerId: "prov-org",
      providerScope: "org" as const,
      kind: "openai_compatible" as const,
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-test",
    };
    expect(
      await codeOf(
        listProviderModels(input, fetchReturning(new Response("nope", { status: 401 }))),
      ),
    ).toBe("LLM_CREDENTIAL_REJECTED");
    expect(
      await codeOf(
        listProviderModels(input, fetchReturning(new Response("not json", { status: 200 }))),
      ),
    ).toBe("LLM_MODEL_LIST_FAILED");
    expect(
      await codeOf(
        listProviderModels(
          input,
          fetchReturning(new Response(JSON.stringify({ nope: true }), { status: 200 })),
        ),
      ),
    ).toBe("LLM_MODEL_LIST_FAILED");
    expect(
      await codeOf(
        listProviderModels(input, (async () => {
          throw new TypeError("fetch failed");
        }) as unknown as ProviderFetch),
      ),
    ).toBe("LLM_PROVIDER_ENDPOINT_FAILED");
  });

  it("createProviderEndpointClient wires the port to the injected fetch", async () => {
    const fetchImpl = fetchReturning(
      new Response(JSON.stringify({ data: [{ id: "m1" }] }), { status: 200 }),
    );
    const endpoint = createProviderEndpointClient({ fetch: fetchImpl });
    const listing = await endpoint.listModels({
      providerId: "prov-org",
      providerScope: "org",
      kind: "openai_compatible",
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-test",
    });
    expect(listing.models.map((entry) => entry.modelId)).toEqual(["m1"]);
  });
});

describe("provider verification profiles (D-043)", () => {
  it("fake OpenRouter catalogue 200 + authenticated /key 401 is a typed rejected credential", async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith("/api/v1/key")) return new Response("{}", { status: 401 });
      return new Response(
        JSON.stringify({ data: [{ id: "openrouter/auto" }, { id: "openrouter/model" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as ProviderFetch;
    const input = {
      providerId: "prov-openrouter",
      providerScope: "org" as const,
      kind: "openai_compatible" as const,
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-invalid-secret",
      verification: resolveProviderVerificationProfile({
        kind: "openai_compatible",
        baseUrl: "https://openrouter.ai/api/v1",
      }),
    };
    const failure = await listProviderModels(input, fetchImpl).catch((cause) => cause);
    expect((failure as { code?: string }).code).toBe("LLM_CREDENTIAL_REJECTED");
    expect(String(failure)).not.toContain("sk-or-invalid-secret");
    expect(urls).toEqual([
      "https://openrouter.ai/api/v1/models",
      "https://openrouter.ai/api/v1/key",
    ]);
  });

  it("OpenRouter verifyCredential calls only the authenticated key path and proves the key", async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response("{}", { status: 200 });
    }) as unknown as ProviderFetch;
    const verification = await verifyProviderCredential(
      {
        providerId: "prov-openrouter",
        providerScope: "org",
        kind: "openai_compatible",
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: "sk-or-good-secret",
        verification: { method: "authenticated-endpoint", checkPath: "/api/v1/key" },
      },
      fetchImpl,
    );
    expect(verification).toMatchObject({
      credentialVerified: true,
      verificationMethod: "authenticated-endpoint",
    });
    expect(urls).toEqual(["https://openrouter.ai/api/v1/key"]);
  });

  it("an unknown provider has no authenticated check: lists models but credentialVerified is false", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ data: [{ id: "m1" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as ProviderFetch;
    const listing = await listProviderModels(
      {
        providerId: "prov-unknown",
        providerScope: "org",
        kind: "openai_compatible",
        baseUrl: "https://api.example.com/v1",
        apiKey: "sk-test",
        verification: { method: "none", checkPath: null },
      },
      fetchImpl,
    );
    expect(listing.credentialVerified).toBe(false);
    expect(listing.verificationMethod).toBe("none");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    // Creating/rotating against an unknown provider makes no network call and is stored honestly
    // unverified.
    const verification = await verifyProviderCredential(
      {
        providerId: "prov-unknown",
        providerScope: "org",
        kind: "openai_compatible",
        baseUrl: "https://api.example.com/v1",
        apiKey: "sk-test",
        verification: { method: "none", checkPath: null },
      },
      fetchImpl,
    );
    expect(verification).toMatchObject({
      credentialVerified: false,
      verificationMethod: "none",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("an auth-gated models endpoint (OpenAI/Anthropic) proves the key", async () => {
    const fetchImpl = fi(
      async () =>
        new Response(JSON.stringify({ data: [{ id: "gpt-a" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as ProviderFetch;
    const listing = await listProviderModels(
      {
        providerId: "prov-openai",
        providerScope: "platform",
        kind: "openai_compatible",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-good",
        verification: { method: "models-endpoint", checkPath: null },
      },
      fetchImpl,
    );
    expect(listing).toMatchObject({
      credentialVerified: true,
      verificationMethod: "models-endpoint",
    });
  });
});

/** `vi` is hoisted in this file's scope; small alias keeps the fetch-mock cast readable. */
function fi(implementation: () => Promise<Response>): ProviderFetch {
  return vi.fn(implementation) as unknown as ProviderFetch;
}
