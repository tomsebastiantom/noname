import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const hoisted = vi.hoisted(() => ({
  fetchTraces: vi.fn(),
  fetchTraceDetail: vi.fn(),
}));

vi.mock("../../data/traces", () => ({
  fetchTraces: hoisted.fetchTraces,
  fetchTraceDetail: hoisted.fetchTraceDetail,
}));

import { tracesActions } from "./traces";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function collectState(initial: Record<string, unknown> = {}) {
  const state: Record<string, unknown> = { ...initial };
  return {
    state,
    setState: (path: string, value: unknown) => {
      state[path] = value;
    },
  };
}

describe("traces actions", () => {
  beforeEach(() => {
    hoisted.fetchTraces.mockReset();
    hoisted.fetchTraceDetail.mockReset();
  });

  it("keeps the open trace detail when the list refreshes", async () => {
    hoisted.fetchTraces.mockResolvedValue([]);
    const { state, setState } = collectState({
      [ADMIN_STATE.traces.selectedTraceId]: "trace-open",
      [ADMIN_STATE.traces.detailSpans]: [{ spanId: "span-1" }],
    });

    await tracesActions.loadTracesAdmin({}, setState);

    expect(state[ADMIN_STATE.traces.selectedTraceId]).toBe("trace-open");
    expect(state[ADMIN_STATE.traces.detailSpans]).toEqual([{ spanId: "span-1" }]);
  });

  it("ignores a stale detail response after a newer trace was selected", async () => {
    const first = deferred<{ spans: unknown[] }>();
    const second = deferred<{ spans: unknown[] }>();
    hoisted.fetchTraceDetail.mockImplementation((traceId: string) =>
      traceId === "trace-a" ? first.promise : second.promise,
    );
    const { state, setState } = collectState();

    const firstRun = tracesActions.loadTraceDetail({ traceId: "trace-a" }, setState);
    const secondRun = tracesActions.loadTraceDetail({ traceId: "trace-b" }, setState);

    second.resolve({ spans: [{ spanId: "b-span" }] });
    await secondRun;
    first.resolve({ spans: [{ spanId: "a-span" }] });
    await firstRun;

    expect(state[ADMIN_STATE.traces.selectedTraceId]).toBe("trace-b");
    expect(state[ADMIN_STATE.traces.detailSpans]).toEqual([{ spanId: "b-span" }]);
    expect(state[ADMIN_STATE.traces.detailLoading]).toBe(false);
    expect(state[ADMIN_STATE.traces.detailError]).toBeNull();
  });
});
