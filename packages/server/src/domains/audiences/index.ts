import type { Database } from "../../drizzle";
import { createActivityTypeRegistry } from "./activity-registry";
import type { ActivityTypeRegistry, AudienceStorage } from "./ports";
import { createAudienceDefinitionRoutes } from "./routes/definitions";
import { createAudienceService } from "./service";

export interface AudienceDomainDeps {
  /** Built by the composition root (`bootstrap.ts`). */
  storage: AudienceStorage;
  activityTypes?: ActivityTypeRegistry;
}

export function createAudienceDomain(deps: AudienceDomainDeps) {
  const storage = deps.storage;
  const activityTypes = deps.activityTypes ?? createActivityTypeRegistry();
  const service = createAudienceService(storage, activityTypes);
  const routes = createAudienceDefinitionRoutes(service);
  return { storage, service, routes, activityTypes };
}
