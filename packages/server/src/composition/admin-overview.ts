import {
  ACTION_PERMISSIONS,
  ADMIN_ROUTE_PERMISSIONS,
  matchesPermissionRule,
  PERMISSIONS,
  type PermissionRule,
} from "@noname/auth";
import type {
  AdminOverviewActivityItem,
  AdminOverviewAttentionItem,
  AdminOverviewBacklog,
  AdminOverviewDto,
  AdminOverviewMetric,
  AdminOverviewNotificationItem,
  AdminOverviewScheduledSend,
  AdminOverviewSectionState,
  AdminOverviewSetupItem,
} from "@noname/contracts";
import { ACCESS_ROUTE_PATHS } from "@noname/layout-defaults";
import { WORKFLOW_READ_CAPABILITY } from "../domains/workflows/lifecycle";
import { noteSwallowed } from "../platform/swallowed";
import { readAdminStatus } from "./admin-status";

/**
 * The admin overview's read model: one permission-filtered aggregate over the owning domains.
 *
 * The page used to fan out from the browser to every panel's list endpoint and count a capped page (`+` when the page
 * filled). This builder asks each owning service for the number the overview actually renders: grouped SQL counts
 * for deliveries/webhooks/forms, the run store's dedicated failed-run count, the org-scoped workflow backlog, document counts for
 * the setup checklist, and the caller's own inbox. Every source checks the same authority its panel route checks; a
 * refused/absent source is `unavailable`, a failed one is `error`, and one failure never blanks the rest of the page.
 *
 * Type shapes here are structural on purpose: composition adapts services, it does not own their DTOs.
 */
type OverviewSettings = {
  slug: string | null;
  auth?: { requireMfaForAdmin?: boolean } | null;
};

type OverviewTeamUser = {
  state: string;
  role: string;
  /** Null is an unknown factors read; only an explicit false is a missing MFA factor. */
  mfaEnrolled: boolean | null;
};

type OverviewAuditEvent = {
  id: string;
  action: string;
  actorType: string;
  actorId?: string | null;
  subjectType: string;
  subjectId: string;
  recordedAt: Date;
};

type OverviewSubmissionCounts = {
  total: number;
  submitted: number;
  partial: number;
  spam: number;
  awaiting_payment: number;
  paid: number;
};

export type AdminOverviewDeps = {
  probe: { current(): Promise<boolean> };
  settings: { get(orgId: string): Promise<OverviewSettings> };
  content: {
    countPublishedByType(orgId: string, type: string): Promise<number>;
  };
  forms: {
    counts(orgId: string): Promise<OverviewSubmissionCounts>;
    countPublished(orgId: string): Promise<number>;
  };
  notifications: {
    countFailedDeliveries(orgId: string): Promise<number>;
    listScheduled(
      orgId: string,
      page: { limit: number; position: readonly [string, string] | null },
    ): Promise<{
      items: Array<{ id: string; deliverAt: string; payload: unknown }>;
      nextCursor: string | null;
    }>;
    listInbox(
      orgId: string,
      userId: string,
      query: { unreadOnly?: boolean },
      page: { limit: number; position: readonly [string, string] | null },
    ): Promise<{
      items: Array<{
        id: string;
        title: string;
        body: string;
        createdAt: Date;
        readAt: Date | null;
      }>;
      nextCursor: string | null;
    }>;
    countUnreadInbox(orgId: string, userId: string): Promise<number>;
  };
  webhooks: {
    countFailedOutboundDeliveries(orgId: string): Promise<number>;
    countFailingSubscriptions(orgId: string): Promise<number>;
  };
  workflows: {
    /** Narrow exact metric: the run list page carries no total. */
    countRuns(orgId: string, filter: { status: "failed" }): Promise<number>;
    backlog(orgId: string): Promise<{
      waiting: number;
      due: number;
      oldestWaitingAt: Date | null;
      parkedOnChild: number;
    }>;
    listDocuments(orgId: string): Promise<Array<{ status: string }>>;
  };
  team: { listTeamUsers(orgId: string): Promise<OverviewTeamUser[]> };
  audit: {
    listVisible(orgId: string, permissions: ReadonlySet<string>): Promise<OverviewAuditEvent[]>;
  };
  /** The integrations service's readiness rule: resolvable credentials plus a From address. */
  commsReady(orgId: string): Promise<boolean>;
  now?: () => Date;
};

export type AdminOverviewActor = {
  userId: string;
  permissions: readonly string[];
  verticalPermissions?: readonly string[];
};

