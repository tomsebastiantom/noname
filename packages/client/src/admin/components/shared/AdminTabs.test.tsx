// @vitest-environment happy-dom
import type { AdminComponentProps } from "@noname/catalog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AdminTab, AdminTabs } from "./AdminTabs";

const TABS_PROPS = {
  title: "Integrations",
  description: null,
  tabsAriaLabel: "Integrations sections",
  tabs: [
    { id: "email", label: "Email & delivery", description: "Transactional email" },
    { id: "webhooks", label: "Webhooks", description: null },
  ],
} as AdminComponentProps<"AdminTabs">;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <AdminTabs props={TABS_PROPS} emit={() => undefined}>
        <AdminTab props={{ tab: "email" }} emit={() => undefined}>
          <p>Comms body</p>
        </AdminTab>
        <AdminTab props={{ tab: "webhooks" }} emit={() => undefined}>
          <p>Webhooks body</p>
        </AdminTab>
      </AdminTabs>,
    );
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function tabs(): HTMLButtonElement[] {
  return [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
}

function panels(): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[role="tabpanel"]')];
}

describe("AdminTabs", () => {
  it("starts on the first tab, shows only that panel and keeps the other panel mounted", () => {
    expect(tabs().map((tab) => tab.textContent?.trim())).toEqual(["Email & delivery", "Webhooks"]);
    expect(tabs()[0]?.getAttribute("aria-selected")).toBe("true");
    expect(tabs()[1]?.getAttribute("aria-selected")).toBe("false");
    expect(panels()[0]?.hidden).toBe(false);
    expect(panels()[1]?.hidden).toBe(true);
    expect(container.textContent).toContain("Transactional email");
    // Hidden content stays in the DOM, so an edit and a MountAction result are not discarded on a switch.
    expect(container.textContent).toContain("Webhooks body");
    expect(tabs()[0]?.getAttribute("aria-controls")).toBe(panels()[0]?.id);
  });

  it("switches the visible panel, the selected state and the active description", () => {
    act(() => tabs()[1]?.click());
    expect(tabs()[0]?.getAttribute("aria-selected")).toBe("false");
    expect(tabs()[1]?.getAttribute("aria-selected")).toBe("true");
    expect(panels()[0]?.hidden).toBe(true);
    expect(panels()[1]?.hidden).toBe(false);
    expect(container.textContent).not.toContain("Transactional email");
    expect(container.textContent).toContain("Webhooks body");
    expect(container.querySelector('[role="tablist"]')?.getAttribute("aria-label")).toBe(
      "Integrations sections",
    );
  });

  it("renders nothing for an AdminTab outside an AdminTabs context", () => {
    const other = document.createElement("div");
    document.body.append(other);
    const orphanRoot = createRoot(other);
    act(() => {
      orphanRoot.render(
        <AdminTab props={{ tab: "email" }} emit={() => undefined}>
          <p>Orphan</p>
        </AdminTab>,
      );
    });
    expect(other.textContent).toBe("");
    act(() => orphanRoot.unmount());
    other.remove();
  });
});
