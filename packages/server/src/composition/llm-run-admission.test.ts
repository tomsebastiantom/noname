import { describe, expect, it } from "vitest";
import { createAgentRunSelectionResolver, createLlmDomain } from "../domains/llm";
import {
  byokCredential,
  createMemoryLlmStorage,
  credential,
  memberPolicy,
  model,
  NOW,
  orgPolicy,
  platformPolicy,
  provider,
  ref,
  T0,
  usageRow,
} from "../domains/llm/testing/fixtures";
import { createLlmRunAdmission } from "./llm-run-admission";

/**
 * LLM RFC §6.3–6.4 enforcement through the real `llm` domain: min-of-caps admission across
 * org/user/key scopes, two keys cannot bypass the org cap, per-key `run_tokens`, BYOK path isolation
 * from platform caps, cross-model platform fallback only when configured+allowed, and usage
 * attribution rows counted as `runs`.
 */

const GPT_A = ref("prov-openai", "gpt-a");
const GPT_B = ref("prov-openai", "gpt-b");
const OPENAI = provider({ id: "prov-openai", name: "OpenAI" });
const MODELS = [model("prov-openai", "gpt-a"), model("prov-openai", "gpt-b")];

function admission(seed: Parameters<typeof createMemoryLlmStorage>[0] = {}) {
  const storage = createMemoryLlmStorage({
    providers: [OPENAI],
    models: MODELS,
    platformPolicy: platformPolicy({ defaultModel: GPT_A }),
    credentials: [
      credential({ id: "cred-p1", providerId: "prov-openai", limits: {} }),
      credential({
        id: "cred-p2",
        providerId: "prov-openai",
        createdAt: new Date(NOW.getTime() + 1000),
        limits: {},
      }),
    ],
    ...seed,
  });
  const llm = createLlmDomain({
    storage,
    vault: {
      get: async () => ({ apiKey: "test-key" }),
      put: async () => {},
      retire: async () => {},
    },
    now: () => NOW,
  });
  return { llm, storage, run: createLlmRunAdmission(llm, { now: () => NOW }) };
}

async function rejection(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await promise;
    return {};
  } catch (cause) {
    return cause as Record<string, unknown>;
  }
}

