// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminAccessState } from "../../../auth/admin-access";
import { AdminWriteScope } from "./AdminWriteScope";

/**
 * ADMIN-ACCESS §5.6: three different situations, three different sentences.
 *
 * - the write is allowed            → controls usable
 * - the session denies the write    → the page stays readable, controls read-only ("You can view this page but not change it.")
 * - the session could not be read   → "We couldn't check your access." + Retry, never a role message
 *
 * The panel itself is never gated here: the server projected it, so it renders. Only the write surface changes.
 */

let container: HTMLDivElement;
let root: Root;

function render(state: AdminAccessState, onRetry = () => {}): void {
  act(() => {
    root.render(
      <AdminWriteScope state={state} onRetry={onRetry}>
        <p>Flag list</p>
        <button type="button">Turn on</button>
      </AdminWriteScope>,
    );
  });
}

function fieldset(): HTMLFieldSetElement | null {
  return container.querySelector("fieldset");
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

describe("AdminWriteScope", () => {
  it("offers a retry for an unverifiable session instead of claiming a missing role", () => {
    const retry = vi.fn();
    render("unavailable", retry);

    expect(container.textContent).toContain("We couldn't check your access.");
    expect(container.textContent).not.toMatch(/requires .* role/i);
    // The read surface is still there: an unknown session is not a denial of the page.
    expect(container.textContent).toContain("Flag list");
    expect(fieldset()?.disabled).toBe(true);

    const retryButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Retry",
    );
    expect(retryButton).toBeDefined();
    act(() => retryButton?.click());
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("keeps a denied page readable and says the page is read-only", () => {
    render("denied");

    expect(container.textContent).toContain("You can view this page but not change it.");
    expect(container.textContent).not.toMatch(/requires .* role/i);
    expect(container.textContent).toContain("Flag list");
    expect(fieldset()?.disabled).toBe(true);
  });

  it("leaves the controls usable when the session allows the write", () => {
    render("allowed");

    expect(container.textContent).not.toContain("We couldn't check your access.");
    expect(container.textContent).not.toContain("You can view this page but not change it.");
    expect(fieldset()?.disabled).toBe(false);
  });

  it("does not lock the surface while the session is still loading", () => {
    // Loading is transient and the server already projected the panel; the API guard still enforces writes.
    render("loading");

    expect(fieldset()?.disabled).toBe(false);
    expect(container.textContent).not.toContain("We couldn't check your access.");
  });
});
