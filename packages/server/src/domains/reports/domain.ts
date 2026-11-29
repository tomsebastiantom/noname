import {
  createDatasetRegistry,
  createFormsSubmissionsDataset,
  type SubmissionRowSource,
} from "./datasets";
import { createReportsRoutes } from "./http/routes";
import type { ObjectStorage, ReportExportRepository, ReportsService } from "./ports";
import { createReportsService } from "./service";

export interface ReportsDomainDeps {
  /** Built by the composition root (`bootstrap.ts`). */
  repository: ReportExportRepository;
  storage: ObjectStorage;
  submissions: SubmissionRowSource;
}

/**
 * The reports domain (RFC-REPORTS-001): an export row, a stored file and a signed link. The workflow
 * `export` step is a consumer of this domain, never the other way round.
 */
export function createReportsDomain(deps: ReportsDomainDeps) {
  const repository = deps.repository;
  const registry = createDatasetRegistry([createFormsSubmissionsDataset(deps.submissions)]);
  const storage = deps.storage;
  const service: ReportsService = createReportsService({ repository, storage, registry });
  const routes = createReportsRoutes(service);
  return { repository, storage, registry, service, routes };
}
