import { describe, expect, it } from "vitest";
import { createAiSdkTransport } from "./adapters/ai-sdk";
import {
  backoffDelay,
  createModelGateway,
  DEFAULT_RETRY_POLICY,
  isRetryableError,
  type ModelGatewayConfig,
  parseModelSpec,
  sanitizeModelErrorMessage,
} from "./gateway";
import {
  type ModelAttemptOutcome,
  ModelGatewayError,
  ModelTransportError,
  type TransportRequest,
} from "./types";

interface ScriptedAttempt {
  text?: string;
  finishReason?: string;
  usage?: unknown;
  error?: ModelTransportError;
}
// A simpler, explicit gateway factory for the retry tests: every transport call consumes the next
// attempt in a flat list and throws its error or returns its response.
function flatGateway(attempts: ScriptedAttempt[], overrides: Partial<ModelGatewayConfig> = {}) {
  const requests: TransportRequest[] = [];
  const sleeps: number[] = [];
  const before: string[] = [];
  const after: ModelAttemptOutcome[] = [];
  const queue = [...attempts];
  const gw = createModelGateway({
    allowedModels: ["openai/gpt-test", "anthropic/claude-test", "openai/gpt-fallback"],
    defaultModel: "openai/gpt-test",
    ...overrides,
    retry: { baseDelayMs: 100, factor: 2, jitterRatio: 0, maxDelayMs: 10_000, ...overrides.retry },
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
    resolveCredential: async () => ({ apiKey: "test-key" }),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    random: () => 0.5,
  });
  return { gw, requests, sleeps, before, after, queue };
}

function request(lifecycle?: {
  beforeAttempt?: (context: { attempt: number; spec: string }) => Promise<void>;
  afterAttempt?: (outcome: ModelAttemptOutcome) => Promise<void>;
}) {
  return {
    orgId: "org-1",
    messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "hi" }] }],
    tools: [],
    ...(lifecycle ? { lifecycle } : {}),
  };
}

describe("AR-C1 model gateway", () => {
  it("calls the transport once, normalises usage and reports the target", async () => {
    const { gw, requests } = flatGateway([
      { text: "hello", usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 } },
    ]);
    const response = await gw.generate(request());
    expect(requests).toHaveLength(1);
    expect(response.message.content[0]).toEqual({ type: "text", text: "hello" });
    expect(response.attempts).toHaveLength(1);
    expect(response.usage.total).toBe(6);
    expect(response.spec).toBe("openai/gpt-test");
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
    const fallbackResponse = await longRetryWithFallback.gw.generate({
      ...request(),
      fallbackSpecs: ["openai/gpt-fallback"],
    });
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
    await expect(gw.generate({ ...request(), deadlineAt: 1_100 })).rejects.toMatchObject({
      info: { timeout: true, retryable: false },
    });
    expect(requests).toHaveLength(1);
    expect(sleeps).toEqual([]);
    now += 0;
  });

  it("retries a per-attempt timeout but reports a caller abort as cancelled without retry", async () => {
    const timeoutTransport = createModelGateway({
      allowedModels: ["openai/gpt-test"],
      defaultModel: "openai/gpt-test",
      retry: { maxAttempts: 2, attemptTimeoutMs: 10, baseDelayMs: 1, jitterRatio: 0 },
      sleep: async () => undefined,
      resolveCredential: async () => ({ apiKey: "k" }),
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
    await expect(gw.generate({ ...request(), abortSignal: abort.signal })).rejects.toMatchObject({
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
    const response = await gw.generate({ ...request(), fallbackSpecs: ["openai/gpt-fallback"] });
    expect(response.message.content[0]).toEqual({ type: "text", text: "from fallback" });
    expect(response.model).toBe("gpt-fallback");
    expect(response.spec).toBe("openai/gpt-fallback");
    expect(response.attempts.map((entry) => entry.spec)).toEqual([
      "openai/gpt-test",
      "openai/gpt-fallback",
    ]);
  });

  it("fails closed outside the allowlist and without credentials", async () => {
    const { gw, requests } = flatGateway([{ text: "never" }]);
    await expect(
      gw.generate({ ...request(), modelSpec: "openai/not-allowed" }),
    ).rejects.toMatchObject({ info: { type: "model_not_allowed", retryable: false } });
    expect(requests).toHaveLength(0);

    const noCredential = createModelGateway({
      allowedModels: ["openai/gpt-test"],
      defaultModel: "openai/gpt-test",
      transport: {
        async generate() {
          throw new Error("must not run");
        },
      },
      resolveCredential: async () => null,
    });
    await expect(noCredential.generate(request())).rejects.toMatchObject({
      info: { auth: true, retryable: false },
    });
  });

  it("passes every attempt through the lifecycle and propagates accounting failures without retry", async () => {
    const seen: string[] = [];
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
    const response = await gw.generate({
      ...request(),
      lifecycle: {
        async beforeAttempt(context) {
          seen.push(`before:${context.attempt}`);
        },
        async afterAttempt(outcome) {
          seen.push(`after:${outcome.attempt}:${outcome.status}`);
        },
      },
    });
    expect(response.attempts).toHaveLength(2);
    expect(seen).toEqual(["before:1", "after:1:error", "before:2", "after:2:ok"]);

    const accounting = flatGateway([{ text: "never" }]);
    await expect(
      accounting.gw.generate({
        ...request(),
        lifecycle: {
          async afterAttempt() {
            throw new Error("ledger unavailable");
          },
        },
      }),
    ).rejects.toThrow("ledger unavailable");
    expect(accounting.requests).toHaveLength(1);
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
    expect(parseModelSpec("openai/gpt-test")).toEqual({ provider: "openai", model: "gpt-test" });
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
      allowedModels: ["openai/gpt-4o-mini"],
      defaultModel: "openai/gpt-4o-mini",
      transport,
      retry: { maxAttempts: 3, baseDelayMs: 1, jitterRatio: 0 },
      sleep: async () => undefined,
      resolveCredential: async () => ({ apiKey: "test-key" }),
    });
    const failure = await gw.generate(request()).then(
      () => undefined,
      (cause: unknown) => cause as ModelGatewayError,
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
      allowedModels: ["openai/gpt-4o-mini"],
      defaultModel: "openai/gpt-4o-mini",
      transport,
      retry: { maxAttempts: 1, baseDelayMs: 1, jitterRatio: 0 },
      sleep: async () => undefined,
      resolveCredential: async () => ({ apiKey: "test-key" }),
    });
    const failure = await gw.generate(request()).then(
      () => undefined,
      (cause: unknown) => cause as ModelGatewayError,
    );
    expect(fetchCalls).toBe(1);
    expect(failure?.attempts[0]).toMatchObject({ status: "error", reachedModel: false });
  });
});
