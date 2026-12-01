import { z } from "zod";

/**
 * Schedules: the operator's view of "run this capability at this cadence" (CON-03).
 *
 * The routes answered with the service's `ScheduleView`/`ScheduleRun` types, which the client restated and cast. The boolean fields
 * are stored as text columns and mapped by the service, so the wire carries real booleans — the schema is where that is stated.
 */
export const scheduleRunDtoSchema = z.object({
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  status: z.string(),
  items: z.number().int().nonnegative().nullable(),
  dryRun: z.boolean(),
  error: z.string().nullable(),
});

/** A schedule definition is code, exposed so the UI can label and explain each schedule. */
export const scheduleDefinitionDtoSchema = z.object({
  name: z.string(),
  description: z.string(),
  defaultPattern: z.string(),
  dryRunDefault: z.boolean(),
});

export const scheduleViewDtoSchema = z.object({
  id: z.string(),
  definition: z.string(),
  label: z.string().nullable(),
  description: z.string(),
  pattern: z.string(),
  paused: z.boolean(),
  dryRun: z.boolean(),
  /** False when the definition exists but has no handler — visible, not fatal. */
  available: z.boolean(),
  lastRun: scheduleRunDtoSchema.nullable(),
});

export const scheduleListSchema = z.object({
  schedules: z.array(scheduleViewDtoSchema),
  definitions: z.array(scheduleDefinitionDtoSchema),
});

export const scheduleRunsSchema = z.object({ runs: z.array(scheduleRunDtoSchema) });

/** Pause and resume answer the same shape; one declaration keeps the two from drifting. */
export const pausedSchema = z.object({ paused: z.boolean() });

export const scheduleExecutionSchema = z.object({
  items: z.number().int().nonnegative(),
  dryRun: z.boolean(),
});

export type ScheduleRunDto = z.infer<typeof scheduleRunDtoSchema>;
export type ScheduleViewDto = z.infer<typeof scheduleViewDtoSchema>;
/** The wire view of a code-defined schedule; the server owns the definition itself (`definitions.ts`). */
export type ScheduleDefinitionDto = z.infer<typeof scheduleDefinitionDtoSchema>;

/** The schedules API, as descriptors. */
export const scheduleRouteTable = {
  list: { method: "GET", path: "/api/platform/schedules", response: scheduleListSchema },
  create: { method: "POST", path: "/api/platform/schedules", response: scheduleViewDtoSchema },
  remove: {
    method: "DELETE",
    path: "/api/platform/schedules/:id",
    response: z.object({ deleted: z.literal(true) }),
  },
  runs: { method: "GET", path: "/api/platform/schedules/:id/runs", response: scheduleRunsSchema },
  run: {
    method: "POST",
    path: "/api/platform/schedules/:id/run",
    response: scheduleExecutionSchema,
  },
  pause: {
    method: "POST",
    path: "/api/platform/schedules/:id/pause",
    response: z.object({ paused: z.boolean() }),
  },
  resume: {
    method: "POST",
    path: "/api/platform/schedules/:id/resume",
    response: z.object({ paused: z.boolean() }),
  },
  pattern: {
    method: "PUT",
    path: "/api/platform/schedules/:id/pattern",
    response: z.object({ pattern: z.string() }),
  },
  dryRun: {
    method: "PUT",
    path: "/api/platform/schedules/:id/dry-run",
    response: z.object({ dryRun: z.boolean() }),
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;

/** Every path the table names, derived from it, so a client cannot spell one independently. */
export const scheduleRoutes = {
  list: scheduleRouteTable.list.path,
  byId: (id: string) => `/api/schedules/${encodeURIComponent(id)}`,
  runs: (id: string) => `/api/schedules/${encodeURIComponent(id)}/runs`,
  run: (id: string) => `/api/schedules/${encodeURIComponent(id)}/run`,
  pause: (id: string) => `/api/schedules/${encodeURIComponent(id)}/pause`,
  resume: (id: string) => `/api/schedules/${encodeURIComponent(id)}/resume`,
  pattern: (id: string) => `/api/schedules/${encodeURIComponent(id)}/pattern`,
  dryRun: (id: string) => `/api/schedules/${encodeURIComponent(id)}/dry-run`,
} as const;
