import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError, ValidationError } from "../../kernel/errors/domain-error";
import { eventBus } from "../../kernel/runtime/event-bus";
import { llmError } from "../llm";
import { parseAgentRunContext } from "./context";
import type { AgentTaskDTO } from "./ports";
import { startAgentWorker } from "./worker";

/**
 * The worker's run plan, exercised through its real job callback (round-2 review).
 *
 * The callback is captured from a mocked BullMQ `Worker`, so these cases run the same code path production runs:
 * the catalogue ceiling on a run, the draft sink decision, and the parked-run early return. They fail on the
 * previous commit because an empty allowlist fell back to the default toolset and an untyped agent still got a
 * draft sink.
 */
let processor: ((job: { data: Record<string, unknown> }) => Promise<void>) | undefined;

vi.mock("bullmq", () => ({
  Worker: class {
    constructor(_name: string, fn: (job: { data: Record<string, unknown> }) => Promise<void>) {
      processor = fn;
    }
  },
}));
vi.mock("../../kernel/runtime/bullmq-workers", () => ({
  createTracedWorker: (_name: string, fn: typeof processor) => {
    processor = fn;
    return { close: vi.fn() };
  },
}));
vi.mock("../../kernel/runtime/redis", () => ({ getRedisConnection: () => ({}) }));
vi.mock("../../platform/worker-runtime", () => ({
  workersEnabled: () => true,
  workerConcurrency: () => 1,
}));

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
      at: new Date("2026-12-05T00:00:00Z"),
    },
    approvedBy: null,
    rejectedBy: null,
    createdAt: new Date("2026-12-05T00:00:00Z"),
    updatedAt: new Date("2026-12-05T00:00:00Z"),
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
    update: vi.fn(async (_orgId: string, _id: string, patch: Partial<AgentTaskDTO>) => {
      row = { ...row, ...patch };
      return { ...row };
    }),
    claimPending: vi.fn(async () => {
      if (row.status !== "pending") return null;
      row = { ...row, status: "running", heartbeatAt: new Date() };
      return { ...row };
    }),
    updateRunning: vi.fn(async (_orgId: string, _id: string, patch: Partial<AgentTaskDTO>) => {
      if (row.status !== "running") return null;
      row = { ...row, ...patch };
      return { ...row };
    }),
    cancelActive: vi.fn(async (_orgId: string, _id: string, error: string) => {
      if (!["pending", "running", "awaiting_approval"].includes(row.status)) return null;
      row = { ...row, status: "failed", error };
      return { ...row };
    }),
    failActive: vi.fn(async (_orgId: string, _id: string, patch: Partial<AgentTaskDTO>) => {
      if (!["pending", "running"].includes(row.status)) return null;
      row = { ...row, ...patch };
      return { ...row };
    }),
  };
}

function registeredAgent(overrides: Record<string, unknown> = {}) {
  return {
    id: "agent-1",
    orgId: "org-1",
    slug: "site-builder-one",
    label: "Site builder",
    ownerUserId: "user-1",
    zitadelAgentUserId: null,
    allowedTools: ["generateLayoutDraft"],
    agentType: "site_builder",
    createdAt: new Date("2026-12-05T00:00:00Z"),
    ...overrides,
  };
}

type ExecutorCall = {
  input: Record<string, unknown>;
  options: { onDraft?: unknown };
};

function wire(input: {
  agent: Record<string, unknown> | null;
  execute: (
    call: ExecutorCall,
  ) => Promise<{ output: Record<string, unknown>; model: string; tokens: number }>;
  onTaskTerminal?: (ctx: unknown) => Promise<void>;
  initial?: Partial<AgentTaskDTO>;
  budget?: Record<string, unknown>;
  llm?: Record<string, unknown>;
  runtime?: Record<string, unknown>;
  killSwitch?: {
    check: () => Promise<unknown>;
    auditBlocked: () => Promise<unknown>;
  };
}) {
  const storage = memoryStorage(taskRow(input.initial));
  const drafts = { create: vi.fn(async () => ({ id: "draft-1" })) };
  startAgentWorker(
    storage as never,
    {
      handles: () => true,
      execute: vi.fn(async (_orgId, _type, _prompt, executorInput, options) =>
        input.execute({ input: executorInput, options }),
      ),
    } as never,
    {
      registryStorage: { findById: vi.fn(async () => input.agent) } as never,
      killSwitch: input.killSwitch ?? {
        check: vi.fn(async () => null),
        auditBlocked: vi.fn(async () => {}),
      },
      drafts: drafts as never,
      ...(input.onTaskTerminal ? { onTaskTerminal: input.onTaskTerminal } : {}),
      ...(input.budget ? { budget: input.budget as never } : {}),
      ...(input.llm ? { llm: input.llm as never } : {}),
      ...(input.runtime ? { runtime: input.runtime as never } : {}),
    },
    null,
  );
  return { storage, drafts };
}

