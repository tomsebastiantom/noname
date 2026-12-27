import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import {
  evidenceAuditSubjectPermissions,
  filterVisibleAudit,
} from "../domains/evidence/visibility";
import { type AdminOverviewDeps, buildAdminOverview } from "./admin-overview";

const NOW = new Date("2026-12-14T12:00:00.000Z");
const ALL_PERMISSIONS = [
  PERMISSIONS.INTEGRATIONS_MANAGE,
  PERMISSIONS.RUNTIME_READ,
  PERMISSIONS.CONTENT_DRAFT_WRITE,
  PERMISSIONS.CONTENT_PUBLISH,
  PERMISSIONS.AUTH_MANAGE,
  PERMISSIONS.SCOPE_MANAGE,
  PERMISSIONS.AUDIT_READ,
  PERMISSIONS.TENANT_MANAGE,
];
const COMMERCE_ORDERS_VIEW = "commerce:orders_view";

function baseSettings(requireMfa = true) {
  return {
    slug: "demo",
    auth: { requireMfaForAdmin: requireMfa },
  };
}

function makeDeps(overrides: Partial<AdminOverviewDeps> = {}): AdminOverviewDeps {
  const auditEvents = Array.from({ length: 12 }, (_, index) => ({
    id: `audit-${index}`,
    action: "document.published",
    actorType: "user",
    actorId: "user-1",
    subjectType: "content",
    subjectId: `doc-${index}`,
    recordedAt: new Date(NOW.getTime() - index * 1000),
  }));
  const base: AdminOverviewDeps = {
    probe: { current: async () => true },
    settings: { get: async () => baseSettings() },
    content: {
      countPublishedByType: async () => 1,
    },
    forms: {
      counts: async () => ({
        total: 11,
        submitted: 6,
        partial: 1,
        spam: 2,
        awaiting_payment: 2,
        paid: 3,
      }),
      countPublished: async () => 1,
    },
    notifications: {
      countFailedDeliveries: async () => 137,
      listScheduled: async () => ({
        items: [
          {
            id: "later",
            deliverAt: "2026-12-20T10:00:00.000Z",
            payload: { trigger: "form-submitted", email: "later@example.com" },
          },
          {
            id: "sooner",
            deliverAt: "2026-12-18T09:00:00.000Z",
            payload: { trigger: "order.paid", to: "sooner@example.com" },
          },
          {
            id: "unknown",
            deliverAt: "2026-12-19T09:00:00.000Z",
            payload: "not-an-object",
          },
        ],
        nextCursor: null,
      }),
    },
    webhooks: {
      countFailedOutboundDeliveries: async () => 4,
      countFailingSubscriptions: async () => 1,
    },
    workflows: {
      countRuns: async () => 205,
      backlog: async () => ({
        waiting: 4,
        due: 1,
        oldestWaitingAt: new Date("2026-12-13T10:00:00.000Z"),
        parkedOnChild: 2,
      }),
      listDocuments: async () => [{ status: "draft" }, { status: "published" }],
    },
    team: {
      listTeamUsers: async () => [
        { state: "USER_STATE_ACTIVE", role: "admin", mfaEnrolled: true },
        { state: "USER_STATE_ACTIVE", role: "editor", mfaEnrolled: false },
        { state: "USER_STATE_INACTIVE", role: "editor", mfaEnrolled: false },
      ],
    },
    audit: {
      listVisible: async (_orgId, permissions) =>
        filterVisibleAudit(
          auditEvents,
          evidenceAuditSubjectPermissions({ "commerce.order": COMMERCE_ORDERS_VIEW }),
          (permission) => permissions.has(permission),
        ),
    },
    commsReady: async () => true,
    now: () => NOW,
  };
  return { ...base, ...overrides };
}

async function build(
  permissions: readonly string[],
  deps: AdminOverviewDeps = makeDeps(),
  orgId = "org-1",
) {
  return buildAdminOverview({
    orgId,
    actor: { permissions },
    deps,
  });
}

