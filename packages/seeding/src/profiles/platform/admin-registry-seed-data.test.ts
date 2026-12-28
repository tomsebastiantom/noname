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

describe("personal notification settings route guard", () => {
  it("targets the existing account route and does not add /admin/notifications", () => {
    const paths = ADMIN_ROUTE_SEEDS.map((seed) => seed.path);
    expect(paths).toContain("/admin/settings/account");
    expect(paths).not.toContain("/admin/notifications");
  });
});

describe("account routes", () => {
  it("keeps My account out of the sidebar on both surfaces", () => {
    for (const path of ["/admin/settings/account", "/admin/platform/account"]) {
      const seed = ADMIN_ROUTE_SEEDS.find((candidate) => candidate.path === path);
      expect(seed, path).toBeDefined();
      expect(seed?.profileMenu, path).toBe(true);
    }
    const alias = ADMIN_ROUTE_SEEDS.find(
      (candidate) => candidate.path === "/admin/settings/security",
    );
    expect(alias?.nav).toBe(false);
  });
});
