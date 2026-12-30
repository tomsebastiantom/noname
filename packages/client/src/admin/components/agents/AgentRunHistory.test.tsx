// @vitest-environment happy-dom
import { adminAgentRunsSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { AgentRunHistory } from "./AgentRunHistory";
import type { AgentRunHistoryLabels } from "./agent-run-history-labels";

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  mounted: [] as unknown[][],
  status: null as string | null,
  setStatus: vi.fn(),
  execute: vi.fn(async () => undefined),
  sessionPermissions: ["agent:manage"],
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({ execute: hoisted.execute }),
  useStateValue: (path: string) => hoisted.state[path],
}));

vi.mock("../../../core/components/MountAction", () => ({
  useMountAction: (...args: unknown[]) => {
    hoisted.mounted.push(args);
  },
}));

vi.mock("../../../platform/app-url-state", () => ({
  useAppQueryParam: () => [hoisted.status, hoisted.setStatus],
}));

vi.mock("../../../auth/admin-access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/admin-access")>();
  return {
    ...actual,
    useAdminSession: () => ({
      loading: false,
      session: { permissions: hoisted.sessionPermissions },
      retry: vi.fn(),
    }),
  };
});

const LABELS = (() => {
  const spec = adminAgentRunsSpec as
    { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> } | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "AgentRunHistory",
  );
  return (panel?.props ?? {}) as unknown as AgentRunHistoryLabels;
})();

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.mounted = [];
  hoisted.status = null;
  hoisted.setStatus.mockClear();
  hoisted.sessionPermissions = ["agent:manage"];
  hoisted.state = {
    [ADMIN_STATE.agents.tasks]: [],
    [ADMIN_STATE.agents.tasksLoading]: false,
    [ADMIN_STATE.agents.tasksError]: null,
    [ADMIN_STATE.agents.tasksNextCursor]: null,
    [ADMIN_STATE.agents.tasksCursors]: [null],
    [ADMIN_STATE.agents.hasOwnedAgents]: false,
    [ADMIN_STATE.agents.loading]: false,
    [ADMIN_STATE.agents.error]: null,
    [ADMIN_STATE.agents.registryError]: null,
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("AgentRunHistory", () => {
  it("loads the run history with the awaiting_approval filter from URL state", () => {
    hoisted.status = "awaiting_approval";
    act(() => {
      root.render(<AgentRunHistory props={LABELS} emit={() => {}} />);
    });

    expect(hoisted.mounted).toContainEqual([
      "loadAgentRunHistory",
      { status: "awaiting_approval" },
    ]);
    expect(container.textContent).toContain(LABELS.waitingFilterDescription);
    expect(container.textContent).toContain(LABELS.filteredEmptyTasksMessage);
    const all = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === LABELS.allRunsFilterLabel,
    ) as HTMLButtonElement;
    expect(
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === LABELS.waitingForApprovalFilterLabel)
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    act(() => all.click());
    expect(hoisted.setStatus).toHaveBeenCalledWith(null, { replace: true });
  });

  it("loads all runs without a status filter by default", () => {
    act(() => {
      root.render(<AgentRunHistory props={LABELS} emit={() => {}} />);
    });

    expect(hoisted.mounted).toContainEqual(["loadAgentRunHistory", {}]);
    expect(container.textContent).toContain(LABELS.emptyTasksMessage);
    expect(container.textContent).not.toContain(LABELS.waitingFilterDescription);
  });

  it("surfaces an ownership-probe failure instead of claiming the viewer is denied", () => {
    hoisted.sessionPermissions = ["content:draft_write"];
    hoisted.state[ADMIN_STATE.agents.error] = "probe down";
    act(() => {
      root.render(<AgentRunHistory props={LABELS} emit={() => {}} />);
    });

    expect(container.textContent).toContain(LABELS.probeErrorLabel);
    expect(container.textContent).toContain("probe down");
    expect(container.textContent).not.toContain(LABELS.tasksForbiddenLabel);
  });

  it("waits for the ownership probe instead of flashing a denial for an agent owner", () => {
    hoisted.sessionPermissions = ["content:draft_write"];
    hoisted.state[ADMIN_STATE.agents.loading] = true;
    act(() => {
      root.render(<AgentRunHistory props={LABELS} emit={() => {}} />);
    });

    expect(container.textContent).toContain(LABELS.loadingLabel);
    expect(container.textContent).not.toContain(LABELS.tasksForbiddenLabel);
  });

  it("does not let a registry-list failure block a successful ownership probe", () => {
    hoisted.sessionPermissions = ["content:draft_write"];
    hoisted.state[ADMIN_STATE.agents.hasOwnedAgents] = true;
    hoisted.state[ADMIN_STATE.agents.registryError] = "registry list down";
    act(() => {
      root.render(<AgentRunHistory props={LABELS} emit={() => {}} />);
    });

    expect(container.textContent).not.toContain("registry list down");
    expect(container.textContent).toContain(LABELS.emptyTasksMessage);
  });
});
