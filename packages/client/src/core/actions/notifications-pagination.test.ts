import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_INBOX_STATE } from "../login-state";

const mocks = vi.hoisted(() => ({
  loadCommsInbox: vi.fn(),
}));

vi.mock("../../auth/notifications-settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/notifications-settings")>();
  return { ...actual, loadCommsInbox: mocks.loadCommsInbox };
});

vi.mock("../../auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/session")>();
  return { ...actual, hasSessionHint: () => true };
});

import { notificationActions, resetAccountInboxPagerForTests } from "./notifications";

function page(items: Array<{ id: string }>, nextCursor: string | null) {
  return { items, nextCursor };
}

function deferred<T>() {
  let resolve: ((value: T) => void) | undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve: resolve as (value: T) => void };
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
  resetAccountInboxPagerForTests();
  mocks.loadCommsInbox.mockReset();
});

describe("account inbox pagination", () => {
  it("does not add history when Next fails and keeps the current page", async () => {
    mocks.loadCommsInbox
      .mockResolvedValueOnce(page([{ id: "i1" }], "cursor-2"))
      .mockRejectedValueOnce(new Error("inbox down"));
    const { state, setState } = harness();

    await notificationActions.loadAccountInbox({}, setState);
    await notificationActions.nextAccountInboxPage({}, setState);

    expect(state[ACCOUNT_INBOX_STATE.loaded]).toEqual(page([{ id: "i1" }], "cursor-2"));
    expect(state[ACCOUNT_INBOX_STATE.cursors]).toEqual([null]);
    expect(state[ACCOUNT_INBOX_STATE.error]).toBe("inbox down");
  });

  it("ignores a stale response after unreadOnly changes and resets to page one", async () => {
    const oldResponse = deferred<ReturnType<typeof page>>();
    mocks.loadCommsInbox.mockImplementation((query: { unreadOnly?: boolean }) =>
      query.unreadOnly ? oldResponse.promise : Promise.resolve(page([{ id: "all-1" }], null)),
    );
    const { state, setState } = harness();

    const stale = notificationActions.loadAccountInbox({ unreadOnly: true }, setState);
    await notificationActions.loadAccountInbox({ unreadOnly: false }, setState);
    oldResponse.resolve(page([{ id: "unread-1" }], "old-cursor"));
    await stale;

    expect(state[ACCOUNT_INBOX_STATE.loaded]).toEqual(page([{ id: "all-1" }], null));
    expect(state[ACCOUNT_INBOX_STATE.cursors]).toEqual([null]);
    expect(state[ACCOUNT_INBOX_STATE.error]).toBeNull();
  });

  it("keeps rows and history when a reload fails", async () => {
    mocks.loadCommsInbox
      .mockResolvedValueOnce(page([{ id: "i1" }], "cursor-2"))
      .mockRejectedValueOnce(new Error("reload failed"));
    const { state, setState } = harness();

    await notificationActions.loadAccountInbox({}, setState);
    await notificationActions.reloadAccountInbox({}, setState);

    expect(state[ACCOUNT_INBOX_STATE.loaded]).toEqual(page([{ id: "i1" }], "cursor-2"));
    expect(state[ACCOUNT_INBOX_STATE.cursors]).toEqual([null]);
    expect(state[ACCOUNT_INBOX_STATE.error]).toBe("reload failed");
  });
});
