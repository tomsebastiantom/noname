import { randomBytes } from "node:crypto";
import {
  getManagementToken,
  v2Request,
  v2RequestAllowingNotFound,
} from "../../../../kernel/auth/zitadel/management";
import { findZitadelUserIdByEmail } from "../../../../kernel/auth/zitadel/users";
import {
  ConflictError,
  ServiceUnavailableError,
  ValidationError,
} from "../../../../kernel/errors/domain-error";
import type { AvatarRef } from "../../ports";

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
  /** ZITADEL v2 list responses may carry the full count; used only to stop early, never as a cap. */
  details?: { totalResult?: string | number };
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

/**
 * Deactivate a user (v2 `POST /v2/users/{id}/deactivate`).
 *
 * The account, its content, its audit identities and its MFA enrolment survive; sign-in does not. `reactivateUser`
 * restores it, which is why this is the offboarding/leave action rather than delete.
 */
export async function deactivateUser(orgId: string, userId: string): Promise<void> {
  await v2Request(orgId, "POST", `/users/${encodeURIComponent(userId)}/deactivate`);
}

/** Reactivate a deactivated user (v2 `POST /v2/users/{id}/reactivate`). */
export async function reactivateUser(orgId: string, userId: string): Promise<void> {
  await v2Request(orgId, "POST", `/users/${encodeURIComponent(userId)}/reactivate`);
}

/**
 * Remove a user's TOTP factor (v2 `DELETE /v2/users/{id}/totp`).
 *
 * Normalised to a boolean at this boundary: `false` means the factor was already gone, which is the end state the
 * caller asked for. Only a *not found* is normalised; any other failure propagates, so an IdP outage never looks like
 * a successful reset.
 */
export async function removeTotpFactor(orgId: string, userId: string): Promise<boolean> {
  const body = await v2RequestAllowingNotFound<unknown>(
    orgId,
    "DELETE",
    `/users/${encodeURIComponent(userId)}/totp`,
  );
  return body !== null;
}

/**
 * Change a user's display name (v2 `PATCH /v2/users/{id}` with `{ human: { profile: { displayName } } }`).
 *
 * `PATCH UpdateUser` is the documented *partial* update. The older `PUT /v2/users/human/{id}` replaces the whole
 * profile and is deprecated by ZITADEL, so it must not be used to change one field.
 */
