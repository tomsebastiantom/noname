import { DelayedError } from "bullmq";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantRuntimeLimiter } from "../../kernel/runtime/redis-limiter";
import { type LlmRunSelection, llmError } from "../llm";
import type { AgentTaskDTO } from "./ports";
import { startAgentWorker } from "./worker";

let processor: ((job: Record<string, unknown>, token?: string) => Promise<void>) | undefined;

vi.mock("bullmq", () => {
  class MockDelayedError extends Error {}
  return {
    DelayedError: MockDelayedError,
    Worker: class {
      constructor(_name: string, fn: (job: unknown, token?: string) => Promise<void>) {
        processor = fn as typeof processor;
      }
    },
  };
});
vi.mock("../../kernel/runtime/bullmq-workers", () => ({
  createTracedWorker: (_name: string, fn: (job: unknown, token?: string) => Promise<void>) => {
    processor = fn as typeof processor;
    return { close: vi.fn() };
  },
}));
vi.mock("../../kernel/runtime/redis", () => ({ getRedisConnection: () => ({}) }));
vi.mock("../../platform/worker-runtime", () => ({
  workersEnabled: () => true,
  workerConcurrency: () => 1,
}));

const SELECTION: LlmRunSelection = {
  orgId: "org-1",
  userId: "user-1",
  agentType: "site_builder",
  channel: "worker",
  model: { providerId: "prov-1", modelId: "model-1" },
  modelSource: "org",
  funding: "platform",
  path: "platform",
  explicitCredentialId: null,
  defaultCredentialId: "cred-1",
  credentials: [],
  limits: {
    org: { monthlyTokens: null, runTokens: 100, ratePerMinute: 60, concurrency: 10 },
    user: { monthlyTokens: null, runTokens: 90, ratePerMinute: 30, concurrency: 2 },
    credential: { monthlyTokens: null, runTokens: 80, ratePerMinute: 20, concurrency: 1 },
  },
  orgLimits: { monthlyTokens: null, runTokens: 110, ratePerMinute: 70, concurrency: 12 },
  userLimits: { monthlyTokens: null, runTokens: 95, ratePerMinute: 40, concurrency: 5 },
  credentialLimits: { monthlyTokens: null, runTokens: 85, ratePerMinute: 25, concurrency: 3 },
  usage: { org: 0, user: 0, credential: 0 },
  policy: {} as never,
  override: {} as never,
  alert: { notify: false, percentUsed: null, thresholdPercent: null },
};

/** The limiter tiers the worker derives from the llm selection (org/user/credential). */
const TIERS = {
  // org/user/credential tiers are un-narrowed shared tiers; only scope is agent/channel-narrowed.
  org: { ratePerMinute: 70, concurrency: 12 },
  scope: { ratePerMinute: 60, concurrency: 10 },
  user: { ratePerMinute: 40, concurrency: 5 },
  credential: { ratePerMinute: 25, concurrency: 3 },
};

function taskRow(overrides: Partial<AgentTaskDTO> = {}): AgentTaskDTO {
  return {
    id: "task-1",
    orgId: "org-1",
    type: "orchestrate",
    status: "pending",
    prompt: "Draft a hero layout",
    input: {},
    output: null,
    error: null,
    model: null,
    providerId: null,
    credentialId: null,
    funding: null,
    tokens: null,
    registeredAgentId: "agent-1",
    createdBy: {
      actorType: "human",
      actorId: "user-1",
      onBehalfOf: null,
      at: new Date("2026-12-20T00:00:00Z"),
    },
    approvedBy: null,
    rejectedBy: null,
    createdAt: new Date("2026-12-20T00:00:00Z"),
    updatedAt: new Date("2026-12-20T00:00:00Z"),
    heartbeatAt: null,
    ...overrides,
  };
}

