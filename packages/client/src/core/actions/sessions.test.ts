import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const hoisted = vi.hoisted(() => ({
  fetchSessions: vi.fn(),
  fetchSession: vi.fn(),
  fetchSessionTimeline: vi.fn(),
  fetchSessionErrors: vi.fn(),
  fetchSessionRequests: vi.fn(),
  fetchReplaySessionPlayback: vi.fn(),
  fetchReplayRetention: vi.fn(),
  saveReplayRetention: vi.fn(),
  applyReplayRetention: vi.fn(),
}));

vi.mock("../../data/sessions", () => ({
  fetchSessions: hoisted.fetchSessions,
  fetchSession: hoisted.fetchSession,
  fetchSessionTimeline: hoisted.fetchSessionTimeline,
  fetchSessionErrors: hoisted.fetchSessionErrors,
  fetchSessionRequests: hoisted.fetchSessionRequests,
}));
vi.mock("../../data/session-replay", () => ({
  fetchReplaySessionPlayback: hoisted.fetchReplaySessionPlayback,
  fetchReplayRetention: hoisted.fetchReplayRetention,
  saveReplayRetention: hoisted.saveReplayRetention,
  applyReplayRetention: hoisted.applyReplayRetention,
}));

import { SESSION_ERROR_CODES, resetSessionsActionsForTests, sessionsActions } from "./sessions";

const STATE = ADMIN_STATE.sessions;
const SESSION = "11111111-1111-4111-8111-111111111111";
const FROM = "2026-12-01T00:00:00.000Z";
const TO = "2026-12-02T00:00:00.000Z";

