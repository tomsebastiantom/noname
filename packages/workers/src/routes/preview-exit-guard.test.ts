import { describe, expect, it } from "vitest";
import { refusesCrossSitePreviewExit } from "./preview-exit-guard";

describe("refusesCrossSitePreviewExit", () => {
  it("refuses a cross-site POST to the preview exit path", () => {
    expect(refusesCrossSitePreviewExit("POST", "/api/preview/exit", "cross-site")).toBe(true);
  });

  it("allows same-origin, same-site and header-less callers", () => {
    expect(refusesCrossSitePreviewExit("POST", "/api/preview/exit", "same-origin")).toBe(false);
    expect(refusesCrossSitePreviewExit("POST", "/api/preview/exit", "same-site")).toBe(false);
    expect(refusesCrossSitePreviewExit("POST", "/api/preview/exit", undefined)).toBe(false);
    expect(refusesCrossSitePreviewExit("POST", "/api/preview/exit", "none")).toBe(false);
  });

  it("only applies to the exit path and POST", () => {
    expect(refusesCrossSitePreviewExit("GET", "/api/preview/exit", "cross-site")).toBe(false);
    expect(refusesCrossSitePreviewExit("POST", "/api/preview/sessions", "cross-site")).toBe(false);
    expect(refusesCrossSitePreviewExit("POST", "/api/preview/session", "cross-site")).toBe(false);
  });
});