function memoryStorage(initial: AgentTaskDTO) {
  let row = { ...initial };
  return {
    get row() {
      return row;
    },
    findById: vi.fn(async () => ({ ...row })),
    update: vi.fn(async (_org: string, _id: string, patch: Partial<AgentTaskDTO>) => {
      row = { ...row, ...patch };
      return { ...row };
    }),
    claimPending: vi.fn(async () => {
      if (row.status !== "pending") return null;
      row = { ...row, status: "running", heartbeatAt: new Date() };
      return { ...row };
    }),
    updateRunning: vi.fn(async (_org: string, _id: string, patch: Partial<AgentTaskDTO>) => {
      if (row.status !== "running") return null;
      row = { ...row, ...patch };
      return { ...row };
    }),
    failActive: vi.fn(async (_org: string, _id: string, patch: Partial<AgentTaskDTO>) => {
      if (!["pending", "running"].includes(row.status)) return null;
      row = { ...row, ...patch };
      return { ...row };
    }),
  };
}

function makeJob() {
  return {
    data: { taskId: "task-1", orgId: "org-1", type: "orchestrate", prompt: "p" },
    attemptsMade: 0,
    moveToDelayed: vi.fn(async () => {}),
  };
}

function wire(input: {
  execute?: () => Promise<{ output: Record<string, unknown>; model: string; tokens: number }>;
  runtime?: Partial<Pick<TenantRuntimeLimiter, "acquire">>;
  initial?: Partial<AgentTaskDTO>;
  /** Override the llm admission preflight (default: admits with SELECTION). */
  assertRunAdmission?: ReturnType<typeof vi.fn>;
  /** Legacy/unknown deps passed through: regression pins for removed env/model gating. */
  extraDeps?: Record<string, unknown>;
}) {
  const storage = memoryStorage(taskRow(input.initial));
  const release = vi.fn(async () => {});
  const renew = vi.fn(async () => true);
  const acquire =
    input.runtime?.acquire ??
    vi.fn(async () => ({
      ok: true as const,
      lease: { id: "lease-1", release, renew },
      limits: TIERS,
    }));
  const runtime = {
    acquire,
  };
  const assertRunAdmission = input.assertRunAdmission ?? vi.fn(async () => ({ ...SELECTION }));
  startAgentWorker(
    storage as never,
    {
      handles: () => true,
      execute: vi.fn(
        input.execute ?? (async () => ({ output: { summary: "done" }, model: "m", tokens: 1 })),
      ),
    } as never,
    {
      registryStorage: {
        findById: vi.fn(async () => ({
          id: "agent-1",
          orgId: "org-1",
          slug: "site-builder-one",
          label: "Site builder",
          ownerUserId: "user-1",
          allowedTools: ["generateLayoutDraft"],
          agentType: "site_builder",
          createdAt: new Date("2026-12-20T00:00:00Z"),
        })),
      } as never,
      killSwitch: { check: vi.fn(async () => null), auditBlocked: vi.fn(async () => {}) },
      drafts: { create: vi.fn(async () => ({ id: "draft-1" })) } as never,
      runtime: runtime as never,
      llm: { assertRunAdmission } as never,
      ...(input.extraDeps ?? {}),
    },
    null,
  );
  return { storage, release, acquire, runtime, assertRunAdmission };
}

beforeEach(() => {
  processor = undefined;
});

