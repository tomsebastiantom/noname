import { z } from "zod";

/**
 * The admin overview's infrastructure status.
 *
 * This is the staff-facing projection of the same signals `/health` and `/ready` report — no secrets, no tenant rows,
 * just whether the shared services behind the admin are healthy. Every staff member may read it; the route answers
 * 403 for customers and anonymous callers.
 */
export const adminStatusComponentKeySchema = z.enum(["database", "event_bus", "analytics"]);
export const adminStatusLevelSchema = z.enum(["ok", "degraded", "down"]);

export const adminStatusComponentSchema = z.object({
  key: adminStatusComponentKeySchema,
  status: adminStatusLevelSchema,
});

export const adminStatusSchema = z.object({
  status: adminStatusLevelSchema,
  checkedAt: z.string(),
  components: z.array(adminStatusComponentSchema),
});

export type AdminStatusComponentKey = z.infer<typeof adminStatusComponentKeySchema>;
export type AdminStatusLevel = z.infer<typeof adminStatusLevelSchema>;
export type AdminStatusDto = z.infer<typeof adminStatusSchema>;

export const adminStatusPath = "/api/admin/status";
