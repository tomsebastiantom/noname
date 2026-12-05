import { z } from "zod";

/**
 * Report exports, as they cross the HTTP boundary (CON-03).
 *
 * The routes returned the repository's `ReportExportDTO` verbatim, which carries **`storageKey`** — the object-store key of the
 * generated file. A tenant token could read where the file lives, and the wire published internal storage layout as part of its
 * contract. The public shape omits it; the descriptor is what the routes parse.
 *
 * These endpoints are server/SDK-facing: no client module calls `/api/reports`, so unlike the other families there is no client
 * parser to migrate. The download path is a CSV stream and is deliberately outside this contract.
 */
export const reportSpecSchema = z.object({
  dataset: z.string(),
  // Only filters the client supplied; empty strings are preserved as "no filter" rather than dropped.
  filters: z.record(z.string(), z.string().optional()),
  range: z.object({ from: z.string().optional(), to: z.string().optional() }),
  columns: z.array(z.string()),
  timezone: z.string(),
});

export type ReportSpec = z.infer<typeof reportSpecSchema>;

/**
 * An export's lifecycle, as the wire sees it.
 *
 * `expired` is a **withdrawal**, not a deletion (RFC-REPORTS-001 §8 rule 3, §14.5): the row and the object stay for the
 * audit trail, the download path refuses it, and no new link is minted. Deleting is the tenant's act and shows as
 * `deleted`; expiring is the platform's, when the send that carried the link was skipped by the comms gate.
 */
export const reportExportStatusSchema = z.enum(["ready", "expired", "deleted"]);

export const reportExportSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  dataset: z.string(),
  spec: reportSpecSchema,
  status: reportExportStatusSchema,
  rowCount: z.number().int().nonnegative(),
  checksumSha256: z.string(),
  createdBy: z.string(),
  idempotencyKey: z.string().nullable(),
  createdAt: z.string(),
  deletedAt: z.string().nullable(),
  workflowRunId: z.string().nullable(),
});

export const reportExportsSchema = z.object({ exports: z.array(reportExportSchema) });

export const reportDownloadLinkSchema = z.object({
  url: z.string(),
  expiresAt: z.string(),
});

export type ReportExport = z.infer<typeof reportExportSchema>;

/** The exports API, as descriptors. */
export const reportRouteTable = {
  list: { method: "GET", path: "/api/reports/exports", response: reportExportsSchema },
  create: { method: "POST", path: "/api/reports/exports", response: reportExportSchema },
  link: {
    method: "GET",
    path: "/api/reports/exports/:id/link",
    response: reportDownloadLinkSchema,
  },
  remove: {
    method: "DELETE",
    path: "/api/reports/exports/:id",
    response: reportExportSchema,
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;

export const reportRoutes = {
  list: reportRouteTable.list.path,
  byId: (id: string) => `/api/reports/exports/${encodeURIComponent(id)}`,
  link: (id: string) => `/api/reports/exports/${encodeURIComponent(id)}/link`,
} as const;
