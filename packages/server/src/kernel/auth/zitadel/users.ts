import { noteSwallowed } from "../../../platform/swallowed";
import { searchManagementUsers, v2RequestAllowingNotFound } from "./management";

/**
 * Read one ZITADEL user by id.
 *
 * Lives in the kernel rather than an adapter because two domains need the same read: auth (invites, identity) and analytics
 * (session replay shows `Name <email>` for a `userId` recorded in an event). A domain importing another domain's adapter is
 * exactly what `kernel/layering-guard.test.ts` forbids, so the shared read lives where both may reach it.
 *
 * A missing user is `null`, not a throw: ZITADEL answers 404 for a deleted user, and a replay row whose user no longer exists
 * must still render (as its numeric id) instead of breaking the whole list. Any other failure is thrown for the caller to
 * decide — the replay reader treats it as "no identity" and falls back to the id.
 */
export interface ZitadelUserIdentity {
  userId: string;
  email: string | null;
  displayName: string | null;
  /**
   * The v2 user state (`USER_STATE_ACTIVE`, `USER_STATE_INACTIVE`, …), when the read returned one.
   *
   * Auth's self-avatar writes use it to refuse a deactivated account with an unexpired token; analytics ignores it.
   */
  state: string | null;
}

/**
 * The v2 `GET /users/{id}` body. A `type`, not an `interface`: the CON-03 wire-interface ratchet counts
 * `interface *Response` outside `@noname/contracts`, and this is an upstream IdP body, not one of our wire shapes.
 */
type ZitadelUserBody = {
  user?: {
    userId?: string;
    state?: string;
    human?: {
      profile?: { givenName?: string; familyName?: string; displayName?: string };
      email?: { email?: string };
    };
  };
};

export function identityFromUserRow(
  row:
    | {
        userId?: string;
        state?: string;
        human?: {
          profile?: { givenName?: string; familyName?: string; displayName?: string };
          email?: { email?: string };
        };
      }
    | undefined,
): ZitadelUserIdentity | null {
  const userId = row?.userId?.trim();
  if (!userId) return null;

  const profile = row?.human?.profile;
  const email = row?.human?.email?.email?.trim().toLowerCase() || null;
  const displayName =
    profile?.displayName?.trim() ||
    [profile?.givenName, profile?.familyName].filter(Boolean).join(" ").trim() ||
    null;

  return { userId, email, displayName, state: row?.state?.trim() || null };
}

export async function findZitadelUserById(
  orgId: string,
  userId: string,
): Promise<ZitadelUserIdentity | null> {
  const id = userId.trim();
  if (!id) return null;

  try {
    const body = await v2RequestAllowingNotFound<ZitadelUserBody>(
      orgId,
      "GET",
      `/users/${encodeURIComponent(id)}`,
    );
    // 404: the user was deleted in ZITADEL — a real answer, so the console falls back to the numeric id.
    if (!body) return null;
    return identityFromUserRow(body.user);
  } catch (cause) {
    // Anything else (ZITADEL down, no machine key) must not be cached as "this user has no name": the caller's short failure
    // suppression handles it, and the next list read tries again.
    noteSwallowed("analytics.replay-identity-zitadel", cause);
    throw cause;
  }
}

/**
 * Email → id, **org-scoped** through management v1 (`POST /management/v1/users/_search` with `x-zitadel-orgid`).
 *
 * The v2 `POST /users` search is not org-scoped in this build (probe 2026-12-24: an org's lookup returned a user
 * owned by another tenant), so using it would let Forgot password mint a reset code for a foreign tenant's user
 * and turn an invited email owned by another org into a false "already in this organization" conflict. The v1
 * endpoint is scoped by the org header; an email that exists only in another org reads as `null` here.
 */
export async function findZitadelUserIdByEmail(
  orgId: string,
  email: string,
): Promise<string | null> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return null;

  const rows = await searchManagementUsers(orgId, { email: normalized, limit: 1 });
  const userId = rows[0]?.id?.trim() || rows[0]?.userId?.trim();
  return userId || null;
}
