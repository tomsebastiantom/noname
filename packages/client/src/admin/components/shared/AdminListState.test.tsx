// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminListState, adminListPhase } from "./AdminListState";

let container: HTMLDivElement;
let root: Root;

function baseProps(overrides: Partial<Parameters<typeof AdminListState>[0]> = {}) {
  return {
    loading: false,
    itemCount: 0,
    loadingLabel: "Loading items",
    error: null,
    retryLabel: "Retry",
    onRetry: vi.fn(),
    emptyMessage: "No items yet.",
    noMatchesMessage: "No items match these filters.",
    clearFiltersLabel: "Clear filters",
    onClearFilters: vi.fn(),
    children: <p>Rows</p>,
    ...overrides,
  };
}

function render(overrides: Partial<Parameters<typeof AdminListState>[0]> = {}) {
  act(() => {
    root.render(<AdminListState {...baseProps(overrides)} />);
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("adminListPhase", () => {
  it("keeps rows visible, surfaces read errors, and distinguishes empty from no matches", () => {
    expect(adminListPhase({ loading: true, error: "down", itemCount: 1 })).toBe("ready");
    expect(adminListPhase({ loading: true, error: "down", itemCount: 0 })).toBe("error");
    expect(adminListPhase({ loading: true, error: null, itemCount: 0 })).toBe("loading");
    expect(adminListPhase({ loading: false, error: "down", itemCount: 0 })).toBe("error");
    expect(adminListPhase({ loading: false, itemCount: 0 })).toBe("empty");
    expect(adminListPhase({ loading: false, itemCount: 0, hasFilters: true })).toBe("noMatches");
  });
});

describe("AdminListState", () => {
  it("renders a labelled stable skeleton while loading", () => {
    render({ loading: true });
    const status = container.querySelector('[role="status"]');
    expect(status?.getAttribute("aria-label")).toBe("Loading items");
    expect(container.querySelectorAll(".animate-pulse").length).toBe(3);
    expect(container.textContent).not.toContain("No items yet.");
  });

  it("renders an empty state with the page-supplied next action", () => {
    render({ emptyAction: <button type="button">Create first item</button> });
    expect(container.textContent).toContain("No items yet.");
    expect(container.querySelector("button")?.textContent).toBe("Create first item");
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  it("renders no-matches with Clear filters", () => {
    const onClearFilters = vi.fn();
    render({ hasFilters: true, onClearFilters });
    expect(container.textContent).toContain("No items match these filters.");
    expect(container.textContent).not.toContain("No items yet.");
    act(() => (container.querySelector("button") as HTMLButtonElement).click());
    expect(onClearFilters).toHaveBeenCalledOnce();
  });

  it("renders an inline error with Retry", () => {
    const onRetry = vi.fn();
    render({ error: "Could not load items", onRetry });
    expect(container.textContent).toContain("Could not load items");
    act(() => (container.querySelector("button") as HTMLButtonElement).click());
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("keeps rows and pagination visible with an inline read error", () => {
    render({
      itemCount: 2,
      error: "Refresh failed",
      children: <p>Actual rows</p>,
      pagination: <button type="button">Next page</button>,
    });
    expect(container.textContent).toContain("Actual rows");
    expect(container.textContent).toContain("Refresh failed");
    expect(container.querySelectorAll("button")).toHaveLength(2);
  });
});
