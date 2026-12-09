import { describe, expect, it } from "vitest";
import { boundedEventLabel } from "./metric-labels";

/**
 * SRV-C-09: one metric label was an unbounded string, so a typo or an ad-hoc event name minted a new time series
 * in the counter an operator reads during an incident.
 */
describe("bounded event label", () => {
  it("keeps a known domain event", () => {
    expect(boundedEventLabel("runtime.transition")).toBe("runtime.transition");
    expect(boundedEventLabel("content.published")).toBe("content.published");
  });

  it("collapses an unknown or ad-hoc event name", () => {
    expect(boundedEventLabel("something.typed.by.hand")).toBe("other");
    expect(boundedEventLabel("")).toBe("other");
    expect(boundedEventLabel("runtime.transition ")).toBe("other");
  });
});
