import { Hono } from "hono";
import type { TenantSettingsService } from "../../../kernel/documents/ports";
import type { StateMachineRuntime } from "../ports";
import { registerStateMachineTypeRoutes } from "./routes/definitions";
import type { RuntimeRouteDeps } from "./routes/deps";
import { registerStateMachineInstanceRoutes } from "./routes/instances";

export function createRuntimeRoutes(
  engine: StateMachineRuntime,
  tenantSettings: Pick<TenantSettingsService, "get">,
  /** The cart state machine's type, handed in by the composition root from its manifest (VER-04). */
  cartStateMachineType: string,
) {
  const routes = new Hono();
  const deps: RuntimeRouteDeps = { engine, tenantSettings, cartStateMachineType };

  registerStateMachineTypeRoutes(routes, deps);
  registerStateMachineInstanceRoutes(routes, deps);

  return routes;
}
