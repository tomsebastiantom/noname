import { z } from "zod";

/**
 * Shared read vocabulary for domain-owned edit history and lifecycle metadata.
 *
 * These are wire shapes, not a storage table: flags and documents keep their own rows and adapt
 * them here. The domain still owns the snapshot, permissions, retention, and what a change means.
 */
export const historyActorSchema = z.object({
  type: z.string(),
  id: z.string(),
});

export type HistoryActor = z.infer<typeof historyActorSchema>;

export const historyChangeSchema = z.object({
  field: z.string(),
  before: z.unknown(),
  after: z.unknown(),
});

export type HistoryChange = z.infer<typeof historyChangeSchema>;

export const resourceOwnerSchema = z.object({
  type: z.enum(["user", "team"]),
  id: z.string().min(1),
});

export type ResourceOwner = z.infer<typeof resourceOwnerSchema>;

/** An omitted owner assigns the calling user; null clears the owner. */
export const resourceOwnerInputSchema = z.object({
  owner: resourceOwnerSchema.nullable().optional(),
});

export type ResourceOwnerInput = z.infer<typeof resourceOwnerInputSchema>;

export const usageSignalSchema = z.enum(["evaluation", "publication", "unavailable"]);
export type UsageSignal = z.infer<typeof usageSignalSchema>;

export const resourceUsageSchema = z.object({
  signal: usageSignalSchema,
  windowDays: z.number().int().positive(),
  count: z.number().int().nonnegative(),
  lastUsedAt: z.string().nullable(),
});

export type ResourceUsage = z.infer<typeof resourceUsageSchema>;

export const staleReasonSchema = z.enum([
  "owner_missing",
  "unused_for_period",
  "never_published",
  "not_updated_for_period",
]);

export type StaleReason = z.infer<typeof staleReasonSchema>;

export const resourceStaleSchema = z.object({
  isStale: z.boolean(),
  reasons: z.array(staleReasonSchema),
});

export type ResourceStale = z.infer<typeof resourceStaleSchema>;

export const resourceLifecycleSchema = z.object({
  owner: resourceOwnerSchema.nullable(),
  archived: z.boolean(),
  usage: resourceUsageSchema,
  stale: resourceStaleSchema,
});

export type ResourceLifecycle = z.infer<typeof resourceLifecycleSchema>;

/** Shared history filter vocabulary; each domain rejects actions it does not own. */
export const historyFilterQueryFields = {
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  actor: z.string().trim().min(1).optional(),
  action: z.string().trim().min(1).optional(),
  changedField: z.string().trim().min(1).optional(),
};
