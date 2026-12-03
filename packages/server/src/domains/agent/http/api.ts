import { Hono } from "hono";
import type { AgentRouteDeps } from "./routes/deps";
import { registerAgentRegistryRoutes } from "./routes/registry";
import { registerAgentTaskRoutes } from "./routes/tasks";

export function createAgentRoutes(deps: AgentRouteDeps) {
  const routes = new Hono();

  registerAgentTaskRoutes(routes, {
    service: deps.service,
    registryStorage: deps.registryStorage,
    layoutPatchRevert: deps.layoutPatchRevert,
    taskStorage: deps.taskStorage,
    budget: deps.budget,
    now: deps.now,
  });
  if (deps.registry) {
    registerAgentRegistryRoutes(routes, deps.registry);
  }

  return routes;
}
