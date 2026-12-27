// @vitest-environment happy-dom
import type { AdminComponentProps } from "@noname/catalog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AdminTab, IntegrationsTabs } from "./IntegrationsTabs";

const TABS_PROPS = {
  title: "Integrations",
  description: null,
  tabsAriaLabel: "Integrations sections",
  emailTabLabel: "Email & delivery",
  emailTabDescription: "Transactional email",
  webhooksTabLabel: "Webhooks",
  webhooksTabDescription: "",
  oauthTabLabel: "External OAuth",
  oauthTabDescription: "Third-party connections",
} as AdminComponentProps<"IntegrationsTabs">;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <IntegrationsTabs props={TABS_PROPS} emit={() => undefined}>
        <AdminTab props={{ tab: "email" }} emit={() => undefined}>
          <p>Comms body</p>
        </AdminTab>
        <AdminTab props={{ tab: "webhooks" }} emit={() => undefined}>
          <p>Webhooks body</p>
        </AdminTab>
        <AdminTab props={{ tab: "oauth" }} emit={() => undefined}>
          <p>OAuth body</p>
        </AdminTab>
      </IntegrationsTabs>,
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

describe("IntegrationsTabs", () => {
  it("starts on the first tab, shows only that panel and keeps the other panels mounted", () => {
    expect(tabs().map((tab) => tab.textContent?.trim())).toEqual([
      "Email & delivery",
      "Webhooks",
      "External OAuth",
    ]);
    expect(tabs()[0]?.getAttribute("aria-selected")).toBe("true");
    expect(tabs()[0]?.tabIndex).toBe(0);
    expect(tabs()[1]?.tabIndex).toBe(-1);
    expect(panels()[0]?.hidden).toBe(false);
    expect(
      panels()
        .slice(1)
        .every((panel) => panel.hidden),
    ).toBe(true);
    expect(container.textContent).toContain("Transactional email");
    // Hidden content stays in the DOM so a MountAction result and a local edit survive a switch.
    expect(container.textContent).toContain("Webhooks body");
    expect(tabs()[0]?.getAttribute("aria-controls")).toBe(panels()[0]?.id);
    expect(container.querySelector('[role="tablist"]')?.getAttribute("aria-label")).toBe(
      "Integrations sections",
    );
  });

  it("switches the selected tab, visible panel and description on click", () => {
    act(() => tabs()[2]?.click());
    expect(tabs()[2]?.getAttribute("aria-selected")).toBe("true");
    expect(tabs()[0]?.getAttribute("aria-selected")).toBe("false");
    expect(panels()[2]?.hidden).toBe(false);
    expect(panels()[0]?.hidden).toBe(true);
    expect(container.textContent).not.toContain("Transactional email");
    expect(container.textContent).toContain("Third-party connections");
  });

  it("uses one tab stop and Arrow/Home/End movement with focus following selection", () => {
    const first = tabs()[0] as HTMLButtonElement;
    first.focus();
    expect(document.activeElement).toBe(first);
    act(() => {
      first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(tabs()[1]?.getAttribute("aria-selected")).toBe("true");
    expect(tabs()[1]?.tabIndex).toBe(0);
    expect(tabs()[0]?.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(tabs()[1]);
    expect(panels()[1]?.hidden).toBe(false);
    act(() => {
      (document.activeElement as HTMLButtonElement).dispatchEvent(
        new KeyboardEvent("keydown", { key: "End", bubbles: true }),
      );
    });
    expect(tabs()[2]?.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs()[2]);
    act(() => {
      (document.activeElement as HTMLButtonElement).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
      );
    });
    expect(tabs()[0]?.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs()[0]);
    // Left from the first tab wraps to the last.
    act(() => {
      (document.activeElement as HTMLButtonElement).dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
      );
    });
    expect(tabs()[2]?.getAttribute("aria-selected")).toBe("true");
  });

  it("renders no In-app inbox tab", () => {
    expect(tabs().map((tab) => tab.textContent?.trim())).not.toContain("In-app inbox");
    expect(
      container.querySelector('[role="tabpanel"] #inbox, [role="tab"][id$="inbox"]'),
    ).toBeNull();
  });

  it("renders nothing for an AdminTab outside an IntegrationsTabs context", () => {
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
