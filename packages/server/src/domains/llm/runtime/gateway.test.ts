import { describe, expect, it, vi } from "vitest";
import { isLlmError, llmError } from "../errors";
import { createAiSdkTransport } from "./adapters/ai-sdk";
import {
  backoffDelay,
  createModelGateway,
  DEFAULT_RETRY_POLICY,
  isRetryableError,
  sanitizeModelErrorMessage,
} from "./gateway";
import {
  type ModelAttemptOutcome,
  type ModelCallErrorInfo,
  type ModelCallInput,
  type ModelCredentialResolution,
  type ModelCredentialResolver,
  type ModelCredentialResolverInput,
  ModelGatewayError,
  type ModelReference,
  ModelTransportError,
  type ResolvedModelCredential,
  type TransportInput,
} from "./types";

const MODEL: ModelReference = { providerId: "prov-openai", modelId: "gpt-test" };
const FALLBACK: ModelReference = { providerId: "prov-openai", modelId: "gpt-fallback" };

function credential(overrides: Partial<ResolvedModelCredential> = {}): ResolvedModelCredential {
  return {
    credentialId: "cred-1",
    providerId: "prov-openai",
    providerKind: "openai_compatible",
    providerScope: "org",
    baseUrl: "https://row.example/v1",
    funding: "platform",
    apiKey: "test-key",
    ...overrides,
  };
}

interface ScriptedAttempt {
  text?: string;
  finishReason?: string;
  usage?: unknown;
  error?: ModelTransportError;
}