describe("min-of-caps admission across org / user / key (RFC §6.3)", () => {
  const CAPPED = {
    platformPolicy: platformPolicy({
      defaultModel: GPT_A,
      limitDefaults: {
        monthlyTokens: 80,
        runTokens: 20,
        ratePerMinute: 10,
        concurrency: 2,
      },
      hardCaps: { monthlyTokens: 500, runTokens: 50, ratePerMinute: 50, concurrency: 10 },
    }),
    memberPolicy: memberPolicy({
      userId: "user-1",
      limits: { monthlyTokens: 30, runTokens: 10 },
    }),
    credentials: [
      credential({
        id: "cred-p1",
        providerId: "prov-openai",
        limits: { monthlyTokens: 60, runTokens: 5 },
        createdAt: new Date(T0.getTime()),
      }),
      credential({
        id: "cred-p2",
        providerId: "prov-openai",
        limits: { monthlyTokens: 60, runTokens: 3 },
        createdAt: new Date(T0.getTime() + 1000),
      }),
    ],
  };

  it("admits a run whose org, user and key spend are all under their caps", async () => {
    const { run } = admission({
      ...CAPPED,
      usage: [
        usageRow({
          orgId: "org-1",
          userId: "user-1",
          credentialId: "cred-p1",
          model: "gpt-a",
          tokensIn: 10,
          tokensOut: 0,
        }),
      ],
    });
    const selection = await run.assertRunAdmission({
      orgId: "org-1",
      userId: "user-1",
      agentType: "analyst",
      channel: "worker",
    });
    expect(selection.model).toEqual(GPT_A);
    expect(selection.funding).toBe("platform");
    // The run ceiling is min(user run 10, key run 5) — the same value the run-tree envelope gets.
    expect(selection.limits.user.runTokens).toBe(10);
    expect(selection.limits.credential.runTokens).toBe(5);
  });

  it("blocks on the org cap even when the user and the key still have room", async () => {
    const { run } = admission({
      ...CAPPED,
      usage: [
        usageRow({
          orgId: "org-1",
          userId: "someone-else",
          credentialId: "cred-p2",
          model: "gpt-a",
          tokensIn: 81,
          tokensOut: 0,
        }),
      ],
    });
    const error = await rejection(
      run.assertRunAdmission({ orgId: "org-1", userId: "user-1", channel: "worker" }),
    );
    expect(error).toMatchObject({
      code: "LLM_LIMIT_EXCEEDED",
      httpStatus: 429,
      details: { scope: "org", limit: 80 },
    });
  });

  it("blocks on the user/member cap even when the org and key still have room", async () => {
    const { run } = admission({
      ...CAPPED,
      usage: [
        usageRow({
          orgId: "org-1",
          userId: "user-1",
          credentialId: "cred-p1",
          model: "gpt-a",
          tokensIn: 31,
          tokensOut: 0,
        }),
      ],
    });
    const error = await rejection(
      run.assertRunAdmission({ orgId: "org-1", userId: "user-1", channel: "worker" }),
    );
    expect(error).toMatchObject({ code: "LLM_LIMIT_EXCEEDED", details: { scope: "user" } });
  });

  it("blocks a per-key cap on the attempted credential (per-attempt admission)", async () => {
    const { run } = admission({
      ...CAPPED,
      usage: [
        usageRow({
          orgId: "org-1",
          userId: "someone-else",
          credentialId: "cred-p2",
          model: "gpt-a",
          tokensIn: 61,
          tokensOut: 0,
        }),
      ],
    });
    // No user named: org (61 < 80) passes; the key cap (61 > 60) blocks the attempt.
    const error = await rejection(
      run.assertAttemptAdmission({
        orgId: "org-1",
        model: GPT_A,
        providerId: "prov-openai",
        credentialId: "cred-p2",
        funding: "platform",
        runTokensUsed: 0,
        attempt: 1,
      }),
    );
    expect(error).toMatchObject({ code: "LLM_LIMIT_EXCEEDED", details: { scope: "credential" } });
  });

  it("enforces the per-key run_tokens ceiling against tokens already charged to the run", async () => {
    const { run } = admission({
      ...CAPPED,
      usage: [],
    });
    // Min(user run 10, credential p2 run 3) = 3; 4 already charged > 3.
    const error = await rejection(
      run.assertAttemptAdmission({
        orgId: "org-1",
        userId: "user-1",
        model: GPT_A,
        providerId: "prov-openai",
        credentialId: "cred-p2",
        funding: "platform",
        runTokensUsed: 4,
        attempt: 2,
      }),
    );
    expect(error).toMatchObject({
      code: "LLM_LIMIT_EXCEEDED",
      details: { scope: "run", limit: 3, used: 4 },
    });
  });

  it("does not let a second key bypass the org aggregate cap (two keys, one org)", async () => {
    const { run } = admission({
      ...CAPPED,
      // Key p1 spent 45 (under its 60 cap), key p2 spent 40 (under its 60 cap); org total 85 > 80.
      usage: [
        usageRow({
          orgId: "org-1",
          userId: "someone-else",
          credentialId: "cred-p1",
          model: "gpt-a",
          tokensIn: 45,
          tokensOut: 0,
        }),
        usageRow({
          orgId: "org-1",
          userId: "user-1",
          credentialId: "cred-p2",
          model: "gpt-a",
          tokensIn: 40,
          tokensOut: 0,
        }),
      ],
    });
    const error = await rejection(
      run.assertAttemptAdmission({
        orgId: "org-1",
        model: GPT_A,
        providerId: "prov-openai",
        credentialId: "cred-p2",
        funding: "platform",
        runTokensUsed: 0,
        attempt: 1,
      }),
    );
    // The key still has 20 tokens of its own cap, but the org aggregate is exhausted.
    expect(error).toMatchObject({ code: "LLM_LIMIT_EXCEEDED", details: { scope: "org" } });
  });
});

