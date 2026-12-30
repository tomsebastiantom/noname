import type { Hono } from "hono";
import { createObservabilityErrorDomain } from "../domains/observability";
import { createClickHouseErrorOccurrenceStore } from "../domains/observability/adapters/clickhouse-occurrences";
import { createPostgresErrorIssueStore } from "../domains/observability/adapters/postgres-issues";
import type { Database } from "../drizzle";
import { handleDomainError } from "../kernel/errors/error-handler";
import {
  installHttpErrorBoundary,
  recordHttpErrorOccurrence,
} from "../kernel/errors/http-error-boundary";
import { recordHttpError } from "../kernel/http/http-tracing";
import { registerWorkerErrorObservationSink } from "../kernel/runtime/bullmq-workers";

/**
 * Compose the unified error occurrence path and replace the HTTP error handler in place.
 *
 * Call this after the database exists and before any domain route or worker is created: the
 * middleware must wrap every later route, and the worker sink must be registered before any
 * BullMQ worker starts. `app.onError` is the single thrown-error recording point; the middleware
 * only handles direct 5xx responses and the shared context flag prevents double writes.
 */
export function mountObservabilityErrorHandling(app: Hono, db: Database) {
  const observabilityErrors = createObservabilityErrorDomain({
    occurrences: createClickHouseErrorOccurrenceStore(),
    issues: createPostgresErrorIssueStore(db),
  });
  installHttpErrorBoundary(app, observabilityErrors.service);
  registerWorkerErrorObservationSink(observabilityErrors.service);
  app.onError((err, c) => {
    recordHttpError(err);
    recordHttpErrorOccurrence(err, c, observabilityErrors.service);
    const handled = handleDomainError(err, c);
    if (handled) return handled;
    console.error(err);
    return c.json({ error: "Internal server error" }, 500);
  });
  return observabilityErrors;
}
