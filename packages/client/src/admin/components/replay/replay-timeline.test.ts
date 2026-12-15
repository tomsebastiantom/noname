import { describe, expect, it } from "vitest";
import { buildReplayTimeline } from "./replay-timeline";

const LABELS = {
  timelineTitle: "Timeline",
  timelineHint: "Jump to an interaction.",
  timelineNavigationLabel: "Navigation",
  timelineClickLabel: "Click",
  timelineInputLabel: "Input",
  timelineCustomLabel: "Event",
  timelineEmptyLabel: "No interaction markers.",
};

describe("buildReplayTimeline", () => {
  it("keeps navigation, click, input and custom moments off the high-volume event stream", () => {
    const timeline = buildReplayTimeline(
      [
        { type: 4, timestamp: 1_000, data: { href: "http://shop.example/cart?token=secret" } },
        // Every chunk checkout repeats the same Meta/FullSnapshot pair; it is not a new navigation.
        { type: 4, timestamp: 1_200, data: { href: "http://shop.example/cart" } },
        { type: 3, timestamp: 1_500, data: { source: 1 } },
        { type: 3, timestamp: 2_000, data: { source: 2, type: 2 } },
        { type: 3, timestamp: 2_500, data: { source: 5 } },
        { type: 5, timestamp: 3_000, data: { tag: "checkout" } },
        { type: 3, timestamp: 3_500, data: { source: 2, type: 1 } },
      ],
      LABELS,
    );

    expect(timeline.map((marker) => marker.label)).toEqual([
      "Navigation · /cart",
      "Click",
      "Input",
      "Event · checkout",
    ]);
    expect(timeline.map((marker) => marker.offsetMs)).toEqual([0, 1_000, 1_500, 2_000]);
  });

  it("returns an empty timeline when timestamps are missing", () => {
    expect(buildReplayTimeline([{ type: 3 }], LABELS)).toEqual([]);
  });
});
