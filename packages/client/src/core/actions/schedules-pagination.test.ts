import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const mocks = vi.hoisted(() => ({
  apiFetchDataParsed: vi.fn(),
  apiFetchVoid: vi.fn(),
}));

vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api")>();
  return {
    ...actual,
    apiFetchDataParsed: mocks.apiFetchDataParsed,
    apiFetchVoid: mocks.apiFetchVoid,
  };
});

import { resetSchedulePagerForTests, scheduleActions } from "./schedules";

const STATE = ADMIN_STATE.schedules;

function page(items: Array<{ id: string }>, nextCursor: string | null) {
  return { items, nextCursor, definitions: [] };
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
  resetSchedulePagerForTests();
  mocks.apiFetchDataParsed.mockReset();
  mocks.apiFetchVoid.mockReset();
});

describe("schedules pagination through the shared CursorPager", () => {
  it("keeps the schedule page, nextCursor and history when Next fails", async () => {
    mocks.apiFetchDataParsed
      .mockResolvedValueOnce(page([{ id: "s1" }], "cursor-2"))
      .mockRejectedValueOnce(new Error("schedules down"));
    const { state, setState } = harness();

    await scheduleActions.loadSchedules({}, setState);
    await scheduleActions.nextSchedulePage({}, setState);

    const list = state[STATE.list] as {
      items: unknown[];
      nextCursor: string | null;
      pageCursors: Array<string | null>;
    };
    expect(list.items).toEqual([{ id: "s1" }]);
    expect(list.nextCursor).toBe("cursor-2");
    expect(list.pageCursors).toEqual([null]);
    expect(state[STATE.listError]).toBeTruthy();
  });

  it("keeps the current page and history when a refresh fails", async () => {
    mocks.apiFetchDataParsed
      .mockResolvedValueOnce(page([{ id: "s1" }], "cursor-2"))
      .mockResolvedValueOnce(page([{ id: "s2" }], "cursor-3"))
      .mockRejectedValueOnce(new Error("refresh down"));
    const { state, setState } = harness();

    await scheduleActions.loadSchedules({}, setState);
    await scheduleActions.nextSchedulePage({}, setState);
    await scheduleActions.loadSchedules({}, setState);

    const list = state[STATE.list] as {
      items: unknown[];
      nextCursor: string | null;
      pageCursors: Array<string | null>;
    };
    expect(list.items).toEqual([{ id: "s2" }]);
    expect(list.nextCursor).toBe("cursor-3");
    expect(list.pageCursors).toEqual([null, "cursor-2"]);
    expect(state[STATE.listError]).toBeTruthy();
  });
});
