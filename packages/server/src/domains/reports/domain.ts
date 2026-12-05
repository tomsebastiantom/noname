import type { AudienceMemberRowSource } from "../audiences/read-audience-member-rows";
import type { OrderRowSource } from "../commerce/read-order-rows";
import type { DeliveryRowSource } from "../notifications/read-delivery-rows";
import { createDefaultDatasetRegistry, type SubmissionRowSource } from "./datasets";
import { createReportsRoutes } from "./http/routes";
import type { ObjectStorage, ReportExportRepository, ReportsService } from "./ports";
import { createReportsService } from "./service";

export interface ReportsDomainDeps {
  /** Built by the composition root (`bootstrap.ts`). */
  repository: ReportExportRepository;
  storage: ObjectStorage;
  submissions: SubmissionRowSource;
  /**
   * The three read ports RFC §5 registers. Absent means "this deployment did not wire it": the dataset stays in the
   * registry and refuses with 503, which is a composition fault someone can see — a dataset that silently disappears
   * from the registry turns the same fault into "unknown dataset", blaming the operator for a deployment mistake.
   */
  orders?: OrderRowSource | null;
  audienceMembers?: AudienceMemberRowSource | null;
  deliveries?: DeliveryRowSource | null;
  now?: () => Date;
}

/**
 * The reports domain (RFC-REPORTS-001): an export row, a stored file and a signed link. The workflow
 * `export` step is a consumer of this domain, never the other way round.
 */
export function createReportsDomain(deps: ReportsDomainDeps) {
  const repository = deps.repository;
  const registry = createDefaultDatasetRegistry({
    submissions: deps.submissions,
    orders: deps.orders ?? null,
    audienceMembers: deps.audienceMembers ?? null,
    deliveries: deps.deliveries ?? null,
    ...(deps.now ? { now: deps.now } : {}),
  });
  const storage = deps.storage;
  // One clock for the domain: the membership `asOf` and the link TTL must agree on "now", or a test that freezes time
  // sees a dataset evaluated at one instant and a token minted at another.
  const service: ReportsService = createReportsService({
    repository,
    storage,
    registry,
    ...(deps.now ? { now: deps.now } : {}),
  });
  const routes = createReportsRoutes(service);
  return { repository, storage, registry, service, routes };
}
