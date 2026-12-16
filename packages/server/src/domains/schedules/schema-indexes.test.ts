import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { scheduleRuns, schedules } from "./schema";

describe("schedule run indexes", () => {
  it("indexes runs by schedule and start time for the per-schedule history read", () => {
    const config = getTableConfig(scheduleRuns);
    const names = config.indexes.map((entry) => entry.config.name);

    expect(names).toContain("schedule_runs_schedule_started_idx");
  });

  it("declares the schedule list and per-schedule run keyset indexes", () => {
    const scheduleNames = getTableConfig(schedules).indexes.map((entry) => entry.config.name);
    const runNames = getTableConfig(scheduleRuns).indexes.map((entry) => entry.config.name);

    expect(scheduleNames).toContain("schedules_created_id_idx");
    expect(runNames).toContain("schedule_runs_schedule_started_id_idx");
  });
});
