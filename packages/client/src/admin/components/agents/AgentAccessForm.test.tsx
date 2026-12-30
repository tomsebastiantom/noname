// @vitest-environment happy-dom
import { adminAgentAccessSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { AgentAccessForm } from "./AgentAccessForm";
import type { AgentAccessLabels } from "./agent-access-labels";

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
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

const LABELS = (() => {
  const spec = adminAgentAccessSpec as
    { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> } | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "AgentAccessForm",
  );
  return (panel?.props ?? {}) as unknown as AgentAccessLabels;
})();

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.mounted = [];
  hoisted.execute.mockClear();
  hoisted.state = {
    [ADMIN_STATE.agents.registry]: [
      {
        id: "agent-1",
        slug: "org-1:site-builder",
        label: "Site Builder",
        agentType: "site_builder",
      },
    ],
    [ADMIN_STATE.agents.loading]: false,
    [ADMIN_STATE.scope.collections]: [
      { id: "folder-1", slug: "marketing", label: "Marketing", parentId: null },
    ],
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("AgentAccessForm", () => {
  it("mounts both reads and grants folder access for the selected agent", async () => {
    act(() => {
      root.render(<AgentAccessForm props={LABELS} emit={() => {}} />);
    });

    expect(hoisted.mounted).toContainEqual(["loadAgentsAdmin"]);
    expect(hoisted.mounted).toContainEqual(["listScopeCollections"]);
    const folder = container.querySelector("#agent-access-folder") as HTMLSelectElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(folder, "marketing");
      folder.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const grant = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === LABELS.grantFolderLabel,
    ) as HTMLButtonElement;
    expect(grant.disabled).toBe(false);
    await act(async () => {
      grant.click();
      await Promise.resolve();
    });

    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "grantAgentCollectionEditor",
      params: { agentId: "agent-1", collectionSlug: "marketing" },
    });
  });
});
