import fs from "node:fs";
import path from "node:path";
import { HOME_LAYOUT_KEY } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";

/**
 * LAY-06: the recorded precedence for the tenant-owned `home` layout.
 *
 * Both writing profiles use the constant (the guard in `server/src/home-layout-key-guard.test.ts` enforces that for every layout key), and the
 * seed order is read from `seed-steps.ts` (extracted from `cli.ts` so the order is testable) rather than restated here: for profile `full`, platform runs before commerce — which is what makes commerce
 * the owner of `home`.
 *
 * What this cannot show is the database outcome; the fixture-store assertion in the plan would need the profiles' HTTP client to be injectable,
 * and it is not. That gap is recorded on the register row instead of being implied away.
 */
const ROOT = path.resolve(__dirname, "../../..");
const read = (relative: string) => fs.readFileSync(path.join(ROOT, relative), "utf8");

describe("home layout precedence", () => {
  it("has both writing profiles target the constant", () => {
    expect(read("packages/seeding/src/profiles/platform/index.ts")).toMatch(
      /upsertLayout\(HOME_LAYOUT_KEY/,
    );
    expect(read("packages/seeding/src/profiles/commerce/index.ts")).toMatch(
      /publishCommerceLayout\(HOME_LAYOUT_KEY/,
    );
  });

  it("runs the platform demo before commerce in the seed order", () => {
    const steps = read("packages/seeding/src/seed-steps.ts");
    const platformAt = steps.indexOf('id: "platform"');
    const commerceAt = steps.indexOf('id: "commerce"');

    expect(platformAt).toBeGreaterThan(-1);
    expect(commerceAt).toBeGreaterThan(platformAt);
  });

  it("uses the one declared key", () => {
    expect(HOME_LAYOUT_KEY).toBe("home");
  });
});
