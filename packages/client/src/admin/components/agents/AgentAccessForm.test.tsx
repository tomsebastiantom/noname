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
  session: {
    userId: "user-1",
    permissions: ["content:draft_write", "scope:manage"],
  } as { userId: string; permissions: string[] } | null,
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
      session: hoisted.session,
      retry: vi.fn(),
    }),
  };
});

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
  hoisted.session = {
    userId: "user-1",
    permissions: ["content:draft_write", "scope:manage"],
  };
  hoisted.state = {
    [ADMIN_STATE.agents.registry]: [
      {
        id: "agent-1",
        slug: "org-1:site-builder",
        label: "Site Builder",
        agentType: "site_builder",
        ownerUserId: "user-1",
      },
    ],
    [ADMIN_STATE.agents.loading]: false,
    [ADMIN_STATE.agents.registryLoading]: false,
    [ADMIN_STATE.agents.registryNextCursor]: null,
    [ADMIN_STATE.agents.registryCursors]: [null],
    [ADMIN_STATE.agents.error]: null,
    [ADMIN_STATE.agents.registryError]: null,
    [ADMIN_STATE.scope.collections]: [
      { id: "folder-1", slug: "marketing", label: "Marketing", parentId: null },
    ],
    [ADMIN_STATE.scope.loading]: false,
    [ADMIN_STATE.scope.error]: null,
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

  it("shows the shared verify notice when the access session cannot be read", () => {
    hoisted.session = null;
    act(() => {
      root.render(<AgentAccessForm props={LABELS} emit={() => {}} />);
    });

    expect(container.textContent).toContain("We couldn't check your access.");
    expect(container.textContent).not.toContain(LABELS.grantOwnerOnlyLabel);
  });

  it("surfaces a registry read failure instead of claiming there are no agents", () => {
    hoisted.state[ADMIN_STATE.agents.registry] = [];
    hoisted.state[ADMIN_STATE.agents.registryError] = "agents unavailable";
    act(() => {
      root.render(<AgentAccessForm props={LABELS} emit={() => {}} />);
    });

    expect(container.textContent).toContain("agents unavailable");
    expect(container.textContent).not.toContain(LABELS.emptyRegistryMessage);
  });

  it("surfaces a folder read failure and keeps the folder choice disabled", () => {
    hoisted.state[ADMIN_STATE.scope.collections] = [];
    hoisted.state[ADMIN_STATE.scope.error] = "folders unavailable";
    act(() => {
      root.render(<AgentAccessForm props={LABELS} emit={() => {}} />);
    });

    expect(container.textContent).toContain(LABELS.foldersLoadFailedMessage);
    const folder = container.querySelector("#agent-access-folder") as HTMLSelectElement;
    expect(folder.disabled).toBe(true);
  });

  it("does not let an ownership-probe failure hide a successful registry and folder read", () => {
    hoisted.state[ADMIN_STATE.agents.error] = "probe down";
    act(() => {
      root.render(<AgentAccessForm props={LABELS} emit={() => {}} />);
    });

    expect(container.textContent).not.toContain("probe down");
    expect(container.querySelector("#agent-access-folder")).not.toBeNull();
  });

  it("does not wait for the ownership probe once the registry read is complete", () => {
    hoisted.state[ADMIN_STATE.agents.loading] = true;
    hoisted.state[ADMIN_STATE.agents.registryLoading] = false;
    act(() => {
      root.render(<AgentAccessForm props={LABELS} emit={() => {}} />);
    });

    expect(container.querySelector("#agent-access-folder")).not.toBeNull();
    expect(container.textContent).not.toContain(LABELS.loadingLabel);
  });

  it("pages the agent picker so owners beyond the first registry page remain reachable", () => {
    hoisted.state[ADMIN_STATE.agents.registryNextCursor] = "agents-2";
    act(() => {
      root.render(<AgentAccessForm props={LABELS} emit={() => {}} />);
    });

    const next = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === LABELS.nextLabel,
    ) as HTMLButtonElement;
    expect(next.disabled).toBe(false);
    act(() => next.click());
    expect(hoisted.execute).toHaveBeenCalledWith({ action: "nextAgentRegistryPage" });
  });

  it("keeps grants disabled for a scope manager who does not own the selected agent", async () => {
    hoisted.state[ADMIN_STATE.agents.registry] = [
      {
        id: "agent-1",
        slug: "org-1:site-builder",
        label: "Site Builder",
        agentType: "site_builder",
        ownerUserId: "owner-other",
      },
    ];
    hoisted.session = {
      userId: "scope-manager",
      permissions: ["content:draft_write", "scope:manage"],
    };
    act(() => {
      root.render(<AgentAccessForm props={LABELS} emit={() => {}} />);
    });

    expect(container.textContent).toContain(LABELS.grantOwnerOnlyLabel);
    const folder = container.querySelector("#agent-access-folder") as HTMLSelectElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(folder, "marketing");
      folder.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const grant = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === LABELS.grantFolderLabel,
    ) as HTMLButtonElement;
    expect(grant.disabled).toBe(true);
    expect(hoisted.execute).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "grantAgentCollectionEditor" }),
    );
  });
});
