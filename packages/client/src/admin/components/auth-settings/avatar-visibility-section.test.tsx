// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AvatarVisibilitySection } from "./avatar-visibility-section";

/**
 * The tenant avatar visibility control (L60, RFC D13).
 *
 * Both policies are always named — this is a privacy decision, not a hidden default — and the warning is rendered only
 * while `public` is selected, because it describes the consequence of the current choice ("anyone can fetch it, and a
 * cache may serve it for up to five minutes after you switch back").
 */
let container: HTMLDivElement;
let root: Root;

const PROPS = {
  legend: "Profile photos",
  teamLabel: "Visible to signed-in team members only",
  publicLabel: "Public — anyone can fetch a profile photo",
  teamHint: "Only signed-in members of this store can load avatars.",
  publicWarning: "Public avatars can be fetched by anyone, and caches may keep one for 5 minutes.",
};

function render(visibility: "team" | "public", onChange = vi.fn()) {
  act(() => {
    root.render(
      <AvatarVisibilitySection avatarVisibility={visibility} {...PROPS} onChange={onChange} />,
    );
  });
  return onChange;
}

function radio(value: string): HTMLInputElement | null {
  return container.querySelector(`input[type="radio"][value="${value}"]`);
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

describe("AvatarVisibilitySection", () => {
  it("names both policies and checks the current one", () => {
    render("team");

    expect(container.textContent).toContain(PROPS.legend);
    expect(container.textContent).toContain(PROPS.teamLabel);
    expect(container.textContent).toContain(PROPS.publicLabel);
    expect(container.textContent).toContain(PROPS.teamHint);
    expect(radio("team")?.checked).toBe(true);
    expect(radio("public")?.checked).toBe(false);
  });

  it("does not warn while the team-only policy is selected", () => {
    render("team");

    expect(container.textContent).not.toContain(PROPS.publicWarning);
    expect(container.querySelector("[data-avatar-public-warning]")).toBeNull();
  });

  it("warns, visibly, only while public is selected", () => {
    render("public");

    expect(radio("public")?.checked).toBe(true);
    const warning = container.querySelector("[data-avatar-public-warning]");
    expect(warning?.textContent).toBe(PROPS.publicWarning);
    expect(warning?.getAttribute("role")).toBe("status");
  });

  it("reports a change to the caller (the form owns the save)", () => {
    const onChange = render("team");

    act(() => {
      radio("public")?.click();
    });

    expect(onChange).toHaveBeenCalledWith("public");
  });
});
