import { describe, expect, it } from "vitest";
import { withListingStateForTest } from "./actions";

/**
 * `EXT-11`: the page keeps entry state for at most 500 listings.
 *
 * The store is a plain object keyed by listing, so the only observable is how many keys survive after many listings are touched — and which one is dropped
 * (the oldest, not the newest).
 */
describe("listing state is bounded", () => {
  it("drops the oldest entries once the cap is passed", () => {
    let state: Record<string, unknown> = {};
    for (let i = 0; i < 505; i += 1) {
      state = withListingStateForTest(state, `listing-${i}`, { title: `L${i}` });
    }
    const listings = state.commerceListings as Record<string, unknown>;
    const keys = Object.keys(listings);

    expect(keys).toHaveLength(500);
    // The five oldest are gone; the most recent five remain.
    expect(keys).not.toContain("listing-0");
    expect(keys).not.toContain("listing-4");
    expect(keys).toContain("listing-5");
    expect(keys).toContain("listing-504");
  });

  it("keeps re-touched listings resident", () => {
    let state: Record<string, unknown> = {};
    state = withListingStateForTest(state, "pinned", { title: "P" });
    for (let i = 0; i < 500; i += 1) {
      state = withListingStateForTest(state, `listing-${i}`, { title: `L${i}` });
      // Touch the pinned listing every time, so it is never the oldest.
      state = withListingStateForTest(state, "pinned", { title: "P" });
    }
    const listings = state.commerceListings as Record<string, unknown>;

    expect(Object.keys(listings)).toHaveLength(500);
    expect(listings.pinned).toBeDefined();
  });
});
