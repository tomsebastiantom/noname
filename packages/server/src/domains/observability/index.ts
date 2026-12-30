import { createObservabilityErrorIngestRoutes, createObservabilityErrorRoutes } from "./http/api";
import { createObservabilityReadRoutes } from "./http/api";
import type { ErrorIssueStore, ErrorOccurrenceStore } from "./ports";
import type { UserIdentityResolver } from "../../kernel/auth/user-identity";
import type { ReplayRetentionPolicy } from "../analytics/replay-retention";
import type { ObservabilityReadStore } from "./read-ports";
import { createObservabilityReadService } from "./read-service";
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

export function createObservabilityReadDomain(deps: {
  store: ObservabilityReadStore;
  identity: UserIdentityResolver;
  retention?: (orgId: string) => Promise<ReplayRetentionPolicy>;
  now?: () => Date;
}) {
  const service = createObservabilityReadService({
    store: deps.store,
    identity: deps.identity,
    ...(deps.retention ? { retention: deps.retention } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });
  return {
    service,
    routes: createObservabilityReadRoutes(service),
  };
}

export type ObservabilityReadDomain = ReturnType<typeof createObservabilityReadDomain>;
