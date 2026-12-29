import { describe, expect, it } from "vitest";
import { safeRedirect } from "./login-form-types";

describe("safeRedirect", () => {
  it("accepts same-origin paths and rejects protocol-relative and absolute destinations", () => {
    expect(safeRedirect("/admin/settings/flags?q=checkout")).toBe(
      "/admin/settings/flags?q=checkout",
    );
    expect(safeRedirect("//evil.example/admin")).toBeNull();
    expect(safeRedirect("https://evil.example/admin")).toBeNull();
    expect(safeRedirect("javascript:alert(1)")).toBeNull();
    expect(safeRedirect(null)).toBeNull();
    expect(safeRedirect("")).toBeNull();
  });
});
