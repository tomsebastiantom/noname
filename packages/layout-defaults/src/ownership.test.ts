import { describe, expect, it } from "vitest";
import { orgMayOwnLayout } from "./index";

/**
 * The single answer to "may an org own a copy of this layout?".
 *
 * The reader (`layouts.resolve`), the writer (layout service) and the housekeeping (`ensureLayoutDefaults`) all
 * consult this function, so they cannot disagree about a built-in page. A future "a store customises a built-in page"
 * feature changes this function (and the catalogue mark it reads), not the three call sites.
 */
describe("orgMayOwnLayout", () => {
  it("lets an org own its own pages: the tenant-owned key and tenant-created keys", () => {
    expect(orgMayOwnLayout("home")).toBe(true);
    expect(orgMayOwnLayout("custom_page")).toBe(true);
  });

  it("refuses every remaining build-owned layout: login, shells, public form page", () => {
    for (const key of [
      "login",
      "admin_shell",
      "visual_editor",
      "form_page",
    ]) {
      expect(orgMayOwnLayout(key)).toBe(false);
    }
    // Admin panel template keys are no longer layouts owned by either side: the page is a
    // platform-owned admin_panel record rendered in the admin shell.
    for (const key of ["admin_forms", "admin_orders", "admin_platform"]) {
      expect(orgMayOwnLayout(key)).toBe(true);
    }
  });
});