export async function updateUserDisplayName(
  orgId: string,
  userId: string,
  displayName: string,
): Promise<void> {
  const name = displayName.trim();
  if (!name) {
    throw new ValidationError("displayName", "Display name is required");
  }
  await v2Request(orgId, "PATCH", `/users/${encodeURIComponent(userId)}`, {
    human: { profile: { displayName: name } },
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

export async function listOrgUsers(orgId: string): Promise<OrgUserSummary[]> {
  const rows: ZitadelUserRow[] = [];
  let previousPage: string | null = null;
  for (let page = 0; ; page += 1) {
    const body = await v2Request<ListUsersResponse>(orgId, "POST", "/users", {
      queries: [],
      limit: USER_PAGE_SIZE,
      offset: page * USER_PAGE_SIZE,
    });
    const batch = body.result ?? [];
    rows.push(...batch);
    const totalResult = Number(body.details?.totalResult);
    if (Number.isFinite(totalResult) && totalResult >= 0 && rows.length >= totalResult) break;
    // A short page is the last page. An empty page also ends the loop, which covers an org with no members.
    if (batch.length < USER_PAGE_SIZE) break;
    // A full page that repeats the previous one means the provider ignored the offset. Fail loudly
    // instead of looping or silently returning a truncated roster.
    const signature = JSON.stringify(batch);
    if (signature === previousPage) {
      throw new ServiceUnavailableError("ZITADEL user listing did not advance past its offset");
    }
    previousPage = signature;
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

// ---------------------------------------------------------------------------
// Avatar pointer write-through in ZITADEL user metadata (RFC-AVATAR-STORAGE-AND-DELIVERY D5)
//
// H1 changed the home of the pointer: `auth_avatar_pointers` is the authoritative projection every read consults, and
// these three functions are a **best-effort mirror** written beside it for portability. They are no longer on the
// delivery path, so a metadata outage cannot fail a session or an image read; a failed write-through is recorded and the
// local row still serves the avatar.
//
// The three endpoints are the ones verified against the running instance (ADMIN-ACCESS §5.4): set
// `POST /v2/users/{id}/metadata`, search `POST /v2/users/{id}/metadata/search` with a `keyFilter`, delete
// `DELETE /v2/users/{id}/metadata?keys=<key>`.
// ---------------------------------------------------------------------------

export const AVATAR_KEY_METADATA = "avatarKey";
export const AVATAR_VERSION_METADATA = "avatarVersion";

interface UserMetadataEntry {
  key?: string;
  /** base64 in the JSON mapping (a proto `bytes` field). */
  value?: string;
}

interface UserMetadataListBody {
  /**
   * ZITADEL's v2 list messages name the repeated field after the thing being listed; its metadata response has carried
   * both spellings across builds and the compose image is not pinned (ADMIN-ACCESS §5.4 caveat). Reading both is how a
   * build difference cannot silently turn "there is an avatar" into "no avatar" — and a miss is only ever `null`.
   */
  result?: UserMetadataEntry[];
  metadata?: UserMetadataEntry[];
}

function metadataValue(entry: UserMetadataEntry | undefined): string | null {
  if (!entry?.value) return null;
  const decoded = Buffer.from(entry.value, "base64").toString("utf8").trim();
  return decoded === "" ? null : decoded;
}

async function searchUserMetadata(
  orgId: string,
  userId: string,
  key: string,
): Promise<string | null> {
  const body = await v2RequestAllowingNotFound<UserMetadataListBody>(
    orgId,
    "POST",
    `/users/${encodeURIComponent(userId)}/metadata/search`,
    {
      filters: [{ keyFilter: { key, method: "TEXT_FILTER_METHOD_EQUALS" } }],
    },
  );
  // A 404 means the user is not in this org (or no longer exists): "no avatar" is the honest answer, not an error.
  if (!body) return null;
  const entries = body.result ?? body.metadata ?? [];
  return metadataValue(entries.find((entry) => entry.key === key));
}

/**
 * Read the mirror pointer, or `null` when it has none.
 *
 * H1 removed this from the delivery path; it stays for the portability/rollback check (and for a future reconciliation
 * job that heals a missing local row from the mirror). A missing user (404) normalises to `null`; every other metadata
 * failure propagates, so a caller cannot mistake an outage for "no avatar".
 */
export async function readUserAvatar(orgId: string, userId: string): Promise<AvatarRef | null> {
  const [key, version] = await Promise.all([
    searchUserMetadata(orgId, userId, AVATAR_KEY_METADATA),
    searchUserMetadata(orgId, userId, AVATAR_VERSION_METADATA),
  ]);
  if (!key || !version) return null;
  return { key, version };
}

/** Mirror the pointer into the user's metadata (best effort; the local projection is the authority). One call, so a partial mirror cannot be observed. */
export async function writeUserAvatar(
  orgId: string,
  userId: string,
  avatar: AvatarRef,
): Promise<void> {
  await v2Request(orgId, "POST", `/users/${encodeURIComponent(userId)}/metadata`, {
    metadata: [
      { key: AVATAR_KEY_METADATA, value: Buffer.from(avatar.key, "utf8").toString("base64") },
      {
        key: AVATAR_VERSION_METADATA,
        value: Buffer.from(avatar.version, "utf8").toString("base64"),
      },
    ],
  });
}

/**
 * Remove the pointer.
 *
 * Two single-key deletes rather than one multi-key delete: the verified form (ADMIN-ACCESS §5.4) is the single-key one,
 * and each delete is idempotent, so a failure between them leaves at worst the version key behind — never a dangling
 * pointer to an object that is about to be deleted.
 */
export async function clearUserAvatar(orgId: string, userId: string): Promise<void> {
  for (const key of [AVATAR_KEY_METADATA, AVATAR_VERSION_METADATA]) {
    await v2Request(
      orgId,
      "DELETE",
      `/users/${encodeURIComponent(userId)}/metadata?keys=${encodeURIComponent(key)}`,
    );
  }
}
