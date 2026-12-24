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
  /**
   * Public-site readiness: the directory row is active/ready and an explicit default locale is
   * configured. The worker gates public HTML on it; org resolution (`orgId`) stays usable when
   * `servable` is false.
   */
  servable: z.boolean(),
});

export type TenantSlugResolution = z.infer<typeof tenantSlugResolutionSchema>;
