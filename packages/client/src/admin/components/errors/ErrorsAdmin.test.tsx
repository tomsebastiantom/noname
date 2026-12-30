// @vitest-environment happy-dom
import { adminErrorsSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { ErrorsAdmin } from "./ErrorsAdmin";

const ISSUE_ID = "a".repeat(64);
const OTHER_ISSUE_ID = "b".repeat(64);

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
    session: { permissions: ["analytics:view", "session:replay", "traces:view"] },
    retry: () => undefined,
  }),
  permissionAccessState: (_loading: boolean, _session: unknown, permission: string) =>
    hoisted.permissions.includes(permission) ? "allowed" : "denied",
}));

const ISSUE = {
  issueId: ISSUE_ID,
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

const DETAIL = {
  issue: ISSUE,
  occurrences: [
    {
      occurrenceId: "evt-1",
      issueId: ISSUE_ID,
      timestamp: "2026-12-01T11:00:00.000Z",
      sessionId: "sess-1",
      userId: "",
      traceId: "trace-1",
      spanId: "span-1",
      requestId: null,
      service: "web",
      source: "browser",
      type: "unhandled",
      httpStatus: null,
      message: "Payment failed",
      stack: "Error: failed\n at submit (/main.js:1:1)",
      url: "https://shop.example/checkout",
      userAgent: "Chrome",
      breadcrumbs: [],
      tags: {},
      route: "/checkout",
      release: "r2",
      environment: "test",
      count: 2,
    },
  ],
};

const LABELS = (() => {
  const panel = Object.values(adminErrorsSpec.elements ?? {}).find(
    (element) => element.type === "ErrorsAdmin",
  );
  return (panel?.props ?? {}) as unknown as Parameters<typeof ErrorsAdmin>[0]["props"];
})();

let container: HTMLDivElement;
let root: Root;

function baseState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    [ADMIN_STATE.errors.issues]: [ISSUE],
    [ADMIN_STATE.errors.loading]: false,
    [ADMIN_STATE.errors.error]: null,
    [ADMIN_STATE.errors.nextCursor]: "cursor-2",
    [ADMIN_STATE.errors.pageCursors]: [null],
    [ADMIN_STATE.errors.selectedIssueId]: null,
    [ADMIN_STATE.errors.detail]: null,
    [ADMIN_STATE.errors.detailLoading]: false,
    [ADMIN_STATE.errors.detailError]: null,
    [ADMIN_STATE.errors.statusLoading]: false,
    [ADMIN_STATE.errors.statusError]: null,
    ...overrides,
  };
}

