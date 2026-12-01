import { z } from "zod";

/**
 * Releases, environments, channels and the tenant pointer (CON-01).
 *
 * A release is the deployable unit: a platform version, a checks version, and the artifacts that were built. The domain declares
 * these with `Date` fields; the wire carries ISO strings, and the schemas are the projection both sides agree on.
 */
export const releaseArtifactDtoSchema = z.object({
  id: z.string(),
  releaseId: z.string(),
  kind: z.enum(["client_bundle", "server_image", "worker_image", "migration_set", "config"]),
  ref: z.string(),
  digest: z.string().min(8),
  createdAt: z.string(),
});

export const releaseDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  platformVersion: z.string(),
  checksVersion: z.string(),
  state: z.enum(["building", "ready", "retired"]),
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  artifacts: z.array(releaseArtifactDtoSchema),
});

export const releasesDtoSchema = z.array(releaseDtoSchema);

export type ReleaseDto = z.infer<typeof releaseDtoSchema>;
export type ReleaseArtifactDto = z.infer<typeof releaseArtifactDtoSchema>;

export const releaseEnvironmentDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  name: z.string(),
  activeReleaseId: z.string().nullable(),
  previousReleaseId: z.string().nullable(),
  updatedBy: z.string(),
  updatedAt: z.string(),
});

export const releaseEnvironmentsDtoSchema = z.array(releaseEnvironmentDtoSchema);

export const releaseChannelDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  channel: z.string(),
  releaseId: z.string(),
  previousReleaseId: z.string().nullable(),
  updatedBy: z.string(),
  updatedAt: z.string(),
});

export const releaseChannelsDtoSchema = z.array(releaseChannelDtoSchema);

/**
 * The tenant's current pointer; null when the tenant has never been promoted.
 *
 * Mirrors `mapPointer` exactly: keyed by `orgId` (the table's primary key), carries `updatedAt`, and `channel` is nullable but
 * always present.
 */
export const tenantReleasePointerDtoSchema = z.object({
  orgId: z.string(),
  releaseId: z.string(),
  releaseOrgId: z.string(),
  previousReleaseId: z.string().nullable(),
  previousReleaseOrgId: z.string().nullable(),
  channel: z.string().nullable(),
  updatedBy: z.string(),
  updatedAt: z.string(),
});

export const releasePruneResultDtoSchema = z.object({ deleted: z.array(z.string()) });

/** One org's outcome in a deployment wave. */
export const releaseDeployRowDtoSchema = z.object({
  orgId: z.string(),
  status: z.enum(["eligible", "promoted", "skipped", "failed"]),
  reason: z.string().optional(),
  error: z.string().optional(),
});

export const releaseDeployResultDtoSchema = z.object({
  releaseId: z.string(),
  dryRun: z.boolean(),
  summary: z.object({
    promoted: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    eligible: z.number().int().nonnegative(),
  }),
  results: z.array(releaseDeployRowDtoSchema),
});

export type ReleaseDeployResultDto = z.infer<typeof releaseDeployResultDtoSchema>;

/** The platform release API, as descriptors. */
export const releaseRouteTable = {
  create: { method: "POST", path: "/api/releases", response: releaseDtoSchema },
  list: { method: "GET", path: "/api/releases", response: releasesDtoSchema },
  prune: {
    method: "POST",
    path: "/api/releases/prune",
    response: releasePruneResultDtoSchema,
  },
  deploy: {
    method: "POST",
    path: "/api/releases/:id/rollout",
    response: releaseDeployResultDtoSchema,
  },
  pointer: {
    method: "GET",
    path: "/api/releases/pointer",
    response: tenantReleasePointerDtoSchema.nullable(),
  },
  pointerRollback: {
    method: "POST",
    path: "/api/releases/pointer/rollback",
    response: tenantReleasePointerDtoSchema,
  },
  pointerClearChannel: {
    method: "DELETE",
    path: "/api/releases/pointer/channel",
    response: tenantReleasePointerDtoSchema,
  },
  channels: {
    method: "GET",
    path: "/api/releases/channels",
    response: releaseChannelsDtoSchema,
  },
  pointerAssignChannel: {
    method: "POST",
    path: "/api/releases/pointer/channel",
    response: tenantReleasePointerDtoSchema,
  },
  pointerPromote: {
    method: "POST",
    path: "/api/releases/:id/promote",
    response: tenantReleasePointerDtoSchema,
  },
  channelActivate: {
    method: "POST",
    path: "/api/releases/channels/:channel/activate",
    response: releaseChannelDtoSchema,
  },
  channelRollback: {
    method: "POST",
    path: "/api/releases/channels/:channel/rollback",
    response: releaseChannelDtoSchema,
  },
  environmentRollback: {
    method: "POST",
    path: "/api/releases/environments/:name/rollback",
    response: releaseEnvironmentDtoSchema,
  },
  environmentPreview: {
    method: "POST",
    path: "/api/releases/:id/preview",
    response: releaseEnvironmentDtoSchema,
  },
  environmentActivate: {
    method: "POST",
    path: "/api/releases/:id/activate",
    response: releaseEnvironmentDtoSchema,
  },
  environments: {
    method: "GET",
    path: "/api/releases/environments",
    response: releaseEnvironmentsDtoSchema,
  },
  markReady: {
    method: "POST",
    path: "/api/releases/:id/ready",
    response: releaseDtoSchema,
  },
  get: {
    method: "GET",
    path: "/api/releases/:id",
    response: releaseDtoSchema,
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;
