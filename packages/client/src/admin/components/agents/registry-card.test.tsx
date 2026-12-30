// @vitest-environment happy-dom
import { adminAgentsSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RegisteredAgent } from "../../../auth/agents";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { CatalogSubmit } from "../../../core/use-catalog-submit";
import type { AgentsAdminLabels } from "./agents-admin-labels";
import { RegistryCard } from "./registry-card";

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
}));

vi.mock("@json-render/react", () => ({
  useStateValue: (path: string) => hoisted.state[path],
  useActions: () => ({ execute: vi.fn(async () => undefined) }),
}));

const LABELS = (() => {
  const spec = adminAgentsSpec as
    { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> } | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "AgentsAdminForm",
  );
  return (panel?.props ?? {}) as unknown as AgentsAdminLabels;
})();

const SUBMIT = vi.fn(async () => {});
const CATALOG = {
  submit: SUBMIT,
  run: vi.fn(async () => {}),
  executeAction: vi.fn(async () => {}),
  pending: false,
  error: null,
  success: null,
  setError: vi.fn(),
  setSuccess: vi.fn(),
  clearError: vi.fn(),
  clearSuccess: vi.fn(),
  reset: vi.fn(),
} satisfies CatalogSubmit;

const AGENT: RegisteredAgent = {
  id: "agent-1",
  orgId: "404294781938761764",
  slug: "404294781938761764:live-site-builder",
  label: "Live Site Builder",
  ownerUserId: "user-1",
  owner: { displayName: "ZITADEL Admin", email: "admin@zitadel.localhost" },
  zitadelAgentUserId: null,
  allowedTools: [],
  agentType: "site_builder",
  createdAt: "2026-12-21T00:00:00.000Z",
};

let container: HTMLDivElement;
let root: Root;

function render(canManageStops = false): void {
  act(() => {
    root.render(
      <RegistryCard
        labels={LABELS}
        registry={[AGENT]}
        catalog={CATALOG}
        canManageStops={canManageStops}
        registryNextCursor={null}
        registryCursors={[null]}
        loading={false}
        error={null}
        onRetry={() => {}}
        onNextRegistryPage={() => {}}
        onPreviousRegistryPage={() => {}}
      />,
    );
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  SUBMIT.mockClear();
  hoisted.state = {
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

describe("RegistryCard", () => {
  it("shows the human name and purpose without exposing the internal slug", () => {
    render();

    expect(container.textContent).toContain("Live Site Builder");
    expect(container.textContent).toContain("Site builder agent");
    expect(container.textContent).not.toContain("404294781938761764:live-site-builder");
    expect(container.textContent).not.toContain("Untyped");
  });

  it("asks for deletion by the human label instead of the internal slug", () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    render();

    const deleteButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Delete",
    ) as HTMLButtonElement;
    act(() => deleteButton.click());

    expect(confirm).toHaveBeenCalledWith(
      "Delete agent Live Site Builder? This revokes all folder access.",
    );
    expect(SUBMIT).not.toHaveBeenCalled();
  });

  it("opens a typed Add agent form only after the secondary action and offers no untyped option", () => {
    render();

    expect(container.querySelector("#agent-type")).toBeNull();
    const addButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === LABELS.addAgentButtonLabel,
    ) as HTMLButtonElement;
    act(() => addButton.click());

    const type = container.querySelector("#agent-type") as HTMLSelectElement;
    expect(type).not.toBeNull();
    expect(Array.from(type.options).some((option) => option.textContent?.includes("Untyped"))).toBe(
      false,
    );
    const submit = Array.from(container.querySelectorAll("button"))
      .filter((button) => button.textContent === LABELS.registerLabel)
      .at(-1) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
  });

  it("lets an admin stop one agent from its row", () => {
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    hoisted.state[ADMIN_STATE.agentPolicy.killSwitches] = [
      {
        orgId: "org-1",
        scope: "agent",
        agentId: AGENT.id,
        enabled: false,
        reason: null,
        updatedBy: null,
        updatedAt: "2026-12-29T00:00:00.000Z",
      },
    ];
    render(true);

    const stopButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === LABELS.stopThisAgentRunsLabel,
    ) as HTMLButtonElement;
    act(() => stopButton.click());

    expect(confirm).toHaveBeenCalledWith(
      "Stop runs for Live Site Builder? New runs are refused and running runs stop at their next step.",
    );
    expect(SUBMIT).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "setAgentKillSwitch",
        params: { scope: "agent", agentId: AGENT.id, enabled: true },
      }),
    );
  });
});
