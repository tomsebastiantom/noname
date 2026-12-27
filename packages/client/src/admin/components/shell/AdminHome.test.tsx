// @vitest-environment happy-dom
import { adminHomeSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { AdminHome } from "./AdminHome";

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  dispatches: [] as unknown[],
}));

vi.mock("@json-render/react", () => ({
  useStateValue: (path: string) => hoisted.state[path],
  useActions: () => ({
    execute: async (binding: unknown) => {
      hoisted.dispatches.push(binding);
    },
  }),
}));

function homeProps(): Record<string, unknown> {
  const spec = adminHomeSpec as {
    elements: Record<string, { type?: string; props?: Record<string, unknown> }>;
  };
  const panel = Object.values(spec.elements).find((element) => element.type === "AdminHome");
  if (!panel?.props) throw new Error("the admin home layout has no AdminHome props");
  return panel.props;
}

const DUPLICATE_TITLE = "Personal inbox duplicate";

const OVERVIEW = {
  loadedAt: 1,
  partialError: false,
  attentionState: "ok",
  attention: [],
  setupState: "ok",
  setup: [],
  metricsState: "unavailable",
  metrics: [],
  activityState: "unavailable",
  activity: [],
  notificationsState: "ok",
  notifications: {
    unread: 1,
    items: [
      {
        id: "notification-1",
        title: DUPLICATE_TITLE,
        body: "A second rendering of the personal feed.",
        read: false,
        createdAt: "2026-12-26T16:00:00.000Z",
      },
    ],
  },
  scheduledState: "unavailable",
  scheduled: [],
  backlogState: "unavailable",
  backlog: null,
  status: null,
};

let container: HTMLDivElement;
let root: Root;

async function renderHome(): Promise<void> {
  hoisted.state = {
    [ADMIN_STATE.overview.data]: OVERVIEW,
    [ADMIN_STATE.overview.loading]: false,
    [ADMIN_STATE.overview.error]: null,
  };
  await act(async () => {
    root.render(<AdminHome props={homeProps() as never} emit={() => {}} />);
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.dispatches = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("AdminHome personal notifications", () => {
  it("does not render the duplicate personal notifications block now owned by the shell top bar", async () => {
    await renderHome();
    expect(container.textContent).not.toContain(DUPLICATE_TITLE);
    expect(container.textContent).not.toContain("Your notifications");
    expect(container.querySelector('a[href="/account/notifications"]')).toBeNull();
  });

  it("keeps the operational dashboard sections", async () => {
    await renderHome();
    expect(container.textContent).toContain("Needs attention");
    expect(container.textContent).toContain("System status");
  });
});
