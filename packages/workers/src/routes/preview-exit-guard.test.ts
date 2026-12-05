import { describe, expect, it } from "vitest";
import { refusesCrossSitePreviewMutation } from "./preview-exit-guard";

describe("refusesCrossSitePreviewMutation", () => {
  it("refuses a cross-site POST to the preview exit path", () => {
    expect(refusesCrossSitePreviewMutation("POST", "/api/preview/exit", "cross-site")).toBe(true);
  });

  it("refuses a cross-site POST to a review approval, which records a decision", () => {
    // The approval route is public (the reviewer has no account) and mutates durable state: the form a
    // cross-site page could submit is exactly the attack this guard exists for.
    expect(
      refusesCrossSitePreviewMutation("POST", "/api/preview/share/abc.DEF/approval", "cross-site"),
    ).toBe(true);
    expect(
      refusesCrossSitePreviewMutation("POST", "/api/preview/share/abc.DEF/approval", "same-origin"),
    ).toBe(false);
  });

  it("allows same-origin, same-site and header-less callers", () => {
    expect(refusesCrossSitePreviewMutation("POST", "/api/preview/exit", "same-origin")).toBe(false);
    expect(refusesCrossSitePreviewMutation("POST", "/api/preview/exit", "same-site")).toBe(false);
    expect(refusesCrossSitePreviewMutation("POST", "/api/preview/exit", undefined)).toBe(false);
    expect(refusesCrossSitePreviewMutation("POST", "/api/preview/exit", "none")).toBe(false);
  });

  it("only applies to the guarded POST paths", () => {
    expect(refusesCrossSitePreviewMutation("GET", "/api/preview/exit", "cross-site")).toBe(false);
    expect(refusesCrossSitePreviewMutation("POST", "/api/preview/sessions", "cross-site")).toBe(
      false,
    );
    expect(refusesCrossSitePreviewMutation("POST", "/api/preview/session", "cross-site")).toBe(
      false,
    );
    // Revoke is authenticated (bearer), so a cross-site form cannot reach it; not guarded on purpose.
    expect(
      refusesCrossSitePreviewMutation("POST", "/api/preview/share/abc/revoke", "cross-site"),
    ).toBe(false);
    expect(
      refusesCrossSitePreviewMutation("POST", "/api/preview/share/abc/status", "cross-site"),
    ).toBe(false);
  });
});
