import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { createLlmGenerationRuntime } from "../../../composition/llm-generation";
import { createLlmRunAdmission } from "../../../composition/llm-run-admission";
import { handleDomainError } from "../../../kernel/errors/error-handler";
import {
  createLlmDomain,
  createModelGateway,
  type ModelTransport,
  type TransportInput,
} from "../../llm";
import {
  createMemoryLlmStorage,
  credential,
  model,
  NOW,
  orgPolicy,
  platformPolicy,
  provider,
  ref,
  usageRow,
} from "../../llm/testing/fixtures";
import { createLlmProvider } from "../providers";
import { createAIPipeline } from "../service";
import { createAIGenerationRoutes } from "./routes";

vi.mock("../../auth/http/middleware", () => ({
  requireHumanPermission: vi.fn(async () => ({ type: "human", userId: "user-1" })),
}));

/**
 * Plain-HTTP generation (no agent actor) must surface the typed `llm` refusal status, not a 500
 * (review round 2 P1-1; RFC-LLM 6.2/10). The shared generation lifecycle therefore rethrows
 * `LlmError` untouched; only the agent run adapters wrap failures in the run-fatal marker.
 */

const GPT_A = ref("prov-openai", "gpt-a");
const OPENAI = provider({ id: "prov-openai", name: "OpenAI" });
const MODELS = [model("prov-openai", "gpt-a")];

function app(pipeline: ReturnType<typeof createAIPipeline>) {
  const instance = new Hono();
  instance.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  instance.onError((error, c) => {
    const handled = handleDomainError(error, c);
    if (handled) return handled;
    return c.json({ error: "Internal server error" }, 500);
  });
  instance.route("/api/ai", createAIGenerationRoutes(pipeline));
  return instance;
}

describe("POST /api/ai/generate-form: typed LLM refusal over plain HTTP", () => {
  it("answers 429 LLM_LIMIT_EXCEEDED (not 500) when the org is at its monthly token cap, with no provider call", async () => {
    const requests: TransportInput[] = [];
    const transport: ModelTransport = {
      async generate(request) {
        requests.push(request);
        return {
          message: { role: "assistant", content: [{ type: "text", text: "{}" }] },
          finishReason: "stop",
          usage: {},
        };
      },
    };
    const storage = createMemoryLlmStorage({
      providers: [OPENAI],
      models: MODELS,
      platformPolicy: platformPolicy({
        defaultModel: GPT_A,
        allowedModels: [GPT_A],
        limitDefaults: { monthlyTokens: 10 },
        hardCaps: { monthlyTokens: 10 },
      }),
      orgPolicy: orgPolicy({ defaultModel: GPT_A, allowPlatformFallback: false }),
      credentials: [credential({ id: "cred-p1", providerId: "prov-openai", limits: {} })],
      // Org already spent 11 of its 10-token monthly cap on the platform path.
      usage: [
        usageRow({
          orgId: "org-1",
          credentialId: "cred-p1",
          model: "gpt-a",
          funding: "platform",
          tokensIn: 11,
          tokensOut: 0,
        }),
      ],
    });
    const llm = createLlmDomain({
      storage,
      vault: {
        get: async () => ({ apiKey: "platform-key" }),
        put: async () => {},
        retire: async () => {},
      },
      now: () => NOW,
    });
    const runAdmission = createLlmRunAdmission(llm);
    const gateway = createModelGateway({
      transport,
      resolveCredentials: llm.credentialResolver,
      retry: { maxAttempts: 1, attemptTimeoutMs: 2_000, totalDeadlineMs: 10_000 },
    });
    const generation = createLlmGenerationRuntime({ llm, runAdmission, gateway });
    const pipeline = createAIPipeline({
      resolveProvider: async (orgId, actor) => createLlmProvider(orgId, generation, actor),
    });

    const response = await app(pipeline).request("/api/ai/generate-form", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "signup for our spring pottery class",
        context: { fieldTypes: ["text", "email"], checkoutAvailable: false },
      }),
    });

    expect(response.status).toBe(429);
    const body = (await response.json()) as { code?: string; details?: Record<string, unknown> };
    expect(body.code).toBe("LLM_LIMIT_EXCEEDED");
    expect(body.details).toMatchObject({ scope: "org" });
    // Per-attempt admission refused before any provider request.
    expect(requests).toHaveLength(0);
  });
});
