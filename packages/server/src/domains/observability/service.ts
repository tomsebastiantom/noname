import type { ErrorIssue, ErrorIssueDetail, ErrorIssueStatusUpdate } from "@noname/contracts";
import { type CursorCodec, pageFromRows } from "../../kernel/http/pagination";
import { ValidationError } from "../../kernel/errors/domain-error";
import { serverEnvironment, serverRelease } from "../../platform/deployment";
import { noteSwallowed } from "../../platform/swallowed";
import { buildErrorOccurrence } from "./occurrence";
import {
  OBSERVABILITY_ERROR_ISSUES_CURSOR_KIND,
  errorIssuesFingerprint,
  lazyObservabilityCursorCodec,
} from "./pagination";
import type {
  ErrorIssueCounts,
  ErrorIssueRow,
  ErrorIssueStore,
  ErrorOccurrenceAccess,
  ErrorOccurrenceRecord,
  ErrorOccurrenceStore,
  ObservabilityErrorService,
} from "./ports";

function issueDto(row: ErrorIssueRow, counts: ErrorIssueCounts | undefined): ErrorIssue {
  return {
    issueId: row.issueId,
    status: row.status,
    snoozedUntil: row.snoozedUntil ? row.snoozedUntil.toISOString() : null,
    title: row.title,
    type: row.type,
    route: row.route,
    service: row.service,
    firstSeen: row.firstSeen.toISOString(),
    lastSeen: row.lastSeen.toISOString(),
    firstRelease: row.firstRelease,
    lastRelease: row.lastRelease,
    occurrenceCount: counts?.occurrenceCount ?? 0,
    sessionCount: counts?.sessionCount ?? 0,
  };
}

export function occurrenceDto(occurrence: ErrorOccurrenceRecord) {
  return {
    occurrenceId: occurrence.occurrenceId,
    issueId: occurrence.issueId,
    timestamp: occurrence.timestamp.toISOString(),
    sessionId: occurrence.sessionId,
    userId: occurrence.userId,
    traceId: occurrence.traceId || null,
    spanId: occurrence.spanId || null,
    requestId: occurrence.requestId || null,
    service: occurrence.service,
    source: occurrence.source,
    type: occurrence.type,
    httpStatus: occurrence.httpStatus,
    message: occurrence.message,
    stack: occurrence.stack,
    url: occurrence.url,
    userAgent: occurrence.userAgent,
    breadcrumbs: occurrence.breadcrumbs,
    tags: occurrence.tags,
    route: occurrence.route,
    release: occurrence.release,
    environment: occurrence.environment,
    count: occurrence.count,
  };
}

/** Keep the sanitized message/stack; gate only the occurrence's correlation ids. */
function occurrenceDetailDto(occurrence: ErrorOccurrenceRecord, access: ErrorOccurrenceAccess) {
  const dto = occurrenceDto(occurrence);
  return {
    ...dto,
    sessionId: access.replay ? dto.sessionId : null,
    traceId: access.traces ? dto.traceId : null,
    spanId: access.traces ? dto.spanId : null,
    requestId: access.traces ? dto.requestId : null,
  };
}

export function createObservabilityErrorService(options: {
  occurrences: ErrorOccurrenceStore;
  issues: ErrorIssueStore;
  now?: () => Date;
  release?: string;
  environment?: string;
  cursorCodec?: CursorCodec;
}): ObservabilityErrorService {
  const now = options.now ?? (() => new Date());
  const release = options.release ?? serverRelease();
  const environment = options.environment ?? serverEnvironment();
  const cursorCodec = options.cursorCodec ?? lazyObservabilityCursorCodec();

  async function record(input: Parameters<ObservabilityErrorService["record"]>[0]) {
    const at = now();
    const occurrence = buildErrorOccurrence(input, { release, environment, now: at });
    const inserted = await options.occurrences.insert(occurrence);
    // The occurrence row exists first; the issue catalog follows it. A duplicate retry of an
    // existing occurrence uses the insert-if-absent recovery path: it repairs a missing issue row
    // left by a failed previous upsert without reopening or updating an existing row's lifecycle.
    if (inserted) await options.issues.upsertFromOccurrence(occurrence, at);
    else await options.issues.ensureFromOccurrence(occurrence, at);
    return occurrence;
  }

  return {
    record,

    recordInBackground(input) {
      // Boundaries cannot await and must not let a store outage change a response or job. The
      // failure is still counted and logged through the swallowed-failure record.
      void record(input).catch((cause) => {
        noteSwallowed("observability.error-boundary", cause);
      });
    },

    async listIssues(filters, page) {
      const at = now();
      const rows = await options.issues.list(
        filters,
        {
          limit: page.limit + 1,
          position: page.position,
        },
        at,
      );
      const counts = await options.occurrences.countsForIssues(
        filters.orgId,
        rows.map((row) => row.issueId),
        { from: filters.from, to: filters.to },
      );
      const items = rows.map((row) => issueDto(row, counts[row.issueId]));
      return pageFromRows(items, page.limit, (item) => [item.lastSeen, item.issueId] as const, {
        codec: cursorCodec,
        kind: OBSERVABILITY_ERROR_ISSUES_CURSOR_KIND,
        fingerprint: errorIssuesFingerprint(filters),
      });
    },

    async getIssue(orgId, issueId, request, access) {
      const at = now();
      const row = await options.issues.get(orgId, issueId, at);
      if (!row) return null;
      const [counts, occurrences] = await Promise.all([
        options.occurrences.countsForIssues(orgId, [issueId], {
          from: request.from,
          to: request.to,
        }),
        options.occurrences.listForIssue(orgId, issueId, {
          from: request.from,
          to: request.to,
          limit: request.limit,
        }),
      ]);
      const detail: ErrorIssueDetail = {
        issue: issueDto(row, counts[issueId]),
        occurrences: occurrences.map((occurrence) => occurrenceDetailDto(occurrence, access)),
      };
      return detail;
    },

    async updateStatus(
      orgId,
      issueId,
      update: ErrorIssueStatusUpdate,
      window: { from?: Date; to?: Date } = {},
    ): Promise<ErrorIssue | null> {
      const at = now();
      let snoozedUntil: Date | null = null;
      if (update.status === "snoozed") {
        snoozedUntil = new Date(update.snoozedUntil as string);
        if (Number.isNaN(snoozedUntil.getTime()) || snoozedUntil.getTime() <= at.getTime()) {
          throw new ValidationError("snoozedUntil", "snooze must end in the future");
        }
      }
      const row = await options.issues.updateStatus(
        orgId,
        issueId,
        { status: update.status, snoozedUntil },
        at,
      );
      if (!row) return null;
      const counts = await options.occurrences.countsForIssues(orgId, [issueId], window);
      return issueDto(row, counts[issueId]);
    },
  };
}
