import { storeSlugFromHost } from "@noname/shared";
import app from "./app";
import { createRequestContext, logLine } from "./request-context";
import type { Env } from "./types";

const worker = {
  fetch(request: Request, env: Env, executionCtx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const siteId = storeSlugFromHost(url.host);
    const context = createRequestContext(request.method, url.pathname, {
      traceparent: request.headers.get("traceparent"),
      siteId,
      orgSource: siteId ? "host" : "none",
      lane: env.EDGE_ASSERTION_PRIVATE_KEY ? "assertion" : "hmac",
    });

    return Promise.resolve(app.fetch(request, env, executionCtx))
      .then((response) => {
        logLine(context, {
          level: response.status >= 500 ? "error" : "info",
          message: "request",
          durationMs: Date.now() - context.startedAt,
        });
        response.headers.set("x-request-id", context.requestId);
        return response;
      })
      .catch((error: unknown) => {
        logLine(context, {
          level: "error",
          message: "request failed",
          durationMs: Date.now() - context.startedAt,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      });
  },
};

export default worker;
