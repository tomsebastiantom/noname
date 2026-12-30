import { z } from "zod";
import type { RouteDescriptor } from "./flags";
import { cursorPageSchema, pageQueryFields } from "./pagination";

/** A stable SHA-256 hex issue fingerprint. */
export const ERROR_ISSUE_FINGERPRINT_RE = /^[a-f0-9]{64}$/;

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const optionalFilter = z.preprocess(emptyToUndefined, z.string().trim().min(1).max(160).optional());

export const errorIssueSchema = z.object({
  issueId: z.string().regex(ERROR_ISSUE_FINGERPRINT_RE),
  type: z.string(),
  title: z.string(),
  route: z.string().nullable(),
  firstSeen: z.string(),
  lastSeen: z.string(),
  reportCount: z.number().int().nonnegative(),
  sessionCount: z.number().int().nonnegative(),
});

export const errorIssuesSchema = cursorPageSchema(errorIssueSchema);

export const errorOccurrenceSchema = z.object({
  eventId: z.string(),
  timestamp: z.string(),
  sessionId: z.string(),
  traceId: z.string().nullable(),
  spanId: z.string().nullable(),
  type: z.string(),
  message: z.string(),
  stack: z.string(),
  url: z.string().nullable(),
  userAgent: z.string().nullable(),
  route: z.string().nullable(),
  /** Own reports can carry a cumulative dedup count; it is an attribute, never the issue total. */
  count: z.number().int().positive(),
});

export const errorIssueDetailSchema = z.object({
  issue: errorIssueSchema,
  occurrences: z.array(errorOccurrenceSchema),
});

/** Error issue list filters. The issue identity is already a fingerprint; no raw client metadata is trusted. */
export const errorIssuesQuerySchema = z.strictObject({
  ...pageQueryFields({ defaultLimit: 25, maxLimit: 100 }),
  from: optionalFilter,
  to: optionalFilter,
  q: optionalFilter,
  type: optionalFilter,
  route: optionalFilter,
});

const occurrenceLimitSchema = pageQueryFields({ defaultLimit: 50, maxLimit: 200 }).limit;

/** Occurrence reads for one issue; they use the same window as the issue list so counts stay comparable. */
export const errorIssueDetailQuerySchema = z.strictObject({
  from: optionalFilter,
  to: optionalFilter,
  limit: occurrenceLimitSchema,
});

export const analyticsErrorsRouteTable = {
  issues: { method: "GET", path: "/api/analytics/errors", response: errorIssuesSchema },
  issue: {
    method: "GET",
    path: "/api/analytics/errors/:issueId",
    response: errorIssueDetailSchema,
  },
} as const satisfies Record<string, RouteDescriptor<z.ZodTypeAny>>;

export const analyticsErrorsRoutes = {
  issues: analyticsErrorsRouteTable.issues.path,
  issue: (issueId: string) => `/api/analytics/errors/${encodeURIComponent(issueId)}`,
} as const;

export type ErrorIssue = z.infer<typeof errorIssueSchema>;
export type ErrorIssuesQuery = z.infer<typeof errorIssuesQuerySchema>;
export type ErrorOccurrence = z.infer<typeof errorOccurrenceSchema>;
export type ErrorIssueDetail = z.infer<typeof errorIssueDetailSchema>;
export type ErrorIssueDetailQuery = z.infer<typeof errorIssueDetailQuerySchema>;
