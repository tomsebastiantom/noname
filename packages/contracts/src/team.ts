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

/**
 * What the caller's own session may do, as the server resolved it.
 *
 * `email`, `displayName` and `avatarUrl` are the caller's **identity**, resolved by the server from the IdP (with the
 * verified token claims as fallback) — never from a client value. They are nullable because an IdP may genuinely have
 * no name or email; a null email is an answer, not a failed read. They are required: the server always sends all three
 * (`null` when unknown), so a body without them is a response that drifted from this contract — the shape L59 relies
 * on for the account page (the client fixtures were updated in that change).
 */
export const authSessionStatusSchema = z.object({
  userId: z.string(),
  requireMfaForAdmin: z.boolean(),
  mfaEnrolled: z.boolean(),
  roles: z.array(z.string()),
  permissions: z.array(z.string()),
  teamRole: staffRoleSchema.nullable().optional(),
  email: z.string().nullable(),
  displayName: z.string().nullable(),
  avatarUrl: z.string().nullable(),
});

/** The acknowledgement every user lifecycle action returns; the client only needs "it applied". */
export const teamActionOkSchema = z.object({ ok: z.literal(true) });

/**
 * Resetting MFA reports whether a factor was actually removed. A user with no TOTP factor is a success with
 * `removed: false`, not an error: the caller asked for the factor to be gone, and it is.
 */
export const teamMfaResetSchema = z.object({ ok: z.literal(true), removed: z.boolean() });

/**
 * The team routes (`/api/auth/:orgId`), as descriptors.
 *
 * Lifecycle actions are separate paths because they are separate authorities: deactivation blocks sign-in and keeps
 * everything; removing the staff role keeps the account and the storefront; the two resets replace credentials. Hard
 * delete is deliberately absent (owner decision 2026-12-08, deferred to C2).
 */
export const teamRouteTable = {
  session: { method: "GET", path: "/api/auth/:orgId/session", response: authSessionStatusSchema },
  users: { method: "GET", path: "/api/auth/:orgId/users", response: teamUsersSchema },
  invite: {
    method: "POST",
    path: "/api/auth/:orgId/users/invite",
    // The route returns the created account id, not the full team row (which would need a read-after-write).
    response: z.object({ userId: z.string() }),
  },
  updateRole: {
    method: "PUT",
    path: "/api/auth/:orgId/users/:userId/role",
    response: teamActionOkSchema,
  },
  deactivate: {
    method: "POST",
    path: "/api/auth/:orgId/users/:userId/deactivate",
    response: teamActionOkSchema,
  },
  reactivate: {
    method: "POST",
    path: "/api/auth/:orgId/users/:userId/reactivate",
    response: teamActionOkSchema,
  },
  removeRole: {
    method: "DELETE",
    path: "/api/auth/:orgId/users/:userId/role",
    response: teamActionOkSchema,
  },
  resetMfa: {
    method: "POST",
    path: "/api/auth/:orgId/users/:userId/mfa/reset",
    response: teamMfaResetSchema,
  },
  passwordReset: {
    method: "POST",
    path: "/api/auth/:orgId/users/:userId/password-reset",
    response: teamActionOkSchema,
  },
  updateProfile: {
    method: "PATCH",
    path: "/api/auth/:orgId/users/:userId/profile",
    response: teamActionOkSchema,
  },
  /**
   * The account page's self edit. A different authority from `updateProfile`: the caller edits **themselves**, so the
   * server derives the target from the verified session and needs no admin capability — there is no user segment to
   * point at someone else.
   */
  updateOwnProfile: {
    method: "PATCH",
    path: "/api/auth/:orgId/me/profile",
    response: teamActionOkSchema,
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
