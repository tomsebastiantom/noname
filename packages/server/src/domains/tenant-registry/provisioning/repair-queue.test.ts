import { describe, expect, it, vi } from "vitest";
import {
  didNotificationTemplateRepairJobFailTerminally,
  enqueueNotificationTemplateRepairOn,
  isFinalNotificationTemplateRepairAttempt,
  type NotificationTemplateRepairQueuePort,
  notificationTemplateRepairJobId,
} from "./repair-queue";

function fakeQueue(state: string | null) {
  const removed = vi.fn(async () => undefined);
  const added = vi.fn(async () => undefined);
  const queue: NotificationTemplateRepairQueuePort = {
    async getJob(jobId) {
      if (state === null) return null;
      expect(jobId).toBe(notificationTemplateRepairJobId("run-1"));
      return { getState: async () => state, remove: removed };
    },
    add: added,
  };
  return { queue, removed, added };
}

describe("durable notification-template repair enqueue", () => {
  for (const terminal of ["failed", "completed", "unknown", "stalled"]) {
    it(`replaces a ${terminal} retained job so a retry resumes the durable run`, async () => {
      const { queue, removed, added } = fakeQueue(terminal);
      await expect(enqueueNotificationTemplateRepairOn(queue, "run-1")).resolves.toBe("enqueued");
      expect(removed).toHaveBeenCalledTimes(1);
      expect(added).toHaveBeenCalledTimes(1);
      const [name, data, options] = added.mock.calls[0] as unknown as [
        string,
        { runId: string },
        Record<string, unknown>,
      ];
      expect(name).toBe("repair");
      expect(data.runId).toBe("run-1");
      expect(options.jobId).toBe("notification-template-repair-run-1");
      expect(options.attempts).toBeGreaterThan(1);
      expect(options.removeOnFail).toBe(200);
    });
  }

  for (const live of ["waiting", "active", "delayed", "prioritized", "waiting-children"]) {
    it(`does not duplicate a ${live} job for the same run`, async () => {
      const { queue, removed, added } = fakeQueue(live);
      await expect(enqueueNotificationTemplateRepairOn(queue, "run-1")).resolves.toBe(
        "already-running",
      );
      expect(removed).not.toHaveBeenCalled();
      expect(added).not.toHaveBeenCalled();
    });
  }

  it("enqueues when the run has no retained job", async () => {
    const { queue, removed, added } = fakeQueue(null);
    await expect(enqueueNotificationTemplateRepairOn(queue, "run-1")).resolves.toBe("enqueued");
    expect(removed).not.toHaveBeenCalled();
    expect(added).toHaveBeenCalledTimes(1);
  });

  it("still enqueues when another replica removed the terminal job first", async () => {
    const added = vi.fn(async () => undefined);
    const queue: NotificationTemplateRepairQueuePort = {
      async getJob() {
        return {
          getState: async () => "failed",
          remove: async () => {
            throw new Error("job not found");
          },
        };
      },
      add: added,
    };
    await expect(enqueueNotificationTemplateRepairOn(queue, "run-1")).resolves.toBe("enqueued");
    expect(added).toHaveBeenCalledTimes(1);
  });

  it("marks a durable run failed only for the terminal job attempt, never a retryable one", () => {
    // Processor view: attemptsMade is the number of previous failures.
    expect(isFinalNotificationTemplateRepairAttempt(0, 5)).toBe(false);
    expect(isFinalNotificationTemplateRepairAttempt(3, 5)).toBe(false);
    expect(isFinalNotificationTemplateRepairAttempt(4, 5)).toBe(true);
    // Worker failed-event view: attemptsMade already includes the failure that fired the event.
    expect(didNotificationTemplateRepairJobFailTerminally(1, 5)).toBe(false);
    expect(didNotificationTemplateRepairJobFailTerminally(4, 5)).toBe(false);
    expect(didNotificationTemplateRepairJobFailTerminally(5, 5)).toBe(true);
  });
});
