import { z } from "zod";
import { siteLocaleTagSchema } from "./site-locales";

/**
 * The platform console's surface (CON-01): tenants, their provisioning and verdict, the lifecycle writes, and the rollout result.
 *
 * Shapes transcribed from the server's own types — `TenantDirectoryEntry`, `ProvisioningRecord`, the verdict result and the rollout response. Unknown extra keys are
 * stripped by these schemas, which is deliberate: the console reads a named subset and a contract that mirrored every future server field would have to be edited twice.
 */

/** Where a purge stands: one entry per step, plus the last failure (SRV-ID-07). */
export const tenantPurgeStateSchema = z.object({
  steps: z.record(z.string(), z.string()),
  lastError: z.string().optional(),
});

export const tenantDirectoryEntrySchema = z.object({
  orgId: z.string(),
  slug: z.string(),
  status: z.string(),
  plan: z.string().nullable(),
  region: z.string().nullable(),
  excludedReason: z.string().nullable(),
  provisioningState: z.enum(["pending", "in_progress", "ready", "failed"]),
  isPlatform: z.boolean(),
  purgeState: tenantPurgeStateSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/** The list route answers `{ tenants }`, not a bare array. */
export const tenantListDtoSchema = z.object({ tenants: z.array(tenantDirectoryEntrySchema) });

/** One provisioning step's outcome. `unknown` is honest for steps that predate a run or do not apply. */
export const provisioningStepSchema = z.object({
  status: z.enum(["pending", "done", "failed", "unknown"]),
  at: z.string().optional(),
  error: z.string().optional(),
  /** Step-specific result (e.g. layout counts, the configured locale). */
  detail: z.unknown().optional(),
});

/**
 * A provisioning run's record. Dates cross the wire as ISO strings.
 *
 * `steps` are step **objects** (`{status, at?, error?, detail?}`) — the server has always returned
 * them; the earlier `Record<string, string>` made the console parse every record as `unknown`.
 */
export const provisioningRecordSchema = z.object({
  orgId: z.string(),
  slug: z.string(),
  idempotencyKey: z.string(),
  state: z.enum(["pending", "in_progress", "ready", "failed"]),
  steps: z.record(z.string(), provisioningStepSchema),
  /**
   * The explicit site default this record carries into the `site_locale` step. Null for legacy /
   * backfilled records written before the column existed.
   */
  defaultLocale: z.string().nullable().optional(),
  requestedBy: z.string(),
  attempts: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  finishedAt: z.string().nullable(),
});

/** What the verdict lookup answers: the tenant it judged, the checks version, and the verdict. */
export const tenantVerdictSchema = z.object({
  orgId: z.string(),
  checksVersion: z.string().nullable(),
  status: z.string(),
});

export const tenantBackfillResultSchema = z.object({
  examined: z.number().int().nonnegative(),
  created: z.number().int().nonnegative(),
});

/** What the notification-template ensurer did for one tenant. */
export const notificationTemplateDefaultsReportSchema = z.object({
  contentType: z.enum(["created", "present"]),
  welcome: z.enum(["created", "published", "present", "conflict"]),
  missing: z.array(z.string()),
  conflicts: z.array(z.string()),
});

/** One tenant's notification-template repair outcome. */
export const notificationTemplateRepairResultSchema = z.object({
  orgId: z.string(),
  slug: z.string(),
  ok: z.boolean(),
  report: notificationTemplateDefaultsReportSchema.optional(),
  error: z.string().optional(),
  stepRecorded: z.boolean(),
});

/** Existing-tenant notification-template repair run (D-034); idempotent by construction. */
export const notificationTemplateRepairSummarySchema = z.object({
  examined: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  ensured: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  noRecord: z.number().int().nonnegative(),
  results: z.array(notificationTemplateRepairResultSchema),
});

/** Durable notification-template repair run lifecycle (D-034 residual b). */
export const NOTIFICATION_TEMPLATE_REPAIR_RUN_STATES = [
  "queued",
  "running",
  "completed",
  "completed_with_failures",
  "failed",
] as const;
export const notificationTemplateRepairRunStateSchema = z.enum(
  NOTIFICATION_TEMPLATE_REPAIR_RUN_STATES,
);

/** POST repair-runs: 202 with the active/new run id; the caller polls status. */
export const notificationTemplateRepairRunStartSchema = z.object({ runId: z.string() });

/**
 * GET repair-runs/:runId progress. Counts are durable and cumulative; `cursor` is the last committed
 * directory slug. Failure detail is intentionally not embedded here (result rows are bounded/paged
 * server-side; the audit metadata is the counts summary).
 */
export const notificationTemplateRepairRunStatusSchema = z.object({
  runId: z.string(),
  state: notificationTemplateRepairRunStateSchema,
  actorId: z.string(),
  cursor: z.string().nullable(),
  processed: z.number().int().nonnegative(),
  examined: z.number().int().nonnegative(),
  ensured: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  noRecord: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  updatedAt: z.string(),
  finishedAt: z.string().nullable(),
});

export const rolloutResultSchema = z.object({
  results: z.array(
    z.object({ orgId: z.string(), status: z.string(), reason: z.string().optional() }),
  ),
});

/**
 * The platform operator's tenant-create body.
 *
 * `defaultLocale` is required: a platform-created tenant must never begin without an explicit site
 * default. `inviteeEmail` is the optional first-admin invitee — not the operator's own address. The invitee
 * is created ACTIVE and receives the Noname-branded set-password email whose link is
 * `{tenantOrigin}/login?userID=…&code=…&orgID=…&redirect=%2Fadmin`; no ZITADEL SMTP or hosted email is used.
 * The previous dead `seed` flag is gone; strict parsing refuses it rather than accepting a field
 * that never did anything.
 */
export const platformTenantCreateRequestSchema = z
  .object({
    /** Optional: when omitted the org is created from the slug. */
    orgId: z.string().min(1).optional(),
    slug: z.string().min(1).max(63),
    defaultLocale: siteLocaleTagSchema,
    /** Same key twice must not create two tenants. Callers pass something stable, e.g. the request id. */
    idempotencyKey: z.string().min(8).max(200),
    inviteeEmail: z.string().trim().email().optional(),
  })
  .strict();

/**
 * The result of inviting a tenant's first admin.
 *
 * `status` is `failed` when the account could not be ensured; the tenant is already created and the
 * failure is reported without losing it. `userId` is the invited human's IdP id when known;
 * `emailQueued` reports whether this call **enqueued** the branded Noname set-password email for delivery
 * (the mail carries the one-time ZITADEL `returnCode` link with `redirect=%2Fadmin`):
 *
 * - `true`: the mail transport accepted the message for delivery (queued — **not** proof it was delivered;
 *   the relay can still fail, e.g. no comms credentials configured for the sender org);
 * - `false`: no mail was queued — no mailer/platform transport was configured, the set-password link/code
 *   request failed after the account and roles succeeded, the invite step completed without a user id (no
 *   link/mail issued), or the enqueue threw. The account and roles remain complete; the operator can re-invite
 *   and the invitee can use Forgot password;
 * - absent: no mail was attempted on this call — `status: "failed"` (the account was not ensured), or an
 *   idempotent create replay whose already-done invite was reported without resending.
 */
export const platformInviteResultSchema = z.object({
  email: z.string(),
  status: z.enum(["invited", "failed"]),
  userId: z.string().optional(),
  emailQueued: z.boolean().optional(),
});

/**
 * The platform create response: the tenant record's progress plus the optional invite result.
 *
 * `steps` are step objects (see `provisioningStepSchema`). `invite` is present only when the create
 * request supplied an `inviteeEmail`.
 */
export const platformTenantCreateResultSchema = z.object({
  orgId: z.string(),
  state: z.enum(["pending", "in_progress", "ready", "failed"]),
  steps: z.record(z.string(), provisioningStepSchema),
  invite: platformInviteResultSchema.optional(),
});

/** One audit row from the platform stream. */
export const platformHistoryEventSchema = z.object({
  action: z.string(),
  recordedAt: z.string(),
  metadata: z.unknown().optional(),
});

export const platformHistorySchema = z.array(platformHistoryEventSchema);

/** The platform console routes, as descriptors. */
export const platformRouteTable = {
  tenants: { method: "GET", path: "/api/platform/tenants", response: tenantListDtoSchema },
  createTenant: {
    method: "POST",
    path: "/api/platform/tenants",
    response: platformTenantCreateResultSchema,
  },
  backfill: {
    method: "POST",
    path: "/api/platform/tenants/backfill",
    response: tenantBackfillResultSchema,
  },
  repairNotificationTemplates: {
    method: "POST",
    path: "/api/platform/tenants/notification-templates/repair",
    response: notificationTemplateRepairSummarySchema,
  },
  startNotificationTemplateRepairRun: {
    method: "POST",
    path: "/api/platform/tenants/notification-templates/repair-runs",
    response: notificationTemplateRepairRunStartSchema,
  },
  getNotificationTemplateRepairRun: {
    method: "GET",
    path: "/api/platform/tenants/notification-templates/repair-runs/:runId",
    response: notificationTemplateRepairRunStatusSchema,
  },
  provisioning: {
    method: "GET",
    path: "/api/platform/tenants/:orgId/provisioning",
    response: provisioningRecordSchema,
  },
  verdict: {
    method: "GET",
    path: "/api/platform/tenants/:orgId/verdict",
    response: tenantVerdictSchema,
  },
  ackVerdict: {
    method: "POST",
    path: "/api/platform/tenants/:orgId/verdict/ack",
    response: z.object({}).loose(),
  },
  invite: {
    method: "POST",
    path: "/api/platform/tenants/:orgId/invite",
    response: platformInviteResultSchema,
  },
  history: {
    method: "GET",
    path: "/api/platform/tenants/:orgId/history",
    response: platformHistorySchema,
  },
  deleteTenant: {
    method: "DELETE",
    path: "/api/platform/tenants/:orgId",
    response: z.object({}).loose(),
  },
  purge: {
    method: "POST",
    path: "/api/platform/tenants/:orgId/purge",
    response: z.object({}).loose(),
  },
  rollback: {
    method: "POST",
    path: "/api/platform/tenants/:orgId/rollback",
    response: z.object({}).loose(),
  },
  rollout: {
    method: "POST",
    path: "/api/releases/:releaseId/rollout",
    response: rolloutResultSchema,
  },
} as const;

/** Fill a platform path's parameters, encoding each. */
export function platformPath(route: { path: string }, params: Record<string, string>): string {
  return Object.entries(params).reduce(
    (path, [name, value]) => path.replace(`:${name}`, encodeURIComponent(value)),
    route.path,
  );
}

export type TenantDirectoryEntryDto = z.infer<typeof tenantDirectoryEntrySchema>;
export type ProvisioningRecordDto = z.infer<typeof provisioningRecordSchema>;
export type ProvisioningStepDto = z.infer<typeof provisioningStepSchema>;
export type PlatformTenantCreateRequest = z.infer<typeof platformTenantCreateRequestSchema>;
export type PlatformTenantCreateResult = z.infer<typeof platformTenantCreateResultSchema>;
export type PlatformInviteResult = z.infer<typeof platformInviteResultSchema>;
export type PlatformHistoryEventDto = z.infer<typeof platformHistoryEventSchema>;
export type NotificationTemplateRepairRunStart = z.infer<
  typeof notificationTemplateRepairRunStartSchema
>;
export type NotificationTemplateRepairRunStatus = z.infer<
  typeof notificationTemplateRepairRunStatusSchema
>;