describe("BYOK path isolation and cross-model platform fallback (RFC §8)", () => {
  const BYOK_ORG = {
    // BYOK default comes from the credential; the platform default chain is the platform policy's.
    orgPolicy: orgPolicy({ allowPlatformFallback: false }),
    credentials: [
      credential({ id: "cred-p1", providerId: "prov-openai" }),
      byokCredential({ id: "cred-byok", providerId: "prov-openai", defaultModel: GPT_A }),
    ],
    platformPolicy: platformPolicy({
      defaultModel: GPT_B,
      hardCaps: { monthlyTokens: 100, runTokens: 50, ratePerMinute: 10, concurrency: 2 },
      limitDefaults: { monthlyTokens: 100, runTokens: 50, ratePerMinute: 10, concurrency: 2 },
    }),
  };

  it("does not apply platform hard caps to the tenant-BYOK path", async () => {
    const { run } = admission({
      ...BYOK_ORG,
      // BYOK spend far above the platform hard cap (100); the tenant owns this path.
      usage: [
        usageRow({
          orgId: "org-1",
          userId: "user-1",
          credentialId: "cred-byok",
          model: "gpt-a",
          funding: "tenant",
          tokensIn: 5_000,
          tokensOut: 0,
        }),
      ],
    });
    const selection = await run.assertRunAdmission({
      orgId: "org-1",
      userId: "user-1",
      channel: "worker",
      model: GPT_A,
      credentialId: "cred-byok",
    });
    expect(selection.funding).toBe("tenant");
    expect(selection.path).toBe("byok");
  });

  it("returns no cross-model fallback when allowPlatformFallback is off, and the platform default when on", async () => {
    const off = admission(BYOK_ORG);
    const resolverOff = createAgentRunSelectionResolver(off.llm.selection, { channel: "worker" });
    const selectedOff = await resolverOff({
      orgId: "org-1",
      userId: "user-1",
      agentType: "site_builder",
      requestedModel: GPT_A,
    });
    expect(selectedOff.funding).toBe("tenant");
    expect(selectedOff.fallbackModels).toEqual([]);

    const on = admission({
      ...BYOK_ORG,
      orgPolicy: orgPolicy({ allowPlatformFallback: true }),
    });
    const resolverOn = createAgentRunSelectionResolver(on.llm.selection, { channel: "worker" });
    const selectedOn = await resolverOn({
      orgId: "org-1",
      userId: "user-1",
      agentType: "site_builder",
      requestedModel: GPT_A,
    });
    expect(selectedOn.funding).toBe("tenant");
    // Cross-model platform fallback is pinned to platform funding so the gateway re-resolves on the
    // platform path (never reuses the explicit BYOK credential for the platform fallback).
    expect(selectedOn.fallbackModels).toEqual([{ ...GPT_B, funding: "platform" }]);
    expect(selectedOn.runTokensLimit).toBeNull();
  });
});

describe("usage attribution (RFC §5.4)", () => {
  it("records one row per committed attempt and counts rows as runs in the usage summary", async () => {
    const { run, llm } = admission();
    await run.recordUsage({
      orgId: "org-1",
      userId: "user-1",
      agentType: "site_builder",
      runId: "task-1",
      taskId: "task-1",
      credentialId: "cred-p1",
      providerId: "prov-openai",
      funding: "platform",
      model: "gpt-a",
      tokensIn: 10,
      tokensOut: 5,
      tokensTotal: 15,
    });
    await run.recordUsage({
      orgId: "org-1",
      userId: "user-1",
      agentType: "site_builder",
      runId: "task-1",
      taskId: "task-1",
      credentialId: "cred-p2",
      providerId: "prov-openai",
      funding: "platform",
      model: "gpt-b",
      tokensIn: 20,
      tokensOut: 10,
      tokensTotal: 30,
    });
    const summary = await llm.service.getUsageSummary({ orgId: "org-1", period: "2026-12" });
    expect(summary.total).toEqual({ tokensIn: 30, tokensOut: 15, tokensTotal: 45, runs: 2 });
    expect(summary.byCredential).toEqual([
      { key: "cred-p2", tokensIn: 20, tokensOut: 10, tokensTotal: 30, runs: 1 },
      { key: "cred-p1", tokensIn: 10, tokensOut: 5, tokensTotal: 15, runs: 1 },
    ]);
    expect(summary.byUser).toEqual([
      { key: "user-1", tokensIn: 30, tokensOut: 15, tokensTotal: 45, runs: 2 },
    ]);
    // The rows are attributed to the run/task so "what did this run spend" is answerable.
    const rows = await llm.service.listUsage({ orgId: "org-1", period: "2026-12" });
    expect(
      rows
        .map((row) => ({ runId: row.runId, taskId: row.taskId, model: row.model }))
        .sort((a, b) => a.model.localeCompare(b.model)),
    ).toEqual([
      { runId: "task-1", taskId: "task-1", model: "gpt-a" },
      { runId: "task-1", taskId: "task-1", model: "gpt-b" },
    ]);
  });
});
