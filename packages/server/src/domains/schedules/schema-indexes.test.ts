import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { scheduleRuns } from "./schema";

describe("schedule run indexes", () => {
  it("indexes runs by schedule and start time for the per-schedule history read", () => {
    const config = getTableConfig(scheduleRuns);
    const names = config.indexes.map((entry) => entry.config.name);

    expect(names).toContain("schedule_runs_schedule_started_idx");
  });
});
