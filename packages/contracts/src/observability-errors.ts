import { z } from "zod";
import type { RouteDescriptor } from "./flags";
import { cursorPageSchema, pageQueryFields } from "./pagination";

/** A stable SHA-256 hex issue fingerprint. */
export const ERROR_ISSUE_FINGERPRINT_RE = /^[a-f0-9]{64}$/;

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const optionalFilter = z.preprocess(emptyToUndefined, z.string().trim().min(1).max(160).optional());

export const ERROR_ISSUE_STATUSES = ["open", "resolved", "snoozed"] as const;

export const errorIssueStatusSchema = z.enum(ERROR_ISSUE_STATUSES);

/**
 * The issue catalog row is Postgres-owned; occurrence/session counts are filled from ClickHouse
 * for the returned issue ids. `occurrenceCount` counts stored occurrence rows and is never the
 * sum of the browser SDK's cumulative `count` attribute.
 */
export const errorIssueSchema = z.object({
  issueId: z.string().regex(ERROR_ISSUE_FINGERPRINT_RE),
  status: errorIssueStatusSchema,
  snoozedUntil: z.string().nullable(),
  title: z.string(),
  type: z.string(),
  route: z.string().nullable(),
  service: z.string(),
  firstSeen: z.string(),
  lastSeen: z.string(),
  firstRelease: z.string(),
  lastRelease: z.string(),
  occurrenceCount: z.number().int().nonnegative(),
  sessionCount: z.number().int().nonnegative(),
});

export const errorIssuesSchema = cursorPageSchema(errorIssueSchema);

export const errorOccurrenceSchema = z.object({
  occurrenceId: z.string(),
  issueId: z.string().regex(ERROR_ISSUE_FINGERPRINT_RE),
  timestamp: z.string(),
  sessionId: z.string().nullable(),
  userId: z.string(),
  traceId: z.string().nullable(),
  spanId: z.string().nullable(),
  requestId: z.string().nullable(),
  service: z.string(),
  source: z.enum(["browser", "server", "worker"]),
  type: z.string(),
  httpStatus: z.number().int().nullable(),
  message: z.string(),
  stack: z.string(),
  url: z.string().nullable(),
  userAgent: z.string().nullable(),
  breadcrumbs: z.array(z.unknown()),
  tags: z.record(z.string(), z.unknown()),
  route: z.string().nullable(),
  release: z.string(),
  environment: z.string(),
  /** The SDK's cumulative within-tab dedup count. Stored as an attribute, never summed as totals. */
  count: z.number().int().positive(),
});

export const errorIssueDetailSchema = z.object({
  issue: errorIssueSchema,
  occurrences: z.array(errorOccurrenceSchema),
});

/** Error issue list filters; all filters, search and the keyset run in Postgres. */
export const errorIssuesQuerySchema = z.strictObject({
  ...pageQueryFields({ defaultLimit: 25, maxLimit: 100 }),
  from: optionalFilter,
  to: optionalFilter,
  q: optionalFilter,
  type: optionalFilter,
  route: optionalFilter,
  status: z.preprocess(emptyToUndefined, errorIssueStatusSchema.optional()),
  release: optionalFilter,
  service: optionalFilter,
});

const occurrenceLimitSchema = pageQueryFields({ defaultLimit: 50, maxLimit: 200 }).limit;

/** Occurrence reads for one issue; they use the same window as the issue list so counts stay comparable. */
export const errorIssueDetailQuerySchema = z.strictObject({
  from: optionalFilter,
  to: optionalFilter,
  limit: occurrenceLimitSchema,
});

/** PATCH returns the issue's counts for the same window the caller is viewing. */
export const errorIssueStatusQuerySchema = z.strictObject({
  from: optionalFilter,
  to: optionalFilter,
});

/**
 * Operator lifecycle transition. `snoozed` requires a timestamp (the route rejects past times);
 * open/resolved must not carry one. The existing `analytics:view` permission model authorizes it.
 */
export const errorIssueStatusUpdateSchema = z
  .strictObject({
    status: errorIssueStatusSchema,
    snoozedUntil: z.preprocess(emptyToUndefined, z.string().trim().min(1).nullable().optional()),
  })
  .superRefine((value, ctx) => {
    if (value.status === "snoozed") {
      if (typeof value.snoozedUntil !== "string" || Number.isNaN(Date.parse(value.snoozedUntil))) {
        ctx.addIssue({
          code: "custom",
          path: ["snoozedUntil"],
          message: "snoozedUntil must be an ISO timestamp when status is snoozed",
        });
      }
    } else if (value.snoozedUntil != null) {
      ctx.addIssue({
        code: "custom",
        path: ["snoozedUntil"],
        message: "snoozedUntil is only valid when status is snoozed",
      });
    }
  });

export const observabilityErrorsRouteTable = {
  issues: { method: "GET", path: "/api/observability/errors", response: errorIssuesSchema },
  issue: {
    method: "GET",
    path: "/api/observability/errors/:issueId",
    response: errorIssueDetailSchema,
  },
  issueStatus: {
    method: "PATCH",
    path: "/api/observability/errors/:issueId",
    response: errorIssueSchema,
  },
} as const satisfies Record<string, RouteDescriptor<z.ZodTypeAny>>;

export const observabilityErrorsRoutes = {
  issues: observabilityErrorsRouteTable.issues.path,
  issue: (issueId: string) => `/api/observability/errors/${encodeURIComponent(issueId)}`,
} as const;

export type ErrorIssue = z.infer<typeof errorIssueSchema>;
export type ErrorIssueStatus = z.infer<typeof errorIssueStatusSchema>;
export type ErrorIssuesQuery = z.infer<typeof errorIssuesQuerySchema>;
export type ErrorOccurrence = z.infer<typeof errorOccurrenceSchema>;
export type ErrorIssueDetail = z.infer<typeof errorIssueDetailSchema>;
export type ErrorIssueDetailQuery = z.infer<typeof errorIssueDetailQuerySchema>;
export type ErrorIssueStatusQuery = z.infer<typeof errorIssueStatusQuerySchema>;
export type ErrorIssueStatusUpdate = z.infer<typeof errorIssueStatusUpdateSchema>;
