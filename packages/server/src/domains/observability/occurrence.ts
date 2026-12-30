import { randomUUID } from "node:crypto";
import type { ErrorObservationInput } from "../../kernel/errors/error-observation";
import { sanitizeErrorOccurrence } from "../../kernel/errors/error-identity";
import type { ErrorOccurrenceRecord } from "./ports";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_REPORT_COUNT = 1_000_000;

export type OccurrenceBuildOptions = {
  release: string;
  environment: string;
  now: Date;
};

/** Keeps a retried browser report identical (same occurrence id, timestamp) so dedup is exact. */
export function browserReportTimestamp(value: unknown, now: Date): Date {
  if (typeof value !== "number" || !Number.isFinite(value)) return now;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return now;
  if (date.getTime() > now.getTime() + 5 * 60 * 1000) return now;
  if (date.getTime() < now.getTime() - 30 * 24 * 60 * 60 * 1000) return now;
  return date;
}

export function buildErrorOccurrence(
  input: ErrorObservationInput,
  options: OccurrenceBuildOptions,
): ErrorOccurrenceRecord {
  const sanitized = sanitizeErrorOccurrence({
    service: input.service ?? "",
    route: input.route,
    url: input.url,
    type: input.type,
    message: input.message,
    stack: input.stack,
    tags: input.tags,
    breadcrumbs: input.breadcrumbs,
    userAgent: input.userAgent,
  });
  const occurrenceId =
    typeof input.occurrenceId === "string" && UUID.test(input.occurrenceId)
      ? input.occurrenceId
      : randomUUID();
  const rawCount = input.count;
  const count =
    typeof rawCount === "number" && Number.isFinite(rawCount) && rawCount >= 1
      ? Math.min(MAX_REPORT_COUNT, Math.trunc(rawCount))
      : 1;
  const rawStatus = input.httpStatus;
  const httpStatus =
    typeof rawStatus === "number" &&
    Number.isInteger(rawStatus) &&
    rawStatus >= 100 &&
    rawStatus <= 599
      ? rawStatus
      : null;
  const timestamp =
    input.timestamp instanceof Date && !Number.isNaN(input.timestamp.getTime())
      ? input.timestamp
      : options.now;
  const sessionId =
    typeof input.sessionId === "string" && UUID.test(input.sessionId) ? input.sessionId : "";
  const text = (value: unknown): string =>
    typeof value === "string" ? value.trim().slice(0, 256) : "";
  return {
    occurrenceId,
    // The issue id is always derived from the sanitized identity, never supplied by a caller.
    issueId: sanitized.issueFingerprint,
    orgId: text(input.orgId),
    userId: text(input.userId),
    sessionId,
    traceId: text(input.traceId),
    spanId: text(input.spanId),
    requestId: text(input.requestId),
    timestamp,
    service: sanitized.service,
    source: input.source,
    route: sanitized.route,
    type: sanitized.type,
    httpStatus,
    message: sanitized.message,
    stack: sanitized.stack,
    breadcrumbs: sanitized.breadcrumbs,
    tags: sanitized.tags,
    url: sanitized.url,
    userAgent: sanitized.userAgent,
    count,
    release: options.release,
    environment: options.environment,
  };
}