const SUMMARY = {
  sessionId: SESSION,
  userId: "user-1",
  userEmail: "jane@example.com",
  userDisplayName: "Jane Doe",
  firstTimestamp: FROM,
  lastTimestamp: TO,
  durationMs: 1000,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function harness() {
  const state: Record<string, unknown> = {};
  return {
    state,
    setState: (path: string, value: unknown) => {
      state[path] = value;
    },
  };
}

beforeEach(() => {
  resetSessionsActionsForTests();
  for (const mock of Object.values(hoisted)) mock.mockReset();
});

describe("sessions actions", () => {
  it("loads a cursor page with the concrete window and search, and records both cursors", async () => {
    hoisted.fetchSessions.mockResolvedValueOnce({
      items: [SUMMARY],
      nextCursor: "n2",
      previousCursor: "p1",
    });
    const { state, setState } = harness();
    await sessionsActions.loadSessionsAdmin(
      { from: FROM, to: TO, q: "jane", cursor: "c1" },
      setState,
    );
    expect(hoisted.fetchSessions).toHaveBeenCalledWith(
      { from: FROM, to: TO, q: "jane" },
      { cursor: "c1" },
    );
    expect(state[STATE.items]).toEqual([SUMMARY]);
    expect(state[STATE.nextCursor]).toBe("n2");
    expect(state[STATE.previousCursor]).toBe("p1");
    expect(state[STATE.loading]).toBe(false);
    expect(state[STATE.error]).toBeNull();
  });

  it("clears the previous page on a first-page reload and records a stable failure code", async () => {
    hoisted.fetchSessions.mockRejectedValueOnce(new Error("down"));
    const { state, setState } = harness();
    state[STATE.items] = [SUMMARY];
    state[STATE.error] = "old";
    await sessionsActions.loadSessionsAdmin({ from: FROM, to: TO }, setState);
    expect(state[STATE.items]).toEqual([]);
    expect(state[STATE.error]).toBe(SESSION_ERROR_CODES.list);
    expect(state[STATE.loading]).toBe(false);
  });

  it("ignores a stale list response when a newer request lands first", async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    hoisted.fetchSessions.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { state, setState } = harness();
    const oldRun = sessionsActions.loadSessionsAdmin({ from: FROM, to: TO, q: "old" }, setState);
    const newRun = sessionsActions.loadSessionsAdmin({ from: FROM, to: TO, q: "new" }, setState);
    second.resolve({ items: [SUMMARY], nextCursor: null, previousCursor: null });
    await newRun;
    first.resolve({ items: [], nextCursor: "stale", previousCursor: null });
    await oldRun;
    expect(state[STATE.items]).toEqual([SUMMARY]);
    expect(state[STATE.nextCursor]).toBeNull();
  });

  it("loads detail, maps a missing session to the not-found code, and clears on deselect", async () => {
    const detail = {
      session: SUMMARY,
      window: { from: FROM, to: TO },
      sections: { timeline: true, errors: true, requests: false, replay: false },
    };
    hoisted.fetchSession.mockResolvedValueOnce(detail);
    const { state, setState } = harness();
    await sessionsActions.loadSessionDetail({ sessionId: SESSION, from: FROM, to: TO }, setState);
    expect(state[STATE.detail]).toEqual(detail);
    expect(state[STATE.selectedSessionId]).toBe(SESSION);
    expect(state[STATE.detailLoading]).toBe(false);

    hoisted.fetchSession.mockResolvedValueOnce(null);
    await sessionsActions.loadSessionDetail({ sessionId: SESSION, from: FROM, to: TO }, setState);
    expect(state[STATE.detailError]).toBe(SESSION_ERROR_CODES.notFound);

    await sessionsActions.loadSessionDetail({}, setState);
    expect(state[STATE.selectedSessionId]).toBeNull();
    expect(state[STATE.detail]).toBeNull();
  });

  it("loads timeline, errors and session requests pages with their cursors", async () => {
    hoisted.fetchSessionTimeline.mockResolvedValueOnce({
      items: [],
      nextCursor: "next",
      previousCursor: "prev",
    });
    hoisted.fetchSessionErrors.mockResolvedValueOnce({
      items: [],
      nextCursor: "enext",
      previousCursor: null,
    });
    hoisted.fetchSessionRequests.mockResolvedValueOnce({
      items: [],
      nextCursor: null,
      previousCursor: "rprev",
    });
    const { state, setState } = harness();
    await sessionsActions.loadSessionTimeline(
      { sessionId: SESSION, from: FROM, to: TO, cursor: "tc" },
      setState,
    );
    await sessionsActions.loadSessionErrors(
      { sessionId: SESSION, from: FROM, to: TO, cursor: "ec" },
      setState,
    );
    await sessionsActions.loadSessionRequests(
      {
        sessionId: SESSION,
        from: FROM,
        to: TO,
        cursor: "rc",
        outcome: "error",
        route: "/api/checkout",
        minDurationMs: 10,
        maxDurationMs: 5000,
        traceId: "a".repeat(32),
      },
      setState,
    );
    expect(hoisted.fetchSessionTimeline).toHaveBeenCalledWith(
      SESSION,
      { from: FROM, to: TO },
      { cursor: "tc" },
    );
    expect(state[STATE.timelineNextCursor]).toBe("next");
    expect(state[STATE.timelinePreviousCursor]).toBe("prev");
    expect(hoisted.fetchSessionErrors).toHaveBeenCalledWith(
      SESSION,
      { from: FROM, to: TO },
      { cursor: "ec" },
    );
    expect(state[STATE.errorsNextCursor]).toBe("enext");
    expect(hoisted.fetchSessionRequests).toHaveBeenCalledWith(
      SESSION,
      {
        from: FROM,
        to: TO,
        outcome: "error",
        route: "/api/checkout",
        minDurationMs: 10,
        maxDurationMs: 5000,
        traceId: "a".repeat(32),
      },
      { cursor: "rc" },
    );
    expect(state[STATE.requestsPreviousCursor]).toBe("rprev");
  });

  it("loads replay playback for the chosen chunks, maps failure, and clears state", async () => {
    hoisted.fetchReplaySessionPlayback.mockResolvedValueOnce({
      status: "ready",
      events: [{ type: 4, timestamp: 1000 }],
      missingChunks: 0,
      totalChunks: 1,
    });
    const { state, setState } = harness();
    await sessionsActions.playSessionReplay(
      { sessionId: SESSION, storageKeys: ["replays/org/s/chunk.json"] },
      setState,
    );
    expect(hoisted.fetchReplaySessionPlayback).toHaveBeenCalledWith(["replays/org/s/chunk.json"]);
    expect(state[STATE.playback]).toMatchObject({ status: "ready", totalChunks: 1 });

    hoisted.fetchReplaySessionPlayback.mockRejectedValueOnce(new Error("down"));
    await sessionsActions.playSessionReplay({ sessionId: SESSION, storageKeys: [] }, setState);
    expect(state[STATE.playback]).toEqual({
      status: "error",
      message: SESSION_ERROR_CODES.playback,
    });
    await sessionsActions.clearSessionReplay({}, setState);
    expect(state[STATE.playback]).toBeNull();
  });

  it("gates retention reads on the replay permission and saves/applies through the replay endpoints", async () => {
    const { state, setState } = harness();
    await sessionsActions.loadSessionReplayRetention({ enabled: false }, setState);
    expect(hoisted.fetchReplayRetention).not.toHaveBeenCalled();

    const usage = {
      policy: {
        retentionDays: 30,
        maxBytes: 1024 ** 3,
        source: "default",
        state: "ok",
        updatedAt: null,
      },
      usage: {
        sessions: 0,
        chunks: 0,
        bytes: 0,
        unknownSizeChunks: 0,
        expiredSessions: 0,
        overCap: false,
        oldestTimestamp: null,
      },
      storage: { configured: true, endpoint: "http://127.0.0.1:30900" },
    };
    hoisted.fetchReplayRetention.mockResolvedValueOnce(usage);
    await sessionsActions.loadSessionReplayRetention({ enabled: true }, setState);
    expect(state[STATE.retention]).toEqual(usage);

    hoisted.saveReplayRetention.mockResolvedValueOnce({
      ...usage,
      policy: { ...usage.policy, retentionDays: 60, source: "tenant" },
    });
    await sessionsActions.saveSessionReplayRetention({ retentionDays: 60 }, setState);
    expect(hoisted.saveReplayRetention).toHaveBeenCalledWith({ retentionDays: 60 });
    expect(state[STATE.retentionSaved]).toBe(true);

    const applied = {
      retentionDays: 60,
      maxBytes: 1024 ** 3,
      expiredChunks: 1,
      expiredSessions: 1,
      evictedSessions: 0,
      removedBlobs: 1,
      failedBlobs: 0,
      removedRows: 1,
      removedBytes: 10,
      orphanedSessions: 0,
      orphanedRows: 0,
      overCap: false,
      skipped: null,
    };
    hoisted.applyReplayRetention.mockResolvedValueOnce(applied);
    hoisted.fetchReplayRetention.mockResolvedValueOnce(usage);
    await sessionsActions.applySessionReplayRetention({}, setState);
    expect(state[STATE.retentionApplied]).toEqual(applied);

    hoisted.saveReplayRetention.mockRejectedValueOnce(new Error("nope"));
    await sessionsActions.saveSessionReplayRetention({ retentionDays: 1 }, setState);
    expect(state[STATE.retentionError]).toBe(SESSION_ERROR_CODES.retention);
  });
});