// A flat gateway factory for the retry tests: every transport call consumes the next attempt and
// throws its error or returns its response. The credential resolver is scripted per model.
function flatGateway(
  attempts: ScriptedAttempt[],
  options: {
    credentials?: ResolvedModelCredential[];
    resolve?: (input: ModelCredentialResolverInput) => Promise<ModelCredentialResolution>;
    retry?: Partial<typeof DEFAULT_RETRY_POLICY>;
    now?: () => number;
    random?: () => number;
  } = {},
) {
  const requests: TransportInput[] = [];
  const resolutionRequests: ModelCredentialResolverInput[] = [];
  const sleeps: number[] = [];
  const queue = [...attempts];
  const resolveCredentials: ModelCredentialResolver = {
    async resolve(input) {
      resolutionRequests.push(input);
      if (options.resolve) return options.resolve(input);
      return { ok: true, credentials: options.credentials ?? [credential()] };
    },
  };
  const gw = createModelGateway({
    retry: {
      baseDelayMs: 100,
      factor: 2,
      jitterRatio: 0,
      maxDelayMs: 10_000,
      ...(options.retry ?? {}),
    },
    transport: {
      async generate(request) {
        requests.push(request);
        const attempt = queue.shift();
        if (!attempt) throw new Error("unexpected transport call");
        if (attempt.error) throw attempt.error;
        return {
          message: { role: "assistant", content: [{ type: "text", text: attempt.text ?? "ok" }] },
          finishReason: attempt.finishReason ?? "stop",
          usage: attempt.usage ?? { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        };
      },
    },
    resolveCredentials,
    ...(options.now ? { now: options.now } : {}),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    random: options.random ?? (() => 0.5),
  });
  return { gw, requests, resolutionRequests, sleeps, queue };
}

function request(overrides: Partial<ModelCallInput> = {}): ModelCallInput {
  return {
    orgId: "org-1",
    model: MODEL,
    messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    tools: [],
    ...overrides,
  };
}

function outcomeOf(cause: unknown): ModelGatewayError {
  return cause as ModelGatewayError;
}

describe("LLM model gateway (structured model reference + credential resolver)", () => {
  it("calls the transport once with the provider row's kind/base_url and reports credential/model/funding", async () => {
    const { gw, requests, resolutionRequests } = flatGateway([
      { text: "hello", usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 } },
    ]);
    const response = await gw.generate(request());
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      providerKind: "openai_compatible",
      baseUrl: "https://row.example/v1",
      modelId: "gpt-test",
      apiKey: "test-key",
    });
    expect(resolutionRequests[0]).toMatchObject({ orgId: "org-1", model: MODEL });
    expect(response.message.content[0]).toEqual({ type: "text", text: "hello" });
    expect(response.attempts).toHaveLength(1);
    expect(response.usage.total).toBe(6);
    expect(response).toMatchObject({
      providerId: "prov-openai",
      providerKind: "openai_compatible",
      modelId: "gpt-test",
      credentialId: "cred-1",
      funding: "platform",
    });
    expect(response.attempts[0]).toMatchObject({
      providerId: "prov-openai",
      modelId: "gpt-test",
      credentialId: "cred-1",
      funding: "platform",
    });
  });

  it("forwards scope + explicit credential choice to the resolver", async () => {
    const { gw, resolutionRequests } = flatGateway([{ text: "ok" }]);
    await gw.generate(
      request({
        credentialId: "cred-byok",
        funding: "tenant",
        userId: "user-1",
        agentType: "site_builder",
        channel: "worker",
      }),
    );
    expect(resolutionRequests[0]).toMatchObject({
      orgId: "org-1",
      model: MODEL,
      credentialId: "cred-byok",
      funding: "tenant",
      userId: "user-1",
      agentType: "site_builder",
      channel: "worker",
    });
  });

  it("retries 429 through Retry-After and retries 5xx with capped backoff", async () => {
    const { gw, sleeps } = flatGateway([
      {
        error: new ModelTransportError("rate limited", {
          type: "provider_error",
          message: "429",
          status: 429,
          retryAfterMs: 1500,
        }),
      },
      { text: "after retry" },
    ]);
    const response = await gw.generate(request());
    expect(response.message.content[0]).toEqual({ type: "text", text: "after retry" });
    expect(response.attempts.map((entry) => entry.status)).toEqual(["error", "ok"]);
    expect(sleeps).toEqual([1500]);

    const five = flatGateway([
      {
        error: new ModelTransportError("500", {
          type: "provider_error",
          message: "500",
          status: 500,
        }),
      },
      { text: "ok" },
    ]);
    await five.gw.generate(request());
    expect(five.sleeps).toEqual([100]);
  });

  it("removes its abort listener after a successful retry backoff (no listener leak on long-lived run signals)", async () => {
    const controller = new AbortController();
    const added: Array<(...args: unknown[]) => void> = [];
    const removed: Array<(...args: unknown[]) => void> = [];
    const add = controller.signal.addEventListener.bind(controller.signal);
    const remove = controller.signal.removeEventListener.bind(controller.signal);
    vi.spyOn(controller.signal, "addEventListener").mockImplementation(
      (type: string, listener: EventListenerOrEventListenerObject | null, options?: unknown) => {
        if (type === "abort" && typeof listener === "function") {
          added.push(listener as (...args: unknown[]) => void);
        }
        add(type, listener as EventListener, options as AddEventListenerOptions);
      },
    );
    vi.spyOn(controller.signal, "removeEventListener").mockImplementation(
      (type: string, listener: EventListenerOrEventListenerObject | null, options?: unknown) => {
        if (type === "abort" && typeof listener === "function") {
          removed.push(listener as (...args: unknown[]) => void);
        }
        remove(type, listener as EventListener, options as EventListenerOptions);
      },
    );
    const { gw } = flatGateway([
      {
        error: new ModelTransportError("500", {
          type: "provider_error",
          message: "500",
          status: 500,
        }),
      },
      { text: "ok" },
    ]);
    await gw.generate(request({ abortSignal: controller.signal }));
    // Both the caller-abort bridge and the backoff-wait listener are removed when the call ends.
    expect(added.length).toBeGreaterThanOrEqual(2);
    for (const listener of added) expect(removed).toContain(listener);
  });

  it("fails a provider 302 redirect typed and non-retryable on the model-call path (redirect never followed)", async () => {
    // Real AI SDK transport + a provider answering 302 to an internal metadata address (round 2 P0-A).
    let fetched = 0;
    let seenRedirect: RequestRedirect | undefined;
    const gw = createModelGateway({
      transport: createAiSdkTransport({
        fetch: async (_input, init) => {
          fetched += 1;
          seenRedirect = init?.redirect;
          return new Response(null, {
            status: 302,
            headers: { location: "http://169.254.169.254/latest/meta-data" },
          });
        },
      }),
      resolveCredentials: {
        async resolve() {
          return {
            ok: true,
            credentials: [
              credential({
                providerScope: "org",
                providerKind: "openai_compatible",
                baseUrl: "https://api.example.com/v1",
              }),
            ],
          };
        },
      },
      retry: { ...DEFAULT_RETRY_POLICY, maxAttempts: 3, baseDelayMs: 10, jitterRatio: 0 },
      sleep: async () => {},
    });
    const cause = await gw.generate(request()).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(cause).toBeInstanceOf(ModelGatewayError);
    if (cause instanceof ModelGatewayError) {
      expect(cause.info).toMatchObject({
        type: "provider_redirect",
        status: 302,
        retryable: false,
        reachedModel: false,
      });
      // Non-retryable: one attempt, no retry, no credential switch.
      expect(cause.attempts).toHaveLength(1);
      expect(cause.attempts[0]?.error).toMatchObject({ type: "provider_redirect" });
    }
    expect(fetched).toBe(1);
    expect(seenRedirect).toBe("manual");
  });

  it("does not retry 400/401/403/404/409/quota/caller abort", async () => {
    for (const status of [400, 401, 403, 404, 409]) {
      const { gw, requests } = flatGateway([
        {
          error: new ModelTransportError("bad", { type: "provider_error", message: "bad", status }),
        },
        { text: "should not happen" },
      ]);
      await expect(gw.generate(request())).rejects.toBeInstanceOf(ModelGatewayError);
      expect(requests).toHaveLength(1);
    }
    const quota = flatGateway([
      {
        error: new ModelTransportError("quota", {
          type: "provider_error",
          message: "quota",
          status: 429,
          quota: true,
        }),
      },
      { text: "should not happen" },
    ]);
    await expect(quota.gw.generate(request())).rejects.toBeInstanceOf(ModelGatewayError);
    expect(quota.requests).toHaveLength(1);

    const longRetryAfter = flatGateway([
      {
        error: new ModelTransportError("retry later", {
          type: "provider_error",
          message: "429",
          status: 429,
          retryAfterMs: 60_000,
        }),
      },
      { text: "should not happen" },
    ]);
    await expect(longRetryAfter.gw.generate(request())).rejects.toBeInstanceOf(ModelGatewayError);
    expect(longRetryAfter.requests).toHaveLength(1);
    expect(longRetryAfter.sleeps).toEqual([]);

    const longRetryWithFallback = flatGateway([
      {
        error: new ModelTransportError("retry later", {
          type: "provider_error",
          message: "429",
          status: 429,
          retryAfterMs: 60_000,
        }),
      },
      { text: "from fallback" },
    ]);
    const fallbackResponse = await longRetryWithFallback.gw.generate(
      request({ fallbackModels: [FALLBACK] }),
    );
    expect(fallbackResponse.message.content[0]).toEqual({
      type: "text",
      text: "from fallback",
    });
    expect(longRetryWithFallback.requests).toHaveLength(2);
    expect(longRetryWithFallback.sleeps).toEqual([]);
  });

  it("respects the attempt cap and records every failed attempt", async () => {
    const { gw, requests, sleeps } = flatGateway(
      [
        {
          error: new ModelTransportError("500", {
            type: "provider_error",
            message: "500",
            status: 500,
          }),
        },
        {
          error: new ModelTransportError("502", {
            type: "provider_error",
            message: "502",
            status: 502,
          }),
        },
        {
          error: new ModelTransportError("503", {
            type: "provider_error",
            message: "503",
            status: 503,
          }),
        },
        { text: "never" },
      ],
      { retry: { maxAttempts: 3 } },
    );
    await expect(gw.generate(request())).rejects.toMatchObject({
      attempts: expect.arrayContaining([
        expect.objectContaining({ status: "error", attempt: 1 }),
        expect.objectContaining({ status: "error", attempt: 2 }),
        expect.objectContaining({ status: "error", attempt: 3 }),
      ]),
    });
    expect(requests).toHaveLength(3);
    expect(sleeps).toEqual([100, 200]);
  });

  it("honours the total deadline instead of sleeping past it", async () => {
    let now = 1_000;
    const { gw, requests, sleeps } = flatGateway(
      [
        {
          error: new ModelTransportError("500", {
            type: "provider_error",
            message: "500",
            status: 500,
          }),
        },
        { text: "never" },
      ],
      { now: () => now, retry: { baseDelayMs: 500, jitterRatio: 0 } },
    );
    await expect(gw.generate(request({ deadlineAt: 1_100 }))).rejects.toMatchObject({
      info: { timeout: true, retryable: false },
    });
    expect(requests).toHaveLength(1);
    expect(sleeps).toEqual([]);
    now += 0;
  });

  it("retries a per-attempt timeout but reports a caller abort as cancelled without retry", async () => {
    const timeoutTransport = createModelGateway({
      retry: { maxAttempts: 2, attemptTimeoutMs: 10, baseDelayMs: 1, jitterRatio: 0 },
      sleep: async () => undefined,
      resolveCredentials: { resolve: async () => ({ ok: true, credentials: [credential()] }) },
      transport: {
        async generate(request) {
          return new Promise((_resolve, reject) => {
            request.abortSignal?.addEventListener("abort", () =>
              reject(new ModelTransportError("aborted", { type: "aborted", message: "aborted" })),
            );
          });
        },
      },
    });
    await expect(timeoutTransport.generate(request())).rejects.toMatchObject({
      info: { timeout: true, type: "timeout" },
    });

    const abort = new AbortController();
    const { gw, requests } = flatGateway([{ text: "never" }]);
    abort.abort();
    await expect(gw.generate(request({ abortSignal: abort.signal }))).rejects.toMatchObject({
      info: { cancelled: true, retryable: false },
    });
    expect(requests).toHaveLength(0);
  });

  it("tries a fallback model after retryable exhaustion and stamps its own model/attempts", async () => {
    const { gw } = flatGateway(
      [
        {
          error: new ModelTransportError("500", {
            type: "provider_error",
            message: "500",
            status: 500,
          }),
        },
        { text: "from fallback" },
      ],
      { retry: { maxAttempts: 1 } },
    );
    const response = await gw.generate(request({ fallbackModels: [FALLBACK] }));
    expect(response.message.content[0]).toEqual({ type: "text", text: "from fallback" });
    expect(response.modelId).toBe("gpt-fallback");
    expect(response.attempts.map((entry) => entry.modelId)).toEqual(["gpt-test", "gpt-fallback"]);
  });

  it("walks ordered credential candidates for one model: a failed key is skipped to the next candidate", async () => {
    const credentials = [
      credential({ credentialId: "cred-a", apiKey: "key-a" }),
      credential({ credentialId: "cred-b", apiKey: "key-b", funding: "platform" }),
    ];
    const { gw, requests, resolutionRequests } = flatGateway(
      [
        {
          error: new ModelTransportError("unauthorized", {
            type: "provider_error",
            message: "401",
            status: 401,
            auth: true,
          }),
        },
        { text: "from second key" },
      ],
      { credentials },
    );
    const response = await gw.generate(request());
    expect(response.message.content[0]).toEqual({ type: "text", text: "from second key" });
    expect(response.credentialId).toBe("cred-b");
    expect(requests.map((entry) => entry.apiKey)).toEqual(["key-a", "key-b"]);
    expect(response.attempts.map((entry) => [entry.credentialId, entry.status])).toEqual([
      ["cred-a", "error"],
      ["cred-b", "ok"],
    ]);
    // The resolver is asked once per model; the credential order is the resolver's decision.
    expect(resolutionRequests).toHaveLength(1);
  });

  it("fails closed with the typed resolver error — no transport call, no env/mock fallback", async () => {
    const { gw, requests, resolutionRequests } = flatGateway([], {
      resolve: async () => ({
        ok: false,
        error: llmError(
          "LLM_NO_ELIGIBLE_CREDENTIAL",
          "No eligible credential can serve model gpt-test",
        ),
      }),
    });
    const cause = await gw.generate(request()).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(isLlmError(cause)).toBe(true);
    if (isLlmError(cause)) {
      expect(cause.code).toBe("LLM_NO_ELIGIBLE_CREDENTIAL");
      expect(cause.httpStatus).toBe(409);
    }
    expect(requests).toHaveLength(0);
    expect(resolutionRequests).toHaveLength(1);
  });

  it("tries a configured fallback model after a credential-availability failure, but not after a policy error", async () => {
    const fallbackCredential = credential({ credentialId: "cred-fb" });
    const viaFallback = flatGateway([{ text: "fallback answered" }], {
      resolve: async ({ model }) =>
        model.modelId === MODEL.modelId
          ? {
              ok: false,
              error: llmError("LLM_CREDENTIAL_REVOKED", "This LLM credential has been revoked"),
            }
          : { ok: true, credentials: [fallbackCredential] },
    });
    const response = await viaFallback.gw.generate(request({ fallbackModels: [FALLBACK] }));
    expect(response.modelId).toBe("gpt-fallback");
    expect(viaFallback.resolutionRequests.map((entry) => entry.model.modelId)).toEqual([
      "gpt-test",
      "gpt-fallback",
    ]);

    const policyError = flatGateway([{ text: "never" }], {
      resolve: async () => ({
        ok: false,
        error: llmError("LLM_MODEL_NOT_ALLOWED", "Model is not in the effective allowlist"),
      }),
    });
    await expect(
      policyError.gw.generate(request({ fallbackModels: [FALLBACK] })),
    ).rejects.toMatchObject({
      code: "LLM_MODEL_NOT_ALLOWED",
    });
    expect(policyError.requests).toHaveLength(0);
    expect(policyError.resolutionRequests).toHaveLength(1);
  });

  it("treats an empty credential candidate list as a typed no-eligible-credential failure", async () => {
    const { gw, requests } = flatGateway([], {
      resolve: async () => ({ ok: true, credentials: [] }),
    });
    await expect(gw.generate(request())).rejects.toMatchObject({
      code: "LLM_NO_ELIGIBLE_CREDENTIAL",
    });
    expect(requests).toHaveLength(0);
  });

  it("passes every attempt through the lifecycle with credential/provider/funding context", async () => {
    const seen: string[] = [];
    const context: Array<Record<string, unknown>> = [];
    const { gw } = flatGateway([
      {
        error: new ModelTransportError("500", {
          type: "provider_error",
          message: "500",
          status: 500,
        }),
      },
      { text: "ok" },
    ]);
    const response = await gw.generate(
      request({
        lifecycle: {
          async beforeAttempt(attemptContext) {
            seen.push(`before:${attemptContext.attempt}`);
            context.push({ ...attemptContext });
          },
          async afterAttempt(outcome) {
            seen.push(`after:${outcome.attempt}:${outcome.status}`);
          },
        },
      }),
    );
    expect(response.attempts).toHaveLength(2);
    expect(seen).toEqual(["before:1", "after:1:error", "before:2", "after:2:ok"]);
    expect(context[0]).toMatchObject({
      providerId: "prov-openai",
      providerKind: "openai_compatible",
      modelId: "gpt-test",
      credentialId: "cred-1",
      funding: "platform",
    });

    const accounting = flatGateway([{ text: "never" }]);
    await expect(
      accounting.gw.generate(
        request({
          lifecycle: {
            async beforeAttempt() {
              throw new Error("budget denied");
            },
          },
        }),
      ),
    ).rejects.toThrow("budget denied");
    expect(accounting.requests).toHaveLength(0);

    const afterAccounting = flatGateway([{ text: "never" }]);
    await expect(
      afterAccounting.gw.generate(
        request({
          lifecycle: {
            async afterAttempt() {
              throw new Error("ledger unavailable");
            },
          },
        }),
      ),
    ).rejects.toThrow("ledger unavailable");
    expect(afterAccounting.requests).toHaveLength(1);
  });

  it("classifies exactly the C-8 statuses and sanitises error text", () => {
    for (const status of [408, 425, 429, 500, 502, 503, 504]) {
      expect(isRetryableError({ type: "provider_error", message: "x", status })).toBe(true);
    }
    for (const status of [400, 401, 403, 404, 409]) {
      expect(isRetryableError({ type: "provider_error", message: "x", status })).toBe(false);
    }
    expect(isRetryableError({ type: "network", message: "x" })).toBe(true);
    expect(isRetryableError({ type: "aborted", message: "x", cancelled: true })).toBe(false);
    expect(
      isRetryableError({ type: "provider_error", message: "x", status: 429, quota: true }),
    ).toBe(false);
    expect(sanitizeModelErrorMessage("bad sk-secret123456789 Bearer abc.def")).not.toContain(
      "sk-secret",
    );
    expect(backoffDelay(2, { ...DEFAULT_RETRY_POLICY, jitterRatio: 0 }, () => 0)).toBe(1000);
    expect(isRetryableError({ type: "provider_error", message: "x", status: 501 })).toBe(true);
    expect(isRetryableError({ type: "provider_error", message: "x", status: 599 })).toBe(true);
    expect(
      isRetryableError({ type: "provider_error", message: "x", status: 418, retryable: true }),
    ).toBe(false);
    expect(
      isRetryableError({ type: "provider_error", message: "x", status: 400, retryable: true }),
    ).toBe(false);
    expect(isRetryableError({ type: "network", message: "x", retryable: true })).toBe(true);
  });

  it("surfaces usage that arrives with a transport error and charges it to the attempt", async () => {
    const { gw } = flatGateway([
      {
        error: new ModelTransportError("500", {
          type: "provider_error",
          message: "500",
          status: 500,
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
      },
      { text: "ok" },
    ]);
    const response = await gw.generate(request());
    expect(response.attempts).toHaveLength(2);
    expect(response.attempts[0]?.usage).toMatchObject({ input: 10, output: 5, total: 15 });
  });

  it("uses the provider row's baseUrl, never OPENAI_BASE_URL/LITELLM_PROXY_URL from env", async () => {
    const savedBase = process.env.OPENAI_BASE_URL;
    const savedLite = process.env.LITELLM_PROXY_URL;
    process.env.OPENAI_BASE_URL = "https://env.example/v1";
    process.env.LITELLM_PROXY_URL = "https://env-lite.example/v1";
    try {
      let requestedUrl = "";
      const transport = createAiSdkTransport({
        fetch: async (input) => {
          requestedUrl = typeof input === "string" ? input : input.toString();
          return new Response(
            JSON.stringify({
              id: "chatcmpl-row",
              object: "chat.completion",
              created: 1,
              model: "gpt-test",
              choices: [
                {
                  index: 0,
                  message: { role: "assistant", content: "done" },
                  finish_reason: "stop",
                },
              ],
              usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
      });
      const gw = createModelGateway({
        transport,
        resolveCredentials: {
          resolve: async () => ({ ok: true, credentials: [credential()] }),
        },
        sleep: async () => undefined,
      });
      await gw.generate(request());
      expect(requestedUrl).toContain("row.example");
      expect(requestedUrl).not.toContain("env.example");
      expect(requestedUrl).not.toContain("env-lite.example");
    } finally {
      if (savedBase === undefined) delete process.env.OPENAI_BASE_URL;
      else process.env.OPENAI_BASE_URL = savedBase;
      if (savedLite === undefined) delete process.env.LITELLM_PROXY_URL;
      else process.env.LITELLM_PROXY_URL = savedLite;
    }
  });

  it("retries a real AI SDK transport network failure (ECONNREFUSED) for maxAttempts", async () => {
    let fetchCalls = 0;
    const transport = createAiSdkTransport({
      fetch: async () => {
        fetchCalls += 1;
        const error = new TypeError("fetch failed");
        (error as Error & { cause?: unknown }).cause = { code: "ECONNREFUSED" };
        throw error;
      },
    });
    const gw = createModelGateway({
      transport,
      retry: { maxAttempts: 3, baseDelayMs: 1, jitterRatio: 0 },
      sleep: async () => undefined,
      resolveCredentials: {
        resolve: async () => ({ ok: true, credentials: [credential()] }),
      },
    });
    const failure = await gw.generate(request()).then(
      () => undefined,
      (cause: unknown) => outcomeOf(cause),
    );
    expect(failure?.attempts).toHaveLength(3);
    expect(failure?.attempts.every((attempt) => attempt.reachedModel === false)).toBe(true);
    expect(fetchCalls).toBe(3);
  });

  it("marks a pre-generation 429 as never reached", async () => {
    let fetchCalls = 0;
    const transport = createAiSdkTransport({
      fetch: async () => {
        fetchCalls += 1;
        return new Response(
          JSON.stringify({ error: { message: "rate limit", type: "rate_limit_exceeded" } }),
          {
            status: 429,
            headers: { "content-type": "application/json", "retry-after": "1" },
          },
        );
      },
    });
    const gw = createModelGateway({
      transport,
      retry: { maxAttempts: 1, baseDelayMs: 1, jitterRatio: 0 },
      sleep: async () => undefined,
      resolveCredentials: {
        resolve: async () => ({ ok: true, credentials: [credential()] }),
      },
    });
    const failure = await gw.generate(request()).then(
      () => undefined,
      (cause: unknown) => outcomeOf(cause),
    );
    expect(fetchCalls).toBe(1);
    expect(failure?.attempts[0]).toMatchObject({ status: "error", reachedModel: false });
  });

  it("keeps ModelCallErrorInfo retryable flags intact on transport errors", () => {
    const info: ModelCallErrorInfo = { type: "provider_error", message: "x", status: 503 };
    expect(info.retryable).toBeUndefined();
    const outcome: ModelAttemptOutcome = {
      providerId: "prov-openai",
      providerKind: "openai_compatible",
      modelId: "gpt-test",
      credentialId: "cred-1",
      funding: "platform",
      attempt: 1,
      status: "error",
      usage: {
        input: null,
        output: null,
        total: null,
        cacheRead: null,
        cacheWrite: null,
        reasoning: null,
        unknown: ["input", "output", "total", "cacheRead", "cacheWrite", "reasoning"],
        costMicros: null,
        costUnknown: true,
        raw: null,
      },
      error: info,
      durationMs: 1,
    };
    expect(outcome.error?.type).toBe("provider_error");
  });
});
