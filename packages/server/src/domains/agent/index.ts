import { allowProjectIdFallbackFromEnv, resolveAuthContextFromVerifiedPayload } from "@noname/auth";
import type { AuthorizationPort } from "../../kernel/auth/ports";
import { verifyTokenPayload } from "../../kernel/auth/verified-token";
import type { LayoutDocumentService } from "../../kernel/documents/ports";
import { zitadelIssuer } from "../../platform/zitadel-issuer";
import { zitadelProjectIdOrNull } from "../../platform/zitadel-project-id";
import type { LayoutCollabRoomManager } from "../collab";
import type { AgentRegistryStorage } from "./adapters/registry-postgres";
import { createAgentRoutes } from "./http/api";
import type { AgentProvisionerPort, AgentTaskStorage } from "./ports";
import { createAgentRegistryService } from "./registry-service";
import { createAgentService } from "./service";
import type { AgentExecutor } from "./tools";
import type { AgentWorkerHooks } from "./worker";
import { startAgentWorker } from "./worker";

export interface AgentDomainDeps {
  /** Both stores are built by the composition root (`bootstrap.ts`). */
  registryStorage: AgentRegistryStorage;
  taskStorage: AgentTaskStorage;
  executor: AgentExecutor;
  authorization: AuthorizationPort;
  /** Built by bootstrap.ts; required so a missing wire fails to compile. */
  provisioner: AgentProvisionerPort;
  workerHooks?: AgentWorkerHooks;
  layout?: Pick<LayoutDocumentService, "update" | "get">;
  layoutCollabRooms?: Pick<
    LayoutCollabRoomManager,
    "applySpec" | "flushPersist" | "syncFromDatabase"
  >;
}

export function createAgentDomain(deps: AgentDomainDeps) {
  const registryStorage = deps.registryStorage;
  const taskStorage = deps.taskStorage;
  const taskService = createAgentService(taskStorage);
  const registry = createAgentRegistryService({
    storage: registryStorage,
    authorization: deps.authorization,
    provisioner: deps.provisioner,
    resolveCreatorPermissions: async (_userId, userToken) => {
      const payload = await verifyTokenPayload(userToken);
      if (!payload) return [];
      const { permissions } = await resolveAuthContextFromVerifiedPayload(userToken, payload, {
        projectId: zitadelProjectIdOrNull() ?? undefined,
        issuer: zitadelIssuer(),
        allowProjectIdFallback: allowProjectIdFallbackFromEnv(process.env),
      });
      return permissions;
    },
  });
  const routes = createAgentRoutes({
    service: taskService,
    taskStorage,
    registry,
    registryStorage: registryStorage,
    layoutPatchRevert:
      deps.layout && deps.layoutCollabRooms
        ? { layout: deps.layout, layoutCollabRooms: deps.layoutCollabRooms }
        : undefined,
  });
  const worker = startAgentWorker(taskStorage, deps.executor, {
    registryStorage,
    ...deps.workerHooks,
  });

  return {
    storage: registryStorage,
    taskStorage,
    taskService,
    registry,
    routes,
    worker,
  };
}
