import { describe, expect, it } from "vitest";
import { commsJobId } from "./outbound";

describe("commsJobId", () => {
  it("never contains a colon — BullMQ 5 rejects custom ids with one", () => {
    const id = commsJobId("org:with:colons", "welcome:user-1");
    expect(id).not.toContain(":");
    expect(id).toBe("comms_org_with_colons_welcome_user-1");
  });

  it("stays stable for the same inputs, so a retry dedupes to the same job", () => {
    expect(commsJobId("org-1", "k1")).toBe(commsJobId("org-1", "k1"));
    expect(commsJobId("org-1", "k1")).not.toBe(commsJobId("org-1", "k2"));
  });
});
