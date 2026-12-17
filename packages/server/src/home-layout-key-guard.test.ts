import fs from "node:fs";
import path from "node:path";
import { HOME_LAYOUT_KEY } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";
import { layoutKeyViolations, staleAllowlistEntries } from "./home-layout-key.test-helper";

/**
 * LAY-06: the `home` layout key has one spelling, and the guard forbids literals rather than the *correct* literal.
 *
 * Three seeding profiles legitimately write the same tenant-owned key, and a typo saves a second document under a different key while the
 * storefront keeps serving the old one. Nothing type-checks a string, so this does — including the mistyped case, which a pattern list of
 * known literals could never catch.
 */
const ROOT = path.resolve(__dirname, "../../..");

describe("home layout key has one spelling", () => {
  it("spells the constant once", () => {
    expect(HOME_LAYOUT_KEY).toBe("home");
  });

  it("takes the constant wherever the layout key is written, never a literal", () => {
    expect(layoutKeyViolations()).toEqual([]);
  });

  it("keeps its allowlist honest, with a reason per entry", () => {
    expect(staleAllowlistEntries()).toEqual([]);
  });

  it("keeps admin nav ids in the seeded manifest, not the label table", () => {
    const labels = fs.readFileSync(
      path.join(ROOT, "packages/layout-defaults/src/labels.ts"),
      "utf8",
    );
    // Admin nav ids/hrefs are seeded admin_route records now; the layout-key guard must not need
    // an exemption for a static nav label that no longer exists.
    expect(labels).not.toContain('{ id: "home", href: "/admin" }');
  });
});
