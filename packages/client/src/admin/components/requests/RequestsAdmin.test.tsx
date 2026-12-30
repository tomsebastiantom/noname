// @vitest-environment happy-dom
import { adminRequestsSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { REQUEST_ERROR_CODES } from "../../../core/actions/requests";
import { RequestsAdmin } from "./RequestsAdmin";

const TRACE = "a".repeat(32);
const SESSION = "11111111-1111-4111-8111-111111111111";
const FROM = "2026-12-01T00:00:00.000Z";
const TO = "2026-12-02T00:00:00.000Z";

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  execute: vi.fn(
    async (_binding: { action?: string; params?: Record<string, unknown> }) => undefined,
  ),
  permissions: ["analytics:view", "session:replay", "traces:view"] as string[],
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({ execute: hoisted.execute }),
  useStateValue: (path: string) => hoisted.state[path],
}));

vi.mock("../../../auth/admin-access", () => ({
  useAdminSession: () => ({
    loading: false,
    session: { permissions: hoisted.permissions },
    retry: () => undefined,
  }),
  permissionAccessState: (
    _loading: boolean,
    session: { permissions?: string[] } | null,
    permission: string,
  ) => (session?.permissions?.includes(permission) ? "allowed" : "denied"),
}));

const SUMMARY = {
  traceId: TRACE,
  rootSpanId: "b".repeat(16),
  rootName: "POST /api/checkout",
  rootService: "noname-server",
  route: "/api/checkout",
  outcome: "error",
  status: "error",
  startTime: "2026-12-01T10:03:00.000Z",
  durationMs: 2400,
  spanCount: 2,
  sessionId: SESSION,
  userId: "user-1",
  requestId: "req-1",
};

const DETAIL = {
  summary: SUMMARY,
  spans: [
    {
      spanId: "b".repeat(16),
      parentSpanId: null,
      depth: 0,
      startOffsetMs: 0,
      durationMs: 2400,
      service: "noname-server",
      kind: "server",
      name: "POST /api/checkout",
      status: "error",
      outcome: "error",
      route: "/api/checkout",
      requestId: "req-1",
      sessionId: SESSION,
      attributes: { "db.operation": "INSERT" },
    },
    {
      spanId: "c".repeat(16),
      parentSpanId: "b".repeat(16),
      depth: 1,
      startOffsetMs: 1500,
      durationMs: 600,
      service: "noname-server",
      kind: "internal",
      name: "INSERT orders",
      status: "error",
      outcome: "error",
      route: null,
      requestId: null,
      sessionId: SESSION,
      attributes: { "db.sql.table": "orders", url: "https://leak.example/?token=secret" },
    },
  ],
  truncated: true,
  spanCount: 1005,
};

const LABELS = (() => {
  const panel = Object.values(adminRequestsSpec.elements ?? {}).find(
    (element) => element.type === "RequestsAdmin",
  );
  return (panel?.props ?? {}) as unknown as Parameters<typeof RequestsAdmin>[0]["props"];
})();

let container: HTMLDivElement;
let root: Root;

function baseState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    [ADMIN_STATE.requests.items]: [SUMMARY],
    [ADMIN_STATE.requests.loading]: false,
    [ADMIN_STATE.requests.error]: null,
    [ADMIN_STATE.requests.nextCursor]: "next-cursor",
    [ADMIN_STATE.requests.previousCursor]: "prev-cursor",
    [ADMIN_STATE.requests.detail]: null,
    [ADMIN_STATE.requests.detailLoading]: false,
    [ADMIN_STATE.requests.detailError]: null,
    [ADMIN_STATE.requests.selectedTraceId]: null,
    ...overrides,
  };
}

async function render(): Promise<void> {
  await act(async () => {
    root.render(<RequestsAdmin props={LABELS} emit={() => undefined} />);
  });
}

function findButton(label: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.trim().includes(label),
  );
}

