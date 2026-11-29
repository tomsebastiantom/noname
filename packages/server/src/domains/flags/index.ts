import { createFlagRoutes } from "./api";
import { registerFlagListeners } from "./listeners";
import type { FlagStorage } from "./ports";
import { createFlagService } from "./service";

export interface FlagDomainDeps {
  /** Built by the composition root (`bootstrap.ts`); the domain never constructs its adapter. */
  storage: FlagStorage;
}

export function createFlagDomain(deps: FlagDomainDeps) {
  const service = createFlagService(deps.storage);
  const routes = createFlagRoutes(service);

  registerFlagListeners();

  return { storage: deps.storage, service, routes };
}
