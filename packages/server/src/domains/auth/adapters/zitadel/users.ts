import { randomBytes } from "node:crypto";
import { getManagementToken, v2Request } from "../../../../kernel/auth/zitadel/management";
import {
  findZitadelUserById,
  findZitadelUserIdByEmail,
  type ZitadelUserIdentity,
} from "../../../../kernel/auth/zitadel/users";
import {
  ConflictError,
  ServiceUnavailableError,
  ValidationError,
} from "../../../../kernel/errors/domain-error";

interface ZitadelUserRow {
  userId?: string;
  state?: string;
  human?: {
    profile?: { givenName?: string; familyName?: string; displayName?: string };
    email?: { email?: string; isVerified?: boolean };
  };
}

interface ListUsersResponse {
  result?: ZitadelUserRow[];
}

export interface OrgUserSummary {
  userId: string;
  email: string;
  displayName: string;
  state: string;
}

export async function findUserIdByEmail(orgId: string, email: string): Promise<string | null> {
  // One implementation, in the kernel, because analytics resolves an email→id filter through the same v2 query.
  return findZitadelUserIdByEmail(orgId, email);
}

/**
 * The by-id read the replay list needs (identity is the server's, never an event's `meta.userEmail`).
 *
 * The implementation is in the kernel because analytics needs the same call and a domain may not import another domain's
 * adapter; this name keeps the adapter surface complete for auth callers.
 */
export async function findUserById(
  orgId: string,
  userId: string,
): Promise<ZitadelUserIdentity | null> {
  return findZitadelUserById(orgId, userId);
}

export function passwordResetUrlTemplate(storeSlug: string): string {
  const port = process.env.CLIENT_DEV_PORT ?? "5173";
  const base = process.env.STORE_PUBLIC_BASE_URL ?? `http://${storeSlug}.localhost:${port}`;
  const origin = base.replace(/\/$/, "");
  return `${origin}/login?userID={{.UserID}}&code={{.Code}}&orgID={{.OrgID}}`;
}

export async function requestPasswordResetEmail(
  orgId: string,
  userId: string,
  urlTemplate: string,
): Promise<void> {
  await v2Request(orgId, "POST", `/users/${userId}/password_reset`, {
    sendLink: {
      notificationType: "NOTIFICATION_TYPE_Email",
      urlTemplate,
    },
  });
}

export async function setPasswordWithVerificationCode(
  orgId: string,
  userId: string,
  verificationCode: string,
  password: string,
): Promise<void> {
  await v2Request(orgId, "POST", `/users/${userId}/password`, {
    newPassword: {
      password,
      changeRequired: false,
    },
    verificationCode,
  });
}

export async function registerHumanUser(
  orgId: string,
  input: {
    email: string;
    password: string;
    givenName?: string;
    familyName?: string;
  },
): Promise<{ userId: string }> {
  const email = input.email.trim().toLowerCase();
  const localPart = email.split("@")[0] ?? "user";
  const givenName = input.givenName?.trim() || localPart;
  const familyName = input.familyName?.trim() || "User";

  const created = await v2Request<{ userId?: string }>(orgId, "POST", "/users/human", {
    organization: { orgId },
    username: email,
    profile: {
      givenName,
      familyName,
      displayName: `${givenName} ${familyName}`.trim(),
    },
    email: {
      email,
      isVerified: true,
    },
    password: {
      password: input.password,
      changeRequired: false,
    },
  });

  if (!created.userId) {
    throw new ServiceUnavailableError("ZITADEL did not return a user id");
  }
  return { userId: created.userId };
}

/** ZITADEL's per-request maximum; paging in steps of this size keeps the request count low. */
const USER_PAGE_SIZE = 100;

/** A hard stop for a paging loop that would otherwise never end (server ignoring the offset). */
const MAX_USER_PAGES = 100;

export async function listOrgUsers(orgId: string): Promise<OrgUserSummary[]> {
  const rows: ZitadelUserRow[] = [];
  for (let page = 0; page < MAX_USER_PAGES; page += 1) {
    const body = await v2Request<ListUsersResponse>(orgId, "POST", "/users", {
      queries: [],
      limit: USER_PAGE_SIZE,
      offset: page * USER_PAGE_SIZE,
    });
    const batch = body.result ?? [];
    rows.push(...batch);
    // A short page is the last page. An empty page also ends the loop, which covers an org with no members.
    if (batch.length < USER_PAGE_SIZE) break;
  }

  return rows
    .map((row) => {
      const userId = row.userId?.trim();
      const email = row.human?.email?.email?.trim().toLowerCase() ?? "";
      if (!userId || !email) return null;

      const profile = row.human?.profile;
      const displayName =
        profile?.displayName?.trim() ||
        [profile?.givenName, profile?.familyName].filter(Boolean).join(" ").trim() ||
        email;

      return {
        userId,
        email,
        displayName,
        state: row.state ?? "USER_STATE_UNSPECIFIED",
      };
    })
    .filter((row): row is OrgUserSummary => row !== null);
}

export async function inviteHumanUser(
  orgId: string,
  storeSlug: string,
  input: {
    email: string;
    givenName?: string;
    familyName?: string;
  },
): Promise<{ userId: string }> {
  const email = input.email.trim().toLowerCase();
  if (!email) {
    throw new ValidationError("email", "Email is required");
  }

  const existing = await findUserIdByEmail(orgId, email);
  if (existing) {
    throw new ConflictError("A user with this email already exists in this organization", {
      email,
    });
  }

  const tempPassword = randomBytes(24).toString("base64url");
  const { userId } = await registerHumanUser(orgId, {
    email,
    password: tempPassword,
    givenName: input.givenName,
    familyName: input.familyName,
  });

  await requestPasswordResetEmail(orgId, userId, passwordResetUrlTemplate(storeSlug));
  return { userId };
}

/** @internal test hook */
export { zitadelIssuer } from "../../../../kernel/runtime/zitadel-issuer";

/** @internal test hook */
export async function managementTokenForTests(): Promise<string> {
  return getManagementToken();
}