function renderActions(action: string) {
  return hoisted.execute.mock.calls
    .map((call) => call[0])
    .filter((binding) => binding.action === action);
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.history.replaceState(null, "", `/admin/settings/requests?from=${FROM}&to=${TO}`);
  hoisted.state = baseState();
  hoisted.execute.mockClear();
  hoisted.permissions = ["analytics:view", "session:replay", "traces:view"];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("RequestsAdmin", () => {
  it("loads the URL filters/cursor and advances the cursor through the server cursors", async () => {
    window.history.replaceState(
      null,
      "",
      `/admin/settings/requests?from=${FROM}&to=${TO}&outcome=error&route=${encodeURIComponent("/api/checkout")}&minDurationMs=10&maxDurationMs=5000&traceId=${TRACE}&sessionId=${SESSION}&cursor=c1`,
    );
    await render();
    expect(renderActions("loadRequestsAdmin").at(-1)?.params).toMatchObject({
      from: FROM,
      to: TO,
      outcome: "error",
      route: "/api/checkout",
      minDurationMs: 10,
      maxDurationMs: 5000,
      traceId: TRACE,
      sessionId: SESSION,
      cursor: "c1",
    });
    expect(container.textContent).toContain("/api/checkout");
    expect(container.textContent).toContain("Error");

    const next = findButton("Next");
    await act(async () => {
      next?.click();
    });
    expect(new URLSearchParams(window.location.search).get("cursor")).toBe("next-cursor");
    const previous = findButton("Previous");
    await act(async () => {
      previous?.click();
    });
    expect(new URLSearchParams(window.location.search).get("cursor")).toBe("prev-cursor");
  });

  it("resets the cursor when filters are cleared or changed", async () => {
    window.history.replaceState(
      null,
      "",
      `/admin/settings/requests?from=${FROM}&to=${TO}&route=${encodeURIComponent("/api/checkout")}&cursor=c1`,
    );
    await render();
    const clear = findButton("Clear filters");
    expect(clear).toBeTruthy();
    await act(async () => {
      clear?.click();
    });
    const params = new URLSearchParams(window.location.search);
    expect(params.get("route")).toBeNull();
    expect(params.get("cursor")).toBeNull();
    expect(renderActions("loadRequestsAdmin").at(-1)?.params).not.toHaveProperty("route");
  });

  it("selects a trace in the URL and loads its detail", async () => {
    await render();
    const row = container.querySelector<HTMLElement>(`tr[aria-label="${TRACE}"]`);
    expect(row).toBeTruthy();
    await act(async () => {
      row?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(new URLSearchParams(window.location.search).get("trace")).toBe(TRACE);
    expect(renderActions("loadRequestTrace").at(-1)?.params).toMatchObject({
      traceId: TRACE,
      from: FROM,
      to: TO,
    });
  });

  it("restores trace detail from the URL and renders a readable waterfall with collapsed technical details and links", async () => {
    window.history.replaceState(
      null,
      "",
      `/admin/settings/requests?from=${FROM}&to=${TO}&trace=${TRACE}`,
    );
    hoisted.state = baseState({
      [ADMIN_STATE.requests.detail]: DETAIL,
      [ADMIN_STATE.requests.selectedTraceId]: TRACE,
    });
    await render();
    expect(renderActions("loadRequestTrace").at(-1)?.params).toMatchObject({
      traceId: TRACE,
      from: FROM,
      to: TO,
    });
    expect(container.textContent).toContain("Waterfall");
    expect(container.textContent).toContain("POST /api/checkout");
    expect(container.textContent).toContain("INSERT orders");
    expect(container.textContent).toContain("Critical path");
    expect(container.textContent).toContain("Technical details");
    expect(container.textContent).toContain("2 of 1005 spans are shown");
    expect(container.textContent).not.toContain("https://leak.example");
    expect(container.textContent).not.toContain("token=secret");
    const details = [...container.querySelectorAll("details")];
    expect(details.length).toBeGreaterThan(0);
    for (const element of details) expect(element.hasAttribute("open")).toBe(false);

    const sessionLink = [...container.querySelectorAll("a")].find(
      (link) => link.textContent === "Open session",
    );
    const sessionHref = sessionLink?.getAttribute("href") ?? "";
    expect(sessionHref).toContain("/admin/settings/sessions?");
    expect(sessionHref).toContain(`session=${SESSION}`);
    const replayLink = [...container.querySelectorAll("a")].find(
      (link) => link.textContent === "Open replay",
    );
    const replayHref = replayLink?.getAttribute("href") ?? "";
    expect(replayHref).toContain("tab=replay");
    expect(replayHref).toContain("at=");
    expect(container.innerHTML.toLowerCase()).not.toContain("jaeger");
  });

  it("hides session/replay links and session ids without analytics or replay permission", async () => {
    hoisted.permissions = ["traces:view"];
    window.history.replaceState(
      null,
      "",
      `/admin/settings/requests?from=${FROM}&to=${TO}&trace=${TRACE}`,
    );
    hoisted.state = baseState({
      [ADMIN_STATE.requests.detail]: DETAIL,
      [ADMIN_STATE.requests.selectedTraceId]: TRACE,
    });
    await render();
    expect(container.textContent).not.toContain("Open session");
    expect(container.textContent).not.toContain("Open replay");
    expect(container.innerHTML).not.toContain("/admin/settings/sessions");
  });

  it("never links an opaque non-UUID session id in the list or the waterfall", async () => {
    const opaque = { ...SUMMARY, sessionId: "opaque-session-id" };
    window.history.replaceState(
      null,
      "",
      `/admin/settings/requests?from=${FROM}&to=${TO}&trace=${TRACE}`,
    );
    hoisted.state = baseState({
      [ADMIN_STATE.requests.items]: [opaque],
      [ADMIN_STATE.requests.detail]: { ...DETAIL, summary: opaque },
      [ADMIN_STATE.requests.selectedTraceId]: TRACE,
    });
    await render();
    expect(container.textContent).not.toContain("Open session");
    expect(container.textContent).not.toContain("Open replay");
    expect(container.innerHTML).not.toContain("/admin/settings/sessions");
  });

  it("formats durations and waterfall offsets through the spec label templates", async () => {
    window.history.replaceState(
      null,
      "",
      `/admin/settings/requests?from=${FROM}&to=${TO}&trace=${TRACE}`,
    );
    hoisted.state = baseState({
      [ADMIN_STATE.requests.detail]: DETAIL,
      [ADMIN_STATE.requests.selectedTraceId]: TRACE,
    });
    await render();
    expect(container.textContent).toContain("2400 ms");
    expect(container.textContent).toContain("600 ms");
    expect(container.textContent).toContain("+1500 ms");
  });

  it("shows a load failure through AdminListState", async () => {
    hoisted.state = baseState({
      [ADMIN_STATE.requests.items]: [],
      [ADMIN_STATE.requests.error]: REQUEST_ERROR_CODES.list,
    });
    await render();
    expect(container.textContent).toContain("Failed to load requests");
  });

  it("shows a trace not-found failure in the detail card", async () => {
    window.history.replaceState(
      null,
      "",
      `/admin/settings/requests?from=${FROM}&to=${TO}&trace=${TRACE}`,
    );
    hoisted.state = baseState({
      [ADMIN_STATE.requests.detail]: null,
      [ADMIN_STATE.requests.detailError]: REQUEST_ERROR_CODES.notFound,
      [ADMIN_STATE.requests.selectedTraceId]: TRACE,
      [ADMIN_STATE.requests.items]: [],
    });
    await render();
    expect(container.textContent).toContain("Trace not found");
  });
});
