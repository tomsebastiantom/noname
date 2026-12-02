import type { Hono } from "hono";
import { createPlatformAuditRoutes } from "../domains/evidence";

/**
 * Mounts the `/api/platform` surfaces — audit and credentials — which need one dependency each. Extracted from `bootstrap.ts` (SRV-C-01): the mount needs exactly one dependency, so it does not belong in the file that
 * owns the composition of thirty others.
 */
export function mountPlatformAuditRoutes(
  app: Hono,
  evidenceService: Parameters<typeof createPlatformAuditRoutes>[0],
  credentialsRoutes: Hono,
): void {
  app.route("/api/platform/audit", createPlatformAuditRoutes(evidenceService));
  app.route("/api/platform/credentials", credentialsRoutes);
}
