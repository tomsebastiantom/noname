import { describe, expect, it, vi } from "vitest";
import { isLlmError } from "../errors";
import {
  createProviderEndpointClient,
  listProviderModels,
  type ProviderFetch,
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
    ).toBe("LLM_PROVIDER_ENDPOINT_FAILED");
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
