import type { Database } from "../../drizzle";
import { createPostgresReportExportRepository } from "./adapters/postgres";
import {
  createDatasetRegistry,
  createFormsSubmissionsDataset,
  type SubmissionRowSource,
} from "./datasets";
import type { ObjectStorage, ReportsService } from "./ports";
import { createReportsRoutes } from "./routes";
import { createReportsService } from "./service";
import { createFileSystemObjectStorage } from "./storage";

export interface ReportsDomainDeps {
  db: Database;
  submissions: SubmissionRowSource;
  storage?: ObjectStorage;
}

/**
 * The reports domain (RFC-REPORTS-001): an export row, a stored file and a signed link. The workflow
 * `export` step is a consumer of this domain, never the other way round.
 */
export function createReportsDomain(deps: ReportsDomainDeps) {
  const repository = createPostgresReportExportRepository(deps.db);
  const registry = createDatasetRegistry([createFormsSubmissionsDataset(deps.submissions)]);
  const storage =
    deps.storage ?? createFileSystemObjectStorage(process.env.REPORTS_STORAGE_DIR ?? ".reports");
  const service: ReportsService = createReportsService({ repository, storage, registry });
  const routes = createReportsRoutes(service);
  return { repository, storage, registry, service, routes };
}
