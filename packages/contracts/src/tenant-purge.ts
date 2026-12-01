import { z } from "zod";

/**
 * Purge progress contract (`SRV-ID-07`).
 *
 * The command response used to be `{ purged: boolean }`, which could not express "the purge started and stopped at the IdP step — retry to
 * resume it". The status surface exposes the recorded state, so an operator can see where a purge stopped instead of guessing from a boolean.
 */
export const purgeStepStateSchema = z.enum(["pending", "running", "done", "failed"]);

export const purgeStateSchema = z.object({
  steps: z.object({
    documents: purgeStepStateSchema,
    idp: purgeStepStateSchema,
    provisioning: purgeStepStateSchema,
    directory: purgeStepStateSchema,
  }),
  startedAt: z.string(),
  updatedAt: z.string(),
  /** Rows deleted so far from the batched documents delete — the reason a resume does not restart from zero. */
  documentsDeleted: z.number().int().nonnegative().optional(),
  /** Resume point for the batched delete. */
  documentsAfterId: z.string().nullable().optional(),
  lastError: z.string().optional(),
});

export const purgeResultSchema = z.object({
  /** True only when every step finished. */
  purged: z.boolean(),
  /** Null when the tenant was not found, so "nothing to purge" is not reported as completion. */
  state: purgeStateSchema.nullable(),
});

export type PurgeStateDto = z.infer<typeof purgeStateSchema>;
export type PurgeResultDto = z.infer<typeof purgeResultSchema>;

export function parsePurgeState(value: unknown): PurgeStateDto {
  return purgeStateSchema.parse(value);
}

export function parsePurgeResult(value: unknown): PurgeResultDto {
  return purgeResultSchema.parse(value);
}

/**
 * The two purge routes, as descriptors — the shape every other admin surface uses (`analyticsRouteTable`), so the route validates through
 * `parseWire` with a label instead of an ad-hoc helper. `status` is nullable: no recorded purge is a real answer.
 */
export const tenantPurgeRouteTable = {
  status: {
    method: "GET" as const,
    path: "/api/platform/tenants/:orgId/purge",
    response: purgeStateSchema.nullable(),
  },
  command: {
    method: "POST" as const,
    path: "/api/platform/tenants/:orgId/purge",
    response: purgeResultSchema,
  },
} as const;
