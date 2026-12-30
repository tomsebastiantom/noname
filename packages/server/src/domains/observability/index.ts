import { createObservabilityErrorIngestRoutes, createObservabilityErrorRoutes } from "./http/api";
import type { ErrorIssueStore, ErrorOccurrenceStore } from "./ports";
import { createObservabilityErrorService } from "./service";

export function createObservabilityErrorDomain(deps: {
  occurrences: ErrorOccurrenceStore;
  issues: ErrorIssueStore;
  now?: () => Date;
  release?: string;
  environment?: string;
}) {
  const service = createObservabilityErrorService({
    occurrences: deps.occurrences,
    issues: deps.issues,
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.release ? { release: deps.release } : {}),
    ...(deps.environment ? { environment: deps.environment } : {}),
  });
  return {
    service,
    routes: createObservabilityErrorRoutes(service),
    ingestRoutes: createObservabilityErrorIngestRoutes(service),
  };
}

export type ObservabilityErrorDomain = ReturnType<typeof createObservabilityErrorDomain>;
