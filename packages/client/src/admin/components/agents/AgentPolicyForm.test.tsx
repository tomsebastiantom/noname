// @vitest-environment happy-dom
import { adminAgentPolicySpec } from "@noname/layout-defaults/specs";
import { AGENT_CATALOGUE } from "@noname/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { AgentPolicyForm } from "./AgentPolicyForm";
import type { AgentPolicyAdminLabels } from "./agent-policy-labels";

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
}));

vi.mock("@json-render/react", () => ({
  useStateValue: (path: string) => hoisted.state[path],
  useActions: () => ({ execute: async () => undefined }),
}));

vi.mock("../../../auth/admin-access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/admin-access")>();
  return {
    ...actual,
    useAdminSession: () => ({
      loading: false,
      session: { permissions: [] },
      retry: vi.fn(),
    }),
  };
});

const LABELS = (() => {
  const spec = adminAgentPolicySpec as
    { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> } | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "AgentPolicyForm",
  );
  return (panel?.props ?? {}) as unknown as AgentPolicyAdminLabels;
})();

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.state = {
    [ADMIN_STATE.agentPolicy.storedPolicies]: {},
    [ADMIN_STATE.agentPolicy.loading]: false,
    [ADMIN_STATE.agentPolicy.error]: null,
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("AgentPolicyForm run limits", () => {
  it("names the per-agent-type action limit and contains no stop controls", async () => {
    await act(async () => {
      root.render(<AgentPolicyForm props={LABELS} emit={() => {}} />);
    });

    expect(container.textContent).toContain(LABELS.policySectionTitle);
    expect(container.textContent).toContain(LABELS.actionsPerRunColumnHeader);
    expect(container.textContent).toContain(
      AGENT_CATALOGUE.find((entry) => entry.type === "site_builder")?.label ?? "",
    );
    expect(container.textContent).not.toContain("Kill switches");
    expect(container.textContent).not.toContain("Kill state");
    expect(container.textContent).not.toContain("Tenant switch");
    expect(container.textContent).not.toContain("Stop runs");
  });
});
