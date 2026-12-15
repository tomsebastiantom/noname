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

beforeEach(() => {
  mocks.fetchReplaySessions.mockReset();
});

describe("replay list pagination", () => {
  it("appends a keyset page to the nested renderer state instead of replacing the list", async () => {
    mocks.fetchReplaySessions.mockResolvedValue({
      sessions: [row("s2")],
      nextCursor: "cursor-3",
      retention: {
        retentionDays: 30,
        maxBytes: 5 * 1024 ** 3,
        source: "default",
        state: "ok",
        updatedAt: null,
      },
      storage: { configured: true, endpoint: "http://127.0.0.1:30900" },
    });
    const writes = new Map<string, unknown>();
    const setState = (path: string, value: unknown) => writes.set(path, value);

    await replayActions.listReplaySessions({ cursor: "cursor-2", append: true }, setState, {
      admin: { replay: { sessions: [row("s1")] } },
    } as Record<string, unknown>);

    expect(mocks.fetchReplaySessions).toHaveBeenCalledWith({ cursor: "cursor-2" });
    expect(writes.get(ADMIN_STATE.replay.sessions)).toEqual([row("s1"), row("s2")]);
    expect(writes.get(ADMIN_STATE.replay.nextCursor)).toBe("cursor-3");
  });

  it("replaces the list for a new filter instead of keeping stale rows", async () => {
    mocks.fetchReplaySessions.mockResolvedValue({
      sessions: [row("s3")],
      nextCursor: null,
      retention: {
        retentionDays: 30,
        maxBytes: 5 * 1024 ** 3,
        source: "default",
        state: "ok",
        updatedAt: null,
      },
      storage: { configured: true, endpoint: "http://127.0.0.1:30900" },
    });
    const writes = new Map<string, unknown>();

    await replayActions.listReplaySessions({ q: "ada" }, (path, value) => writes.set(path, value), {
      admin: { replay: { sessions: [row("s1")] } },
    } as Record<string, unknown>);

    expect(writes.get(ADMIN_STATE.replay.sessions)).toEqual([row("s3")]);
    expect(writes.get(ADMIN_STATE.replay.nextCursor)).toBeNull();
    expect(writes.get(ADMIN_STATE.replay.filters)).toEqual({ q: "ada" });
  });
});
