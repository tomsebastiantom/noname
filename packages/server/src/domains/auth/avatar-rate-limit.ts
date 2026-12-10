import { noteSwallowed } from "../../platform/swallowed";

/**
 * Per-person admission for avatar uploads (RFC-AVATAR-STORAGE-AND-DELIVERY §7 "abuse / storage DoS").
 *
 * A fixed-window counter, structurally the notifications/forms counter, so the composition can pass the one Redis
 * implementation without auth importing Redis. The bucket is keyed by org **and** user: one person re-uploading cannot
 * exhaust another person's allowance, and a shared per-tenant bucket would let any staff member block their colleagues.
 *
 * It **fails open**, exactly like the forms limiter: a counter outage must not become an upload outage, and the upload
 * path already has the cheap controls (staff-only, 5 MB, one decode) that bound a single request.
 */
export interface AvatarRateCounter {
  increment(key: string, ttlMs: number): Promise<number>;
}

/** 20 uploads (each ≤5 MB) in ten minutes is well above a person's needs and well below a storage-abuse budget. */
export const AVATAR_UPLOADS_PER_WINDOW = 20;
export const AVATAR_UPLOAD_WINDOW_MS = 10 * 60 * 1000;

export type AvatarUploadRateLimit = (orgId: string, userId: string) => Promise<boolean>;

export function createAvatarUploadRateLimit(
  counter: AvatarRateCounter | undefined,
  now: () => number = () => Date.now(),
): AvatarUploadRateLimit | undefined {
  if (!counter) return undefined;

  return async (orgId, userId) => {
    try {
      const windowIndex = Math.floor(now() / AVATAR_UPLOAD_WINDOW_MS);
      const count = await counter.increment(
        `auth:avatar-upload:${orgId}:${userId}:${windowIndex}`,
        AVATAR_UPLOAD_WINDOW_MS * 2,
      );
      return count <= AVATAR_UPLOADS_PER_WINDOW;
    } catch (cause) {
      noteSwallowed("auth.avatar-upload-rate-limit", cause);
      return true;
    }
  };
}
