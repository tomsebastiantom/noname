import { z } from "zod";
import { cursorPageSchema, pageQueryFields } from "./pagination";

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
  /** `null` means the factors read failed and the state is unknown — distinct from not enrolled. */
  mfaEnrolled: z.boolean().nullable(),
});

/** One server-ordered roster page (`userId ASC`). The cursor is opaque and endpoint-bound. */
export const teamUsersPageSchema = cursorPageSchema(teamUserSchema);

/** The roster page plus an optional, bounded server search over email, display name and role. */
export const teamUsersQuerySchema = z.strictObject({
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
  q: z.string().max(200, "q must be at most 200 characters").optional(),
});

/**
 * What the caller's own session may do, as the server resolved it.
 *
 * `email` and `displayName` are the caller's **identity**, resolved by the server from the IdP (with the verified token
 * claims as fallback) — never from a client value. They are nullable because an IdP may genuinely have no name or
 * email; a null email is an answer, not a failed read. They are required: the server always sends both (`null` when
 * unknown), so a body without them is a response that drifted from this contract — the shape L59 relies on for the
 * account page.
 *
 * The avatar is deliberately **not** here (H1): it is a separate resource (`GET /api/auth/:orgId/me/avatar`) served
 * from the local pointer projection, so a profile-photo read cannot fail or slow every session. Clients never build a
 * storage URL; the self avatar resource returns the stable read route.
 *
 * `avatarVisibility` is the tenant policy in force (L60, RFC D11), so the account page can say whether the photo is
 * team-only or public without a second request. It is policy, not identity, and it is free: `/session` already reads
 * the auth config for `requireMfaForAdmin`.
 */
export const authSessionStatusSchema = z.object({
  userId: z.string(),
  requireMfaForAdmin: z.boolean(),
  mfaEnrolled: z.boolean().nullable(),
  roles: z.array(z.string()),
  permissions: z.array(z.string()),
  teamRole: staffRoleSchema.nullable().optional(),
  email: z.string().nullable(),
  displayName: z.string().nullable(),
  avatarVisibility: z.enum(["team", "public"]),
  /**
   * The session's server-enforced deadline (idle or absolute, whichever is sooner), epoch milliseconds. The edge
   * derives it from the authenticated encrypted cookie and forwards it on the request; `/session` never carries a
   * token, only this expiry metadata.
   */
  expiresAt: z.number().int().positive(),
});

/**
 * The caller's own avatar (H1): the stable read route (or `null`) and the version it names.
 *
 * Self-only. `avatarUrl` is `/api/auth/<site>/users/<id>/avatar?v=<version>` — the same stable route the image read
 * serves — and is never a storage URL or a signed capability. Both fields are null together when there is no avatar;
 * the account page renders initials.
 */
export const teamAvatarStatusSchema = z.object({
  avatarUrl: z.string().nullable(),
  version: z.string().nullable(),
});

export type TeamAvatarStatusDto = z.infer<typeof teamAvatarStatusSchema>;

/** A successful avatar upload: the stable route to fetch it, and the version it was stored under. */
export const teamAvatarUploadSchema = z.object({
  avatarUrl: z.string(),
  version: z.string(),
});

export type TeamAvatarUploadDto = z.infer<typeof teamAvatarUploadSchema>;

/** The acknowledgement every user lifecycle action returns; the client only needs "it applied". */
export const teamActionOkSchema = z.object({ ok: z.literal(true) });

/**
 * A Team invite is identity-complete even when a secondary notification cannot be queued; the response
 * carries a typed warning instead of hiding the failure in a server log (D-034).
 */
export const inviteWarningSchema = z.object({
  code: z.enum(["WELCOME_TEMPLATE_MISSING", "WELCOME_NOTIFICATION_FAILED"]),
  message: z.string(),
});

export type InviteWarning = z.infer<typeof inviteWarningSchema>;

export const inviteTeamUserResponseSchema = z.object({
  userId: z.string(),
  warnings: z.array(inviteWarningSchema).optional(),
});

export type InviteTeamUserResponse = z.infer<typeof inviteTeamUserResponseSchema>;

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
  users: {
    method: "GET",
    path: "/api/auth/:orgId/users",
    query: teamUsersQuerySchema,
    response: teamUsersPageSchema,
  },
  invite: {
    method: "POST",
    path: "/api/auth/:orgId/users/invite",
    // The route returns the created account id, not the full team row (which would need a read-after-write).
    response: inviteTeamUserResponseSchema,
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
  /** Lift a ZITADEL LOCKED lockout. SUSPENDED is not an unlockable state on this surface. */
  unlock: {
    method: "POST",
    path: "/api/auth/:orgId/users/:userId/unlock",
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
  /**
   * The caller's own avatar pointer (H1). Self-only, the account page's one media read; existence is nullable because
   * "no avatar" is an answer (render initials), not a failed request.
   */
  getOwnAvatar: {
    method: "GET",
    path: "/api/auth/:orgId/me/avatar",
    response: teamAvatarStatusSchema,
  },
  /**
   * Upload or replace the caller's own avatar (L60). Multipart `file`; the target is the verified session, so there is
   * no user segment for a caller to tamper with. Staff-only on the server (RFC D3).
   */
  uploadAvatar: {
    method: "POST",
    path: "/api/auth/:orgId/me/avatar",
    response: teamAvatarUploadSchema,
  },
  /** Remove the caller's avatar and every stored version. Answers 204 with no body. */
  removeAvatar: {
    method: "DELETE",
    path: "/api/auth/:orgId/me/avatar",
    // 204 has no payload; the empty schema names that deliberately instead of pretending there is data to parse.
    response: z.object({}),
  },
} as const;

/**
 * The stable avatar **read** route (L60, RFC D4).
 *
 * It is not in `teamRouteTable` because its response is image bytes, not JSON — there is no payload schema to declare.
 * The URL is always produced by the server (`GET /me/avatar` and the upload response), never assembled from storage
 * details, and the `v` query is a cache key (a stale value is a 404), not a capability.
 */
export const teamAvatarReadRoute = {
  method: "GET",
  path: "/api/auth/:orgId/users/:userId/avatar",
} as const;

/**
 * The stable avatar URL for one person, addressed by the **site segment** the browser uses (a store slug), not the
 * resolved org id — the image read route resolves the same segment `/session` resolves.
 */
export function teamAvatarUrl(siteId: string, userId: string, version: string): string {
  const path = teamPath(teamAvatarReadRoute, { orgId: siteId, userId });
  return `${path}?v=${encodeURIComponent(version)}`;
}

/** Fill a team path's parameters, encoding each. */
export function teamPath(route: { path: string }, params: Record<string, string>): string {
  return Object.entries(params).reduce(
    (path, [name, value]) => path.replace(`:${name}`, encodeURIComponent(value)),
    route.path,
  );
}

export type TeamUserDto = z.infer<typeof teamUserSchema>;
export type AuthSessionStatusDto = z.infer<typeof authSessionStatusSchema>;
