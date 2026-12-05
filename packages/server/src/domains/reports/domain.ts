import type { AudienceMemberRowSource } from "../audiences/read-audience-member-rows";
import type { OrderRowSource } from "../commerce/read-order-rows";
import type { DeliveryRowSource } from "../notifications/read-delivery-rows";
import { createDefaultDatasetRegistry, type SubmissionRowSource } from "./datasets";
import { createReportsRoutes } from "./http/routes";
import type {
  ObjectStorage,
  ReportExpiryAudit,
  ReportExportRepository,
  ReportsService,
} from "./ports";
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
  /**
   * The tenant audit stream (RFC §10). Forwarded to the service, where a withdrawal's when-and-why is written.
   *
   * Optional because composition wires it (the port is shaped like `EvidenceAuditInput`, so the change is one line), and
   * an absent sink does not stop the withdrawal — it is *noted* per unrecorded fact rather than swallowed
   * (`service.ts`). The intended end state, once the gate-skip seam is actually enabled, is a boot failure when this is
   * missing: that is the same fail-closed shape `createReportsObjectStorage` uses for R2 in production, and it belongs at
   * the moment the dependency becomes real rather than before.
   */
  audit?: ReportExpiryAudit;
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
    // Conditional spread, so the key is absent rather than `undefined` and the service's own absence policy is the only
    // thing that decides what happens (a type-level `undefined` would not change behaviour, but it would hide which
    // branch composition actually took from anyone reading the object).
    ...(deps.audit ? { audit: deps.audit } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });
  const routes = createReportsRoutes(service);
  return { repository, storage, registry, service, routes };
}
