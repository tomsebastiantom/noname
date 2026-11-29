import type { Database } from "../../drizzle";
import { createEvidencePostgresService } from "./adapters/postgres";
import { createEvidenceRoutes, type EvidenceRouteOptions } from "./http/routes";
import type { EvidenceService } from "./ports";

export { createEvidenceRoutes } from "./http/routes";
export type {
  EvidenceActivity,
  EvidenceActivityInput,
  EvidenceAuditEvent,
  EvidenceAuditInput,
  EvidenceLink,
  EvidenceLinkInput,
  EvidenceListQuery,
  EvidenceRecord,
  EvidenceRecordInput,
  EvidenceService,
} from "./ports";

export function createEvidenceDomain(deps: {
  db: Database;
  service?: EvidenceService;
  routeOptions?: EvidenceRouteOptions;
}) {
  const service = deps.service ?? createEvidencePostgresService(deps.db);
  return { service, routes: createEvidenceRoutes(service, deps.routeOptions) };
}
export { createPlatformAuditRoutes } from "./http/platform-audit";
