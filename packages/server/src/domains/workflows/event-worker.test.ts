import { describe, expect, it, vi } from "vitest";

/**
 * SRV-EX-12: the route validates, enqueues and answers 202, and this worker drains the queue. The route half is covered in `http/api.test.ts`; what belongs here is the
 * two things this adapter itself decides — whether to start at all (the worker gate) and that a started worker is registered for shutdown.
 */
const registerBullmqWorker = vi.fn();
const created: Array<{ name: string; handler: unknown }> = [];
const createTracedWorker = vi.fn((name: string, handler: unknown) => {
  const worker = { name, handler, close: vi.fn(async () => undefined) };
  created.push({ name, handler });
  registerBullmqWorker(worker);
  return worker;
});

vi.mock("../../kernel/runtime/bullmq-workers", () => ({
  createTracedWorker,
  registerBullmqWorker,
}));
vi.mock("../../kernel/runtime/redis", () => ({ getRedisConnection: () => ({}) }));
vi.mock("../../platform/worker-runtime", () => ({
  workersEnabled: vi.fn(() => gate),
  workerConcurrency: () => 4,
}));

let gate = false;

const service = {
  deliverEvent: vi.fn(async () => undefined),
  wakeAgentChild: vi.fn(async () => ({ advanced: true })),
};

describe("workflow event worker", () => {
  it("does not start on a replica that does not serve background work", async () => {
    gate = false;
    const { startWorkflowEventWorker } = await import("./event-worker");

    expect(startWorkflowEventWorker(service as never, null)).toBeNull();
    expect(registerBullmqWorker).not.toHaveBeenCalled();
  });

  it("registers the worker and delivers through the service when the gate is open", async () => {
    gate = true;
    const { startWorkflowEventWorker } = await import("./event-worker");

    const worker = startWorkflowEventWorker(service as never, null);
    expect(worker).not.toBeNull();
    expect(registerBullmqWorker).toHaveBeenCalledWith(worker);

    // The handler is the bridge between the queue and the service: one job, one delivery. The workflow scope is
    // forwarded too (A3): a job enqueued by a scoped token may only advance that workflow's waits.
    const [job] = created as Array<{
      name: string;
      handler: (job: { data: unknown }) => Promise<void>;
    }>;
    await job.handler({
      data: {
        orgId: "org-1",
        event: "payment.succeeded",
        payload: { amount: 42 },
        correlationKey: "cust-1",
        workflow: "order-thanks",
      },
    });
    expect(service.deliverEvent).toHaveBeenCalledWith(
      "org-1",
      "payment.succeeded",
      { amount: 42 },
      "cust-1",
      undefined,
      null,
    );
  });

  it("consumes an agent-child wake intent through the explicit wake hook", async () => {
    gate = true;
    const { startWorkflowEventWorker } = await import("./event-worker");
    service.wakeAgentChild.mockClear();
    startWorkflowEventWorker(service as never, null);
    const workerCall = created.at(-1) as {
      handler: (job: { data: unknown }) => Promise<void>;
    };
    await workerCall.handler({
      data: {
        kind: "agent-wake",
        orgId: "org-1",
        childRunId: "child-1",
        terminalAt: "2026-12-20T00:00:00.000Z",
      },
    });
    expect(service.wakeAgentChild).toHaveBeenCalledWith(
      "org-1",
      "child-1",
      new Date("2026-12-20T00:00:00.000Z"),
    );
  });

  it("fails a wake job retryably when the parent is still running (fast-child race)", async () => {
    gate = true;
    const { startWorkflowEventWorker } = await import("./event-worker");
    service.wakeAgentChild.mockResolvedValueOnce({ advanced: false, retry: true });
    startWorkflowEventWorker(service as never, null);
    const workerCall = created.at(-1) as {
      handler: (job: { data: unknown }) => Promise<void>;
    };
    await expect(
      workerCall.handler({
        data: {
          kind: "agent-wake",
          orgId: "org-1",
          childRunId: "child-1",
          terminalAt: null,
        },
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
