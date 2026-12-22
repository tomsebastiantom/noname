import { describe, expect, it } from "vitest";
import {
  assertReplayStorageKey,
  parseReplayIngestBody,
  replayStorageKeyPrefix,
} from "./replay-ingest";

/**
 * The replay blob key is a domain invariant (tenant isolation on the storage key), not an HTTP
 * rule. It lives in `replay-ingest` so both the writer and the read guard share one layout.
 */
describe("assertReplayStorageKey", () => {
  it("accepts org-prefixed json keys", () => {
    expect(assertReplayStorageKey("org-1", "replays/org-1/s1/chunk.json")).toBe(true);
    expect(assertReplayStorageKey("org-1", "replays/org-1/s1/chunk.json.gz")).toBe(true);
  });

  it("rejects cross-org keys, traversal and other extensions", () => {
    expect(assertReplayStorageKey("org-1", "replays/org-2/s1/chunk.json")).toBe(false);
    expect(assertReplayStorageKey("org-1", "replays/org-1/../secret.json")).toBe(false);
    expect(assertReplayStorageKey("org-1", "replays/org-1/s1/chunk.txt")).toBe(false);
  });

  it("builds the same prefix the writer uses", () => {
    expect(replayStorageKeyPrefix("org-1")).toBe("replays/org-1/");
    expect(`${replayStorageKeyPrefix("org-1")}s1/chunk.json`).toBe("replays/org-1/s1/chunk.json");
    expect(assertReplayStorageKey("org-1", `${replayStorageKeyPrefix("org-1")}s1/chunk.json`)).toBe(
      true,
    );
  });
});

describe("parseReplayIngestBody", () => {
  it("throws when events is not an array instead of treating the body as a valid chunk", () => {
    expect(() =>
      parseReplayIngestBody(
        Buffer.from(JSON.stringify({ sessionId: "s1", events: "not-an-array" }), "utf8"),
        "application/json",
      ),
    ).toThrow();
  });

  it("throws when sessionId is not a string", () => {
    expect(() =>
      parseReplayIngestBody(
        Buffer.from(JSON.stringify({ sessionId: 42, events: [{ type: 1 }] }), "utf8"),
        "application/json",
      ),
    ).toThrow();
  });
});
