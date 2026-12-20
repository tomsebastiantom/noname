import { describe, expect, it, vi } from "vitest";
import { stopRunIfSwitched } from "./worker";

/**
 * The run-start half of F2.
 *
 * The switch can be flipped while a job waits in the queue; the worker must refuse before the task becomes
 * `running`. On `13b0ca44` there was no such check — a queued run executed whatever the tenant had just stopped.
 * The review round made the unreadable-switch path **terminal** (mark failed, never retry): an orchestrate job is
 * single-attempt, so a thrown retry would leave the row pending forever.
 */
function storage() {
  return { failActive: vi.fn(async () => ({}) as never) };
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
    expect(db.failActive).toHaveBeenCalledWith("org-1", "task-1", {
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
    expect(db.failActive).not.toHaveBeenCalled();
  });

  it("fails closed and terminal when the switch cannot be read", async () => {
    const db = storage();
    const auditBlocked = vi.fn(async () => {});
    const stop = await stopRunIfSwitched({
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
    });

    // Not started, and not retried: the row carries the reason, the refusal is audited.
    expect(stop).toMatchObject({ scope: "tenant" });
    expect(db.failActive).toHaveBeenCalledWith("org-1", "task-1", {
      status: "failed",
      error: expect.stringMatching(/could not be read \(fail closed\)/),
      killSwitch: null,
    });
    expect(auditBlocked).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "task-1",
        phase: "start",
        stop: expect.objectContaining({ reason: expect.stringMatching(/could not be read/) }),
      }),
    );
  });
});