/**
 * Each source reuses the authority the owning surface already declares:
 * - route/panel rules from `ADMIN_ROUTE_PERMISSIONS` (integration, forms, team, auth, domain),
 * - `WORKFLOW_READ_CAPABILITY` for workflow reads (the workflow route's reader capability),
 * - the publish action rule for the two "publish …" setup items (drafters cannot complete them),
 * - `audit:read` for the tenant audit stream (the same guard `/api/evidence/audit` applies).
 */
const RULES = {
  integrations: ADMIN_ROUTE_PERMISSIONS.integrations!,
  forms: ADMIN_ROUTE_PERMISSIONS.forms!,
  workflows: { all: [WORKFLOW_READ_CAPABILITY] },
  team: ADMIN_ROUTE_PERMISSIONS.access!,
  audit: { all: [PERMISSIONS.AUDIT_READ] },
  publish: ACTION_PERMISSIONS.publishContentEntry!,
  authManage: ADMIN_ROUTE_PERMISSIONS.auth!,
  tenantManage: ADMIN_ROUTE_PERMISSIONS.domain!,
} satisfies Record<string, PermissionRule>;

const ACTIVITY_LIMIT = 8;
const INBOX_LIMIT = 5;

type Outcome<T> = { state: "ok"; value: T } | { state: "unavailable" } | { state: "error" };

async function readSource<T>(
  allowed: boolean,
  name: string,
  read: () => Promise<T>,
): Promise<Outcome<T>> {
  if (!allowed) return { state: "unavailable" };
  try {
    return { state: "ok", value: await read() };
  } catch (cause) {
    noteSwallowed(`admin-overview.${name}`, cause);
    return { state: "error" };
  }
}

