import { describe, expect, it } from "vitest";
import { adminOverviewSchema } from "./admin-overview";

const empty = {
  generatedAt: "2026-12-14T12:00:00.000Z",
  status: null,
  attention: [{ id: "deliveries_failed", count: 3, href: "/admin/settings/integrations" }],
  attentionState: "ok",
  partialError: false,
  metrics: [{ id: "forms_submitted", value: 2, href: "/admin/forms" }],
  metricsState: "ok",
  activity: [
    {
      id: "audit-1",
      action: "document.published",
      actorType: "user",
      actorId: "user-1",
      subjectType: "content",
      subjectId: "doc-1",
      at: "2026-12-14T11:00:00.000Z",
    },
  ],
  activityState: "ok",
  notifications: {
    unread: 1,
    items: [
      {
        id: "inbox-1",
        title: "Order paid",
        body: "An order was paid.",
        createdAt: "2026-12-14T10:00:00.000Z",
        read: false,
      },
    ],
  },
  notificationsState: "ok",
  scheduled: [{ id: "send-1", deliverAt: "2026-12-15T10:00:00.000Z", to: null, trigger: null }],
  scheduledState: "ok",
  backlog: { waiting: 1, due: 0, oldestWaitingAt: null, parkedOnChild: 0 },
  backlogState: "ok",
  setup: [{ id: "first_form", done: false, href: "/admin/forms" }],
  setupState: "ok",
} as const;

describe("admin overview contract", () => {
  it("parses the aggregate and its linkable metric shape", () => {
    const parsed = adminOverviewSchema.parse(empty);
    expect(parsed.metrics[0]?.href).toBe("/admin/forms");
    expect(parsed.status).toBeNull();
  });

  it("rejects a metric without its drill-down link and an unknown section state", () => {
    expect(
      adminOverviewSchema.safeParse({
        ...empty,
        metrics: [{ id: "forms_submitted", value: 2 }],
      }).success,
    ).toBe(false);
    expect(adminOverviewSchema.safeParse({ ...empty, attentionState: "gone" }).success).toBe(false);
  });
});
