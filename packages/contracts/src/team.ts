import { z } from "zod";

/**
 * The tenant team surface: who is staff, what role they hold, and what the current session may do (CON-01).
 *
 * The role vocabulary is `@noname/auth`'s `PLATFORM_ROLES` minus `customer` — a customer is not staff. Spelled here rather than imported because the contracts package
 * must not depend on the auth package (the dependency runs the other way), and duplicated values are what a guard is for: `contract-type-homes` fails if the two drift.
 */
export const staffRoleSchema = z.enum([
  "admin",
  "access_manager",
  "publisher",
  "editor",
  "analyst",
  "replay_viewer",
  "trace_viewer",
  "flags_manager",
]);

export const teamUserSchema = z.object({
  userId: z.string(),
  email: z.string(),
  displayName: z.string(),
  state: z.string(),
  role: staffRoleSchema,
  mfaEnrolled: z.boolean(),
});

export const teamUsersSchema = z.array(teamUserSchema);

/** What the caller's own session may do, as the server resolved it. */
export const authSessionStatusSchema = z.object({
  userId: z.string(),
  requireMfaForAdmin: z.boolean(),
  mfaEnrolled: z.boolean(),
  roles: z.array(z.string()),
  permissions: z.array(z.string()),
  teamRole: staffRoleSchema.nullable().optional(),
});

/** The team routes (`/api/auth/:orgId`), as descriptors. */
export const teamRouteTable = {
  session: { method: "GET", path: "/api/auth/:orgId/session", response: authSessionStatusSchema },
  users: { method: "GET", path: "/api/auth/:orgId/users", response: teamUsersSchema },
  invite: { method: "POST", path: "/api/auth/:orgId/users/invite", response: teamUserSchema },
  updateRole: {
    method: "PUT",
    path: "/api/auth/:orgId/users/:userId/role",
    response: z.object({ ok: z.literal(true) }),
  },
} as const;

/** Fill a team path's parameters, encoding each. */
export function teamPath(route: { path: string }, params: Record<string, string>): string {
  return Object.entries(params).reduce(
    (path, [name, value]) => path.replace(`:${name}`, encodeURIComponent(value)),
    route.path,
  );
}

export type TeamUserDto = z.infer<typeof teamUserSchema>;
export type AuthSessionStatusDto = z.infer<typeof authSessionStatusSchema>;
