import { z } from "zod";

/**
 * The admin overview's infrastructure status.
 *
 * This is the staff-facing projection of the same signals `/health` and `/ready` report — no secrets, no tenant rows,
 * just whether the shared services behind the admin are healthy. Every staff member may read it; the route answers
 * 403 for customers and anonymous callers.
 */
export const adminStatusComponentKeySchema = z.enum(["database", "event_bus", "analytics"]);
export const adminStatusLevelSchema = z.enum(["ok", "degraded", "down"]);

export const adminStatusComponentSchema = z.object({
  key: adminStatusComponentKeySchema,
  status: adminStatusLevelSchema,
});

export const adminStatusSchema = z.object({
  status: adminStatusLevelSchema,
  checkedAt: z.string(),
  components: z.array(adminStatusComponentSchema),
});

export type AdminStatusComponentKey = z.infer<typeof adminStatusComponentKeySchema>;
export type AdminStatusLevel = z.infer<typeof adminStatusLevelSchema>;
export type AdminStatusDto = z.infer<typeof adminStatusSchema>;

export const adminStatusPath = "/api/admin/status";

/**
 * The admin overview's data read.
 *
 * One server aggregate so the page does not fan out to a dozen list endpoints and count a capped page. Sources are
 * permission-filtered on the server; a section the session cannot read is `unavailable` (or `error` when an allowed
 * source failed), never a rendered zero. Values are codes/counts and links — copy lives in the layout props.
 */
export const adminOverviewSectionStateSchema = z.enum(["ok", "unavailable", "error"]);

export const adminOverviewAttentionItemSchema = z.object({
  /** Stable label key into the panel's `itemLabels` prop. */
  id: z.string(),
  count: z.number().int().nonnegative(),
  href: z.string(),
});

export const adminOverviewMetricSchema = z.object({
  /** Stable label key into the panel's `metricLabels` prop. */
  id: z.string(),
  value: z.number().int().nonnegative(),
  /** The panel the number drills down into. */
  href: z.string(),
});

export const adminOverviewActivityItemSchema = z.object({
  id: z.string(),
  action: z.string(),
  actorType: z.string(),
  actorId: z.string().nullable(),
  subjectType: z.string(),
  subjectId: z.string(),
  at: z.string(),
});

export const adminOverviewNotificationItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  createdAt: z.string(),
  read: z.boolean(),
});

export const adminOverviewScheduledSendSchema = z.object({
  id: z.string(),
  deliverAt: z.string(),
  to: z.string().nullable(),
  trigger: z.string().nullable(),
});

export const adminOverviewBacklogSchema = z.object({
  waiting: z.number().int().nonnegative(),
  due: z.number().int().nonnegative(),
  oldestWaitingAt: z.string().nullable(),
  parkedOnChild: z.number().int().nonnegative(),
});

export const adminOverviewSetupItemSchema = z.object({
  /** Stable label key into the panel's `setupItemLabels` prop. */
  id: z.string(),
  done: z.boolean(),
  href: z.string(),
});

export const adminOverviewSchema = z.object({
  generatedAt: z.string(),
  /** Null when the status probe itself failed; `partialError` is then true. */
  status: adminStatusSchema.nullable(),
  attention: z.array(adminOverviewAttentionItemSchema),
  attentionState: adminOverviewSectionStateSchema,
  partialError: z.boolean(),
  metrics: z.array(adminOverviewMetricSchema),
  metricsState: adminOverviewSectionStateSchema,
  activity: z.array(adminOverviewActivityItemSchema),
  activityState: adminOverviewSectionStateSchema,
  notifications: z.object({
    unread: z.number().int().nonnegative(),
    items: z.array(adminOverviewNotificationItemSchema),
  }),
  notificationsState: adminOverviewSectionStateSchema,
  scheduled: z.array(adminOverviewScheduledSendSchema),
  scheduledState: adminOverviewSectionStateSchema,
  backlog: adminOverviewBacklogSchema.nullable(),
  backlogState: adminOverviewSectionStateSchema,
  setup: z.array(adminOverviewSetupItemSchema),
  setupState: adminOverviewSectionStateSchema,
});

export type AdminOverviewSectionState = z.infer<typeof adminOverviewSectionStateSchema>;
export type AdminOverviewAttentionItem = z.infer<typeof adminOverviewAttentionItemSchema>;
export type AdminOverviewMetric = z.infer<typeof adminOverviewMetricSchema>;
export type AdminOverviewActivityItem = z.infer<typeof adminOverviewActivityItemSchema>;
export type AdminOverviewNotificationItem = z.infer<typeof adminOverviewNotificationItemSchema>;
export type AdminOverviewScheduledSend = z.infer<typeof adminOverviewScheduledSendSchema>;
export type AdminOverviewBacklog = z.infer<typeof adminOverviewBacklogSchema>;
export type AdminOverviewSetupItem = z.infer<typeof adminOverviewSetupItemSchema>;
export type AdminOverviewDto = z.infer<typeof adminOverviewSchema>;

export const adminOverviewPath = "/api/admin/overview";
