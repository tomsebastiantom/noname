import { Hono } from "hono";
import type { TenantSettingsService } from "../../../kernel/documents/ports";
import type { MachineEngine } from "../ports";
import { registerMachineDefinitionRoutes } from "./routes/definitions";
import type { MachineRouteDeps } from "./routes/deps";
import { registerMachineInstanceRoutes } from "./routes/instances";

export function createMachineRoutes(
  engine: MachineEngine,
  tenantSettings: Pick<TenantSettingsService, "get">,
  /** The cart's machine name, handed in by the composition root from its manifest (VER-04). */
  cartMachineName: string,
) {
  const routes = new Hono();
  const deps: MachineRouteDeps = { engine, tenantSettings, cartMachineName };

  registerMachineDefinitionRoutes(routes, deps);
  registerMachineInstanceRoutes(routes, deps);

  return routes;
}
