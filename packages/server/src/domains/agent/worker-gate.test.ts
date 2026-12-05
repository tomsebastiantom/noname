import { describe, expect, it, vi } from "vitest";
import { stopRunIfSwitched } from "./worker";

/**
 * The run-start half of F2.
 *
 * The switch can be flipped while a job waits in the queue; the worker must refuse before the task becomes
 * `running`. On `13b0ca44` there was no such check — a queued run executed whatever the tenant had just stopped.
 */
function storage() {
  return { update: vi.fn(async () => ({}) as never) };
}

describe("stopRunIfSwitched", () => {
  it("marks the run failed with the scope, and audits the stop", async () => {
    const db = storage();
    const auditBlocked = vi.fn(async () => {});
    const stop = await stopRunIfSwitched({
      storage: db,
      killSwitch: {
        check: vi.fn(async () => ({
          scope: "agent" as const,
          agentId: "agent-1",
          reason: "paused",
        })),
        auditBlocked,
      },
      orgId: "org-1",
      taskId: "task-1",
      registeredAgentId: "agent-1",
    });

    expect(stop).toMatchObject({ scope: "agent" });
    expect(db.update).toHaveBeenCalledWith("org-1", "task-1", {
      status: "failed",
      error: "Stopped by the agent kill switch: paused",
      killSwitch: "agent",
    });
    expect(auditBlocked).toHaveBeenCalledWith({
      orgId: "org-1",
      stop: expect.objectContaining({ scope: "agent" }),
      taskId: "task-1",
      phase: "start",
    });
  });

  it("does nothing when no switch applies", async () => {
    const db = storage();
    const stop = await stopRunIfSwitched({
      storage: db,
      killSwitch: { check: vi.fn(async () => null), auditBlocked: vi.fn() },
      orgId: "org-1",
      taskId: "task-1",
      registeredAgentId: null,
    });

    expect(stop).toBeNull();
    expect(db.update).not.toHaveBeenCalled();
  });

  it("fails closed when the switch cannot be read: throws 503 and starts nothing", async () => {
    const db = storage();
    const auditBlocked = vi.fn(async () => {});
    await expect(
      stopRunIfSwitched({
        storage: db,
        killSwitch: {
          check: vi.fn(async () => {
            throw new Error("db down");
          }),
          auditBlocked,
        },
        orgId: "org-1",
        taskId: "task-1",
        registeredAgentId: null,
      }),
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });

    expect(db.update).not.toHaveBeenCalled();
    expect(auditBlocked).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "task-1",
        phase: "start",
        stop: expect.objectContaining({ reason: expect.stringMatching(/could not be read/) }),
      }),
    );
  });
});
