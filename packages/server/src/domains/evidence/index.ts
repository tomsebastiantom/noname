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
  /** Built by the composition root: `adapters/postgres.ts` owns the SQL. */
  service: EvidenceService;
  routeOptions?: EvidenceRouteOptions;
}) {
  return { service: deps.service, routes: createEvidenceRoutes(deps.service, deps.routeOptions) };
}
export { createPlatformAuditRoutes } from "./http/platform-audit";