function combine(outcomes: readonly Outcome<unknown>[]): {
  state: AdminOverviewSectionState;
  partialError: boolean;
} {
  const anyOk = outcomes.some((outcome) => outcome.state === "ok");
  const anyError = outcomes.some((outcome) => outcome.state === "error");
  if (anyOk) return { state: "ok", partialError: anyError };
  if (anyError) return { state: "error", partialError: true };
  return { state: "unavailable", partialError: false };
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function scheduledDestination(payload: unknown): string | null {
  const record = recordOf(payload);
  if (!record) return null;
  return (
    readString(record.to) ??
    readString(record.email) ??
    readString(record.phone) ??
    readString(record.toAddress)
  );
}

function scheduledTrigger(payload: unknown): string | null {
  return readString(recordOf(payload)?.trigger);
}

function toActivityItem(event: OverviewAuditEvent): AdminOverviewActivityItem {
  return {
    id: event.id,
    action: event.action,
    actorType: event.actorType,
    actorId: event.actorId ?? null,
    subjectType: event.subjectType,
    subjectId: event.subjectId,
    at: event.recordedAt.toISOString(),
  };
}

export async function buildAdminOverview(input: {
  orgId: string;
  actor: AdminOverviewActor;
  deps: AdminOverviewDeps;
}): Promise<AdminOverviewDto> {
  const { orgId, actor, deps } = input;
  const permissions = new Set<string>([...actor.permissions, ...(actor.verticalPermissions ?? [])]);
  const can = (rule: PermissionRule) => matchesPermissionRule(rule, permissions);
  const canIntegrations = can(RULES.integrations);
  const canWorkflows = can(RULES.workflows);
  const canForms = can(RULES.forms);
  const canPublish = can(RULES.publish);
  const canTeam = can(RULES.team);
  const canAudit = can(RULES.audit);

  const settingsOutcome = await readSource(true, "settings", () => deps.settings.get(orgId));
  const settings = settingsOutcome.state === "ok" ? settingsOutcome.value : null;
  const requireMfa = settings?.auth?.requireMfaForAdmin === true;

  const allOutcomes: Outcome<unknown>[] = [settingsOutcome];

  const [
    inboxOutcome,
    statusOutcome,
    commsReadyOutcome,
    deliveryOutcome,
    scheduledOutcome,
    webhookFailedOutcome,
    webhookSubsOutcome,
    workflowFailedOutcome,
    backlogOutcome,
    workflowDocsOutcome,
    formCountsOutcome,
    formsPublishedOutcome,
    templatesOutcome,
    auditOutcome,
    teamOutcome,
  ] = await Promise.all([
    readSource(true, "inbox", async () => {
      const [unread, inbox] = await Promise.all([
        deps.notifications.countUnreadInbox(orgId, actor.userId),
        deps.notifications.listInbox(
          orgId,
          actor.userId,
          {},
          { limit: INBOX_LIMIT, position: null },
        ),
      ]);
      const mapped: AdminOverviewNotificationItem[] = inbox.items.map((item) => ({
        id: item.id,
        title: item.title,
        body: item.body,
        createdAt: item.createdAt.toISOString(),
        read: item.readAt !== null,
      }));
      return { unread, items: mapped };
    }),
    readSource(true, "status", () => readAdminStatus(deps.probe)),
    readSource(canIntegrations, "comms-ready", () => deps.commsReady(orgId)),
    readSource(canIntegrations, "deliveries", () =>
      deps.notifications.countFailedDeliveries(orgId),
    ),
    readSource(canIntegrations, "scheduled", () =>
      deps.notifications.listScheduled(orgId, { limit: 5, position: null }),
    ),
    readSource(canIntegrations, "webhook-failed", () =>
      deps.webhooks.countFailedOutboundDeliveries(orgId),
    ),
    readSource(canIntegrations, "webhook-subscriptions", () =>
      deps.webhooks.countFailingSubscriptions(orgId),
    ),
    readSource(canWorkflows, "workflow-failed", () =>
      deps.workflows.countRuns(orgId, { status: "failed" }),
    ),
    readSource(canWorkflows, "workflow-backlog", () => deps.workflows.backlog(orgId)),
    readSource(canWorkflows, "workflow-documents", () => deps.workflows.listDocuments(orgId)),
    readSource(canForms, "form-counts", () => deps.forms.counts(orgId)),
    readSource(canPublish, "forms-published", () => deps.forms.countPublished(orgId)),
    readSource(canPublish, "notification-templates", () =>
      deps.content.countPublishedByType(orgId, "notification_email"),
    ),
    readSource(canAudit, "audit", () => deps.audit.listVisible(orgId, permissions)),
    readSource(canTeam && requireMfa, "team", () => deps.team.listTeamUsers(orgId)),
  ]);

  const sourceOutcomes: Array<Outcome<unknown>> = [
    inboxOutcome,
    statusOutcome,
    commsReadyOutcome,
    deliveryOutcome,
    scheduledOutcome,
    webhookFailedOutcome,
    webhookSubsOutcome,
    workflowFailedOutcome,
    backlogOutcome,
    workflowDocsOutcome,
    formCountsOutcome,
    formsPublishedOutcome,
    templatesOutcome,
    auditOutcome,
    teamOutcome,
  ];
  allOutcomes.push(...sourceOutcomes);

  const attentionOutcomes: Outcome<unknown>[] = [];
  const attention: AdminOverviewAttentionItem[] = [];
  const addAttention = (id: string, count: number, href: string, outcome: Outcome<unknown>) => {
    attentionOutcomes.push(outcome);
    if (outcome.state === "ok" && count > 0) attention.push({ id, count, href });
  };

  addAttention(
    "deliveries_failed",
    deliveryOutcome.state === "ok" ? deliveryOutcome.value : 0,
    "/admin/settings/integrations",
    deliveryOutcome,
  );
  addAttention(
    "webhooks_failed",
    webhookFailedOutcome.state === "ok" ? webhookFailedOutcome.value : 0,
    "/admin/settings/integrations",
    webhookFailedOutcome,
  );
  addAttention(
    "webhooks_failing",
    webhookSubsOutcome.state === "ok" ? webhookSubsOutcome.value : 0,
    "/admin/settings/integrations",
    webhookSubsOutcome,
  );
  addAttention(
    "workflow_failed",
    workflowFailedOutcome.state === "ok" ? workflowFailedOutcome.value : 0,
    "/admin/workflows",
    workflowFailedOutcome,
  );
  addAttention(
    "workflows_due",
    backlogOutcome.state === "ok" ? backlogOutcome.value.due : 0,
    "/admin/workflows",
    backlogOutcome,
  );
  addAttention(
    "forms_awaiting_payment",
    formCountsOutcome.state === "ok" ? formCountsOutcome.value.awaiting_payment : 0,
    "/admin/forms",
    formCountsOutcome,
  );
  addAttention(
    "team_mfa_missing",
    teamOutcome.state === "ok"
      ? teamOutcome.value.filter(
          (user) => user.state === "USER_STATE_ACTIVE" && user.mfaEnrolled === false,
        ).length
      : 0,
    ACCESS_ROUTE_PATHS.people,
    teamOutcome,
  );

  const attentionCombined = combine(attentionOutcomes);

  const metricOutcomes: Outcome<unknown>[] = [];
  const metrics: AdminOverviewMetric[] = [];
  if (formCountsOutcome.state === "ok") {
    metricOutcomes.push(formCountsOutcome);
    metrics.push(
      { id: "forms_submitted", value: formCountsOutcome.value.submitted, href: "/admin/forms" },
      { id: "forms_paid", value: formCountsOutcome.value.paid, href: "/admin/forms" },
      { id: "forms_partial", value: formCountsOutcome.value.partial, href: "/admin/forms" },
    );
  } else {
    metricOutcomes.push(formCountsOutcome);
  }
  if (backlogOutcome.state === "ok") {
    metricOutcomes.push(backlogOutcome);
    metrics.push(
      {
        id: "workflow_runs_waiting",
        value: backlogOutcome.value.waiting,
        href: "/admin/workflows",
      },
      { id: "workflow_runs_due", value: backlogOutcome.value.due, href: "/admin/workflows" },
    );
  } else {
    metricOutcomes.push(backlogOutcome);
  }
  if (workflowDocsOutcome.state === "ok") {
    metricOutcomes.push(workflowDocsOutcome);
    metrics.push({
      id: "workflow_documents_draft",
      value: workflowDocsOutcome.value.filter((doc) => doc.status === "draft").length,
      href: "/admin/workflows",
    });
  } else {
    metricOutcomes.push(workflowDocsOutcome);
  }
  if (teamOutcome.state === "ok") {
    metricOutcomes.push(teamOutcome);
    const missingMfa = teamOutcome.value.filter(
      (user) => user.state === "USER_STATE_ACTIVE" && user.mfaEnrolled === false,
    ).length;
    metrics.push(
      {
        id: "team_members",
        value: teamOutcome.value.length,
        href: ACCESS_ROUTE_PATHS.people,
      },
      { id: "team_mfa_missing", value: missingMfa, href: ACCESS_ROUTE_PATHS.people },
    );
  } else {
    metricOutcomes.push(teamOutcome);
  }
  const metricsCombined = combine(metricOutcomes);

  const setupOutcomes: Outcome<unknown>[] = [];
  const setup: AdminOverviewSetupItem[] = [];
  const addSetup = (
    id: string,
    href: string,
    outcome: Outcome<unknown>,
    done: (value: unknown) => boolean,
  ) => {
    setupOutcomes.push(outcome);
    if (outcome.state === "ok") setup.push({ id, done: done(outcome.value), href });
  };
  if (can(RULES.integrations)) {
    addSetup(
      "email_provider",
      "/admin/settings/integrations",
      commsReadyOutcome,
      (value) => value === true,
    );
  }
  if (canPublish) {
    addSetup(
      "notification_template",
      "/admin/content/notification_email",
      templatesOutcome,
      (value) => (value as number) > 0,
    );
    addSetup("first_form", "/admin/forms", formsPublishedOutcome, (value) => (value as number) > 0);
  }
  if (can(RULES.authManage)) {
    addSetup(
      "mfa_policy",
      "/admin/settings/auth",
      settingsOutcome,
      () => settings?.auth?.requireMfaForAdmin === true,
    );
  }
  if (can(RULES.tenantManage)) {
    addSetup("site_address", "/admin/settings/domain", settingsOutcome, () =>
      Boolean(settings?.slug?.trim()),
    );
  }
  const setupCombined = combine(setupOutcomes);

  const scheduled: AdminOverviewScheduledSend[] =
    scheduledOutcome.state === "ok"
      ? [...scheduledOutcome.value.items]
          .sort((left, right) => left.deliverAt.localeCompare(right.deliverAt))
          .slice(0, 5)
          .map((row) => ({
            id: row.id,
            deliverAt: row.deliverAt,
            to: scheduledDestination(row.payload),
            trigger: scheduledTrigger(row.payload),
          }))
      : [];

  const backlog: AdminOverviewBacklog | null =
    backlogOutcome.state === "ok"
      ? {
          waiting: backlogOutcome.value.waiting,
          due: backlogOutcome.value.due,
          oldestWaitingAt: backlogOutcome.value.oldestWaitingAt?.toISOString() ?? null,
          parkedOnChild: backlogOutcome.value.parkedOnChild,
        }
      : null;

  const notifications =
    inboxOutcome.state === "ok"
      ? inboxOutcome.value
      : { unread: 0, items: [] satisfies AdminOverviewNotificationItem[] };

  const activity =
    auditOutcome.state === "ok"
      ? auditOutcome.value.slice(0, ACTIVITY_LIMIT).map(toActivityItem)
      : [];

  return {
    generatedAt: (deps.now ?? (() => new Date()))().toISOString(),
    status: statusOutcome.state === "ok" ? statusOutcome.value : null,
    attention,
    attentionState: attentionCombined.state,
    partialError:
      allOutcomes.some((outcome) => outcome.state === "error") ||
      attentionCombined.partialError ||
      metricsCombined.partialError ||
      setupCombined.partialError ||
      setupCombined.state === "error",
    metrics,
    metricsState: metricsCombined.state,
    activity,
    activityState: auditOutcome.state,
    notifications,
    notificationsState: inboxOutcome.state,
    scheduled,
    scheduledState: scheduledOutcome.state,
    backlog,
    backlogState: backlogOutcome.state,
    setup,
    setupState: setupCombined.state,
  };
}
