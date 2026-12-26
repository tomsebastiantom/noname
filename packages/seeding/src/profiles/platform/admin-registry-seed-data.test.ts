import { describe, expect, it } from "vitest";
import { ADMIN_ROUTE_SEEDS } from "./admin-registry-seed-data";

describe("admin route icon seeds", () => {
  it("gives every nav route an icon so the collapsible rail can render it", () => {
    const missing = ADMIN_ROUTE_SEEDS.filter((seed) => seed.nav && !seed.icon).map(
      (seed) => seed.key,
    );
    expect(missing).toEqual([]);
  });
});