const job = { data: { taskId: "task-1", orgId: "org-1", type: "orchestrate", prompt: "p" } };

describe("agent worker run plan", () => {
  beforeEach(() => {
    processor = undefined;
  });

  it("gives an out-of-catalogue registration no tools, not the default set", async () => {
    // Stored directly (registration rejects this now) to prove the worker's ceiling even for bad data.
    let seen: ExecutorCall | undefined;
    const { storage } = wire({
      agent: registeredAgent({ allowedTools: ["nango_trigger"] }),
      execute: async (call) => {
        seen = call;
        return { output: { summary: "done" }, model: "m", tokens: 1 };
      },
    });

    await processor?.(job);

    // The catalogue intersection is empty; `[]` means none, not "use every orchestrate tool".
    expect(seen?.input.allowedTools).toEqual([]);
    expect(storage.row.status).toBe("completed");
  });

  it("does not build a draft sink for a registered agent with no catalogue type", async () => {
    let seen: ExecutorCall | undefined;
    wire({
      agent: registeredAgent({
        agentType: null,
        slug: "legacy-agent",
        allowedTools: ["readAnalytics"],
      }),
      execute: async (call) => {
        seen = call;
        return { output: { summary: "done" }, model: "m", tokens: 1 };
      },
    });

    await processor?.(job);

    // Untyped agent: no drafts (the tools report draft_sink_unavailable rather than writing anything).
    expect(seen?.options.onDraft).toBeUndefined();
    expect(seen?.input.allowedTools).toEqual(["readAnalytics"]);
  });

  it("passes an empty legacy allowlist through as no tools (P2 X4)", async () => {
    // A legacy agent (no catalogue type) whose registration names no tool. It used to reach the executor with
    // `allowedTools` absent, so the executor fell back to every orchestrate tool - the widest list in the system.
    let seen: ExecutorCall | undefined;
    wire({
      agent: registeredAgent({ agentType: null, slug: "legacy-agent", allowedTools: [] }),
      execute: async (call) => {
        seen = call;
        return { output: { summary: "done" }, model: "m", tokens: 1 };
      },
    });

    await processor?.(job);

    expect(seen?.input.allowedTools).toEqual([]);
  });

  it("leaves a parked run awaiting approval instead of failing it", async () => {
    const storage = memoryStorage(taskRow());
    startAgentWorker(
      storage as never,
      {
        handles: () => true,
        execute: vi.fn(async () => {
          // What the executor does before it throws: park the row for a human decision.
          await storage.update("org-1", "task-1", {
            status: "awaiting_approval",
            error: "Awaiting approval for: generateLayoutDraft",
          });
          throw new ValidationError("approval", "needs approval");
        }),
      } as never,
      {
        registryStorage: { findById: vi.fn(async () => registeredAgent()) } as never,
        killSwitch: { check: vi.fn(async () => null), auditBlocked: vi.fn(async () => {}) },
        drafts: { create: vi.fn() } as never,
      },
      null,
    );

    await processor?.(job);

    expect(storage.row.status).toBe("awaiting_approval");
    expect(storage.row.error).toMatch(/Awaiting approval/);
    // The failure branch would have written the failure output and a humanised error.
    expect(storage.row.output).toBeNull();
  });

  it("notifies the terminal hook once for completion and failure", async () => {
    const terminal = vi.fn(async () => {});
    wire({
      agent: registeredAgent(),
      execute: async () => ({ output: { summary: "done" }, model: "m", tokens: 1 }),
      onTaskTerminal: terminal,
    });
    await processor?.(job);
    expect(terminal).toHaveBeenCalledTimes(1);
    expect(terminal).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: "org-1", taskId: "task-1", status: "completed" }),
    );

    const failedTerminal = vi.fn(async () => {});
    wire({
      agent: registeredAgent(),
      execute: async () => {
        throw new Error("model down");
      },
      onTaskTerminal: failedTerminal,
    });
    await processor?.(job);
    expect(failedTerminal).toHaveBeenCalledTimes(1);
    expect(failedTerminal).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", taskId: "task-1" }),
    );
  });

  it("does not re-run a duplicate job whose task row is already terminal", async () => {
    const execute = vi.fn(async () => ({
      output: { summary: "should not run" },
      model: "m",
      providerId: null,
      credentialId: null,
      funding: null,
      tokens: 1,
    }));
    const terminal = vi.fn(async () => {});
    wire({
      agent: registeredAgent(),
      execute,
      onTaskTerminal: terminal,
      initial: { status: "completed" },
    });
    await processor?.(job);
    expect(execute).not.toHaveBeenCalled();
    expect(terminal).not.toHaveBeenCalled();
  });

  it("claims pending atomically so two concurrent duplicate jobs run the child once", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let executions = 0;
    wire({
      agent: registeredAgent(),
      execute: async () => {
        executions += 1;
        await gate;
        return { output: { summary: "done" }, model: "m", tokens: 1 };
      },
    });
    const first = processor?.(job);
    const second = processor?.(job);
    await new Promise((resolve) => setTimeout(resolve, 5));
    release?.();
    await Promise.all([first, second]);
    expect(executions).toBe(1);
  });

  it("does not let a running worker overwrite a concurrent cancel/timeout", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const terminal = vi.fn(async () => {});
    const { storage } = wire({
      agent: registeredAgent(),
      execute: async () => {
        await gate;
        return { output: { summary: "done" }, model: "m", tokens: 1 };
      },
      onTaskTerminal: terminal,
    });
    const running = processor?.(job);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(storage.row.status).toBe("running");
    await storage.updateRunning("org-1", "task-1", {
      status: "failed",
      error: "timeout: workflow step deadline",
    });
    release?.();
    await running;
    expect(storage.row.status).toBe("failed");
    expect(storage.row.error).toBe("timeout: workflow step deadline");
    expect(terminal).not.toHaveBeenCalled();
  });

  it("flushes the task.completed event after a successful completion CAS", async () => {
    const publish = vi.spyOn(eventBus, "publish");
    wire({
      agent: registeredAgent(),
      execute: async () => ({ output: { summary: "done" }, model: "m", tokens: 1 }),
    });
    try {
      await processor?.(job);
      expect(publish).toHaveBeenCalledWith(
        "task.completed",
        expect.objectContaining({ taskId: "task-1", orgId: "org-1", type: "orchestrate" }),
      );
    } finally {
      publish.mockRestore();
    }
  });

  it("flushes the task.failed event after an llm admission refusal (never runs the executor)", async () => {
    const publish = vi.spyOn(eventBus, "publish");
    const execute = vi.fn(async () => ({
      output: { summary: "should not run" },
      model: "m",
      providerId: null,
      credentialId: null,
      funding: null,
      tokens: 1,
    }));
    wire({
      agent: registeredAgent(),
      execute,
      llm: {
        assertRunAdmission: vi.fn(async () => {
          throw llmError(
            "LLM_PLATFORM_FALLBACK_DISABLED",
            "Platform-funded fallback is disabled for this organization",
          );
        }),
      },
    });
    try {
      await processor?.(job);
      expect(execute).not.toHaveBeenCalled();
      expect(publish).toHaveBeenCalledWith(
        "task.failed",
        expect.objectContaining({ taskId: "task-1", orgId: "org-1" }),
      );
    } finally {
      publish.mockRestore();
    }
  });

  it("records the last attempt's attribution and a stopped budget state on a mid-run budget failure", async () => {
    const { storage } = wire({
      agent: registeredAgent(),
      execute: async () => {
        throw new DomainError(
          "The run's token limit is exhausted (12 of 10 tokens used; 0 requested)",
          "VALIDATION_ERROR",
          400,
          {
            field: "budget",
            stopCause: "budget_exhausted",
            attribution: {
              providerId: "prov-fallback",
              credentialId: "cred-fallback",
              funding: "tenant",
              model: "gpt-fallback",
            },
          },
        );
      },
      initial: {
        model: "gpt-created",
        providerId: "prov-created",
        credentialId: "cred-created",
        funding: "platform",
      },
    });
    await processor?.(job);
    expect(storage.row.status).toBe("failed");
    // Failure path records the winning/last attempt's attribution, not the creation-time selection.
    expect(storage.row).toMatchObject({
      providerId: "prov-fallback",
      credentialId: "cred-fallback",
      funding: "tenant",
      model: "gpt-fallback",
      // A mid-run budget stop is recorded like a completion-time ceiling stop.
      usageBudgetState: "stopped",
    });
    expect(storage.row.output?.__agentOutcome).toMatchObject({
      status: "failed",
      code: "budget_exhausted",
    });
  });

  it("keeps the creation-time selection attribution for a legacy result with no provider metadata", async () => {
    const { storage } = wire({
      agent: null,
      execute: async () => ({ output: { type: "container" }, model: "gpt-legacy", tokens: 9 }),
      initial: {
        type: "generate_layout",
        model: "gpt-a",
        providerId: "prov-openai",
        credentialId: "cred-byok",
        funding: "tenant",
      },
    });
    await processor?.(job);
    expect(storage.row.status).toBe("completed");
    expect(storage.row).toMatchObject({
      model: "gpt-legacy",
      providerId: "prov-openai",
      credentialId: "cred-byok",
      funding: "tenant",
      tokens: 9,
    });
  });

  it("runs a non-LLM analyze_analytics task without LLM admission or limiter acquisition", async () => {
    const assertRunAdmission = vi.fn(async () => {
      throw new Error("LLM admission must not run for a non-LLM task");
    });
    const acquire = vi.fn(async () => {
      throw new Error("LLM limiter must not be acquired for a non-LLM task");
    });
    const { storage } = wire({
      agent: null,
      initial: { type: "analyze_analytics" },
      execute: async () => ({
        output: { query: "p", eventCount: 0, events: [], aggregates: [] },
        model: "analytics",
        tokens: 0,
      }),
      llm: { assertRunAdmission },
      runtime: { acquire, checkRate: vi.fn(async () => ({ ok: true })) },
    });
    await processor?.({
      data: { taskId: "task-1", orgId: "org-1", type: "analyze_analytics", prompt: "p" },
    });
    expect(assertRunAdmission).not.toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
    expect(storage.row.status).toBe("completed");
    expect(storage.row).toMatchObject({ model: "analytics", tokens: 0 });
  });

  it("does not notify when a kill-switch stop loses its active-status CAS", async () => {
    const execute = vi.fn(async () => ({
      output: { summary: "should not run" },
      model: "m",
      providerId: null,
      credentialId: null,
      funding: null,
      tokens: 1,
    }));
    const terminal = vi.fn(async () => {});
    const { storage } = wire({
      agent: registeredAgent(),
      execute,
      onTaskTerminal: terminal,
      killSwitch: {
        check: vi.fn(async () => ({ scope: "tenant", agentId: null, reason: "incident" })),
        auditBlocked: vi.fn(async () => {}),
      },
    });
    storage.failActive.mockResolvedValueOnce(null);

    await processor?.(job);

    expect(storage.failActive).toHaveBeenCalledWith(
      "org-1",
      "task-1",
      expect.objectContaining({ status: "failed", killSwitch: "tenant" }),
    );
    expect(execute).not.toHaveBeenCalled();
    expect(terminal).not.toHaveBeenCalled();
  });

  it("labels a native executor failure and carries the native stop cause", async () => {
    const { storage } = wire({
      agent: registeredAgent(),
      execute: async () => {
        throw new DomainError("bad output", "AGENT_INVALID_OUTPUT", 500, {
          stopCause: "invalid_output",
        });
      },
    });
    await processor?.(job);
    expect(storage.row.status).toBe("failed");
    const output = storage.row.output as {
      diagnostics?: { executor?: string; stopCause?: string };
      __agentOutcome?: { status?: string; code?: string; stoppedReason?: string };
    };
    expect(output.diagnostics).toMatchObject({
      executor: "native",
      stopCause: "invalid_output",
    });
    expect(output.__agentOutcome).toMatchObject({
      status: "failed",
      code: "failed",
      stoppedReason: "invalid_output",
    });
  });

  it("passes agentType and a catalogue slug to the executor for a workflow child without a registration", async () => {
    let seen: ExecutorCall | undefined;
    wire({
      agent: null,
      execute: async (call) => {
        seen = call;
        return { output: { summary: "done" }, model: "m", tokens: 1 };
      },
      initial: { registeredAgentId: null },
    });
    await processor?.({
      data: {
        taskId: "task-1",
        orgId: "org-1",
        type: "orchestrate",
        prompt: "Draft",
        input: {
          taskId: "task-1",
          agentType: "ops",
          allowedTools: ["readDocument"],
          registeredAgentId: "forged-agent-id",
          agentLabel: "Forged label",
          maxSteps: 999,
          actionCeiling: 999,
          onBehalfOf: "evil-user",
          __workflow: {
            parentRunId: "parent-1",
            stepId: "draft",
            attempt: 0,
            agentType: "site_builder",
            allowedTools: ["readDocument"],
          },
        },
      },
    });
    expect(seen?.input).toMatchObject({
      agentType: "site_builder",
      agentSlug: "site_builder",
      allowedTools: ["readDocument"],
      onBehalfOf: "user-1",
    });
    for (const key of ["registeredAgentId", "agentLabel", "maxSteps", "actionCeiling"]) {
      expect(seen?.input).not.toHaveProperty(key);
    }
    const ctx = parseAgentRunContext("org-1", seen?.input ?? {});
    expect(ctx).toMatchObject({
      taskId: "task-1",
      agentSlug: "site_builder",
      agentType: "site_builder",
    });
    expect(ctx?.registeredAgentId).toBeUndefined();
  });
});
