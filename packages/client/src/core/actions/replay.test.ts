import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const mocks = vi.hoisted(() => ({
  fetchReplaySessions: vi.fn(),
}));

vi.mock("../../data/session-replay", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../data/session-replay")>();
  return { ...actual, fetchReplaySessions: mocks.fetchReplaySessions };
});

import { replayActions } from "./replay";

function row(sessionId: string) {
  return { sessionId, chunkCount: 1 };
}

function page(sessions: ReturnType<typeof row>[], nextCursor: string | null) {
  return {
    sessions,
    nextCursor,
    retention: {
      retentionDays: 30,
      maxBytes: 5 * 1024 ** 3,
      source: "default",
      state: "ok",
      updatedAt: null,
    },
    storage: { configured: true, endpoint: "http://127.0.0.1:30900" },
  };
}

beforeEach(() => {
  mocks.fetchReplaySessions.mockReset();
});

describe("replay list pagination", () => {
  it("loads the next keyset page and records its cursor in the page history", async () => {
    mocks.fetchReplaySessions.mockResolvedValue(page([row("s2")], "cursor-3"));
    const writes = new Map<string, unknown>();

    await replayActions.nextReplayPage({}, (path, value) => writes.set(path, value), {
      admin: {
        replay: {
          sessions: [row("s1")],
          filters: { q: "ada" },
          nextCursor: "cursor-2",
          pageCursors: [null],
        },
      },
    } as Record<string, unknown>);

    expect(mocks.fetchReplaySessions).toHaveBeenCalledWith({ q: "ada", cursor: "cursor-2" });
    expect(writes.get(ADMIN_STATE.replay.sessions)).toEqual([row("s2")]);
    expect(writes.get(ADMIN_STATE.replay.pageCursors)).toEqual([null, "cursor-2"]);
    expect(writes.get(ADMIN_STATE.replay.nextCursor)).toBe("cursor-3");
    expect(writes.get(ADMIN_STATE.replay.filters)).toEqual({ q: "ada" });
  });

  it("returns to the previous page's cursor through the history stack", async () => {
    mocks.fetchReplaySessions.mockResolvedValue(page([row("s1")], "cursor-2"));
    const writes = new Map<string, unknown>();

    await replayActions.previousReplayPage({}, (path, value) => writes.set(path, value), {
      admin: {
        replay: {
          sessions: [row("s3")],
          filters: { q: "ada" },
          nextCursor: "cursor-3",
          pageCursors: [null, "cursor-2", "cursor-3"],
        },
      },
    } as Record<string, unknown>);

    expect(mocks.fetchReplaySessions).toHaveBeenCalledWith({ q: "ada", cursor: "cursor-2" });
    expect(writes.get(ADMIN_STATE.replay.sessions)).toEqual([row("s1")]);
    expect(writes.get(ADMIN_STATE.replay.pageCursors)).toEqual([null, "cursor-2"]);
    expect(writes.get(ADMIN_STATE.replay.nextCursor)).toBe("cursor-2");
  });

  it("resets to page one for a new filter instead of keeping stale rows or a cursor", async () => {
    mocks.fetchReplaySessions.mockResolvedValue(page([row("s3")], null));
    const writes = new Map<string, unknown>();

    await replayActions.listReplaySessions({ q: "ada" }, (path, value) => writes.set(path, value));

    expect(mocks.fetchReplaySessions).toHaveBeenCalledWith({ q: "ada" });
    expect(writes.get(ADMIN_STATE.replay.sessions)).toEqual([row("s3")]);
    expect(writes.get(ADMIN_STATE.replay.pageCursors)).toEqual([null]);
    expect(writes.get(ADMIN_STATE.replay.nextCursor)).toBeNull();
    expect(writes.get(ADMIN_STATE.replay.filters)).toEqual({ q: "ada" });
  });
});
