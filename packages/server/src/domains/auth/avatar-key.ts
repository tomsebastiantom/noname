import { ValidationError } from "../../kernel/errors/domain-error";

/**
 * The avatar object key layout (RFC-AVATAR-STORAGE-AND-DELIVERY D1): `avatars/v1/<orgId>/<userId>/<version>`.
 *
 * It lives beside the auth port rather than inside the R2 adapter because two callers need the one rule: the adapter
 * builds keys for writes, and the identity service **verifies** that a pointer read from metadata actually names this
 * person before it is used to read bytes. A key is storage layout, so a second copy of the rule is how a pointer ends up
 * addressing another user's object.
 */
export const AVATAR_KEY_PREFIX = "avatars/v1";

/** ZITADEL org and user ids are opaque identifiers; the key segments must not smuggle a path separator. */
const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/;

/**
 * Whether one key segment is identifier-shaped. Exported for the backfill's pure decision: it must answer
 * "malformed" without throwing (and without a silent `catch {`), before it ever builds a storage key.
 */
export function isSafeAvatarSegment(value: string): boolean {
  return SAFE_SEGMENT.test(value);
}

function assertSafeSegment(field: string, value: string): void {
  if (!isSafeAvatarSegment(value)) {
    throw new ValidationError(field, `avatar keys require an identifier-shaped ${field}`);
  }
}

export function avatarObjectKey(orgId: string, userId: string, version: string): string {
  assertSafeSegment("orgId", orgId);
  assertSafeSegment("userId", userId);
  assertSafeSegment("version", version);
  return `${AVATAR_KEY_PREFIX}/${orgId}/${userId}/${version}`;
}

/** Every version of one person's avatar lives under this prefix. */
export function avatarUserPrefix(orgId: string, userId: string): string {
  assertSafeSegment("orgId", orgId);
  assertSafeSegment("userId", userId);
  return `${AVATAR_KEY_PREFIX}/${orgId}/${userId}/`;
}
