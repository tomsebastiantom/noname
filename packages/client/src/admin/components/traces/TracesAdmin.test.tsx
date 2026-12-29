// @vitest-environment happy-dom
import { adminTracesSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { TracesAdmin } from "./TracesAdmin";

const TRACE_ID = "0123456789abcdef0123456789abcdef";
const OTHER_TRACE_ID = "fedcba9876543210fedcba9876543210";

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  execute: vi.fn(
    async (_binding: { action?: string; params?: Record<string, unknown> }) => undefined,
  ),
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({ execute: hoisted.execute }),
  useStateValue: (path: string) => hoisted.state[path],
}));

const LABELS = (() => {
  const panel = Object.values(adminTracesSpec.elements ?? {}).find(
    (element) => element.type === "TracesAdmin",
  );
  return (panel?.props ?? {}) as unknown as Parameters<typeof TracesAdmin>[0]["props"];
})();

let container: HTMLDivElement;
let root: Root;

function baseState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    [ADMIN_STATE.traces.traces]: [
      {
        traceId: TRACE_ID,
        rootOperation: "GET /checkout",
        serviceName: "api",
        startTime: "2026-12-20T12:00:00.000Z",
        durationMs: 42,
        spanCount: 2,
        hasError: false,
      },
    ],
    [ADMIN_STATE.traces.loading]: false,
    [ADMIN_STATE.traces.error]: null,
    [ADMIN_STATE.traces.selectedTraceId]: null,
    [ADMIN_STATE.traces.detailSpans]: [],
    [ADMIN_STATE.traces.detailLoading]: false,
    [ADMIN_STATE.traces.detailError]: null,
    ...overrides,
  };
}

async function render(): Promise<void> {
  await act(async () => {
    root.render(<TracesAdmin props={LABELS} emit={() => undefined} />);
  });
}

describe("TracesAdmin URL deep links", () => {
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.history.replaceState(null, "", "/admin/settings/traces");
    hoisted.state = baseState();
    hoisted.execute.mockClear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("loads a valid trace id from the URL and ignores a malformed one", async () => {
    window.history.replaceState(null, "", `/admin/settings/traces?traceId=${TRACE_ID}`);
    await render();
    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "loadTraceDetail",
      params: { traceId: TRACE_ID },
    });

    hoisted.execute.mockClear();
    act(() => root.unmount());
    window.history.replaceState(null, "", "/admin/settings/traces?traceId=not-a-trace");
    root = createRoot(container);
    await render();
    expect(hoisted.execute).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "loadTraceDetail" }),
    );
  });

  it("writes the selected trace to the URL, loads it once, and hides the detail when the URL clears it", async () => {
    await render();
    expect(container.querySelector("tr[tabindex='0']")).not.toBeNull();

    await act(async () => {
      container.querySelector<HTMLElement>("tr[tabindex='0']")?.click();
    });
    expect(window.location.search).toBe(`?traceId=${TRACE_ID}`);
    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "loadTraceDetail",
      params: { traceId: TRACE_ID },
    });
    expect(hoisted.execute).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain(LABELS.detailTitle);

    await act(async () => {
      window.history.replaceState(null, "", "/admin/settings/traces");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(window.location.search).toBe("");
    expect(container.textContent).not.toContain(LABELS.detailTitle);
  });

  it("keeps the deep-linked detail hidden until the detail action marks that trace selected", async () => {
    window.history.replaceState(null, "", `/admin/settings/traces?traceId=${TRACE_ID}`);
    hoisted.state = baseState({ [ADMIN_STATE.traces.selectedTraceId]: OTHER_TRACE_ID });
    await render();
    expect(container.textContent).toContain(LABELS.detailTitle);
    expect(container.textContent).toContain(LABELS.detailLoadingLabel);

    await act(async () => {
      hoisted.state = baseState({
        [ADMIN_STATE.traces.selectedTraceId]: TRACE_ID,
        [ADMIN_STATE.traces.detailSpans]: [
          {
            spanId: "span-1",
            parentSpanId: null,
            operationName: "db.query",
            serviceName: "db",
            startTime: "2026-12-20T12:00:00.000Z",
            durationMs: 5,
            depth: 0,
            tags: { db: "postgres" },
          },
        ],
      });
      root.render(<TracesAdmin props={LABELS} emit={() => undefined} />);
    });
    expect(container.textContent).not.toContain(LABELS.detailLoadingLabel);
    expect(container.textContent).toContain("db.query");
  });

  it("does not reload the deep-linked detail when the selection state changes", async () => {
    window.history.replaceState(null, "", `/admin/settings/traces?traceId=${TRACE_ID}`);
    await render();
    expect(hoisted.execute).toHaveBeenCalledTimes(1);

    await act(async () => {
      hoisted.state = baseState({ [ADMIN_STATE.traces.selectedTraceId]: TRACE_ID });
      root.render(<TracesAdmin props={LABELS} emit={() => undefined} />);
    });
    await act(async () => {
      hoisted.state = baseState({ [ADMIN_STATE.traces.selectedTraceId]: null });
      root.render(<TracesAdmin props={LABELS} emit={() => undefined} />);
    });

    const detailCalls = hoisted.execute.mock.calls.filter(
      ([binding]) => (binding as { action?: string } | undefined)?.action === "loadTraceDetail",
    );
    expect(detailCalls).toHaveLength(1);
  });
});
