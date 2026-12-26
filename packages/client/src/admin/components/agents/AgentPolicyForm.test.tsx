// @vitest-environment happy-dom
import { adminAgentPolicySpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { AgentPolicyForm } from "./AgentPolicyForm";
import type { AgentPolicyAdminLabels } from "./agent-policy-labels";

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  execute: vi.fn(async () => undefined),
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({ execute: hoisted.execute }),
  useStateValue: (path: string) => hoisted.state[path],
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
    | { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> }
    | undefined;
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
    [ADMIN_STATE.agentPolicy.killSwitches]: [
      {
        orgId: "org-1",
        scope: "tenant",
        agentId: null,
        enabled: false,
        reason: "Walk C fixture",
        updatedBy: { userId: "user-1", displayName: "ZITADEL Admin", email: null },
        updatedAt: "2026-12-26T02:37:59.000Z",
      },
    ],
    [ADMIN_STATE.agentPolicy.killSwitchesNextCursor]: null,
    [ADMIN_STATE.agentPolicy.killSwitchesCursors]: [null],
    [ADMIN_STATE.agentPolicy.killSwitchesLoading]: false,
    [ADMIN_STATE.agentPolicy.killSwitchesError]: null,
    [ADMIN_STATE.agentPolicy.registry]: [
      {
        id: "agent-1",
        slug: "org-1:walk-c-switch-agent",
        label: "Walk C Switch Agent",
        agentType: "site_builder",
      },
    ],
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

describe("AgentPolicyForm kill-switch truth", () => {
  it("uses one Updated vocabulary and names the tenant-switch actor", async () => {
    await act(async () => {
      root.render(<AgentPolicyForm props={LABELS} emit={() => {}} />);
    });

    expect(container.textContent).toContain("Updated");
    expect(container.textContent).not.toContain("Changed");
    expect(container.textContent).toContain("ZITADEL Admin");
    expect(container.textContent).toContain("Walk C fixture");
  });
});
