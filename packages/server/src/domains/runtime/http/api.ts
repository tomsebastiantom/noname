import { Hono } from "hono";
import type { TenantSettingsService } from "../../../kernel/documents/ports";
import type { AggregateRuntime } from "../ports";
import { registerAggregateTypeRoutes } from "./routes/definitions";
import type { RuntimeRouteDeps } from "./routes/deps";
import { registerAggregateInstanceRoutes } from "./routes/instances";

export function createRuntimeRoutes(
  engine: AggregateRuntime,
  tenantSettings: Pick<TenantSettingsService, "get">,
  /** The cart's aggregate name, handed in by the composition root from its manifest (VER-04). */
  cartAggregateType: string,
) {
  const routes = new Hono();
  const deps: RuntimeRouteDeps = { engine, tenantSettings, cartAggregateType };

  registerAggregateTypeRoutes(routes, deps);
  registerAggregateInstanceRoutes(routes, deps);

  return routes;
}
