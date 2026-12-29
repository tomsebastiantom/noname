import { Hono } from "hono";
import type { CursorCodec } from "../../../kernel/http/pagination";
import type { FlagService } from "../ports";
import { registerFlagCrudRoutes } from "./routes/crud";
import type { FlagRouteDeps } from "./routes/deps";
import { registerFlagEvaluateRoutes } from "./routes/evaluate";
import { registerFlagStreamRoutes } from "./routes/stream";

export function createFlagRoutes(
  service: FlagService,
  options: {
    cursorCodec?: CursorCodec;
    resolvePreviewAudienceKeys?: (orgId: string, accountId: string) => Promise<string[]>;
  } = {},
) {
  const routes = new Hono();
  const deps: FlagRouteDeps = { service, ...options };

  registerFlagEvaluateRoutes(routes, deps);
  registerFlagStreamRoutes(routes);
  registerFlagCrudRoutes(routes, deps);

  return routes;
}
