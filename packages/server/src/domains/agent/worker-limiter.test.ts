import { DelayedError } from "bullmq";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantRuntimeLimiter } from "../../kernel/runtime/redis-limiter";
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
vi.mock("../../kernel/runtime/bullmq-workers", () => ({ registerBullmqWorker: vi.fn() }));
vi.mock("../../kernel/runtime/redis", () => ({ getRedisConnection: () => ({}) }));
vi.mock("../../platform/worker-runtime", () => ({
  workersEnabled: () => true,
  workerConcurrency: () => 1,
}));

const POLICY = {
  maxConcurrentRuns: 1,
  runsPerMinute: 60,
  burst: 60,
  allowedModels: null,
  allowedProviders: null,
};
const LIMITS = { org: { ...POLICY, maxConcurrentRuns: 10 }, scope: POLICY };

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
    sumTokensSince: vi.fn(async () => 0),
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
  runtime?: Partial<Pick<TenantRuntimeLimiter, "resolveLimits" | "acquire">>;
  configuredModels?: { primary: string; fallbacks?: string[] };
  initial?: Partial<AgentTaskDTO>;
}) {
  const storage = memoryStorage(taskRow(input.initial));
  const release = vi.fn(async () => {});
  const renew = vi.fn(async () => true);
  const acquire =
    input.runtime?.acquire ??
    vi.fn(async () => ({
      ok: true as const,
      lease: { id: "lease-1", release, renew },
      limits: LIMITS,
      policy: POLICY,
    }));
  const runtime = {
    resolveLimits: input.runtime?.resolveLimits ?? vi.fn(async () => LIMITS),
    acquire,
  };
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
      ...(input.configuredModels ? { configuredModels: input.configuredModels } : {}),
    },
  );
  return { storage, release, acquire, runtime };
}

beforeEach(() => {
  processor = undefined;
});

describe("AR-F1 agent worker permit / deny / release", () => {
  it("acquires the org+agent lease before claiming and releases it after completion", async () => {
    const { storage, release, acquire, runtime } = wire({});
    const job = makeJob();
    await processor?.(job, "token-1");
    expect(runtime.resolveLimits).toHaveBeenCalledWith({
      orgId: "org-1",
      agentType: "site_builder",
      channel: "worker",
    });
    expect(acquire).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        agentType: "site_builder",
        channel: "worker",
        scope: "agent_worker",
        limits: LIMITS,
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

  it("pins the configured primary model's provider in the limiter scope", async () => {
    const { acquire } = wire({
      configuredModels: { primary: "openai/gpt-4o-mini", fallbacks: [] },
    });
    await processor?.(makeJob(), "token-1");
    expect(acquire).toHaveBeenCalledWith(expect.objectContaining({ provider: "openai" }));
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

  it("refuses a model the tenant policy does not allow before acquiring or claiming", async () => {
    const resolveLimits = vi.fn(async () => ({
      org: POLICY,
      scope: { ...POLICY, allowedModels: ["openai/gpt-4o-mini"] },
    }));
    const { storage, acquire, release } = wire({
      runtime: { resolveLimits } as never,
      configuredModels: { primary: "anthropic/claude-3", fallbacks: [] },
    });
    await processor?.(makeJob(), "token-1");
    expect(acquire).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(storage.claimPending).not.toHaveBeenCalled();
    expect(storage.row.status).toBe("failed");
    expect(storage.row.error).toMatch(/does not allow model anthropic\/claude-3/);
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
      limits: LIMITS,
      policy: POLICY,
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
          resolveLimits: vi.fn(async () => LIMITS),
          acquire,
        } as never,
      },
    );
    await processor?.(makeJob(), "token-1");
    expect(options).toBeDefined();
    expect(renew).toHaveBeenCalled();
  });
});
