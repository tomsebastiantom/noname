import type { CursorCodec } from "../../../kernel/http/pagination";
import type { ObservabilityErrorService } from "../ports";
import type { ObservabilityReadService } from "../read-service";
import { registerObservabilityErrorIngestRoutes } from "./routes/ingest";
import { registerObservabilityErrorRoutes } from "./routes/errors";
import { registerObservabilityRequestRoutes } from "./routes/requests";
import { registerObservabilitySessionRoutes } from "./routes/sessions";
import { Hono } from "hono";

export interface ObservabilityErrorRouteOptions {
  cursorCodec?: CursorCodec;
}

export interface ObservabilityReadRouteOptions {
  cursorCodec?: CursorCodec;
  now?: () => Date;
}

/** Read/lifecycle routes mounted at `/api/observability`. */
export function createObservabilityErrorRoutes(
  service: ObservabilityErrorService,
  options: ObservabilityErrorRouteOptions = {},
): Hono {
  const routes = new Hono();
  registerObservabilityErrorRoutes(routes, {
    service,
    ...(options.cursorCodec ? { cursorCodec: options.cursorCodec } : {}),
  });
  return routes;
}

/** Browser error ingest mounted at `/api/analytics` beside the other analytics ingest routes. */
export function createObservabilityErrorIngestRoutes(service: ObservabilityErrorService): Hono {
  const routes = new Hono();
  registerObservabilityErrorIngestRoutes(routes, service);
  return routes;
}

/** Sessions and Requests read APIs mounted at `/api/observability` beside the Errors routes. */
export function createObservabilityReadRoutes(
  service: ObservabilityReadService,
  options: ObservabilityReadRouteOptions = {},
): Hono {
  const routes = new Hono();
  const deps = {
    service,
    ...(options.cursorCodec ? { cursorCodec: options.cursorCodec } : {}),
    ...(options.now ? { now: options.now } : {}),
  };
  registerObservabilitySessionRoutes(routes, deps);
  registerObservabilityRequestRoutes(routes, deps);
  return routes;
}
