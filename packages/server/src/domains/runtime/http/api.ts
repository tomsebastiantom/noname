import { Hono } from "hono";
import type { TenantSettingsService } from "../../../kernel/documents/ports";
import type { CursorCodec } from "../../../kernel/http/pagination";
import type { StateMachineRuntime } from "../ports";
import { registerStateMachineTypeRoutes } from "./routes/definitions";
import type { RuntimeRouteDeps } from "./routes/deps";
import { registerStateMachineInstanceRoutes } from "./routes/instances";

export function createRuntimeRoutes(
  engine: StateMachineRuntime,
  tenantSettings: Pick<TenantSettingsService, "get">,
  /** The cart state machine's type, handed in by the composition root from its manifest (VER-04). */
  cartStateMachineType: string,
  options: { cursorCodec?: CursorCodec } = {},
) {
  const routes = new Hono();
  const deps: RuntimeRouteDeps = {
    engine,
    tenantSettings,
    cartStateMachineType,
    ...(options.cursorCodec ? { cursorCodec: options.cursorCodec } : {}),
  };

  registerStateMachineTypeRoutes(routes, deps);
  registerStateMachineInstanceRoutes(routes, deps);

  return routes;
}
