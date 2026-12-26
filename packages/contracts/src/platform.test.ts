import { describe, expect, it } from "vitest";
import {
  NOTIFICATION_TEMPLATE_REPAIR_RUN_STATES,
  notificationTemplateRepairRunStartSchema,
  notificationTemplateRepairRunStatusSchema,
  platformRouteTable,
} from "./platform";

describe("durable notification-template repair contract", () => {
  it("accepts the 202 run id and the full progress status", () => {
    expect(notificationTemplateRepairRunStartSchema.parse({ runId: "run-1" })).toEqual({
      runId: "run-1",
    });
    const status = {
      runId: "run-1",
      state: "completed_with_failures",
      actorId: "operator-1",
      cursor: "tenant-501",
      processed: 501,
      examined: 501,
      ensured: 500,
      failed: 1,
      noRecord: 0,
      skipped: 0,
      lastError: null,
      createdAt: "2026-12-26T12:00:00.000Z",
      startedAt: "2026-12-26T12:00:01.000Z",
      updatedAt: "2026-12-26T12:00:02.000Z",
      finishedAt: "2026-12-26T12:00:02.000Z",
    };
    expect(notificationTemplateRepairRunStatusSchema.parse(status)).toEqual(status);
  });

  it("rejects an unknown run state and negative counts", () => {
    const base = {
      runId: "run-1",
      state: "completed",
      actorId: "operator-1",
      cursor: null,
      processed: 1,
      examined: 1,
      ensured: 1,
      failed: 0,
      noRecord: 0,
      skipped: 0,
      lastError: null,
      createdAt: "2026-12-26T12:00:00.000Z",
      startedAt: "2026-12-26T12:00:01.000Z",
      updatedAt: "2026-12-26T12:00:02.000Z",
      finishedAt: "2026-12-26T12:00:02.000Z",
    };
    expect(
      notificationTemplateRepairRunStatusSchema.safeParse({ ...base, state: "done" }).success,
    ).toBe(false);
    expect(
      notificationTemplateRepairRunStatusSchema.safeParse({ ...base, examined: -1 }).success,
    ).toBe(false);
  });

  it("routes the start POST and status GET at the contracted paths", () => {
    expect(platformRouteTable.startNotificationTemplateRepairRun).toMatchObject({
      method: "POST",
      path: "/api/platform/tenants/notification-templates/repair-runs",
    });
    expect(platformRouteTable.getNotificationTemplateRepairRun).toMatchObject({
      method: "GET",
      path: "/api/platform/tenants/notification-templates/repair-runs/:runId",
    });
    expect(NOTIFICATION_TEMPLATE_REPAIR_RUN_STATES).toContain("completed_with_failures");
  });
});
