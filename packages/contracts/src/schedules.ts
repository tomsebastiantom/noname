import { z } from "zod";
import { cursorPageSchema, pageQueryFields } from "./pagination";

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

/** One schedules page plus the code-defined `definitions` extra (not page metadata). */
export const scheduleListSchema = z.strictObject({
  ...cursorPageSchema(scheduleViewDtoSchema).shape,
  definitions: z.array(scheduleDefinitionDtoSchema),
});

export const scheduleRunsSchema = cursorPageSchema(scheduleRunDtoSchema);

/** Query contracts: shared `limit`/`cursor` only (the old limit-only list is replaced). */
export const scheduleListQuerySchema = z.strictObject({
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
});

export const scheduleRunsQuerySchema = z.strictObject({
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
});

export type ScheduleListQuery = z.infer<typeof scheduleListQuerySchema>;
export type ScheduleRunsQuery = z.infer<typeof scheduleRunsQuerySchema>;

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

/**
 * Fill a schedule path's parameters, encoding each.
 *
 * This replaces a hand-derived `scheduleRoutes` map that spelled `/api/schedules/...` while the server mounts the routes at `/api/platform/schedules` — every call in
 * the schedules panel was a 404, and the two spellings never disagreed loudly because each lived in a different file (CON-01's exact failure mode).
 */
export function schedulePath(route: { path: string }, params: Record<string, string> = {}): string {
  return Object.entries(params).reduce(
    (path, [name, value]) => path.replace(`:${name}`, encodeURIComponent(value)),
    route.path,
  );
}
