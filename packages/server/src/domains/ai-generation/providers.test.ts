import { afterEach, describe, expect, it, vi } from "vitest";
import { AIProviderUnavailableError, ContentParseError } from "./errors";
import { createLLMProvider, createLLMProviderForApiKey } from "./providers";

/**
 * The provider adapters' HTTP boundary.
 *
 * The defect these tests pin: both adapters used to parse the body without looking at
 * `response.ok`. A 401/429/5xx body carries no `choices`/`content`, so the content defaulted to
 * `"{}"`, the form validator refused it, and the pipeline **retried a rejected API key** and then
 * reported `FORM_GENERATION_INVALID` (422 — "your description was bad") instead of
 * `AI_PROVIDER_UNAVAILABLE` (503). A non-JSON body from a gateway was worse: a `SyntaxError` read as
 * unparseable model output.
 *
 * The rule: the envelope belongs to the provider (non-2xx or non-JSON ⇒ 503, no retry); only
 * `JSON.parse` of the extracted content is model output (that `SyntaxError` is the one worth a retry).
 */

const KEY = "test-key";

function stubFetch(body: string, init: { status?: number; statusText?: string } = {}) {
  const fetchMock = vi.fn(
    async (_url: string, _request?: RequestInit) =>
      new Response(body, {
        status: init.status ?? 200,
        statusText: init.statusText ?? "",
        headers: { "content-type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const openAiBody = (content: string) =>
  JSON.stringify({
    choices: [{ message: { content } }],
    model: "gpt-test",
    usage: { total_tokens: 11 },
  });

const anthropicBody = (text: string) =>
  JSON.stringify({
    content: [{ text }],
    model: "claude-test",
    usage: { input_tokens: 3, output_tokens: 4 },
  });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("OpenAI-compatible adapter", () => {
  const provider = () => createLLMProviderForApiKey("openai", KEY);
  const request = { prompt: "build a hero", targetType: "layout" as const };

  it("parses a 200 response into a spec", async () => {
    stubFetch(openAiBody('{"type":"container"}'));

    const result = await provider().generate(request);

    expect(result.response).toEqual({ type: "container" });
    expect(result.model).toBe("gpt-test");
    expect(result.tokens).toBe(11);
  });

  it.each([
    [400, "Bad Request"],
    [401, "Unauthorized"],
    [429, "Too Many Requests"],
    [500, "Internal Server Error"],
    [502, "Bad Gateway"],
  ])("reports a %i as an unavailable provider, not as invalid output", async (status, text) => {
    stubFetch(JSON.stringify({ error: { message: "nope" } }), { status, statusText: text });

    await expect(provider().generate(request)).rejects.toBeInstanceOf(AIProviderUnavailableError);
    await expect(provider().generate(request)).rejects.toMatchObject({ httpStatus: 503 });
  });

  it("reports a 200 whose body is not JSON as an unavailable provider", async () => {
    stubFetch("<html>gateway</html>");

    await expect(provider().generate(request)).rejects.toMatchObject({
      code: "AI_PROVIDER_UNAVAILABLE",
    });
  });

  it("raises ContentParseError — and only that — for unparseable *content*", async () => {
    stubFetch(openAiBody("not json at all"));

    await expect(provider().generate(request)).rejects.toBeInstanceOf(ContentParseError);
  });

  it("classifies a transport failure as the provider being unreachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );

    await expect(provider().generate(request)).rejects.toMatchObject({
      code: "AI_PROVIDER_UNAVAILABLE",
      httpStatus: 503,
    });
  });

  it("sends the per-call system prompt when the target supplies one", async () => {
    const fetchMock = stubFetch(openAiBody("{}"));

    await provider().generate({ ...request, systemPrompt: "FORM RULES" });

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.messages[0]?.content).toBe("FORM RULES");
  });
});

describe("Anthropic adapter", () => {
  const provider = () => createLLMProviderForApiKey("anthropic", KEY);
  const request = { prompt: "build a hero", targetType: "layout" as const };

  it("parses a 200 response into a spec", async () => {
    stubFetch(anthropicBody('{"type":"container"}'));

    const result = await provider().generate(request);

    expect(result.response).toEqual({ type: "container" });
    expect(result.tokens).toBe(7);
  });

  it("reports a 401 as an unavailable provider", async () => {
    stubFetch(JSON.stringify({ error: "nope" }), { status: 401, statusText: "Unauthorized" });

    await expect(provider().generate(request)).rejects.toMatchObject({
      code: "AI_PROVIDER_UNAVAILABLE",
      httpStatus: 503,
    });
  });

  it("reports a 200 whose body is not JSON as an unavailable provider", async () => {
    stubFetch("not json");

    await expect(provider().generate(request)).rejects.toMatchObject({
      code: "AI_PROVIDER_UNAVAILABLE",
    });
  });

  it("keeps the target's own system prompt when the call supplies none", async () => {
    const fetchMock = stubFetch(anthropicBody("{}"));

    await provider().generate(request);

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { system: string };
    expect(body.system).toContain("json-render layout specs");
  });
});

const CREDENTIAL_VARS = [
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "LITELLM_PROXY_URL",
  "ANTHROPIC_API_KEY",
] as const;

/** Runs `body` as a credential-less deployment and always restores the environment. */
async function withoutCredentials(body: () => Promise<void> | void): Promise<void> {
  const saved = CREDENTIAL_VARS.map((name) => [name, process.env[name]] as const);
  for (const name of CREDENTIAL_VARS) delete process.env[name];
  try {
    await body();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

describe("the no-credential double", () => {
  it("declares itself as the mock, so a fabricated draft is never silent", async () => {
    await withoutCredentials(() => {
      expect(createLLMProvider().kind).toBe("mock");
    });
  });

  it("answers the form target from the registry, and says it is the mock", async () => {
    await withoutCredentials(async () => {
      const provider = createLLMProvider();
      const result = await provider.generate({ prompt: "signup", targetType: "form" });
      expect(result.model).toBe("mock");
      expect(result.response).toMatchObject({ title: "Generated form" });
    });
  });
});
