import { PERMISSIONS } from "@noname/auth";
import { createCommerceOrderProjector } from "@noname/verticals/commerce";
import { commerceEvidencePermissions } from "@noname/verticals/commerce/evidence";
import type { Hono } from "hono";
import { createEvidenceDomain } from "../domains/evidence";
import { createEvidencePostgresService } from "../domains/evidence/adapters/postgres";

/**
 * Composes and mounts the evidence domain, returning it and the commerce order projector the machine transition hook needs.
 *
 * The permission maps are the interesting part: core lists only its own record and subject types and takes the commerce ones from the vertical (VER-03), so the
 * audit surface has one place where "what may be audited" is declared. Extracted from `bootstrap.ts` (SRV-C-01).
 */
export function mountEvidenceRoutes(
  app: Hono,
  options: { db: Parameters<typeof createEvidencePostgresService>[0] },
): {
  evidence: ReturnType<typeof createEvidenceDomain>;
  commerceOrderProjector: ReturnType<typeof createCommerceOrderProjector>;
} {
  const evidence = createEvidenceDomain({
    service: createEvidencePostgresService(options.db),
    routeOptions: {
      auditPermission: PERMISSIONS.AUDIT_READ,
      // The commerce rows and who may read them come from the vertical; core lists only its own (VER-03).
      permissionsByRecordType: {
        ...commerceEvidencePermissions.recordTypes,
      },
      permissionsBySubjectType: {
        ...commerceEvidencePermissions.subjectTypes,
        "tenant.storefront": PERMISSIONS.AUDIT_READ,
        "platform.environment": PERMISSIONS.AUDIT_READ,
        "platform.release_channel": PERMISSIONS.AUDIT_READ,
      },
    },
  });
  app.route("/api/evidence", evidence.routes);
  const commerceOrderProjector = createCommerceOrderProjector(evidence.service);
  return { evidence, commerceOrderProjector };
}
