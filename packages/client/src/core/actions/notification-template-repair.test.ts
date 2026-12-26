import type { NotificationTemplateRepairRunStatus } from "@noname/contracts";
import { describe, expect, it, vi } from "vitest";
import { runNotificationTemplateRepair } from "./notification-template-repair";

function status(
  overrides: Partial<NotificationTemplateRepairRunStatus> = {},
): NotificationTemplateRepairRunStatus {
  return {
    runId: "run-1",
    state: "running",
    actorId: "operator-1",
    cursor: "tenant-1",
    processed: 25,
    examined: 25,
    ensured: 25,
    failed: 0,
    noRecord: 0,
    skipped: 0,
    lastError: null,
    createdAt: "2026-12-26T12:00:00.000Z",
    startedAt: "2026-12-26T12:00:01.000Z",
    updatedAt: "2026-12-26T12:00:02.000Z",
    finishedAt: null,
    ...overrides,
  };
}

describe("client durable notification-template repair polling", () => {
  it("polls from queued/running to terminal and reports committed progress", async () => {
    const progress = vi.fn();
    const read = vi
      .fn()
      .mockResolvedValueOnce(status({ state: "queued", processed: 0, cursor: null }))
      .mockResolvedValueOnce(status())
      .mockResolvedValueOnce(
        status({
          state: "completed",
          processed: 75,
          examined: 75,
          ensured: 75,
          cursor: "tenant-075",
        }),
      );

    const outcome = await runNotificationTemplateRepair({
      start: vi.fn(async () => ({ runId: "run-1" })),
      read,
      onProgress: progress,
      pollIntervalMs: 1,
      maxPolls: 5,
    });

    expect(outcome).toMatchObject({
      runId: "run-1",
      timedOut: false,
      status: { state: "completed", processed: 75, examined: 75 },
    });
    expect(read).toHaveBeenCalledTimes(3);
    expect(progress).toHaveBeenCalledTimes(3);
    expect(progress.mock.calls.map(([entry]) => entry.state)).toEqual([
      "queued",
      "running",
      "completed",
    ]);
  });

  it("retries a transient attempt read 5xx within the bound instead of aborting the poll", async () => {
    const transient = Object.assign(new Error("upstream unavailable"), { status: 503 });
    const read = vi
      .fn()
      .mockRejectedValueOnce(transient)
      .mockResolvedValueOnce(status({ state: "completed_with_failures", failed: 1 }));

    const outcome = await runNotificationTemplateRepair({
      start: vi.fn(async () => ({ runId: "run-1" })),
      read,
      pollIntervalMs: 1,
      maxPolls: 5,
    });

    expect(outcome.timedOut).toBe(false);
    expect(outcome.status).toMatchObject({ state: "completed_with_failures", failed: 1 });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("stops on a typed 4xx instead of retrying", async () => {
    const forbidden = Object.assign(new Error("Forbidden"), { status: 403 });
    const read = vi.fn().mockRejectedValue(forbidden);

    await expect(
      runNotificationTemplateRepair({
        start: vi.fn(async () => ({ runId: "run-1" })),
        read,
        pollIntervalMs: 1,
        maxPolls: 5,
      }),
    ).rejects.toThrow("Forbidden");
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("bounds a permanently queued run and returns the last known status", async () => {
    const read = vi.fn(async () => status({ state: "queued", processed: 0, cursor: null }));

    const outcome = await runNotificationTemplateRepair({
      start: vi.fn(async () => ({ runId: "run-1" })),
      read,
      pollIntervalMs: 1,
      maxPolls: 3,
    });

    expect(outcome).toMatchObject({
      runId: "run-1",
      timedOut: true,
      status: { state: "queued", processed: 0 },
    });
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("propagates a start refusal as an error (no run id, no poll)", async () => {
    const read = vi.fn();
    await expect(
      runNotificationTemplateRepair({
        start: vi.fn(async () => {
          throw new Error("runtime not configured");
        }),
        read,
      }),
    ).rejects.toThrow("runtime not configured");
    expect(read).not.toHaveBeenCalled();
  });
});