describe("buildAdminOverview", () => {
  it("returns exact counts and all recommended sections for a fully permitted admin", async () => {
    const overview = await build(ALL_PERMISSIONS);

    expect(overview.generatedAt).toBe(NOW.toISOString());
    expect(overview.status?.components[0]).toEqual({ key: "database", status: "ok" });
    expect(overview.attentionState).toBe("ok");
    expect(overview.attention).toEqual([
      { id: "deliveries_failed", count: 137, href: "/admin/settings/integrations" },
      { id: "webhooks_failed", count: 4, href: "/admin/settings/integrations" },
      { id: "webhooks_failing", count: 1, href: "/admin/settings/integrations" },
      { id: "workflow_failed", count: 205, href: "/admin/workflows" },
      { id: "workflows_due", count: 1, href: "/admin/workflows" },
      { id: "forms_awaiting_payment", count: 2, href: "/admin/forms" },
      { id: "team_mfa_missing", count: 1, href: "/admin/settings/access" },
    ]);

    expect(overview.metricsState).toBe("ok");
    expect(overview.metrics).toEqual([
      { id: "forms_submitted", value: 6, href: "/admin/forms" },
      { id: "forms_paid", value: 3, href: "/admin/forms" },
      { id: "forms_partial", value: 1, href: "/admin/forms" },
      { id: "workflow_runs_waiting", value: 4, href: "/admin/workflows" },
      { id: "workflow_runs_due", value: 1, href: "/admin/workflows" },
      { id: "workflow_documents_draft", value: 1, href: "/admin/workflows" },
      { id: "team_members", value: 3, href: "/admin/settings/access" },
      { id: "team_mfa_missing", value: 1, href: "/admin/settings/access" },
    ]);

    expect(overview.setupState).toBe("ok");
    expect(overview.setup).toEqual([
      { id: "email_provider", done: true, href: "/admin/settings/integrations" },
      { id: "notification_template", done: true, href: "/admin/content/notification_email" },
      { id: "first_form", done: true, href: "/admin/forms" },
      { id: "mfa_policy", done: true, href: "/admin/settings/auth" },
      { id: "site_address", done: true, href: "/admin/settings/domain" },
    ]);

    expect(overview.scheduledState).toBe("ok");
    expect(overview.scheduled).toEqual([
      {
        id: "sooner",
        deliverAt: "2026-12-18T09:00:00.000Z",
        to: "sooner@example.com",
        trigger: "order.paid",
      },
      {
        id: "unknown",
        deliverAt: "2026-12-19T09:00:00.000Z",
        to: null,
        trigger: null,
      },
      {
        id: "later",
        deliverAt: "2026-12-20T10:00:00.000Z",
        to: "later@example.com",
        trigger: "form-submitted",
      },
    ]);

    expect(overview.backlogState).toBe("ok");
    expect(overview.backlog).toEqual({
      waiting: 4,
      due: 1,
      oldestWaitingAt: "2026-12-13T10:00:00.000Z",
      parkedOnChild: 2,
    });

    expect(overview.activityState).toBe("ok");
    expect(overview.activity).toHaveLength(8);
    expect(overview.activity[0]?.subjectId).toBe("doc-0");

    expect(overview.partialError).toBe(false);
  });

  it("does not read the personal inbox", async () => {
    const deps = makeDeps();
    const listInbox = vi.fn(async () => {
      throw new Error("inbox list must not be read by the admin overview");
    });
    const countUnreadInbox = vi.fn(async () => {
      throw new Error("inbox count must not be read by the admin overview");
    });
    const notifications = {
      ...deps.notifications,
      listInbox,
      countUnreadInbox,
    } as unknown as AdminOverviewDeps["notifications"];

    const overview = await build(ALL_PERMISSIONS, makeDeps({ notifications }));

    expect(listInbox).not.toHaveBeenCalled();
    expect(countUnreadInbox).not.toHaveBeenCalled();
    expect(overview).not.toHaveProperty("notifications");
    expect(overview).not.toHaveProperty("notificationsState");
    expect(overview.partialError).toBe(false);
  });

  it("has the workflow backlog scoped to the caller's org", async () => {
    const backlog = vi.fn(async () => ({
      waiting: 0,
      due: 0,
      oldestWaitingAt: null,
      parkedOnChild: 0,
    }));
    await build(
      ALL_PERMISSIONS,
      makeDeps({ workflows: { ...makeDeps().workflows, backlog } }),
      "org-42",
    );
    expect(backlog).toHaveBeenCalledWith("org-42");
  });

  it("does not count an unknown MFA read as a missing factor", async () => {
    const overview = await build(
      ALL_PERMISSIONS,
      makeDeps({
        team: {
          listTeamUsers: async () => [
            { state: "USER_STATE_ACTIVE", role: "editor", mfaEnrolled: null },
          ],
        },
      }),
    );

    expect(overview.metrics.find((metric) => metric.id === "team_mfa_missing")?.value).toBe(0);
    expect(overview.attention.find((entry) => entry.id === "team_mfa_missing")?.count ?? 0).toBe(0);
  });

  it("keeps commerce audit rows out of the activity feed without the vertical permission", async () => {
    const auditEvents = [
      {
        id: "commerce-event",
        action: "commerce.order.created",
        actorType: "user",
        actorId: "user-1",
        subjectType: "commerce.order",
        subjectId: "order-1",
        recordedAt: NOW,
      },
      {
        id: "site-event",
        action: "tenant.slug.changed",
        actorType: "user",
        actorId: "user-1",
        subjectType: "tenant.storefront",
        subjectId: "org-1",
        recordedAt: NOW,
      },
    ];
    const deps = makeDeps({
      audit: {
        listVisible: async (_orgId, permissions) =>
          filterVisibleAudit(
            auditEvents,
            evidenceAuditSubjectPermissions({ "commerce.order": COMMERCE_ORDERS_VIEW }),
            (permission) => permissions.has(permission),
          ),
      },
    });

    const auditOnly = await build([PERMISSIONS.AUDIT_READ], deps);
    expect(auditOnly.activity.map((event) => event.id)).toEqual(["site-event"]);

    const withOrders = await build([PERMISSIONS.AUDIT_READ, COMMERCE_ORDERS_VIEW], deps);
    expect(withOrders.activity.map((event) => event.id)).toEqual(["commerce-event", "site-event"]);
  });

  it("skips every domain read the caller lacks permission for", async () => {
    const deps = makeDeps();
    const countFailedDeliveries = vi.fn(deps.notifications.countFailedDeliveries);
    const listScheduled = vi.fn(deps.notifications.listScheduled);
    const countFailedOutboundDeliveries = vi.fn(deps.webhooks.countFailedOutboundDeliveries);
    const countFailingSubscriptions = vi.fn(deps.webhooks.countFailingSubscriptions);
    const countRuns = vi.fn(deps.workflows.countRuns);
    const backlog = vi.fn(deps.workflows.backlog);
    const listDocuments = vi.fn(deps.workflows.listDocuments);
    const counts = vi.fn(deps.forms.counts);
    const countPublished = vi.fn(deps.forms.countPublished);
    const countPublishedByType = vi.fn(deps.content.countPublishedByType);
    const listVisible = vi.fn(deps.audit.listVisible);
    const listTeamUsers = vi.fn(deps.team.listTeamUsers);
    const commsReady = vi.fn(deps.commsReady);
    const overview = await build(
      [PERMISSIONS.ANALYTICS_VIEW],
      makeDeps({
        notifications: {
          ...deps.notifications,
          countFailedDeliveries,
          listScheduled,
        },
        webhooks: {
          ...deps.webhooks,
          countFailedOutboundDeliveries,
          countFailingSubscriptions,
        },
        workflows: { ...deps.workflows, countRuns, backlog, listDocuments },
        forms: { ...deps.forms, counts, countPublished },
        content: { countPublishedByType },
        audit: { listVisible },
        team: { listTeamUsers },
        commsReady,
      }),
    );

    expect(countFailedDeliveries).not.toHaveBeenCalled();
    expect(listScheduled).not.toHaveBeenCalled();
    expect(countFailedOutboundDeliveries).not.toHaveBeenCalled();
    expect(countFailingSubscriptions).not.toHaveBeenCalled();
    expect(countRuns).not.toHaveBeenCalled();
    expect(backlog).not.toHaveBeenCalled();
    expect(listDocuments).not.toHaveBeenCalled();
    expect(counts).not.toHaveBeenCalled();
    expect(countPublished).not.toHaveBeenCalled();
    expect(countPublishedByType).not.toHaveBeenCalled();
    expect(listVisible).not.toHaveBeenCalled();
    expect(listTeamUsers).not.toHaveBeenCalled();
    expect(commsReady).not.toHaveBeenCalled();
    expect(overview.attentionState).toBe("unavailable");
    expect(overview.metricsState).toBe("unavailable");
    expect(overview.setupState).toBe("unavailable");
    expect(overview.scheduledState).toBe("unavailable");
    expect(overview.backlogState).toBe("unavailable");
    expect(overview.activityState).toBe("unavailable");
    // The shared status is not domain-gated.
    expect(overview.status).not.toBeNull();
  });

  it("shows only the sections an integrations-only operator can open", async () => {
    const overview = await build([PERMISSIONS.INTEGRATIONS_MANAGE]);
    expect(overview.attention).toEqual([
      { id: "deliveries_failed", count: 137, href: "/admin/settings/integrations" },
      { id: "webhooks_failed", count: 4, href: "/admin/settings/integrations" },
      { id: "webhooks_failing", count: 1, href: "/admin/settings/integrations" },
    ]);
    expect(overview.attentionState).toBe("ok");
    expect(overview.metricsState).toBe("unavailable");
    expect(overview.setup).toEqual([
      { id: "email_provider", done: true, href: "/admin/settings/integrations" },
    ]);
    expect(overview.backlogState).toBe("unavailable");
  });

  it("does not read the team roster unless the org requires MFA", async () => {
    const deps = makeDeps();
    const listTeamUsers = vi.fn(deps.team.listTeamUsers);
    const overview = await build(
      ALL_PERMISSIONS,
      makeDeps({
        settings: { get: async () => baseSettings(false) },
        team: { listTeamUsers },
      }),
    );
    expect(listTeamUsers).not.toHaveBeenCalled();
    expect(overview.attention.some((item) => item.id === "team_mfa_missing")).toBe(false);
    expect(overview.metrics.some((metric) => metric.id.startsWith("team_"))).toBe(false);
    expect(overview.setup.find((item) => item.id === "mfa_policy")).toEqual({
      id: "mfa_policy",
      done: false,
      href: "/admin/settings/auth",
    });
    expect(overview.attentionState).toBe("ok");
    expect(overview.partialError).toBe(false);
  });

  it("gates the publish setup items on content publish, not draft write", async () => {
    const deps = makeDeps();
    const countPublished = vi.fn(deps.forms.countPublished);
    const countPublishedByType = vi.fn(deps.content.countPublishedByType);
    const delegated = makeDeps({
      forms: { ...deps.forms, countPublished },
      content: { countPublishedByType },
    });

    const editor = await build([PERMISSIONS.CONTENT_DRAFT_WRITE], delegated);
    expect(editor.setupState).toBe("unavailable");
    expect(editor.setup).toEqual([]);
    expect(countPublished).not.toHaveBeenCalled();
    expect(countPublishedByType).not.toHaveBeenCalled();

    const publisher = await build(
      [PERMISSIONS.CONTENT_DRAFT_WRITE, PERMISSIONS.CONTENT_PUBLISH],
      delegated,
    );
    expect(publisher.setupState).toBe("ok");
    expect(publisher.setup).toEqual([
      { id: "notification_template", done: true, href: "/admin/content/notification_email" },
      { id: "first_form", done: true, href: "/admin/forms" },
    ]);
    expect(countPublished).toHaveBeenCalledTimes(1);
    expect(countPublishedByType).toHaveBeenCalledTimes(1);
  });

  it("uses the comms readiness rule for the email-provider setup item", async () => {
    const ready = await build(ALL_PERMISSIONS, makeDeps({ commsReady: async () => true }));
    expect(ready.setup.find((item) => item.id === "email_provider")?.done).toBe(true);
    const notReady = await build(ALL_PERMISSIONS, makeDeps({ commsReady: async () => false }));
    expect(notReady.setup.find((item) => item.id === "email_provider")?.done).toBe(false);
  });

  it("reports the exact failing-subscription count without paging the list", async () => {
    const overview = await build(
      [PERMISSIONS.INTEGRATIONS_MANAGE],
      makeDeps({
        webhooks: {
          countFailedOutboundDeliveries: async () => 0,
          countFailingSubscriptions: async () => 207,
        },
      }),
    );
    expect(overview.attention).toEqual([
      { id: "deliveries_failed", count: 137, href: "/admin/settings/integrations" },
      {
        id: "webhooks_failing",
        count: 207,
        href: "/admin/settings/integrations",
      },
    ]);
  });

  it("keeps the other sections when one source fails and marks the page partial", async () => {
    const deps = makeDeps();
    const overview = await build(
      ALL_PERMISSIONS,
      makeDeps({
        notifications: {
          ...deps.notifications,
          countFailedDeliveries: async () => {
            throw new Error("database unavailable");
          },
        },
      }),
    );
    expect(overview.partialError).toBe(true);
    expect(overview.attentionState).toBe("ok");
    expect(overview.attention.some((item) => item.id === "deliveries_failed")).toBe(false);
    expect(overview.attention.some((item) => item.id === "workflow_failed")).toBe(true);
    expect(overview.metricsState).toBe("ok");
    expect(overview.status).not.toBeNull();
  });

  it("reports a section error instead of an all-clear when every allowed source fails", async () => {
    const deps = makeDeps();
    const overview = await build(
      [PERMISSIONS.INTEGRATIONS_MANAGE, PERMISSIONS.RUNTIME_READ],
      makeDeps({
        notifications: {
          ...deps.notifications,
          countFailedDeliveries: async () => {
            throw new Error("down");
          },
          listScheduled: async () => {
            throw new Error("down");
          },
        },
        webhooks: {
          ...deps.webhooks,
          countFailedOutboundDeliveries: async () => {
            throw new Error("down");
          },
          countFailingSubscriptions: async () => {
            throw new Error("down");
          },
        },
        workflows: {
          ...deps.workflows,
          countRuns: async () => {
            throw new Error("down");
          },
          backlog: async () => {
            throw new Error("down");
          },
        },
      }),
    );
    expect(overview.attentionState).toBe("error");
    expect(overview.attention).toEqual([]);
    expect(overview.partialError).toBe(true);
    expect(overview.status).not.toBeNull();
  });
});
