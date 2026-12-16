import { describe, expect, it } from "vitest";
import { createScheduleStore } from "./postgres-store";

describe("createScheduleStore", () => {
  it("exposes exactly the repository port the service depends on", () => {
    const store = createScheduleStore({} as never);
    expect(Object.keys(store).sort()).toEqual(
      [
        "claimSchedule",
        "deleteSchedule",
        "findById",
        "insertRun",
        "insertSchedule",
        "list",
        "listPage",
        "markStaleRuns",
        "recentRuns",
        "releaseSchedule",
        "runsPage",
        "updateRun",
        "updateSchedule",
      ].sort(),
    );
    for (const value of Object.values(store)) expect(typeof value).toBe("function");
  });
});
