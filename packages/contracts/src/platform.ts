import { z } from "zod";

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

/** A provisioning run's record. Dates cross the wire as ISO strings. */
export const provisioningRecordSchema = z.object({
  orgId: z.string(),
  slug: z.string(),
  idempotencyKey: z.string(),
  state: z.enum(["pending", "in_progress", "ready", "failed"]),
  steps: z.record(z.string(), z.string()),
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

export const rolloutResultSchema = z.object({
  results: z.array(
    z.object({ orgId: z.string(), status: z.string(), reason: z.string().optional() }),
  ),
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
    response: z.object({}).loose(),
  },
  backfill: {
    method: "POST",
    path: "/api/platform/tenants/backfill",
    response: tenantBackfillResultSchema,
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
    response: z.object({}).loose(),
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
export type PlatformHistoryEventDto = z.infer<typeof platformHistoryEventSchema>;
