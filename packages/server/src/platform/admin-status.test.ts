import { describe, expect, it } from "vitest";
import { type AdminStatusInput, buildAdminStatus } from "./admin-status";

function input(overrides: Partial<AdminStatusInput> = {}): AdminStatusInput {
  return {
    databaseOk: true,
    draining: false,
    redis: { degraded: false, subsystems: { "event-bus": true } },
    analytics: { ready: true, attempts: 1, lastError: null },
    analyticsSchemaBehind: false,
    checkedAt: "2026-12-14T00:00:00.000Z",
    ...overrides,
  };
}

describe("admin status snapshot", () => {
  it("is operational when every component answers", () => {
    expect(buildAdminStatus(input())).toMatchObject({
      status: "ok",
      components: [
        { key: "database", status: "ok" },
        { key: "event_bus", status: "ok" },
        { key: "analytics", status: "ok" },
      ],
    });
  });

  it("reports an unreachable database as down", () => {
    const snapshot = buildAdminStatus(input({ databaseOk: false }));
    expect(snapshot.status).toBe("down");
    expect(snapshot.components.find((component) => component.key === "database")?.status).toBe(
      "down",
    );
  });

  it("degrades for a Redis fan-out outage, analytics outage or schema drift", () => {
    expect(buildAdminStatus(input({ redis: { degraded: true, subsystems: {} } })).status).toBe(
      "degraded",
    );
    expect(
      buildAdminStatus(input({ analytics: { ready: false, attempts: 2, lastError: "x" } })).status,
    ).toBe("degraded");
    expect(buildAdminStatus(input({ analyticsSchemaBehind: true })).status).toBe("degraded");
  });

  it("degrades while the replica drains", () => {
    expect(buildAdminStatus(input({ draining: true })).status).toBe("degraded");
  });
});