async function render(): Promise<void> {
  await act(async () => {
    root.render(<ErrorsAdmin props={LABELS} emit={() => undefined} />);
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.history.replaceState(null, "", "/admin/settings/errors");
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

describe("ErrorsAdmin", () => {
  it("loads the list with its window and advances through the cursor pager", async () => {
    await render();

    const listCall = hoisted.execute.mock.calls.find(
      (call) => call[0].action === "loadErrorsAdmin",
    );
    expect(listCall?.[0].params).toMatchObject({
      from: expect.any(String),
      to: expect.any(String),
    });
    expect(listCall?.[0].params).not.toHaveProperty("q");
    expect(listCall?.[0].params).not.toHaveProperty("type");
    expect(container.textContent).toContain("Payment failed");
    expect(container.textContent).toContain("/checkout");

    const next = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Next",
    );
    expect(next).toBeTruthy();
    await act(async () => next?.click());
    expect(hoisted.execute).toHaveBeenCalledWith({ action: "nextErrorsPage" });
  });

  it("opens an issue in the URL when a row is selected", async () => {
    await render();
    const row = container.querySelector<HTMLElement>(`tr[aria-label="Payment failed"]`);
    expect(row).toBeTruthy();

    await act(async () => row?.click());

    expect(window.location.search).toBe(`?issue=${ISSUE_ID}`);
    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "loadErrorDetail",
      params: expect.objectContaining({ issueId: ISSUE_ID }),
    });
  });

  it("renders the selected issue with replay and trace links", async () => {
    window.history.replaceState(null, "", `/admin/settings/errors?issue=${ISSUE_ID}`);
    hoisted.state = baseState({
      [ADMIN_STATE.errors.selectedIssueId]: ISSUE_ID,
      [ADMIN_STATE.errors.detail]: DETAIL,
    });
    await render();

    expect(container.textContent).toContain("Payment failed");
    expect(container.textContent).toContain("Latest occurrences");
    expect(container.textContent).toContain("Open session");
    expect(container.textContent).toContain("Open request");
    const replay = [...container.querySelectorAll("a")].find(
      (link) => link.textContent === "Open session",
    );
    const replayHref = replay?.getAttribute("href") ?? "";
    expect(replayHref).toContain("/admin/settings/sessions?");
    expect(replayHref).toContain("session=sess-1");
    const trace = [...container.querySelectorAll("a")].find(
      (link) => link.textContent === "Open request",
    );
    const traceHref = trace?.getAttribute("href") ?? "";
    expect(traceHref).toContain("/admin/settings/requests?");
    expect(traceHref).toContain("trace=trace-1");
  });

  it("restores the list from Back/URL and loads the issue in the detail query", async () => {
    window.history.replaceState(null, "", `/admin/settings/errors?issue=${OTHER_ISSUE_ID}`);
    hoisted.state = baseState({
      [ADMIN_STATE.errors.detailError]: "errors.notFound",
      [ADMIN_STATE.errors.selectedIssueId]: OTHER_ISSUE_ID,
    });
    await render();

    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "loadErrorDetail",
      params: expect.objectContaining({ issueId: OTHER_ISSUE_ID }),
    });
    expect(container.textContent).toContain("Error issue not found");
  });

  it("hides replay and trace links when the session lacks those capabilities", async () => {
    hoisted.permissions = ["analytics:view"];
    window.history.replaceState(null, "", `/admin/settings/errors?issue=${ISSUE_ID}`);
    hoisted.state = baseState({
      [ADMIN_STATE.errors.selectedIssueId]: ISSUE_ID,
      [ADMIN_STATE.errors.detail]: DETAIL,
    });
    await render();

    expect(container.textContent).not.toContain("Open session");
    expect(container.textContent).not.toContain("Open request");
    expect(container.textContent).not.toContain("sess-1");
    expect(container.textContent).not.toContain("trace-1");
    expect(container.textContent).toContain("Session hidden");
    expect(container.textContent).toContain("Trace hidden");
  });

  it("renders sanitized message and stack when the server redacts correlation for an analyst", async () => {
    hoisted.permissions = ["analytics:view"];
    window.history.replaceState(null, "", `/admin/settings/errors?issue=${ISSUE_ID}`);
    hoisted.state = baseState({
      [ADMIN_STATE.errors.selectedIssueId]: ISSUE_ID,
      [ADMIN_STATE.errors.detail]: {
        issue: ISSUE,
        occurrences: [
          {
            ...DETAIL.occurrences[0],
            sessionId: null,
            traceId: null,
            spanId: null,
            requestId: null,
          },
        ],
      },
    });
    await render();

    expect(container.textContent).toContain("Payment failed");
    expect(container.textContent).toContain("Error: failed");
    expect(container.textContent).toContain("Session hidden");
    expect(container.textContent).toContain("Trace hidden");
    expect(container.textContent).not.toContain("Open session");
    expect(container.textContent).not.toContain("Open request");
    expect(container.innerHTML).not.toContain("/admin/settings/sessions");
    expect(container.innerHTML).not.toContain("/admin/settings/requests");
  });

  it("mints a fresh time window on Refresh so new errors can appear", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T12:00:00.000Z"));
    try {
      await render();
      const before = hoisted.execute.mock.calls.filter(
        (call) => call[0].action === "loadErrorsAdmin",
      );
      expect(before.at(-1)?.[0].params).toMatchObject({
        from: "2026-11-30T12:00:00.000Z",
        to: "2026-12-01T12:00:00.000Z",
      });

      vi.setSystemTime(new Date("2026-12-01T12:05:00.000Z"));
      const refresh = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Refresh",
      );
      await act(async () => refresh?.click());

      const after = hoisted.execute.mock.calls.filter(
        (call) => call[0].action === "loadErrorsAdmin",
      );
      expect(after.at(-1)?.[0].params).toMatchObject({
        from: "2026-11-30T12:05:00.000Z",
        to: "2026-12-01T12:05:00.000Z",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears search and type filters through the URL and reloads the list", async () => {
    window.history.replaceState(null, "", "/admin/settings/errors?q=pay&type=console");
    await render();
    expect(
      hoisted.execute.mock.calls.some(
        (call) =>
          call[0].action === "loadErrorsAdmin" &&
          call[0].params?.q === "pay" &&
          call[0].params?.type === "console",
      ),
    ).toBe(true);

    const clear = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Clear filters",
    );
    await act(async () => clear?.click());

    expect(window.location.search).toBe("");
    const lastLoad = hoisted.execute.mock.calls
      .filter((call) => call[0].action === "loadErrorsAdmin")
      .at(-1);
    expect(lastLoad?.[0].params).not.toHaveProperty("q");
    expect(lastLoad?.[0].params).not.toHaveProperty("type");
  });

  it("displays issue status, service and release, and restores those filters from the URL", async () => {
    window.history.replaceState(null, "", "/admin/settings/errors");
    hoisted.state = baseState();
    await render();
    expect(container.textContent).toContain("r2");
    expect(container.textContent).toContain("web");
    expect(container.textContent).toContain("Open");
    expect(container.textContent).toContain("Occurrences");

    act(() => root.unmount());
    act(() => root.unmount());
    container.remove();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    window.history.replaceState(
      null,
      "",
      "/admin/settings/errors?status=resolved&release=r2&service=api",
    );
    hoisted.execute.mockClear();
    hoisted.state = baseState();
    await render();
    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "loadErrorsAdmin",
      params: expect.objectContaining({
        status: "resolved",
        release: "r2",
        service: "api",
      }),
    });
    const setters = container.querySelectorAll("form select");
    expect(setters).toHaveLength(3);
    expect(container.querySelector<HTMLInputElement>('input[name="release"]')?.value).toBe("r2");
    expect(container.querySelector<HTMLInputElement>('input[name="service"]')?.value).toBe("api");
  });

  it("executes resolve, reopen and snooze controls with the selected issue", async () => {
    prepareIssueDetail(ISSUE);
    await render();
    const resolve = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Resolve",
    );
    await act(async () => resolve?.click());
    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "setErrorIssueStatus",
      params: {
        issueId: ISSUE_ID,
        status: "resolved",
        from: expect.any(String),
        to: expect.any(String),
      },
    });

    act(() => root.unmount());
    container.remove();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    prepareIssueDetail({ ...ISSUE, status: "resolved" });
    await render();
    const reopen = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Reopen",
    );
    await act(async () => reopen?.click());
    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "setErrorIssueStatus",
      params: {
        issueId: ISSUE_ID,
        status: "open",
        from: expect.any(String),
        to: expect.any(String),
      },
    });

    container.remove();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T12:00:00.000Z"));
    try {
      prepareIssueDetail(ISSUE);
      await render();
      const snooze = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Snooze issue",
      );
      await act(async () => snooze?.click());
      expect(hoisted.execute).toHaveBeenCalledWith({
        action: "setErrorIssueStatus",
        params: {
          issueId: ISSUE_ID,
          status: "snoozed",
          snoozedUntil: "2026-12-02T12:00:00.000Z",
          from: "2026-11-30T12:00:00.000Z",
          to: "2026-12-01T12:00:00.000Z",
        },
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

function prepareIssueDetail(issue: typeof ISSUE): void {
  window.history.replaceState(null, "", `/admin/settings/errors?issue=${ISSUE_ID}`);
  hoisted.execute.mockClear();
  hoisted.state = baseState({
    [ADMIN_STATE.errors.selectedIssueId]: ISSUE_ID,
    [ADMIN_STATE.errors.detail]: { issue, occurrences: DETAIL.occurrences },
  });
}
