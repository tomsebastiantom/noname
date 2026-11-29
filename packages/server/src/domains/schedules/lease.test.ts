import { describe, expect, it, vi } from "vitest";
import type { ScheduleRow } from "./ports";
import { createScheduleService } from "./service";

const schedule: ScheduleRow = {
  id: "sched-1",
  definition: "forms-retention-purge",
  label: null,
  pattern: "0 3 * * *",
  paused: "false",
  dryRun: "false",
  isDefault: "true",
  lockedUntil: null,
  lockedBy: null,
  createdAt: new Date(),
  createdBy: "system",
};

function harness(claimed: ScheduleRow | null) {
  const claimSchedule = vi.fn(async () => claimed);
  const releaseSchedule = vi.fn(async () => undefined);
  const insertRun = vi.fn(async () => ({ id: "run-1" }));
  const updateRun = vi.fn(async () => undefined);
  const handler = vi.fn(async () => ({ items: 2, dryRun: false }));

  const service = createScheduleService({
    store: {
      findById: vi.fn(async () => schedule),
      claimSchedule,
      releaseSchedule,
      insertRun,
      updateRun,
    } as never,
    handlers: { "forms-retention-purge": handler },
  } as never);

  return { service, claimSchedule, releaseSchedule, insertRun, updateRun, handler };
}

describe("schedule execution lease", () => {
  it("skips instead of running when another replica holds the lease", async () => {
    const { service, insertRun, handler, releaseSchedule } = harness(null);

    await expect(service.execute("sched-1")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(handler).not.toHaveBeenCalled();
    expect(insertRun).not.toHaveBeenCalled();
    // Nothing was claimed, so nothing may be released.
    expect(releaseSchedule).not.toHaveBeenCalled();
  });

  it("claims before running, then releases even when the handler throws", async () => {
    const { service, claimSchedule, releaseSchedule, handler } = harness(schedule);
    handler.mockRejectedValueOnce(new Error("sweep failed"));

    await expect(service.execute("sched-1")).rejects.toThrow(/sweep failed/);

    expect(claimSchedule).toHaveBeenCalledTimes(1);
    expect(claimSchedule.mock.calls[0]?.[1]).toMatch(/^\d+:/);
    expect(releaseSchedule).toHaveBeenCalledTimes(1);
  });

  it("releases after a successful run", async () => {
    const { service, releaseSchedule, handler } = harness(schedule);

    await expect(service.execute("sched-1")).resolves.toMatchObject({ items: 2 });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(releaseSchedule).toHaveBeenCalledTimes(1);
  });
});
