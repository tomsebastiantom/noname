import { beforeEach, describe, expect, it, vi } from "vitest";
import { ValidationError } from "../../kernel/errors/domain-error";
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
vi.mock("../../kernel/runtime/bullmq-workers", () => ({ registerBullmqWorker: vi.fn() }));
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
    sumTokensSince: vi.fn(async () => 0),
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
      killSwitch: { check: vi.fn(async () => null), auditBlocked: vi.fn(async () => {}) },
      drafts: drafts as never,
      ...(input.onTaskTerminal ? { onTaskTerminal: input.onTaskTerminal } : {}),
    },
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
    // `allowedTools` absent, so the executor fell back to every orchestrate tool — the widest list in the system.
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
});
