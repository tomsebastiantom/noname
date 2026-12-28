import { describe, expect, it } from "vitest";
import { adminNavIcon } from "./admin-nav-icons";

describe("adminNavIcon", () => {
  it("uses the navigation link's own icon metadata", () => {
    expect(adminNavIcon("workflow")).toBe("workflow");
  });

  it("uses the generic fallback for a null or omitted icon instead of a route path lookup", () => {
    expect(adminNavIcon(null)).toBe("panels");
    expect(adminNavIcon(undefined)).toBe("panels");
  });
});
