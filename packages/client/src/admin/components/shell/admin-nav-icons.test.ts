import { describe, expect, it } from "vitest";
import { adminRouteIcon } from "./admin-nav-icons";

describe("adminRouteIcon", () => {
  it("prefers the route's own icon metadata", () => {
    expect(adminRouteIcon("workflow", "/admin/settings/flags")).toBe("workflow");
  });

  it("falls back by href for records seeded before icons were filled", () => {
    expect(adminRouteIcon(null, "/admin/settings/flags")).toBe("flag");
    expect(adminRouteIcon(undefined, "/admin/settings/agents")).toBe("agent");
  });

  it("falls back to the neutral panel glyph for unknown routes", () => {
    expect(adminRouteIcon(null, "/admin/something-new")).toBe("panels");
  });
});
