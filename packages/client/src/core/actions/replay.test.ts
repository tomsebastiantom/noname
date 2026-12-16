import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const mocks = vi.hoisted(() => ({
  fetchReplaySessions: vi.fn(),
}));

vi.mock("../../data/session-replay", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../data/session-replay")>();
  return { ...actual, fetchReplaySessions: mocks.fetchReplaySessions };
});

import { replayActions, resetReplayPagerForTests } from "./replay";

function row(sessionId: string) {
  return { sessionId, chunkCount: 1 };
}

function page(items: ReturnType<typeof row>[], nextCursor: string | null) {
  return {
    items,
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
  resetReplayPagerForTests();
  mocks.fetchReplaySessions.mockReset();
});

describe("replay list pagination through the shared CursorPager", () => {
  it("loads the first page without a cursor, then Next with the server nextCursor", async () => {
    mocks.fetchReplaySessions
      .mockResolvedValueOnce(page([row("s1")], "cursor-2"))
      .mockResolvedValueOnce(page([row("s2")], "cursor-3"));
    const writes = new Map<string, unknown>();
    const setState = (path: string, value: unknown) => writes.set(path, value);

    await replayActions.listReplaySessions({ q: "ada" }, setState);

    expect(mocks.fetchReplaySessions).toHaveBeenCalledWith(
      { q: "ada" },
      { signal: expect.anything() },
    );
    expect(writes.get(ADMIN_STATE.replay.sessions)).toEqual([row("s1")]);
    expect(writes.get(ADMIN_STATE.replay.nextCursor)).toBe("cursor-2");
    expect(writes.get(ADMIN_STATE.replay.pageCursors)).toEqual([null]);
    expect(writes.get(ADMIN_STATE.replay.filters)).toEqual({ q: "ada" });

    await replayActions.nextReplayPage({}, setState, {});

    expect(mocks.fetchReplaySessions).toHaveBeenLastCalledWith(
      { q: "ada", cursor: "cursor-2" },
      { signal: expect.anything() },
    );
    expect(writes.get(ADMIN_STATE.replay.sessions)).toEqual([row("s2")]);
    expect(writes.get(ADMIN_STATE.replay.pageCursors)).toEqual([null, "cursor-2"]);
    expect(writes.get(ADMIN_STATE.replay.nextCursor)).toBe("cursor-3");
    expect(writes.get(ADMIN_STATE.replay.storage)).toEqual({
      configured: true,
      endpoint: "http://127.0.0.1:30900",
    });
  });

  it("returns to the previous page's cursor through the shared history stack", async () => {
    mocks.fetchReplaySessions
      .mockResolvedValueOnce(page([row("s1")], "cursor-2"))
      .mockResolvedValueOnce(page([row("s2")], "cursor-3"))
      .mockResolvedValueOnce(page([row("s3")], "cursor-4"))
      .mockResolvedValueOnce(page([row("s2")], "cursor-3"));
    const writes = new Map<string, unknown>();
    const setState = (path: string, value: unknown) => writes.set(path, value);

    await replayActions.listReplaySessions({ q: "ada" }, setState);
    await replayActions.nextReplayPage({}, setState, {});
    await replayActions.nextReplayPage({}, setState, {});
    await replayActions.previousReplayPage({}, setState, {});

    expect(mocks.fetchReplaySessions).toHaveBeenLastCalledWith(
      { q: "ada", cursor: "cursor-2" },
      { signal: expect.anything() },
    );
    expect(writes.get(ADMIN_STATE.replay.sessions)).toEqual([row("s2")]);
    expect(writes.get(ADMIN_STATE.replay.pageCursors)).toEqual([null, "cursor-2"]);
    expect(writes.get(ADMIN_STATE.replay.nextCursor)).toBe("cursor-3");
  });

  it("resets to page one for a new filter instead of keeping stale rows or a cursor", async () => {
    mocks.fetchReplaySessions
      .mockResolvedValueOnce(page([row("s1")], "cursor-2"))
      .mockResolvedValueOnce(page([row("s3")], null));
    const writes = new Map<string, unknown>();
    const setState = (path: string, value: unknown) => writes.set(path, value);

    await replayActions.listReplaySessions({ q: "ada" }, setState);
    await replayActions.listReplaySessions({ q: "grace" }, setState);

    expect(mocks.fetchReplaySessions).toHaveBeenLastCalledWith(
      { q: "grace" },
      { signal: expect.anything() },
    );
    expect(writes.get(ADMIN_STATE.replay.sessions)).toEqual([row("s3")]);
    expect(writes.get(ADMIN_STATE.replay.pageCursors)).toEqual([null]);
    expect(writes.get(ADMIN_STATE.replay.nextCursor)).toBeNull();
    expect(writes.get(ADMIN_STATE.replay.filters)).toEqual({ q: "grace" });
  });

  it("ignores a stale first-page response after the filter changed", async () => {
    let resolveFirst: ((value: unknown) => void) | undefined;
    const first = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    mocks.fetchReplaySessions
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce(page([row("new")], null));
    const writes = new Map<string, unknown>();
    const setState = (path: string, value: unknown) => writes.set(path, value);

    const oldLoad = replayActions.listReplaySessions({ q: "old" }, setState);
    await replayActions.listReplaySessions({ q: "new" }, setState);
    resolveFirst?.(page([row("old")], "cursor-old"));
    await oldLoad;

    expect(writes.get(ADMIN_STATE.replay.sessions)).toEqual([row("new")]);
    expect(writes.get(ADMIN_STATE.replay.nextCursor)).toBeNull();
    expect(writes.get(ADMIN_STATE.replay.filters)).toEqual({ q: "new" });
  });

  it("keeps the current page when Next fails and shows the error", async () => {
    mocks.fetchReplaySessions
      .mockResolvedValueOnce(page([row("s1")], "cursor-2"))
      .mockRejectedValueOnce(new Error("network down"));
    const writes = new Map<string, unknown>();
    const setState = (path: string, value: unknown) => writes.set(path, value);

    await replayActions.listReplaySessions({}, setState);
    await replayActions.nextReplayPage({}, setState, {});

    expect(writes.get(ADMIN_STATE.replay.sessions)).toEqual([row("s1")]);
    expect(writes.get(ADMIN_STATE.replay.error)).toBe("network down");
  });

  it("keeps the current page and history when a same-filter refresh fails", async () => {
    mocks.fetchReplaySessions
      .mockResolvedValueOnce(page([row("s1")], "cursor-2"))
      .mockResolvedValueOnce(page([row("s2")], "cursor-3"))
      .mockRejectedValueOnce(new Error("refresh down"));
    const writes = new Map<string, unknown>();
    const setState = (path: string, value: unknown) => writes.set(path, value);

    await replayActions.listReplaySessions({ q: "ada" }, setState);
    await replayActions.nextReplayPage({}, setState, {});
    await replayActions.listReplaySessions({ q: "ada" }, setState);

    expect(writes.get(ADMIN_STATE.replay.sessions)).toEqual([row("s2")]);
    expect(writes.get(ADMIN_STATE.replay.nextCursor)).toBe("cursor-3");
    expect(writes.get(ADMIN_STATE.replay.pageCursors)).toEqual([null, "cursor-2"]);
    expect(writes.get(ADMIN_STATE.replay.error)).toBe("refresh down");
  });
});
