import { describe, expect, it } from "vitest";
import { loginSpec } from "./specs";

/**
 * Branding is tenant data, applied by the login-branding overlay. The catalogue used to hardcode
 * `brandTitle: "Noname"` / `brandSubtitle: "Platform demo"`, so every tenant that had not configured its own
 * branding showed the platform's demo copy.
 */
describe("login spec branding", () => {
  it("carries no platform branding", () => {
    const serialized = JSON.stringify(loginSpec);

    expect(serialized).not.toContain("Noname");
    expect(serialized).not.toContain("Platform demo");
    expect(serialized).not.toMatch(/"brandTitle"/);
    expect(serialized).not.toMatch(/"brandSubtitle"/);
  });

  it("keeps the layout shape the overlay patches", () => {
    const page = loginSpec.elements.page;

    expect(page?.type).toBe("AuthLayout");
    expect(page?.props).toMatchObject({ layout: "centered" });
  });
});
