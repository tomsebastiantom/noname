import { Hono } from "hono";
import { type CollabRoutesDeps, registerCollabRoutes } from "./routes";

export type { CollabRoutesDeps } from "./routes";

/** The collab HTTP surface; the domain barrel stays free of Hono. */
export function createCollabRoutes(deps: CollabRoutesDeps): Hono {
  const routes = new Hono();
  registerCollabRoutes(routes, deps);
  return routes;
}
