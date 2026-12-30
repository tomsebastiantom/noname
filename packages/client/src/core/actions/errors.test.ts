import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const hoisted = vi.hoisted(() => ({
  fetchErrorIssues: vi.fn(),
  fetchErrorIssue: vi.fn(),
  updateErrorIssueStatus: vi.fn(),
}));

vi.mock("../../data/errors", () => ({
  fetchErrorIssues: hoisted.fetchErrorIssues,
  fetchErrorIssue: hoisted.fetchErrorIssue,
  updateErrorIssueStatus: hoisted.updateErrorIssueStatus,
}));

import { resetErrorsPagerForTests, errorsActions } from "./errors";

const STATE = ADMIN_STATE.errors;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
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

const ISSUE = {
  issueId: "a".repeat(64),
  type: "unhandled",
  title: "Payment failed",
  route: "/checkout",
  status: "open",
  snoozedUntil: null,
  service: "web",
  firstSeen: "2026-12-01T10:00:00.000Z",
  lastSeen: "2026-12-01T11:00:00.000Z",
  firstRelease: "r1",
  lastRelease: "r2",
  occurrenceCount: 3,
  sessionCount: 2,
};

beforeEach(() => {
  resetErrorsPagerForTests();
  hoisted.fetchErrorIssues.mockReset();
  hoisted.fetchErrorIssue.mockReset();
  hoisted.updateErrorIssueStatus.mockReset();
});

describe("errors pagination and detail loading", () => {
  it("loads a filtered first page and advances with the returned cursor", async () => {
    hoisted.fetchErrorIssues
      .mockResolvedValueOnce({ items: [ISSUE], nextCursor: "cursor-2" })
      .mockResolvedValueOnce({ items: [{ ...ISSUE, issueId: "b".repeat(64) }], nextCursor: null });
    const { state, setState } = harness();

    await errorsActions.loadErrorsAdmin(
      {
        q: "pay",
        from: "2026-12-01T00:00:00.000Z",
        status: "open",
        release: "r2",
        service: "api",
      },
      setState,
    );
    await errorsActions.nextErrorsPage({}, setState);

    expect(hoisted.fetchErrorIssues.mock.calls[0]?.[0]).toMatchObject({
      q: "pay",
      status: "open",
      release: "r2",
      service: "api",
    });
    expect(hoisted.fetchErrorIssues.mock.calls[1]?.[1]).toMatchObject({ cursor: "cursor-2" });
    expect(state[STATE.issues]).toEqual([{ ...ISSUE, issueId: "b".repeat(64) }]);
    expect(state[STATE.nextCursor]).toBeNull();
    expect(state[STATE.pageCursors]).toEqual([null, "cursor-2"]);
    expect(state[STATE.error]).toBeNull();
  });

  it("keeps the current page and history when Next fails", async () => {
    hoisted.fetchErrorIssues
      .mockResolvedValueOnce({ items: [ISSUE], nextCursor: "cursor-2" })
      .mockRejectedValueOnce(new Error("analytics down"));
    const { state, setState } = harness();

    await errorsActions.loadErrorsAdmin({}, setState);
    await errorsActions.nextErrorsPage({}, setState);

    expect(state[STATE.issues]).toEqual([ISSUE]);
    expect(state[STATE.nextCursor]).toBe("cursor-2");
    expect(state[STATE.pageCursors]).toEqual([null]);
    expect(state[STATE.error]).toBe("errors.loadFailed");
  });

  it("ignores a stale detail response after a newer issue is selected", async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    hoisted.fetchErrorIssue.mockImplementation((issueId: string) =>
      issueId === "a".repeat(64) ? first.promise : second.promise,
    );
    const { state, setState } = harness();

    const firstRun = errorsActions.loadErrorDetail({ issueId: "a".repeat(64) }, setState);
    const secondRun = errorsActions.loadErrorDetail({ issueId: "b".repeat(64) }, setState);

    second.resolve({ issue: { ...ISSUE, issueId: "b".repeat(64) }, occurrences: [] });
    await secondRun;
    first.resolve({ issue: ISSUE, occurrences: [] });
    await firstRun;

    expect(state[STATE.selectedIssueId]).toBe("b".repeat(64));
    expect((state[STATE.detail] as { issue: { issueId: string } }).issue.issueId).toBe(
      "b".repeat(64),
    );
    expect(state[STATE.detailLoading]).toBe(false);
    expect(state[STATE.detailError]).toBeNull();
  });

  it("does not fetch a detail when no issue is selected", async () => {
    const { setState } = harness();
    await errorsActions.loadErrorDetail({}, setState);
    expect(hoisted.fetchErrorIssue).not.toHaveBeenCalled();
  });

  it("resolves an issue, updates list/detail state, and reloads the current page", async () => {
    const resolved = { ...ISSUE, status: "resolved" as const };
    hoisted.fetchErrorIssues
      .mockResolvedValueOnce({ items: [ISSUE], nextCursor: null })
      .mockResolvedValueOnce({ items: [resolved], nextCursor: null });
    hoisted.updateErrorIssueStatus.mockResolvedValueOnce(resolved);
    const { state, setState } = harness();
    await errorsActions.loadErrorsAdmin({ q: "pay" }, setState);
    state[STATE.issues] = [ISSUE];
    state[STATE.detail] = { issue: ISSUE, occurrences: [] };

    await errorsActions.setErrorIssueStatus(
      {
        issueId: ISSUE.issueId,
        status: "resolved",
        from: "2026-12-01T00:00:00.000Z",
        to: "2026-12-02T00:00:00.000Z",
      },
      setState,
      state,
    );

    expect(hoisted.updateErrorIssueStatus).toHaveBeenCalledWith(
      ISSUE.issueId,
      { status: "resolved" },
      {
        from: "2026-12-01T00:00:00.000Z",
        to: "2026-12-02T00:00:00.000Z",
      },
    );
    expect((state[STATE.detail] as { issue: { status: string } }).issue.status).toBe("resolved");
    expect((state[STATE.issues] as Array<{ status: string }>)[0]?.status).toBe("resolved");
    expect(state[STATE.statusLoading]).toBe(false);
    expect(state[STATE.statusError]).toBeNull();
    expect(hoisted.fetchErrorIssues).toHaveBeenCalledTimes(2);
    expect(hoisted.fetchErrorIssues.mock.calls[1]?.[1]).not.toHaveProperty("cursor");
  });

  it("records a status failure without changing the selected issue", async () => {
    hoisted.updateErrorIssueStatus.mockRejectedValueOnce(new Error("denied"));
    const { state, setState } = harness();
    state[STATE.detail] = { issue: ISSUE, occurrences: [] };
    await errorsActions.setErrorIssueStatus(
      { issueId: ISSUE.issueId, status: "snoozed", snoozedUntil: "2026-12-02T12:00:00.000Z" },
      setState,
      state,
    );
    expect(state[STATE.statusError]).toBe("errors.statusFailed");
    expect((state[STATE.detail] as { issue: { status: string } }).issue.status).toBe("open");
  });
});
