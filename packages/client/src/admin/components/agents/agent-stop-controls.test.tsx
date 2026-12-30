// @vitest-environment happy-dom
import { adminAgentsSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { AgentStopGate } from "./agent-stop-controls";

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  permissions: [] as string[],
  mounted: [] as unknown[][],
  execute: vi.fn(async () => undefined),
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

vi.mock("../../../auth/admin-access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/admin-access")>();
  return {
    ...actual,
    useAdminSession: () => ({
      loading: false,
      session: { permissions: hoisted.permissions },
      retry: vi.fn(),
    }),
  };
});

const STOP_LABELS = (() => {
  const spec = adminAgentsSpec as
    { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> } | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "AgentsAdmin",
  );
  return (panel?.props ?? {}) as unknown as {
    stopAllRunsLabel: string;
    stopAllRunsConfirmMessage: string;
    stopEnabledMessage: string;
    stopRunsImpactHint: string;
    stopRunsOpenHint: string;
    runsAllowedLabel: string;
    runsPausedLabel: string;
  };
})();

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.permissions = ["agent:manage"];
  hoisted.mounted = [];
  hoisted.execute.mockClear();
  hoisted.state = {
    [ADMIN_STATE.agents.registry]: [{ id: "agent-1" }],
    [ADMIN_STATE.agents.registryLoading]: false,
    [ADMIN_STATE.agents.registryError]: null,
    [ADMIN_STATE.agentPolicy.killSwitches]: [],
    [ADMIN_STATE.agentPolicy.killSwitchesLoading]: false,
    [ADMIN_STATE.agentPolicy.killSwitchesError]: null,
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("AgentStopGate", () => {
  it("is absent for a viewer without agent management and does not load the stop state", () => {
    hoisted.permissions = [];
    act(() => {
      root.render(<AgentStopGate labels={STOP_LABELS as never} />);
    });

    expect(container.textContent).toBe("");
    expect(hoisted.mounted).toHaveLength(0);
  });

  it("shows the tenant stop control to an agent manager and confirms before stopping all runs", async () => {
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    act(() => {
      root.render(<AgentStopGate labels={STOP_LABELS as never} />);
    });

    expect(hoisted.mounted).toContainEqual(["loadAgentRunControls"]);
    expect(container.textContent).toContain(STOP_LABELS.runsAllowedLabel);
    expect(container.textContent).toContain(STOP_LABELS.stopRunsOpenHint);
    expect(container.textContent).not.toContain(STOP_LABELS.stopRunsImpactHint);
    const stop = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === STOP_LABELS.stopAllRunsLabel,
    ) as HTMLButtonElement;
    await act(async () => {
      stop.click();
      await Promise.resolve();
    });

    expect(confirm).toHaveBeenCalledWith(STOP_LABELS.stopAllRunsConfirmMessage);
    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "setAgentKillSwitch",
      params: { scope: "tenant", enabled: true },
    });
    expect(hoisted.execute).toHaveBeenCalledWith({ action: "loadAgentsAdmin" });
  });

  it("hides the whole control when no agent is registered or the registry is not loaded", () => {
    hoisted.state[ADMIN_STATE.agents.registry] = [];
    act(() => {
      root.render(<AgentStopGate labels={STOP_LABELS as never} />);
    });
    expect(container.textContent).toBe("");
    expect(
      Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent === STOP_LABELS.stopAllRunsLabel,
      ),
    ).toBeUndefined();

    // A non-empty registry whose load is still unresolved must also keep the control hidden.
    hoisted.state[ADMIN_STATE.agents.registry] = [{ id: "agent-1" }];
    hoisted.state[ADMIN_STATE.agents.registryLoading] = true;
    act(() => {
      root.render(<AgentStopGate labels={STOP_LABELS as never} />);
    });
    expect(container.textContent).toBe("");

    hoisted.state[ADMIN_STATE.agents.registryLoading] = false;
    act(() => {
      root.render(<AgentStopGate labels={STOP_LABELS as never} />);
    });
    expect(container.textContent).toContain(STOP_LABELS.runsAllowedLabel);
  });

  it("does not claim a runs-allowed state while the switch read is still loading", () => {
    hoisted.state[ADMIN_STATE.agentPolicy.killSwitchesLoading] = true;
    act(() => {
      root.render(<AgentStopGate labels={STOP_LABELS as never} />);
    });

    expect(container.textContent).not.toContain(STOP_LABELS.runsAllowedLabel);
    const stop = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === STOP_LABELS.stopAllRunsLabel,
    ) as HTMLButtonElement;
    expect(stop.disabled).toBe(true);
  });
});
