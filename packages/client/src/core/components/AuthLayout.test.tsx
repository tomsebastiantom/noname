// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthLayout } from "./AuthLayout";

let container: HTMLDivElement;
let root: Root;

function render(layout: "centered" | "split") {
  act(() => {
    root.render(
      <AuthLayout
        props={{ layout, brandTitle: "Yoga Store", brandSubtitle: "Members" }}
        emit={() => undefined}
      >
        <div>Sign in</div>
      </AuthLayout>,
    );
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

describe("AuthLayout", () => {
  it("renders the split brand panel at every viewport size, not only desktop", () => {
    render("split");

    const aside = container.querySelector("aside");
    expect(aside).not.toBeNull();
    expect(aside?.textContent).toContain("Yoga Store");
    // The old `hidden lg:flex` made split look identical to centered below the lg breakpoint.
    expect(aside?.className).not.toMatch(/(^|\s)hidden(\s|$)/);
    expect(container.textContent).toContain("Sign in");
  });

  it("renders the centered brand heading above the form", () => {
    render("centered");

    expect(container.querySelector("aside")).toBeNull();
    expect(container.textContent).toContain("Yoga Store");
    expect(container.textContent).toContain("Members");
    expect(container.textContent).toContain("Sign in");
  });
});
