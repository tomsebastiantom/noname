import { describe, expect, it, vi } from "vitest";
import { SCHEDULE_DEFINITIONS } from "./definitions";
import { createScheduleService } from "./service";

describe("failStaleRuns", () => {
  it("marks runs older than the cutoff and returns the count", async () => {
    const markStaleRuns = vi.fn().mockResolvedValue(3);
    const service = createScheduleService({
      store: { markStaleRuns } as never,
      handlers: {},
    });

    const before = Date.now();
    const cleaned = await service.failStaleRuns(60_000);

    expect(cleaned).toBe(3);
    const cutoff = markStaleRuns.mock.calls[0]?.[0] as Date;
    expect(cutoff.getTime()).toBeGreaterThanOrEqual(before - 60_000 - 1_000);
    expect(cutoff.getTime()).toBeLessThanOrEqual(Date.now() - 60_000 + 1_000);
  });

  it("defaults the cutoff to six hours ago", async () => {
    const markStaleRuns = vi.fn().mockResolvedValue(0);
    const service = createScheduleService({
      store: { markStaleRuns } as never,
      handlers: {},
    });

    await service.failStaleRuns();

    const cutoff = markStaleRuns.mock.calls[0]?.[0] as Date;
    const sixHoursAgo = Date.now() - 6 * 60 * 60 * 1000;
    expect(Math.abs(cutoff.getTime() - sixHoursAgo)).toBeLessThan(1_000);
  });
});

describe("ensureDefaults", () => {
  it("moves an auto-created schedule off a retired default without touching a custom one", async () => {
    const list = vi.fn().mockResolvedValue([
      {
        id: "auto-default",
        definition: "replay-retention-sweep",
        pattern: "*/2 * * * *",
        isDefault: "true",
      },
      {
        id: "custom-schedule",
        definition: "replay-retention-sweep",
        pattern: "*/2 * * * *",
        isDefault: "false",
      },
    ]);
    const insertSchedule = vi.fn().mockResolvedValue({});
    const updateSchedule = vi.fn().mockResolvedValue(undefined);
    const service = createScheduleService({
      store: { list, insertSchedule, updateSchedule } as never,
      handlers: {},
    });

    const created = await service.ensureDefaults();

    expect(created).toBe(SCHEDULE_DEFINITIONS.length - 1);
    expect(updateSchedule).toHaveBeenCalledTimes(1);
    expect(updateSchedule).toHaveBeenCalledWith("auto-default", { pattern: "30 4 * * *" });
    expect(insertSchedule).not.toHaveBeenCalledWith(
      expect.objectContaining({ definition: "replay-retention-sweep" }),
    );
  });
});
