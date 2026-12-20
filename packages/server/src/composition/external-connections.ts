import { Hono } from "hono";
import {
  projectAuthorizationMembership,
  projectAuthorizationPermissions,
} from "../domains/capabilities";
import type { CapabilityRegistry } from "../domains/capabilities/registry";
import type { EvidenceService } from "../domains/evidence/ports";
import { createEvidenceExternalConnectionAudit } from "../domains/external-connections/audit";
import { registerExternalConnectionRoutes } from "../domains/external-connections/http/routes";
import {
  createExternalConnectionService,
  type ExternalConnectionService,
} from "../domains/external-connections/service";
import { createPostgresExternalConnectionStore } from "../domains/external-connections/store";
import type { Database } from "../drizzle";

/**
 * Composition for AR-B3 external agent connections.
 *
 * Extracted from bootstrap so the composition root gains one call and no new route mount line: this helper owns the
 * store, the service (B1's project-role permission read and org membership check), the evidence audit adapter and
 * the `/api/external-connections` mount. The same service is passed to the MCP endpoint as its credential resolver.
 */
export function mountExternalConnections(
  app: Hono,
  input: {
    db: Database;
    registry: CapabilityRegistry;
    isExtensionInstalled: (orgId: string, extension: string) => Promise<boolean>;
    evidence: Pick<EvidenceService, "audit">;
  },
): ExternalConnectionService {
  const service = createExternalConnectionService({
    store: createPostgresExternalConnectionStore(input.db),
    registry: input.registry,
    isExtensionInstalled: input.isExtensionInstalled,
    currentPermissions: projectAuthorizationPermissions,
    audit: createEvidenceExternalConnectionAudit((event) => input.evidence.audit(event)),
  });
  const routes = new Hono();
  registerExternalConnectionRoutes(routes, {
    service,
    membership: projectAuthorizationMembership,
  });
  app.route("/api/external-connections", routes);
  return service;
}
