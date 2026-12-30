// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ReplayPlayer,
  type ReplayPlayerProps,
  replayRecordingStartMs,
  replaySeekOffsetMs,
} from "./ReplayPlayer";

const hoisted = vi.hoisted(() => ({
  instances: [] as Array<{ goto: ReturnType<typeof vi.fn> }>,
}));

vi.mock("rrweb-player", () => ({
  default: class MockReplayPlayer {
    goto = vi.fn();
    $destroy = vi.fn();
    constructor() {
      hoisted.instances.push(this);
    }
  },
}));
vi.mock("rrweb-player/dist/style.css", () => ({}));

function props(): ReplayPlayerProps {
  return {
    state: {
      status: "ready",
      events: [
        { type: 4, timestamp: 1_000, data: { href: "http://shop.example/cart?token=secret" } },
        { type: 3, timestamp: 2_000, data: { source: 2, type: 2 } },
      ],
      missingChunks: 0,
      totalChunks: 1,
    },
    playerLoadingLabel: "Loading replay…",
    playerEmptyLabel: "Empty",
    playerMissingLabel: "Missing",
    playerUnavailableLabel: "Unavailable",
    playerErrorLabel: "Error",
    playerImportFailedLabel: "Import failed",
    playerFailedLabel: "Failed",
    playerRetryLabel: "Try again",
    playerPartialLabel: "Partial",
    playerEventCountLabel: "rrweb events",
    playerEmptyDetailTemplate: "0 {eventCount} across {chunks} chunk(s).",
    playerMissingDetailTemplate: "{missing} of {total} missing.",
    playerPartialCountTemplate: "{missing} of {total} missing.",
    playerEventCountTemplate: "{count} {eventCount}.",
    timelineTitle: "Timeline",
    timelineHint: "Jump to an interaction in the recording.",
    timelineNavigationLabel: "Navigation",
    timelineClickLabel: "Click",
    timelineInputLabel: "Input",
    timelineCustomLabel: "Event",
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.instances = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("ReplayPlayer timeline", () => {
  it("seeks the rrweb player when a marker is selected", async () => {
    await act(async () => {
      root.render(<ReplayPlayer {...props()} />);
    });
    await vi.waitFor(() => expect(hoisted.instances).toHaveLength(1));

    const clickMarker = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Click"),
    );
    if (!clickMarker) throw new Error("timeline click marker not found");
    await act(async () => {
      clickMarker.click();
    });

    expect(hoisted.instances[0]?.goto).toHaveBeenCalledWith(1_000, true);
  });
});

describe("ReplayPlayer seek to an absolute timestamp (rrweb goto)", () => {
  it("seeks to the offset from the recording start when the player mounts", async () => {
    await act(async () => {
      root.render(<ReplayPlayer {...props()} seekToTimestampMs={2_500} />);
    });
    await vi.waitFor(() => expect(hoisted.instances).toHaveLength(1));
    await vi.waitFor(() => expect(hoisted.instances[0]?.goto).toHaveBeenCalledWith(1_500, true));
  });

  it("re-seeks when the selected timeline moment changes", async () => {
    const base = props();
    await act(async () => {
      root.render(<ReplayPlayer {...base} seekToTimestampMs={2_500} />);
    });
    await vi.waitFor(() => expect(hoisted.instances).toHaveLength(1));
    await act(async () => {
      root.render(<ReplayPlayer {...base} seekToTimestampMs={3_500} />);
    });
    await vi.waitFor(() => expect(hoisted.instances[0]?.goto).toHaveBeenCalledWith(2_500, true));
  });

  it("computes the offset from the first stored event and clamps before the start", () => {
    const events = [
      { type: 4, timestamp: 1_000 },
      { type: 3, timestamp: 2_000 },
    ];
    expect(replayRecordingStartMs(events)).toBe(1_000);
    expect(replayRecordingStartMs([{ type: 4 }])).toBeNull();
    expect(replaySeekOffsetMs(events, 2_500)).toBe(1_500);
    expect(replaySeekOffsetMs(events, 500)).toBe(0);
    expect(replaySeekOffsetMs([{ type: 4 }], 2_500)).toBeNull();
  });
});
