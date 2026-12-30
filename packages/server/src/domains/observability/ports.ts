import type {
  CursorPage,
  ErrorIssue,
  ErrorIssueDetail,
  ErrorIssueStatus,
  ErrorIssueStatusUpdate,
} from "@noname/contracts";
import type { ErrorObservationInput } from "../../kernel/errors/error-observation";

export type ErrorIssueRow = {
  orgId: string;
  issueId: string;
  status: ErrorIssueStatus;
  snoozedUntil: Date | null;
  firstSeen: Date;
  lastSeen: Date;
  firstRelease: string;
  lastRelease: string;
  title: string;
  type: string;
  route: string | null;
  service: string;
};

export type ErrorOccurrenceRecord = {
  occurrenceId: string;
  issueId: string;
  orgId: string;
  userId: string;
  sessionId: string;
  traceId: string;
  spanId: string;
  requestId: string;
  timestamp: Date;
  service: string;
  source: "browser" | "server" | "worker";
  route: string | null;
  type: string;
  httpStatus: number | null;
  message: string;
  stack: string;
  breadcrumbs: unknown[];
  tags: Record<string, unknown>;
  url: string | null;
  userAgent: string | null;
  count: number;
  release: string;
  environment: string;
};

export type ErrorIssueCounts = {
  occurrenceCount: number;
  sessionCount: number;
};

export type ErrorIssueFilters = {
  orgId: string;
  from?: Date;
  to?: Date;
  q?: string;
  type?: string;
  route?: string;
  status?: ErrorIssueStatus;
  release?: string;
  service?: string;
};

export type ErrorIssueCursor = {
  lastSeen: string;
  issueId: string;
};

/** Effective read permissions for occurrence correlation ids on the issue-detail route. */
export type ErrorOccurrenceAccess = {
  /** `session:replay` — occurrence `sessionId`. */
  replay: boolean;
  /** `traces:view` — occurrence `traceId`, `spanId` and `requestId`. */
  traces: boolean;
};

export interface ErrorOccurrenceStore {
  /** Insert unless the same org/issue/occurrence id already exists; true when this call inserted. */
  insert(occurrence: ErrorOccurrenceRecord): Promise<boolean>;
  countsForIssues(
    orgId: string,
    issueIds: string[],
    window: { from?: Date; to?: Date },
  ): Promise<Record<string, ErrorIssueCounts>>;
  listForIssue(
    orgId: string,
    issueId: string,
    options: { from?: Date; to?: Date; limit: number },
  ): Promise<ErrorOccurrenceRecord[]>;
}

export interface ErrorIssueStore {
  upsertFromOccurrence(occurrence: ErrorOccurrenceRecord, now: Date): Promise<void>;
  /**
   * Retry recovery: create the catalog row if the occurrence insert succeeded previously but the
   * issue upsert failed. An existing row is left untouched, so a retry never reopens or bumps it.
   */
  ensureFromOccurrence(occurrence: ErrorOccurrenceRecord, now: Date): Promise<void>;
  list(
    filters: ErrorIssueFilters,
    page: { limit: number; position: ErrorIssueCursor | null },
    now: Date,
  ): Promise<ErrorIssueRow[]>;
  get(orgId: string, issueId: string, now: Date): Promise<ErrorIssueRow | null>;
  updateStatus(
    orgId: string,
    issueId: string,
    update: { status: ErrorIssueStatus; snoozedUntil: Date | null },
    now: Date,
  ): Promise<ErrorIssueRow | null>;
}

export interface ObservabilityErrorService {
  /** Awaitable write used by the browser ingest route (persisted before the 201). */
  record(input: ErrorObservationInput): Promise<ErrorOccurrenceRecord>;
  /** Fire-and-forget boundary write; failures are counted/logged and never reach the response/job. */
  recordInBackground(input: ErrorObservationInput): void;
  listIssues(
    filters: ErrorIssueFilters,
    page: { limit: number; position: ErrorIssueCursor | null },
  ): Promise<CursorPage<ErrorIssue>>;
  getIssue(
    orgId: string,
    issueId: string,
    options: { from?: Date; to?: Date; limit: number },
    access: ErrorOccurrenceAccess,
  ): Promise<ErrorIssueDetail | null>;
  updateStatus(
    orgId: string,
    issueId: string,
    update: ErrorIssueStatusUpdate,
    window?: { from?: Date; to?: Date },
  ): Promise<ErrorIssue | null>;
}
