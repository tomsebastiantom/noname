import type { CursorCodec } from "../../../kernel/http/pagination";
import type { ObservabilityErrorService } from "../ports";
import { registerObservabilityErrorIngestRoutes } from "./routes/ingest";
import { registerObservabilityErrorRoutes } from "./routes/errors";
import { Hono } from "hono";

export interface ObservabilityErrorRouteOptions {
  cursorCodec?: CursorCodec;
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
