import { z } from "zod";

/**
 * Tenant lookups the edge and the workers perform against the origin API.
 *
 * These are origin API contracts (`GET /api/tenants/resolve/:slug`), not edge→client responses, which is why they
 * live here rather than in `edge.ts`.
 */
export const tenantSlugResolutionSchema = z.object({
  orgId: z.string(),
  slug: z.string(),
  /** Present only for the operator surface, which resolves from configuration rather than a settings row. */
  platform: z.boolean().optional(),
});

export type TenantSlugResolution = z.infer<typeof tenantSlugResolutionSchema>;
