import { describe, expect, it } from "vitest";
import { createNotificationsStore } from "./postgres-store";

describe("createNotificationsStore", () => {
  it("exposes exactly the repository port the domain depends on", () => {
    const store = createNotificationsStore({} as never);
    expect(Object.keys(store).sort()).toEqual(
      [
        "appendDigestItem",
        "cancelScheduled",
        "claimBroadcastBatch",
        "createBroadcast",
        "getBroadcast",
        "listDueDigestGroups",
        "listDueScheduled",
        "listScheduled",
        "markDigestFlushed",
        "markScheduledProcessed",
        "recordBroadcastProgress",
        "scheduleSend",
      ].sort(),
    );
    for (const value of Object.values(store)) expect(typeof value).toBe("function");
  });
});
