import { PERMISSIONS, type PermissionName } from "@noname/auth";
import { createCommerceOrderProjector } from "@noname/verticals/commerce";
import type { Hono } from "hono";
import { createEvidenceDomain } from "../domains/evidence";
import { createEvidencePostgresService } from "../domains/evidence/adapters/postgres";
import { evidenceAuditSubjectPermissions } from "../domains/evidence/visibility";

/**
 * Composes and mounts the evidence domain, returning it and the commerce order projector the aggregate transition hook needs.
 *
 * The permission maps are the interesting part: core lists only its own record and subject types and takes the commerce ones from the vertical (VER-03), so the
 * audit surface has one place where "what may be audited" is declared. Extracted from `bootstrap.ts` (SRV-C-01).
 */
export function mountEvidenceRoutes(
  app: Hono,
  options: {
    db: Parameters<typeof createEvidencePostgresService>[0];
    /** The commerce vocabulary, handed in by the composition root from the vertical's manifest (VER-04). */
    evidencePermissions: {
      recordTypes: Record<string, PermissionName>;
      subjectTypes: Record<string, PermissionName>;
    };
  },
): {
  evidence: ReturnType<typeof createEvidenceDomain>;
  commerceOrderProjector: ReturnType<typeof createCommerceOrderProjector>;
  auditSubjectPermissions: Record<string, PermissionName>;
} {
  const auditSubjectPermissions = evidenceAuditSubjectPermissions(
    options.evidencePermissions.subjectTypes,
  );
  const evidence = createEvidenceDomain({
    service: createEvidencePostgresService(options.db),
    routeOptions: {
      auditPermission: PERMISSIONS.AUDIT_READ,
      // The commerce rows and who may read them come from the vertical; core lists only its own (VER-03).
      permissionsByRecordType: {
        ...options.evidencePermissions.recordTypes,
      },
      permissionsBySubjectType: auditSubjectPermissions,
    },
  });
  app.route("/api/evidence", evidence.routes);
  const commerceOrderProjector = createCommerceOrderProjector(evidence.service);
  return { evidence, commerceOrderProjector, auditSubjectPermissions };
}
