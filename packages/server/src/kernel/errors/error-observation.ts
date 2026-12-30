/**
 * The boundary -> occurrence-store seam. Boundaries never know about ClickHouse/Postgres and never
 * let an observation failure change a response or a job outcome.
 */
export type ErrorOccurrenceSource = "browser" | "server" | "worker";

export type ErrorObservationInput = {
  source: ErrorOccurrenceSource;
  orgId: string;
  userId?: string | null;
  sessionId?: string | null;
  traceId?: string | null;
  spanId?: string | null;
  requestId?: string | null;
  /** Only the browser retry path supplies a stable occurrence id (the SDK errorId). */
  occurrenceId?: string | null;
  timestamp?: Date;
  service?: string | null;
  route?: string | null;
  url?: string | null;
  type?: string | null;
  httpStatus?: number | null;
  message?: string | null;
  stack?: string | null;
  breadcrumbs?: unknown;
  tags?: unknown;
  userAgent?: string | null;
  count?: number | null;
};

/** Fire-and-forget sink used by the HTTP and worker boundaries. */
export interface ErrorObservationSink {
  recordInBackground(input: ErrorObservationInput): void;
}
