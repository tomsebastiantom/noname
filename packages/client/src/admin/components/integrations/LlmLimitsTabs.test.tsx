// @vitest-environment happy-dom
import { adminAiLimitsSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LlmLimitTab, LlmLimitsTabs } from "./LlmLimitsTabs";

const TABS_PROPS = (() => {
  const elements = (
    adminAiLimitsSpec as { elements?: Record<string, { type?: string; props?: unknown }> }
  ).elements;
  const element = Object.values(elements ?? {}).find(
    (candidate) => candidate.type === "LlmLimitsTabs",
  );
  if (!element) throw new Error("adminAiLimitsSpec has no LlmLimitsTabs element");
  return element.props as {
    title: string;
    description: string;
    tabsAriaLabel: string;
    actionsTabLabel: string;
    actionsTabDescription: string;
    tokensTabLabel: string;
    tokensTabDescription: string;
  };
})();

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <LlmLimitsTabs props={TABS_PROPS} emit={() => undefined}>
        <LlmLimitTab props={{ tab: "actions" }} emit={() => undefined}>
          <p>Actions body</p>
        </LlmLimitTab>
        <LlmLimitTab props={{ tab: "tokens" }} emit={() => undefined}>
          <p>Tokens body</p>
        </LlmLimitTab>
      </LlmLimitsTabs>,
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

describe("LlmLimitsTabs", () => {
  it("starts on Actions per run, hides Tokens & spend, and keeps both panels mounted", () => {
    expect(tabs().map((tab) => tab.textContent?.trim())).toEqual([
      TABS_PROPS.actionsTabLabel,
      TABS_PROPS.tokensTabLabel,
    ]);
    expect(tabs()[0]?.getAttribute("aria-selected")).toBe("true");
    expect(panels()[0]?.hidden).toBe(false);
    expect(panels()[1]?.hidden).toBe(true);
    expect(container.textContent).toContain(TABS_PROPS.actionsTabDescription);
    expect(container.textContent).toContain("Actions body");
    expect(container.textContent).toContain("Tokens body");
    expect(container.querySelector('[role="tablist"]')?.getAttribute("aria-label")).toBe(
      TABS_PROPS.tabsAriaLabel,
    );
    // WAI-ARIA: each tab's aria-controls resolves to its panel and each panel points back to its tab.
    tabs().forEach((tab, index) => {
      const panel = panels()[index] as HTMLElement;
      expect(tab.getAttribute("aria-controls")).toBe(panel.id);
      expect(panel.getAttribute("aria-labelledby")).toBe(tab.id);
    });
  });

  it("switches to Tokens & spend and swaps the description", () => {
    act(() => tabs()[1]?.click());
    expect(tabs()[1]?.getAttribute("aria-selected")).toBe("true");
    expect(panels()[1]?.hidden).toBe(false);
    expect(panels()[0]?.hidden).toBe(true);
    expect(container.textContent).toContain(TABS_PROPS.tokensTabDescription);
    expect(container.textContent).not.toContain(TABS_PROPS.actionsTabDescription);
  });

  it("renders nothing for an LlmLimitTab outside an LlmLimitsTabs context", () => {
    const other = document.createElement("div");
    document.body.append(other);
    const orphanRoot = createRoot(other);
    act(() => {
      orphanRoot.render(
        <LlmLimitTab props={{ tab: "actions" }} emit={() => undefined}>
          <p>Orphan</p>
        </LlmLimitTab>,
      );
    });
    expect(other.textContent).toBe("");
    act(() => orphanRoot.unmount());
    other.remove();
  });
});
