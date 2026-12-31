import { describe, expect, it } from "vitest";
import { authAccountRouteTable, authAccountPath } from "./auth-account";

describe("auth session transport routes", () => {
  it("exposes an org-independent logout path so logout works on localhost/unknown hosts", () => {
    expect(authAccountRouteTable.logout.method).toBe("POST");
    expect(authAccountRouteTable.logout.path).toBe("/api/auth/logout");
    expect(authAccountRouteTable.logout.path).not.toContain(":orgId");
  });

  it("exposes one dedicated refresh endpoint shared by the client and the edge", () => {
    expect(authAccountRouteTable.sessionRefresh.method).toBe("POST");
    expect(authAccountRouteTable.sessionRefresh.path).toBe("/api/auth/session/refresh");
  });

  it("keeps org-scoped auth account paths parameterized by :orgId", () => {
    expect(authAccountPath(authAccountRouteTable.login, "yogastore")).toBe(
      "/api/auth/yogastore/login",
    );
  });
});
