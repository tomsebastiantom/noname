// @vitest-environment happy-dom
import { adminAgentsSpec } from "@noname/layout-defaults/specs";
import type { AdminComponentProps } from "@noname/catalog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentsAdmin } from "./AgentsAdmin";

const hoisted = vi.hoisted(() => ({
  pathname: "/admin/settings/agents",
  routes: [] as Array<{ path: string }>,
  navigate: vi.fn(),
}));

vi.mock("../../../platform/app-navigation", () => ({
  useAppPathname: () => hoisted.pathname,
  navigateApp: hoisted.navigate,
}));

vi.mock("../../../platform/admin-manifest", () => ({
  useAdminManifest: () => ({
    status: "ready",
    manifest: { routes: hoisted.routes },
    error: null,
  }),
}));

vi.mock("./agent-stop-controls", () => ({
  AgentStopGate: () => null,
}));

type Props = AdminComponentProps<"AgentsAdmin">;

const PROPS = (() => {
  const spec = adminAgentsSpec as
    { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> } | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "AgentsAdmin",
  );
  return (panel?.props ?? {}) as unknown as Props;
})();

const ALL_ROUTES = [
  "/admin/settings/agents",
  "/admin/settings/agents/limits",
  "/admin/settings/agents/access",
  "/admin/settings/agents/runs",
].map((path) => ({ path }));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.pathname = "/admin/settings/agents";
  hoisted.routes = ALL_ROUTES;
  hoisted.navigate.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("AgentsAdmin tabs", () => {
  it("renders the four URL-backed tabs and marks the active destination", () => {
    hoisted.pathname = "/admin/settings/agents/limits";
    act(() => {
      root.render(
        <AgentsAdmin props={PROPS} emit={() => {}}>
          <p>Tab content</p>
        </AgentsAdmin>,
      );
    });

    expect(container.textContent).toContain("Tab content");
    const links = Array.from(container.querySelectorAll("nav a"));
    expect(links.map((link) => link.textContent)).toEqual([
      "Agents",
      "Run limits",
      "Access",
      "Run history",
    ]);
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/admin/settings/agents",
      "/admin/settings/agents/limits",
      "/admin/settings/agents/access",
      "/admin/settings/agents/runs",
    ]);
    const active = links.find((link) => link.getAttribute("aria-current") === "page");
    expect(active?.textContent).toBe("Run limits");

    act(() => {
      (links[2] as HTMLAnchorElement).click();
    });
    expect(hoisted.navigate).toHaveBeenCalledWith("/admin/settings/agents/access");
  });

  it("hides tabs whose routes are absent from the caller's projected manifest", () => {
    hoisted.routes = [{ path: "/admin/settings/agents" }];
    act(() => {
      root.render(
        <AgentsAdmin props={PROPS} emit={() => {}}>
          <p>Only Agents</p>
        </AgentsAdmin>,
      );
    });

    const links = Array.from(container.querySelectorAll("nav a"));
    expect(links.map((link) => link.textContent)).toEqual(["Agents"]);
    expect(container.textContent).not.toContain("Run limits");
  });
});