describe("AR-F1 agent worker permit / deny / release", () => {
  it("acquires the org+agent lease before claiming and releases it after completion", async () => {
    const { storage, release, acquire, assertRunAdmission } = wire({});
    const job = makeJob();
    await processor?.(job, "token-1");
    // LLM admission runs before the limiter/claim, with the run's actor and pinned choice.
    expect(assertRunAdmission).toHaveBeenCalledWith({
      orgId: "org-1",
      userId: "user-1",
      agentType: "site_builder",
      channel: "worker",
      model: null,
      credentialId: null,
    });
    expect(acquire).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        agentType: "site_builder",
        channel: "worker",
        scope: "agent_worker",
        userId: "user-1",
        credentialId: "cred-1",
        limits: TIERS,
      }),
    );
    expect(storage.row.status).toBe("completed");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("delays a denied job with bounded backoff and never claims or runs it", async () => {
    const acquire = vi.fn(async () => ({
      ok: false as const,
      reason: "rate" as const,
      retryAfterMs: 2_000,
    }));
    const { storage } = wire({ runtime: { acquire } as never });
    const job = makeJob();
    await expect(processor?.(job, "token-1")).rejects.toBeInstanceOf(DelayedError);
    const [timestamp, token] = job.moveToDelayed.mock.calls[0] ?? [];
    expect(token).toBe("token-1");
    expect(Number(timestamp) - Date.now()).toBeGreaterThanOrEqual(1_500);
    expect(Number(timestamp) - Date.now()).toBeLessThanOrEqual(61_000);
    expect(storage.claimPending).not.toHaveBeenCalled();
    expect(storage.row.status).toBe("pending");
  });

  it("keeps the retry delay bounded across repeated denials without relying on attemptsMade", async () => {
    const acquire = vi.fn(async () => ({
      ok: false as const,
      reason: "concurrency" as const,
      retryAfterMs: 2_000,
    }));
    wire({ runtime: { acquire } as never });
    const first = makeJob();
    const second = { ...makeJob(), attemptsMade: 10 };
    await expect(processor?.(first, "token-1")).rejects.toBeInstanceOf(DelayedError);
    await expect(processor?.(second, "token-1")).rejects.toBeInstanceOf(DelayedError);
    const firstDelay = Number(first.moveToDelayed.mock.calls[0]?.[0]) - Date.now();
    const secondDelay = Number(second.moveToDelayed.mock.calls[0]?.[0]) - Date.now();
    // Delayed jobs do not advance BullMQ's attemptsMade; a dead multiplier would either grow
    // without bound or have no effect. Both delays stay in the documented bounded window.
    for (const delay of [firstDelay, secondDelay]) {
      expect(delay).toBeGreaterThanOrEqual(1_500);
      expect(delay).toBeLessThanOrEqual(60_000);
    }
  });

  it("ignores legacy configuredModels provider pinning in the limiter scope (the env model gate is deleted; the llm gate is L3)", async () => {
    // Regression pin against the pre-RFC worker (`origin/main`): it read `configuredModels` and pinned
    // `provider: providerOfModelSpec(primary)` on the acquire call. The gate was already deleted by L1
    // in `12170d04`, so this test passes on both `12170d04` and HEAD by design; it fails only on the
    // pre-RFC worker tree and guards against reintroducing the legacy dep.
    const { acquire } = wire({ extraDeps: { configuredModels: { primary: "openai/gpt-x" } } });
    await processor?.(makeJob(), "token-1");
    const acquired = acquire.mock.calls[0]?.[0] as Record<string, unknown> | undefined;
    expect(acquired).toBeDefined();
    expect(acquired).not.toHaveProperty("provider");
  });

  it("delays a job when the limiter is unavailable (fail closed, no spin)", async () => {
    const acquire = vi.fn(async () => ({
      ok: false as const,
      reason: "unavailable" as const,
      retryAfterMs: 5_000,
    }));
    const { storage } = wire({ runtime: { acquire } as never });
    const job = makeJob();
    await expect(processor?.(job, "token-1")).rejects.toBeInstanceOf(DelayedError);
    expect(job.moveToDelayed).toHaveBeenCalledTimes(1);
    expect(storage.claimPending).not.toHaveBeenCalled();
  });

  it("releases the lease when the executor fails", async () => {
    const { release } = wire({
      execute: async () => {
        throw new Error("provider down");
      },
    });
    await processor?.(makeJob(), "token-1");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("treats a stored default credential as a default (not an explicit pin) and pins only an explicit BYOK choice", async () => {
    const modelRef = { providerId: "prov-openai", modelId: "gpt-a" };
    const defaultKey = wire({
      initial: {
        model: "gpt-a",
        providerId: "prov-openai",
        credentialId: "cred-a",
        funding: "tenant",
        input: { model: modelRef },
      },
    });
    await processor?.(makeJob(), "token-1");
    expect(defaultKey.assertRunAdmission).toHaveBeenCalledWith({
      orgId: "org-1",
      userId: "user-1",
      agentType: "site_builder",
      channel: "worker",
      model: modelRef,
      // No explicit pin: the stored default key stays a default so selection can fall through.
      credentialId: null,
    });

    const explicitKey = wire({
      initial: {
        model: "gpt-a",
        providerId: "prov-openai",
        credentialId: "cred-a",
        funding: "tenant",
        input: { model: modelRef, credentialId: "cred-a" },
      },
    });
    await processor?.(makeJob(), "token-1");
    expect(explicitKey.assertRunAdmission).toHaveBeenCalledWith(
      expect.objectContaining({ model: modelRef, credentialId: "cred-a" }),
    );
  });

  it("blocks before claim and never acquires when llm admission refuses", async () => {
    const assertRunAdmission = vi.fn(async () => {
      throw llmError("LLM_CREDENTIAL_REVOKED", "The LLM credential has been revoked", {
        credentialId: "cred-1",
      });
    });
    const { storage, acquire, release } = wire({ assertRunAdmission });
    await processor?.(makeJob(), "token-1");
    // Terminal failed row with the typed reason; nothing claimed or called.
    expect(storage.row.status).toBe("failed");
    expect(storage.row.error).toContain("revoked");
    expect(storage.row.output?.__agentOutcome).toMatchObject({ status: "failed", code: "failed" });
    expect(acquire).not.toHaveBeenCalled();
    expect(storage.claimPending).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });

  it("maps an llm cap refusal to budget_exhausted and records the blocked state", async () => {
    const assertRunAdmission = vi.fn(async () => {
      throw llmError("LLM_LIMIT_EXCEEDED", "The monthly token limit is exhausted", {
        scope: "user",
      });
    });
    const { storage, acquire } = wire({ assertRunAdmission });
    await processor?.(makeJob(), "token-1");
    expect(storage.row.status).toBe("failed");
    expect(storage.row.usageBudgetState).toBe("blocked");
    expect(storage.row.output?.__agentOutcome).toMatchObject({
      status: "failed",
      code: "budget_exhausted",
    });
    expect(acquire).not.toHaveBeenCalled();
  });

  it("releases the lease when a run parks awaiting approval", async () => {
    const { storage, release } = wire({
      execute: async () => {
        await storage.update("org-1", "task-1", { status: "awaiting_approval" });
        throw new Error("needs approval");
      },
    });
    await processor?.(makeJob(), "token-1");
    expect(storage.row.status).toBe("awaiting_approval");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("renews the lease as a run reports progress", async () => {
    const renew = vi.fn(async () => true);
    const acquire = vi.fn(async () => ({
      ok: true as const,
      lease: { id: "lease-1", release: vi.fn(async () => {}), renew },
      limits: TIERS,
    }));
    let options: { onProgress?: (output: Record<string, unknown>) => Promise<void> } | undefined;
    const storage = memoryStorage(taskRow());
    startAgentWorker(
      storage as never,
      {
        handles: () => true,
        execute: vi.fn(async (_org, _type, _prompt, _input, opts) => {
          options = opts;
          await opts?.onProgress?.({ summary: "step" });
          return { output: { summary: "done" }, model: "m", tokens: 1 };
        }),
      } as never,
      {
        registryStorage: { findById: vi.fn(async () => null) } as never,
        killSwitch: { check: vi.fn(async () => null), auditBlocked: vi.fn(async () => {}) },
        drafts: { create: vi.fn() } as never,
        runtime: {
          acquire,
        } as never,
        llm: { assertRunAdmission: vi.fn(async () => ({ ...SELECTION })) } as never,
      },
      null,
    );
    await processor?.(makeJob(), "token-1");
    expect(options).toBeDefined();
    expect(renew).toHaveBeenCalled();
  });
});
