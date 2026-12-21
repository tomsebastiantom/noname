import { describe, expect, it, vi } from "vitest";
import type { WorkflowRunRow } from "./ports";
import { createWorkflowService } from "./service";

function run(status: string): WorkflowRunRow {
  return {
    id: "run-1",
    orgId: "org-1",
    workflowName: "w",
    workflowVersion: 1,
    status,
    currentStep: null,
    facts: {},
    nextStepAt: null,
    awaitedEvent: null,
    attempt: 0,
    stepCount: 1,
    leaseToken: null,
    leaseExpiresAt: null,
    startedAt: new Date(),
    finishedAt: null,
    error: null,
  } as WorkflowRunRow;
}

describe("cancelRun racing an advance", () => {
  it("reports the loss instead of claiming a cancel that was dropped", async () => {
    // The advance wins between the read and the write: the CAS returns no row, and the follow-up read sees
    // the finished run. The old read-then-write path returned success even though saveRun was dropped.
    const getRun = vi.fn().mockResolvedValueOnce(run("waiting")).mockResolvedValueOnce(run("done"));
    const cancelRun = vi.fn(async () => ({ written: false }));
    const saveRun = vi.fn(async () => undefined);

    const service = createWorkflowService({
      store: { getRun, cancelRun, saveRun, appendEvent: vi.fn() } as never,
      handlers: {},
    } as never);

    const result = await service.cancelRun("org-1", { kind: "human", id: "admin-1" }, "run-1");

    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(saveRun).not.toHaveBeenCalled();
  });

  it("cancels through the CAS when the run is still non-terminal", async () => {
    const cancelledRow = run("cancelled");
    const cancelRun = vi.fn(async () => ({ written: true, row: cancelledRow }));
    const appendEvent = vi.fn(async () => undefined);

    const service = createWorkflowService({
      store: {
        getRun: vi.fn(async () => run("waiting")),
        cancelRun,
        appendEvent,
        listEvents: vi.fn(async () => []),
      } as never,
      handlers: {},
    } as never);

    const result = await service.cancelRun("org-1", { kind: "human", id: "admin-1" }, "run-1");

    expect(cancelRun).toHaveBeenCalledWith("org-1", "run-1", expect.any(Date));
    expect(appendEvent).toHaveBeenCalled();
    expect(result.ok).toBe(true);
  });
});
