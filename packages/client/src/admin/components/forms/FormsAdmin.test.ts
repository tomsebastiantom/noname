import { describe, expect, it } from "vitest";
import { missingViewTarget } from "./FormsAdmin";

/**
 * The "which views need a loaded form" rule (RFC-FORM-004 A3, P1-4).
 *
 * This is the regression that shipped: the AI view is the panel's **creation** mode and is entered from
 * the list with no form open, so requiring `activeForm` rendered "That form is no longer available."
 * underneath the prompt box on the primary entry point. The component cannot be rendered in this package
 * (no DOM environment and no `@json-render/react` provider in the test toolchain), so the rule is a pure
 * function with a test of its own rather than an inline condition nobody exercises.
 */
describe("missingViewTarget", () => {
  it("exempts the AI view: it is also the list's creation mode", () => {
    expect(missingViewTarget("ai", false)).toBe(false);
  });

  it("requires a form for every view that renders one", () => {
    for (const view of ["edit", "logic", "preview", "submissions", "share"] as const) {
      expect(missingViewTarget(view, false)).toBe(true);
      expect(missingViewTarget(view, true)).toBe(false);
    }
  });

  it("never shows the not-found label on the list", () => {
    expect(missingViewTarget("list", false)).toBe(false);
    expect(missingViewTarget("list", true)).toBe(false);
  });

  it("is never missing while the AI view has a form open either", () => {
    expect(missingViewTarget("ai", true)).toBe(false);
  });
});
