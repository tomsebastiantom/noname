import { describe, expect, it, vi } from "vitest";
import { UNCAPPED_RUN_TOKEN_LIMIT } from "../domains/agent/run-limits";
import { createLlmDomain } from "../domains/llm";
import {
  byokCredential,
  createMemoryLlmStorage,
  credential,
  model,
  NOW,
  orgPolicy,
  platformPolicy,
  provider,
  ref,
} from "../domains/llm/testing/fixtures";

const captured = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("../domains/run-tree/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../domains/run-tree/service")>();
  return {
    ...actual,
    createRunRef: vi.fn(async (_db: unknown, input: Record<string, unknown>) => {
      captured.push(input);
      return { id: String(input.id ?? "run-1") } as never;
    }),
    getBudgetEnvelope: vi.fn(async () => null),
  };
});

import { createCapabilityRegistry } from "../domains/capabilities/registry";
import { createCapabilityHandlerRunTree } from "./run-tree";

/**
 * Run-tree envelope ceilings come from the same `llm` active-path limit resolution as the limiter and
 * generation helpers (review round 1 P1-2 / P2-7):
 * - workflow runs take the active path's run-token limit for their user tier (org + user/member;
 *   agent/channel overrides do NOT narrow the shared run-tree ceiling);
 * - agent runs use the resolved selection ceiling passed by the service (`tokenLimit`);
 * - an agent run without one uses the active path's user-tier limit;
 * - uncapped → the envelope sentinel.
 */

const GPT_A = ref("prov-openai", "gpt-a");
const OPENAI = provider({ id: "prov-openai", name: "OpenAI" });
const MODELS = [model("prov-openai", "gpt-a"), model("prov-openai", "gpt-b")];

function llmWith(seed: Parameters<typeof createMemoryLlmStorage>[0] = {}) {
  const storage = createMemoryLlmStorage({
    providers: [OPENAI],
    models: MODELS,
    platformPolicy: platformPolicy({
      defaultModel: GPT_A,
      limitDefaults: { monthlyTokens: null, runTokens: 100 },
      hardCaps: { monthlyTokens: null, runTokens: 500 },
    }),
    orgPolicy: orgPolicy({
      limits: { runTokens: 40 },
      channelOverrides: { workflow: { limits: { runTokens: 30 } } },
      agentTypeOverrides: { site_builder: { limits: { runTokens: 25 } } },
    }),
    credentials: [credential({ id: "cred-p1", providerId: "prov-openai", limits: {} })],
    ...seed,
  });
  return createLlmDomain({
    storage,
    vault: {
      get: async () => ({ apiKey: "key" }),
      put: async () => {},
      retire: async () => {},
    },
    now: () => NOW,
  });
}

function tree(llm: ReturnType<typeof llmWith>) {
  return createCapabilityHandlerRunTree({
    db: {} as never,
    registry: createCapabilityRegistry([]),
    llm,
  });
}

const ACTOR = { userId: "user-1", channel: "internal" as const };

describe("run-tree envelope budget from llm active-path limits", () => {
  it("takes the org/user run limit for a workflow run (channel override does not narrow it)", async () => {
    captured.length = 0;
    const llm = llmWith();
    await tree(llm).create({
      orgId: "org-1",
      runId: "11111111-1111-4111-8111-111111111111",
      kind: "workflow",
      actor: ACTOR,
      permissions: [],
    });
    // org runTokens 40; workflow channel override 30 narrows scope/admission, not the shared ceiling.
    expect(captured[0]?.budget).toEqual({ tokenLimit: 40 });
  });

  it("uses the resolved selection ceiling for an agent run when the service provides it", async () => {
    captured.length = 0;
    const llm = llmWith();
    await tree(llm).create({
      orgId: "org-1",
      runId: "22222222-2222-4222-8222-222222222222",
      kind: "agent",
      agentType: "site_builder",
      actor: ACTOR,
      permissions: [],
      tokenLimit: 700,
    });
    expect(captured[0]?.budget).toEqual({ tokenLimit: 700 });
  });

  it("falls back to the un-narrowed user-tier limit when no selection ceiling is passed", async () => {
    captured.length = 0;
    const llm = llmWith();
    await tree(llm).create({
      orgId: "org-1",
      runId: "33333333-3333-4333-8333-333333333333",
      kind: "agent",
      agentType: "site_builder",
      actor: ACTOR,
      permissions: [],
    });
    // agent override runTokens 25 narrows scope/admission, not the shared run-tree user tier (40).
    expect(captured[0]?.budget).toEqual({ tokenLimit: 40 });
  });

  it("maps an uncapped active path to the envelope sentinel", async () => {
    captured.length = 0;
    const llm = llmWith({
      orgPolicy: orgPolicy({ limits: {} }),
      platformPolicy: platformPolicy({
        defaultModel: GPT_A,
        limitDefaults: {},
        hardCaps: {},
      }),
    });
    await tree(llm).create({
      orgId: "org-1",
      runId: "44444444-4444-4444-8444-444444444444",
      kind: "workflow",
      actor: ACTOR,
      permissions: [],
    });
    expect(captured[0]?.budget).toEqual({ tokenLimit: UNCAPPED_RUN_TOKEN_LIMIT });
  });

  it("keeps BYOK active-path limits independent of platform hard caps", async () => {
    captured.length = 0;
    const llm = llmWith({
      orgPolicy: orgPolicy({
        defaultModel: GPT_A,
        allowPlatformFallback: false,
        limits: { runTokens: 90 },
      }),
      platformPolicy: platformPolicy({
        defaultModel: GPT_A,
        limitDefaults: { runTokens: 10 },
        hardCaps: { runTokens: 10 },
      }),
      credentials: [
        credential({ id: "cred-p1", providerId: "prov-openai", limits: {} }),
        byokCredential({
          id: "cred-byok",
          providerId: "prov-openai",
          defaultModel: GPT_A,
          limits: {},
        }),
      ],
    });
    await tree(llm).create({
      orgId: "org-1",
      runId: "55555555-5555-4555-8555-555555555555",
      kind: "workflow",
      actor: ACTOR,
      permissions: [],
    });
    expect(captured[0]?.budget).toEqual({ tokenLimit: 90 });
  });
});
